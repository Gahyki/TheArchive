package archive.store

import archive.store.disk.Durable
import archive.store.testing.TestStore
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.fail

/** The store's main in its own process, with only its env, in a working dir holding Spring's settings files. */
class WorkingDirSettingsTest {
    private val cwd = Files.createTempDirectory("archive-store-cwd-")
    private val dataDir = TestStore.makeDataDir()

    @AfterTest
    fun cleanup() {
        Durable.deleteTree(cwd)
        Durable.deleteTree(dataDir)
    }

    @Test
    fun `serve reads no settings file from its working dir`() {
        val (port, rootPort, configPort, profilePort) = generateSequence { freePort() }.distinct().take(4).toList()
        Files.createDirectories(cwd.resolve("config"))
        Files.writeString(cwd.resolve("application.properties"), "server.port=$rootPort\n")
        Files.writeString(cwd.resolve("config/application.properties"), "server.port=$configPort\n")
        Files.writeString(cwd.resolve("application-default.properties"), "server.port=$profilePort\n")
        val log = cwd.resolve("store.log")
        val java = Path.of(System.getProperty("java.home"), "bin", "java").toString()
        val process = ProcessBuilder(java, "-cp", System.getProperty("java.class.path"), "archive.store.ArchiveStoreKt")
            .directory(cwd.toFile())
            .redirectErrorStream(true)
            .redirectOutput(log.toFile())
            .apply {
                environment().clear()
                environment().putAll(
                    mapOf(
                        "HOST" to "127.0.0.1",
                        "ARCHIVE_STORE_PORT" to "$port",
                        "ARCHIVE_STORE_DATA_DIR" to dataDir.toString(),
                        "ARCHIVE_WEB_ORIGINS" to TestStore.WEB_ORIGIN,
                    ),
                )
            }
            .start()
        try {
            assertEquals(200, healthWithin(port, process, log), Files.readString(log))
        } finally {
            process.destroy()
            if (!process.waitFor(10, TimeUnit.SECONDS)) {
                process.destroyForcibly().waitFor(10, TimeUnit.SECONDS)
            }
        }
    }

    private fun freePort(): Int = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }

    private fun healthWithin(port: Int, process: Process, log: Path): Int {
        val client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build()
        val request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:$port/health")).timeout(Duration.ofSeconds(5)).build()
        val deadline = System.nanoTime() + Duration.ofSeconds(60).toNanos()
        while (System.nanoTime() < deadline) {
            if (!process.isAlive) {
                fail("The store stopped (${process.exitValue()}):\n${Files.readString(log)}")
            }
            val status = runCatching { client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode() }.getOrNull()
            if (status != null) {
                return status
            }
            Thread.sleep(200)
        }
        fail("The store never answered on $port:\n${Files.readString(log)}")
    }
}
