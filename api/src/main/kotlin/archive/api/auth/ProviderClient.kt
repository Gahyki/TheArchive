package archive.api.auth

import archive.api.storeclient.AnswerTooLarge
import archive.api.storeclient.CappedBody
import tools.jackson.core.JacksonException
import tools.jackson.core.StreamReadFeature
import tools.jackson.databind.DeserializationFeature
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.node.ObjectNode
import java.math.BigInteger
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.security.KeyFactory
import java.security.interfaces.RSAPublicKey
import java.security.spec.RSAPublicKeySpec
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.Base64
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.ReentrantLock

/**
 * A call to the provider that gave no answer to use. transient: no answer,
 * a timeout, a 5xx or a 429, where one more try may work; otherwise a clear
 * no. The message is a fixed sentence, never a token or what the provider sent.
 */
class ProviderException(
    message: String,
    val transient: Boolean,
    /** The provider's HTTP status, when it answered. */
    val status: Int? = null,
    /** The answer's OAuth error code, when it is one of the standard ones. */
    val error: String? = null,
    cause: Throwable? = null,
) : Exception(message, cause)

/** The provider's endpoints, from its discovery document; each is on the issuer's own origin. */
data class ProviderEndpoints(val authorization: URI, val token: URI, val userinfo: URI, val jwks: URI, val revocation: URI)

/** A token endpoint's answer; idToken only from the code exchange. toString shows no token. */
class ProviderTokens(val accessToken: String, val refreshToken: String, val idToken: String?) {
    override fun toString() = "ProviderTokens(idToken=${idToken != null})"
}

/**
 * The api's calls to the OpenID Connect provider (the issuer), with the
 * client's own credentials (client_secret_basic, the id and secret each
 * form-url-encoded first, RFC 6749 2.3.1). HTTP/1.1 only: on plain http the
 * JDK's HTTP/2 default sends an h2c Upgrade, which Vite's preview never
 * answers. No redirects; answers over 64 KiB are refused; each call's
 * timeout covers all of it, the discovery document and keys it may need first
 * included. The discovery document is fetched once and kept; its issuer must
 * be ARCHIVE_OIDC_ISSUER exactly and every endpoint on the issuer's origin,
 * so the client secret never goes anywhere else. The keys are kept too,
 * fetched again for an unknown kid at most once a minute.
 */
