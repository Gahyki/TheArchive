package archive.store

import archive.store.disk.Durable
import archive.store.testing.TestStore
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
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
import kotlin.test.assertFalse
import kotlin.test.fail

/** The store's own process, started as on the owner's machine, with Spring's settings files in its working dir. */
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
        val port = freePort()
        val ignored = List(3) { freePort() }
        Files.createDirectories(cwd.resolve("config"))
        Files.writeString(cwd.resolve("application.properties"), "server.port=${ignored[0]}\n")
        Files.writeString(cwd.resolve("config/application.properties"), "server.port=${ignored[1]}\n")
        Files.writeString(cwd.resolve("application-default.properties"), "server.port=${ignored[2]}\n")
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
            for (other in ignored) {
                assertFalse(listening(other), "a working-dir file moved the store to $other")
            }
        } finally {
            process.destroy()
            if (!process.waitFor(10, TimeUnit.SECONDS)) {
                process.destroyForcibly().waitFor(10, TimeUnit.SECONDS)
            }
        }
    }

    private fun freePort(): Int = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }

    private fun listening(port: Int): Boolean =
        runCatching { Socket(InetAddress.getLoopbackAddress(), port).close() }.isSuccess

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
