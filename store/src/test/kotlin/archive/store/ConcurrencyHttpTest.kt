package archive.store

import archive.store.contract.AcceptedMime
import archive.store.disk.Durable
import archive.store.disk.Syncs
import archive.store.service.KeyedLock
import archive.store.service.Uploads
import archive.store.testing.Media
import archive.store.testing.TestGrants
import archive.store.testing.TestStore
import archive.store.testing.TestStore.Companion.newId
import java.net.InetAddress
import java.net.Socket
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Requests for one upload that arrive together: each waits for the one before it to finish. */
class ConcurrencyHttpTest {
    /** Flushes to the disk; once armed, the next file flush waits until open(). */
    private class Gate : Syncs {
        val armed = AtomicBoolean(false)
        val entered = CountDownLatch(1)
        private val opened = CountDownLatch(1)

        fun open() = opened.countDown()

        override fun file(path: Path) {
            if (armed.compareAndSet(true, false)) {
                entered.countDown()
                opened.await(10, TimeUnit.SECONDS)
            }
            Syncs.Disk.file(path)
        }

        override fun dir(path: Path) = Syncs.Disk.dir(path)
    }

    private fun until(what: String, done: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000_000_000
        while (!done()) {
            assertTrue(System.nanoTime() < deadline, what)
            Thread.sleep(10)
        }
    }

    /** Request threads that aren't virtual, so one waiting for a lock shows in Thread.getAllStackTraces. */
    private val platformThreads = mapOf("spring.threads.virtual.enabled" to "false")

    /** Whether a request is waiting its turn for an upload's lock in Uploads.[method]. */
    private fun waitingIn(method: String) = Thread.getAllStackTraces().values.any { frames ->
        val run = frames.indexOfFirst { it.className == KeyedLock::class.java.name && it.methodName == "run" }
        run > 0 && frames[run - 1].className == ReentrantLock::class.java.name && frames[run - 1].methodName == "lock" &&
            frames.drop(run + 1).any { it.className == Uploads::class.java.name && it.methodName == method }
    }

    private fun blobFolders(store: TestStore) = store.names("blobs").flatMap { store.names("blobs/$it") }

    @Test
    fun `two completes for one upload at once file one blob, and both answer it`() {
        val gate = Gate()
        TestStore.start(TestStore.Options(env = platformThreads, syncs = gate)).use { store ->
            val bytes = Media.pdf("completed twice")
            val uploadId = store.upload(bytes, AcceptedMime.PDF)
            val pool = Executors.newFixedThreadPool(2)
            try {
                gate.armed.set(true)
                val first = pool.submit(Callable { store.complete(uploadId) })
                assertTrue(gate.entered.await(10, TimeUnit.SECONDS), "the first complete is saving its record")
                val second = pool.submit(Callable { store.complete(uploadId) })
                until("the second complete waits for the first") { waitingIn("complete") }
                gate.open()

                val answers = listOf(first, second).map { it.get(10, TimeUnit.SECONDS) }
                assertEquals(listOf(200, 200), answers.map { it.status }, answers.toString())
                val blobId = TestStore.blobInfo(answers[0]).blobId
                assertEquals(blobId, TestStore.blobInfo(answers[1]).blobId)
                assertEquals(listOf(blobId), blobFolders(store))
                assertEquals(bytes.size.toLong(), store.store.usedBytes())
            } finally {
                gate.open()
                pool.shutdownNow()
            }
        }
    }

    @Test
    fun `a second chunk for the same upload waits for the first, then is told the real offset`() {
        TestStore.start(TestStore.Options(env = platformThreads)).use { store ->
            val bytes = Media.concat(Media.pdf("sent twice"), ByteArray(100_000))
            val uploadId = newId()
            val token = TestGrants.upload(uploadId, newId(), bytes.size.toLong(), AcceptedMime.PDF.wire)
            val data = store.dir.resolve("uploads/$uploadId/data")
            val pool = Executors.newSingleThreadExecutor()
            try {
                Socket(InetAddress.getLoopbackAddress(), store.port).use { socket ->
                    socket.soTimeout = 10_000
                    val out = socket.getOutputStream()
                    out.write(
                        ("PATCH /uploads/$uploadId HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer $token\r\n" +
                            "Content-Type: application/offset+octet-stream\r\nUpload-Offset: 0\r\nContent-Length: ${bytes.size}\r\n" +
                            "Connection: close\r\n\r\n").toByteArray(),
                    )
                    out.write(bytes, 0, 50_000)
                    out.flush()
                    until("the first chunk's bytes reach the disk") { (Durable.sizeOf(data) ?: 0) >= 50_000 }

                    val retry = pool.submit(Callable { store.sendChunk(uploadId, token, 0, bytes) })
                    until("the retry waits for the chunk still arriving") { waitingIn("append") }
                    out.write(bytes, 50_000, bytes.size - 50_000)
                    out.flush()
                    val answer = socket.getInputStream().readAllBytes().decodeToString()
                    assertTrue(answer.startsWith("HTTP/1.1 204"), answer.take(200))

                    val conflict = retry.get(10, TimeUnit.SECONDS)
                    assertEquals(409, conflict.status, conflict.toString())
                    assertEquals(bytes.size.toString(), conflict.header("Upload-Offset"))
                }
                assertContentEquals(bytes, Files.readAllBytes(data))
                assertEquals(bytes.size.toLong(), store.store.usedBytes())
            } finally {
                pool.shutdownNow()
            }
        }
    }
}