class ProviderClient(
    private val settings: OidcSettings,
    private val clock: Clock,
    private val http: HttpClient = httpClient(),
) {
    private val issuer = URI(settings.issuer)
    private val lock = ReentrantLock()

    @Volatile
    private var endpoints: ProviderEndpoints? = null

    @Volatile
    private var keys: Map<String, RSAPublicKey>? = null

    @Volatile
    private var keysAskedAt: Instant? = null

    fun endpoints(timeout: Duration): ProviderEndpoints = endpoints(Deadline(timeout))

    /** The issuer's signing key for kid; null when it has none (after one fresh look, at most once a minute). */
    fun key(kid: String, timeout: Duration): RSAPublicKey? {
        keys?.get(kid)?.let { return it }
        val deadline = Deadline(timeout)
        return locked(deadline, Call.KEYS) {
            val known = keys
            val cached = known?.get(kid)
            if (cached != null || (known != null && !mayAskAgain())) cached else fetchKeys(deadline)[kid]
        }
    }

    fun exchangeCode(code: String, codeVerifier: String, timeout: Duration): ProviderTokens = token(
        listOf("grant_type" to "authorization_code", "code" to code, "redirect_uri" to settings.redirectUrl, "code_verifier" to codeVerifier),
        Deadline(timeout),
        withIdToken = true,
    )

    fun refresh(refreshToken: String, timeout: Duration): ProviderTokens =
        token(listOf("grant_type" to "refresh_token", "refresh_token" to refreshToken), Deadline(timeout), withIdToken = false)

    fun userinfo(accessToken: String, timeout: Duration): ObjectNode {
        val deadline = Deadline(timeout)
        if (!isToken(accessToken)) {
            throw ProviderException("The access token is not one the provider makes.", transient = false)
        }
        val request = HttpRequest.newBuilder(endpoints(deadline).userinfo).header("Authorization", "Bearer $accessToken").GET()
        return readObject(expectOk(send(request, deadline, Call.USERINFO), Call.USERINFO), Call.USERINFO)
    }

    /** Revokes the refresh token, and with it its whole family at the provider. */
    fun revoke(refreshToken: String, timeout: Duration) {
        val deadline = Deadline(timeout)
        val form = listOf("token" to refreshToken, "token_type_hint" to "refresh_token")
        expectOk(send(post(endpoints(deadline).revocation, form), deadline, Call.REVOKE), Call.REVOKE)
    }

    private fun token(form: List<Pair<String, String>>, deadline: Deadline, withIdToken: Boolean): ProviderTokens {
        val body = readObject(expectOk(send(post(endpoints(deadline).token, form), deadline, Call.TOKEN), Call.TOKEN), Call.TOKEN)
        val access = body.text("access_token")?.takeIf(::isToken)
        val refresh = body.text("refresh_token")?.takeIf(::isToken)
        val idToken = body.text("id_token")?.takeIf { it.length <= IdToken.MAX_LENGTH }
        if (!"Bearer".equals(body.text("token_type"), ignoreCase = true) || access == null || refresh == null || (withIdToken && idToken == null)) {
            throw notUnderstood(Call.TOKEN, 200)
        }
        return ProviderTokens(access, refresh, idToken.takeIf { withIdToken })
    }

    private fun endpoints(deadline: Deadline): ProviderEndpoints {
        endpoints?.let { return it }
        return locked(deadline, Call.DISCOVERY) { endpoints ?: discover(deadline).also { endpoints = it } }
    }

    private fun discover(deadline: Deadline): ProviderEndpoints {
        val url = URI(settings.issuer.trimEnd('/') + "/.well-known/openid-configuration")
        val doc = readObject(expectOk(send(HttpRequest.newBuilder(url).GET(), deadline, Call.DISCOVERY), Call.DISCOVERY), Call.DISCOVERY)
        if (doc.text("issuer") != settings.issuer) {
            throw ProviderException("The provider's discovery document names another issuer.", transient = false)
        }
        return ProviderEndpoints(
            authorization = onIssuerOrigin(doc, "authorization_endpoint"),
            token = onIssuerOrigin(doc, "token_endpoint"),
            userinfo = onIssuerOrigin(doc, "userinfo_endpoint"),
            jwks = onIssuerOrigin(doc, "jwks_uri"),
            revocation = onIssuerOrigin(doc, "revocation_endpoint"),
        )
    }

    /** Same scheme, host and port as the issuer, with no user info, query or fragment. */
    private fun onIssuerOrigin(doc: ObjectNode, name: String): URI {
        val value = doc.text(name)?.takeIf { it.length <= MAX_URL_LENGTH && it.all { c -> c in '!'..'~' } }
        val uri = value?.let { runCatching { URI(it) }.getOrNull() }
        val host = uri?.host
        if (uri == null || host == null || uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
            uri.scheme != issuer.scheme || !host.equals(issuer.host, ignoreCase = true) || port(uri) != port(issuer)
        ) {
            throw ProviderException("The provider's discovery document has no $name on the issuer's origin.", transient = false)
        }
        return uri
    }

    private fun port(uri: URI): Int = if (uri.port != -1) uri.port else if (uri.scheme == "https") 443 else 80

    private fun mayAskAgain(): Boolean {
        val last = keysAskedAt ?: return true
        val now = clock.instant()
        return now.isBefore(last) || !now.isBefore(last.plus(KEYS_AGAIN_AFTER))
    }

    private fun fetchKeys(deadline: Deadline): Map<String, RSAPublicKey> {
        val url = endpoints(deadline).jwks
        keysAskedAt = clock.instant()
        val doc = readObject(expectOk(send(HttpRequest.newBuilder(url).GET(), deadline, Call.KEYS), Call.KEYS), Call.KEYS)
        val entries = doc.get("keys")?.takeIf { it.isArray && it.size() <= MAX_KEYS } ?: throw notUnderstood(Call.KEYS, 200)
        val found = linkedMapOf<String, RSAPublicKey>()
        for (entry in entries) {
            val kid = entry.text("kid") ?: continue
            val key = rsaKey(entry) ?: continue
            if (found.put(kid, key) != null) {
                throw notUnderstood(Call.KEYS, 200)
            }
        }
        keys = found
        return found
    }

    /** An RS256 signing key of 2048 to 8192 bits with e = 65537, n and e in their shortest form; null for any other entry. */
    private fun rsaKey(entry: JsonNode): RSAPublicKey? {
        if (entry.text("kty") != "RSA" || (entry.has("use") && entry.text("use") != "sig") || (entry.has("alg") && entry.text("alg") != IdToken.ALGORITHM)) {
            return null
        }
        val n = entry.text("n")?.let(::canonical)?.takeIf { it.isNotEmpty() && it[0] != 0.toByte() } ?: return null
        val e = entry.text("e")?.let(::canonical) ?: return null
        val modulus = BigInteger(1, n)
        if (modulus.bitLength() !in MIN_KEY_BITS..MAX_KEY_BITS || !e.contentEquals(F4)) {
            return null
        }
        return KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(modulus, BigInteger(1, e))) as RSAPublicKey
    }

    private fun canonical(part: String): ByteArray? {
        val bytes = if (BASE64URL.matches(part)) runCatching { decoder.decode(part) }.getOrNull() else null
        return bytes?.takeIf { encoder.encodeToString(it) == part }
    }

    private fun post(url: URI, form: List<Pair<String, String>>): HttpRequest.Builder {
        val body = form.joinToString("&") { (name, value) -> "${formEncode(name)}=${formEncode(value)}" }
        val credentials = "${formEncode(settings.clientId)}:${formEncode(settings.clientSecret)}"
        return HttpRequest.newBuilder(url)
            .header("Authorization", "Basic " + Base64.getEncoder().encodeToString(credentials.toByteArray(Charsets.UTF_8)))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .POST(HttpRequest.BodyPublishers.ofString(body))
    }

    private class Answer(val status: Int, val contentType: String, val body: ByteArray)

    private fun send(builder: HttpRequest.Builder, deadline: Deadline, call: Call): Answer {
        val remaining = deadline.remaining(call)
        val pending = http.sendAsync(builder.timeout(remaining).build()) { info -> CappedBody(MAX_ANSWER_BYTES, info.statusCode()) }
        val response: HttpResponse<ByteArray> = try {
            pending.get(remaining.toNanos(), TimeUnit.NANOSECONDS)
        } catch (error: InterruptedException) {
            pending.cancel(true)
            Thread.currentThread().interrupt()
            throw ProviderException("The provider did not answer ${call.what}.", transient = true, cause = error)
        } catch (error: TimeoutException) {
            pending.cancel(true)
            throw ProviderException("The provider did not answer ${call.what} in time.", transient = true, cause = error)
        } catch (error: ExecutionException) {
            val tooLarge = error.cause as? AnswerTooLarge
            if (tooLarge != null) {
                throw ProviderException("The provider's answer to ${call.what} is too large.", transient = false, status = tooLarge.status, cause = error)
            }
            throw ProviderException("The provider did not answer ${call.what}.", transient = true, cause = error)
        }
        val type = response.headers().firstValue("Content-Type").orElse("").substringBefore(';').trim().lowercase()
        return Answer(response.statusCode(), type, response.body())
    }

    private fun expectOk(answer: Answer, call: Call): Answer {
        if (answer.status == 200) {
            return answer
        }
        val error = if (answer.contentType == "application/json") {
            runCatching { json.readTree(answer.body).get("error")?.takeIf { it.isString }?.stringValue() }.getOrNull()?.takeIf { it in OAUTH_ERRORS }
        } else {
            null
        }
        val transient = answer.status in 500..599 || answer.status == 429
        throw ProviderException("The provider answered ${answer.status} to ${call.what}.", transient, answer.status, error)
    }

    private fun readObject(answer: Answer, call: Call): ObjectNode {
        if (answer.contentType != "application/json" && !(call == Call.KEYS && answer.contentType == "application/jwk-set+json")) {
            throw notUnderstood(call, answer.status)
        }
        val node = try {
            json.readTree(answer.body)
        } catch (_: JacksonException) {
            null
        }
        return node as? ObjectNode ?: throw notUnderstood(call, answer.status)
    }

    private fun notUnderstood(call: Call, status: Int) =
        ProviderException("The provider's answer to ${call.what} was not understood.", transient = false, status = status)

    private fun <T> locked(deadline: Deadline, call: Call, block: () -> T): T {
        val acquired = try {
            lock.tryLock(deadline.remaining(call).toNanos(), TimeUnit.NANOSECONDS)
        } catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            throw ProviderException("The provider did not answer ${call.what}.", transient = true, cause = error)
        }
        if (!acquired) {
            throw ProviderException("The provider did not answer ${call.what} in time.", transient = true)
        }
        try {
            return block()
        } finally {
            lock.unlock()
        }
    }

    private class Deadline(timeout: Duration) {
        private val end = System.nanoTime() + timeout.toNanos()

        fun remaining(call: Call): Duration {
            val left = end - System.nanoTime()
            if (left <= 0) {
                throw ProviderException("The provider did not answer ${call.what} in time.", transient = true)
            }
            return Duration.ofNanos(left)
        }
    }

    private enum class Call(val what: String) {
        DISCOVERY("the discovery request"),
        KEYS("the keys request"),
        TOKEN("the token request"),
        USERINFO("the userinfo request"),
        REVOKE("the revoke request"),
    }

    private fun JsonNode.text(name: String): String? = get(name)?.takeIf { it.isString }?.stringValue()

    companion object {
        const val MAX_ANSWER_BYTES = 64 * 1024
        val CONNECT_TIMEOUT: Duration = Duration.ofSeconds(5)
        val KEYS_AGAIN_AFTER: Duration = Duration.ofMinutes(1)

        private const val MAX_URL_LENGTH = 2048
        private const val MAX_TOKEN_LENGTH = 1024
        private const val MAX_KEYS = 20
        private const val MIN_KEY_BITS = 2048
        private const val MAX_KEY_BITS = 8192
        private val F4 = byteArrayOf(1, 0, 1)

        /** RFC 6750's b64token, the form a Bearer header carries. */
        private val TOKEN = Regex("^[A-Za-z0-9._~+/-]+=*$")
        private val BASE64URL = Regex("^[A-Za-z0-9_-]+$")
        private val OAUTH_ERRORS = setOf(
            "invalid_request",
            "invalid_client",
            "invalid_grant",
            "unauthorized_client",
            "unsupported_grant_type",
            "invalid_scope",
            "invalid_token",
            "insufficient_scope",
            "unsupported_token_type",
            "access_denied",
            "server_error",
            "temporarily_unavailable",
        )
        private val encoder = Base64.getUrlEncoder().withoutPadding()
        private val decoder = Base64.getUrlDecoder()
        private val json: JsonMapper = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build()

        fun httpClient(): HttpClient = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .followRedirects(HttpClient.Redirect.NEVER)
            .connectTimeout(CONNECT_TIMEOUT)
            .build()

        fun isToken(value: String): Boolean = value.length <= MAX_TOKEN_LENGTH && TOKEN.matches(value)

        private fun formEncode(value: String): String = URLEncoder.encode(value, Charsets.UTF_8)
    }
}
