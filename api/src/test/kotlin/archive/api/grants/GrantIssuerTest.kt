package archive.api.grants

import archive.api.config.ApiConfig
import archive.api.config.Settings
import archive.api.contract.AcceptedMime
import archive.api.http.ApiException
import archive.grant.CompleteGrant
import archive.grant.DeleteGrant
import archive.grant.GrantAction
import archive.grant.GrantChecker
import archive.grant.GrantEnvelope
import archive.grant.GrantKeys
import archive.grant.Grants
import archive.grant.UploadGrant
import archive.grant.ViewGrant
import org.slf4j.event.Level
import java.security.KeyPairGenerator
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertSame
import kotlin.test.assertTrue

class GrantIssuerTest {
    private val pair = GrantKeys.generate()
    private val now = Instant.parse("2026-12-17T12:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val checker = GrantChecker(pair.public)

    private val uploadId = UUID.fromString("40000000-0000-4000-8000-000000000001")
    private val folderId = UUID.fromString("10000000-0000-4000-8000-000000000001")
    private val assetId = UUID.fromString("30000000-0000-4000-8000-000000000001")
    private val blobId = "0123456789abcdef0123456789abcdef"
    private val sub = "dev:owner@example.com"

    private val requests = listOf(
        GrantRequest.Upload(sub, uploadId, folderId, 1234, AcceptedMime.HEIC),
        GrantRequest.Complete(sub, uploadId),
        GrantRequest.View(sub, assetId, blobId, "Beach, 2010.jpg"),
        GrantRequest.Delete(sub, blobId),
    )

    private val logs = mutableListOf<Pair<Level, String>>()

    private fun config(vararg values: Pair<String, String>) = ApiConfig.from(mapOf(*values)::get)

    private fun issuer(pem: String = GrantKeys.privateKeyPem(pair.private), config: ApiConfig = config()) =
        GrantIssuers.fromEnv(Settings(mapOf(Grants.PRIVATE_KEY_ENV to pem)::get), clock, config) { level, line -> logs += level to line }

    private fun assertGrantsOff(issuer: GrantIssuer) {
        assertSame(GrantsNotSetUp, issuer)
        for (request in requests) {
            val error = assertFailsWith<ApiException> { issuer.issue(request) }
            assertEquals(503, error.status)
            assertEquals("not_implemented", error.code.wire)
        }
    }

    private fun grantsOffLine(names: String, what: String, unset: String = " Unset, ARCHIVE_STORE_URL is a store on this machine.") =
        "Grants are off: ARCHIVE_GRANT_PRIVATE_KEY is set and HOST isn't loopback, but $names $what with a public host name, " +
            "like https://store.example.com.$unset"

    private fun payload(token: String): Map<*, *> =
        tools.jackson.databind.json.JsonMapper.builder().build().readValue(Base64.getUrlDecoder().decode(token.split('.')[1]), Map::class.java)

    @Test
    fun `signs each action with EdDSA, its own claims, a random jti and the action's TTL`() {
        val jtis = mutableSetOf<String>()
        for (request in requests) {
            val grant = issuer().issue(request)
            assertEquals("""{"alg":"EdDSA"}""", String(Base64.getUrlDecoder().decode(grant.token.substringBefore('.'))))
            val claims = checker.check(grant.token, request.action, now)
            val envelope = claims.envelope
            val exp = now.epochSecond + request.action.ttlSeconds
            assertEquals(GrantEnvelope(Grants.ISSUER, Grants.AUDIENCE, sub, envelope.jti, now.epochSecond, exp), envelope)
            assertEquals(22, envelope.jti.length)
            jtis += envelope.jti
            assertEquals(Instant.ofEpochSecond(exp), grant.expiresAt)
            val expected = when (request) {
                is GrantRequest.Upload -> UploadGrant(envelope, uploadId.toString(), folderId.toString(), 1234, "image/heic")
                is GrantRequest.Complete -> CompleteGrant(envelope, uploadId.toString())
                is GrantRequest.View -> ViewGrant(envelope, assetId.toString(), blobId, "Beach, 2010.jpg")
                is GrantRequest.Delete -> DeleteGrant(envelope, blobId)
            }
            assertEquals(expected, claims)
        }
        assertEquals(requests.size, jtis.size)
        assertFalse(checker.check(issuer().issue(requests[3]).token, GrantAction.DELETE, now).envelope.jti in jtis)
    }

    @Test
    fun `the payload holds only the action's claims`() {
        val keys = payload(issuer().issue(requests[3]).token).keys
        assertEquals(setOf("iss", "aud", "sub", "jti", "iat", "exp", "act", "blobId"), keys)
    }

    @Test
    fun `accepts the one-line key form scripts-grant-keys writes`() {
        val oneLine = GrantKeys.privateKeyPem(pair.private).trim().replace("\n", "\\n")
        assertTrue(issuer(oneLine).issue(requests[1]).token.isNotEmpty())
    }

    @Test
    fun `refuses to sign a grant whose ids, size, type or name are wrong`() {
        val bad = listOf(
            GrantRequest.View(sub, assetId, "../../etc/passwd", "a.jpg"),
            GrantRequest.View(sub, assetId, blobId.uppercase(), "a.jpg"),
            GrantRequest.View(sub, assetId, blobId, ""),
            GrantRequest.View(sub, assetId, blobId, "line\nbreak.jpg"),
            GrantRequest.View(sub, assetId, blobId, "x".repeat(256)),
            GrantRequest.Upload(sub, uploadId, folderId, 0, AcceptedMime.JPEG),
            GrantRequest.Upload(sub, uploadId, folderId, -1, AcceptedMime.JPEG),
            GrantRequest.Delete(sub, "x"),
            GrantRequest.Complete("", uploadId),
        )
        for (request in bad) {
            val error = assertFailsWith<IllegalArgumentException>(request.toString()) { issuer().issue(request) }
            assertTrue(error.message.orEmpty().startsWith("Refusing to sign a ${request.action.wire} grant"), error.message)
        }
    }

    @Test
    fun `without a key it still starts, answers 503 for every grant and logs nothing, wherever it listens`() {
        for (host in listOf("127.0.0.1", "0.0.0.0")) {
            for (env in listOf(emptyMap(), mapOf(Grants.PRIVATE_KEY_ENV to ""), mapOf(Grants.PRIVATE_KEY_ENV to "  "))) {
                val issuer = GrantIssuers.fromEnv(Settings(env::get), clock, config("HOST" to host)) { level, line ->
                    logs += level to line
                }
                assertGrantsOff(issuer)
            }
        }
        assertEquals(emptyList(), logs)
    }

    @Test
    fun `off loopback, a store URL that isn't a public https origin keeps grants off, with one ERROR line that holds no value`() {
        val urls = listOf(
            null,
            "http://bad-store.example.net",
            "https://127.0.0.1:4302",
            "https://192.0.2.10",
            "https://bad-store.localhost",
            "https://u:fake-pw@bad-store.example.net",
            "https://bad-store.example.net/base",
        )
        for (host in listOf("0.0.0.0", "::", "192.0.2.10")) {
            for (url in urls) {
                logs.clear()
                val env = listOfNotNull("HOST" to host, url?.let { "ARCHIVE_STORE_URL" to it })
                assertGrantsOff(issuer(config = config(*env.toTypedArray())))
                assertEquals(listOf(Level.ERROR to grantsOffLine("ARCHIVE_STORE_URL", "isn't an https origin")), logs, "$host $url")
            }
        }
    }

    @Test
    fun `off loopback, a different ARCHIVE_STORE_INTERNAL_URL is held to the same rule, both are named when both fail, and the note on an unset ARCHIVE_STORE_URL comes only with its name`() {
        val badInternal = "ARCHIVE_STORE_INTERNAL_URL" to "http://bad-store.example.net:4302"
        assertGrantsOff(issuer(config = config("HOST" to "0.0.0.0", "ARCHIVE_STORE_URL" to "https://store.example.com", badInternal)))
        assertEquals(listOf(Level.ERROR to grantsOffLine("ARCHIVE_STORE_INTERNAL_URL", "isn't an https origin", unset = "")), logs)
        logs.clear()
        assertGrantsOff(issuer(config = config("HOST" to "0.0.0.0", "ARCHIVE_STORE_URL" to "http://bad-store.example.net", badInternal)))
        assertEquals(listOf(Level.ERROR to grantsOffLine("ARCHIVE_STORE_URL and ARCHIVE_STORE_INTERNAL_URL", "aren't https origins")), logs)
    }

    @Test
    fun `off loopback with the store's public https origins, and on loopback with any store URL, grants are on and the log says so once`() {
        val internal = "ARCHIVE_STORE_INTERNAL_URL"
        val on = listOf(
            config("HOST" to "0.0.0.0", "ARCHIVE_STORE_URL" to "https://store.example.com"),
            config("HOST" to "::", "ARCHIVE_STORE_URL" to " https://Store.Example.com:8443/ ", internal to "https://store-api.example.com"),
            config("HOST" to "0.0.0.0", "ARCHIVE_STORE_URL" to "https://store.example.com", internal to "https://store.example.com/"),
            config(),
            config("HOST" to "::1"),
            config("HOST" to "127.0.0.1", "ARCHIVE_STORE_URL" to "http://bad-store.example.net/base"),
        )
        for (config in on) {
            logs.clear()
            checker.check(issuer(config = config).issue(requests[3]).token, GrantAction.DELETE, now)
            assertEquals(listOf(Level.INFO to "Grants are on."), logs, config.toString())
        }
    }

    @Test
    fun `a key that is set but unusable stops the api at start-up, without repeating it`() {
        val rsa = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val rsaPem = GrantKeys.privateKeyPem(pair.private).lines().let { lines ->
            listOf(lines.first()) + Base64.getMimeEncoder(64, "\n".toByteArray()).encodeToString(rsa.private.encoded).lines() + lines[lines.size - 2]
        }.joinToString("\n")
        val cases = listOf(
            "not a key" to "ARCHIVE_GRANT_PRIVATE_KEY is not a PEM private key",
            GrantKeys.publicKeyPem(pair.public) to "ARCHIVE_GRANT_PRIVATE_KEY is not a PEM private key",
            rsaPem to "ARCHIVE_GRANT_PRIVATE_KEY must be an Ed25519 key",
        )
        for ((pem, message) in cases) {
            for (config in listOf(config(), config("HOST" to "0.0.0.0"))) {
                val error = assertFailsWith<IllegalArgumentException> { issuer(pem, config) }
                assertTrue(error.message.orEmpty().startsWith(message), error.message)
                for (line in pem.lines().filter { it.length > 8 && !it.startsWith("-----") }) {
                    assertFalse(line in error.message.orEmpty())
                }
            }
        }
        assertEquals(emptyList(), logs)
    }
}
