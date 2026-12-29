package archive.openapi

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.AfterEach
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** SpecClient against a canned server on loopback: what it sends, and when it fails the test. */
class SpecClientTest {
    private class Answer(val status: Int, val headers: Map<String, String>, val body: String)

    private val root = "00000000-0000-4000-8000-000000000001"
    private val blobId = "0123456789abcdef0123456789abcdef"
    private val folder = """{"id":"$root","parentId":null,"name":"Archive","visibility":"public","ownerSub":"s","createdAt":"2026-01-01T00:00:00.000Z"}"""

    /** Each request the server took, as "METHOD /path?query", then its Authorization, Content-Type and body when it has them. */
    private val seen = CopyOnWriteArrayList<String>()

    @Volatile
    private var canned = Answer(200, emptyMap(), "")

    private val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        createContext("/") { exchange -> exchange.use { reply(it) } }
        start()
    }
    private val base = URI("http://127.0.0.1:${server.address.port}")
    private val api = SpecClient(OpenApiSpec.api, base)
    private val store = SpecClient(OpenApiSpec.store, base)

    @AfterEach
    fun stop() {
        server.stop(0)
    }

    private fun reply(exchange: HttpExchange) {
        val body = String(exchange.requestBody.readAllBytes())
        val uri = exchange.requestURI
        val target = "${exchange.requestMethod} ${uri.rawPath}${uri.rawQuery?.let { "?$it" }.orEmpty()}"
        val headers = listOf("Authorization", "Content-Type").mapNotNull { exchange.requestHeaders.getFirst(it) }
        seen += (listOf(target) + headers + listOfNotNull(body.ifEmpty { null })).joinToString(" ")
        val now = canned
        now.headers.forEach { (name, value) -> exchange.responseHeaders.add(name, value) }
        val bytes = now.body.toByteArray()
        exchange.sendResponseHeaders(now.status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
        exchange.responseBody.write(bytes)
    }

    private fun answer(status: Int, body: String, headers: Map<String, String> = mapOf("Content-Type" to "application/json")) {
        canned = Answer(status, headers, body)
    }

    private fun fails(vararg expected: String, call: () -> Unit) {
        val message = assertFailsWith<AssertionError> { call() }.message.orEmpty()
        for (part in expected) {
            assertTrue(part in message, message)
        }
    }

    @Test
    fun `a documented answer passes whole, and the request reaches the server as it was given`() {
        answer(200, """{"status":"ok"}""")
        val health = api.get("/api/health")
        assertEquals(200, health.status)
        assertEquals("""{"status":"ok"}""", health.text)
        val create = """{"parentId":"$root","name":"Trips"}"""
        answer(201, folder)
        assertEquals(folder, api.post("/api/folders", create).text)
        answer(204, "", emptyMap())
        assertEquals(204, store.delete("/blobs/$blobId", mapOf("Authorization" to "Bearer g")).status)
        assertEquals(listOf("GET /api/health", "POST /api/folders application/json $create", "DELETE /blobs/$blobId Bearer g"), seen)
    }

    @Test
    fun `an undocumented status fails the test`() {
        answer(201, """{"status":"ok"}""")
        fails("does not document status 201") { api.get("/api/health") }
        assertEquals(1, seen.size)
    }

    @Test
    fun `a field the schema doesn't have fails the test`() {
        answer(200, """{"status":"ok","zzExtra":1}""")
        fails("answered outside api.yaml", "zzExtra") { api.get("/api/health") }
    }

    @Test
    fun `a required header that is missing fails the test`() {
        val unknown = """{"state":"unknown","checkedAt":null,"maxAgeSeconds":60}"""
        answer(200, unknown)
        fails("header Cache-Control is missing") { api.get("/api/status") }
        answer(200, unknown, mapOf("Content-Type" to "application/json", "Cache-Control" to "private, max-age=0"))
        assertEquals(200, api.get("/api/status").status)
    }

    @Test
    fun `a body where the spec documents none fails the test`() {
        val unavailable = mapOf("Location" to "/#sign-in=unavailable")
        answer(303, "", unavailable)
        assertEquals(303, api.get("/api/auth/sign-in").status)
        answer(303, "<p>", unavailable + ("Content-Type" to "text/html"))
        fails("status 303 documents no body, but one came") { api.get("/api/auth/sign-in") }
    }

    @Test
    fun `file bytes with no Content-Type fail the test`() {
        val headers = mapOf("Accept-Ranges" to "bytes", "Content-Disposition" to "inline; filename=\"a.jpg\"", "ETag" to "\"$blobId-original-4\"")
        answer(200, "jpeg", headers + ("Content-Type" to "image/jpeg"))
        assertEquals("jpeg", store.get("/blobs/$blobId/original").text)
        answer(200, "jpeg", headers)
        fails("status 200 has no Content-Type") { store.get("/blobs/$blobId/original") }
    }

    @Test
    fun `a request that doesn't fit the spec fails the test and is never sent`() {
        fails("GET /api/folders/not-a-uuid/assets does not fit api.yaml") { api.get("/api/folders/not-a-uuid/assets") }
        assertEquals(emptyList(), seen)
    }

    @Test
    fun `a query parameter given twice fails the test and is never sent`() {
        fails("query limit given 2 times") { api.get("/api/folders/$root/assets?limit=5&limit=6") }
        assertEquals(emptyList(), seen)
        answer(200, """{"folder":$folder,"assets":[],"nextCursor":null}""")
        api.get("/api/folders/$root/assets?limit=5")
        assertEquals(listOf("GET /api/folders/$root/assets?limit=5"), seen)
    }

    @Test
    fun `a request the test calls invalid must not fit, and its answer is still held to the spec`() {
        fails("GET /api/folders/$root/assets fits api.yaml, but the test says it shouldn't") {
            api.get("/api/folders/$root/assets", check = RequestCheck.INVALID)
        }
        assertEquals(emptyList(), seen)
        answer(400, """{"error":{"code":"invalid_request","message":"No."}}""")
        assertEquals("invalid_request", api.get("/api/folders/not-a-uuid/assets", check = RequestCheck.INVALID).errorCode())
        answer(400, """{"error":{"code":"nope","message":"No."}}""")
        fails("answered outside api.yaml") { api.get("/api/folders/not-a-uuid/assets", check = RequestCheck.INVALID) }
        assertEquals(List(2) { "GET /api/folders/not-a-uuid/assets" }, seen)
    }

    @Test
    fun `a path outside the spec needs raw(), which sends it as it is and checks nothing`() {
        fails("GET /api/nothing is not in api.yaml") { api.get("/api/nothing") }
        fails("use raw() for requests outside the spec") { api.get("/api/nothing", check = RequestCheck.INVALID) }
        assertEquals(emptyList(), seen)
        answer(404, "nope", mapOf("Content-Type" to "text/plain"))
        val response = api.raw("GET", "/api/nothing")
        assertEquals(404, response.status)
        assertEquals("nope", response.text)
        assertEquals(listOf("GET /api/nothing"), seen)
    }
}
