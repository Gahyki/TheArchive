package archive.api.config

import java.net.InetAddress
import java.net.URI

/** Reads one setting by its env name (HOST, ARCHIVE_API_PORT, ...); null when unset. */
fun interface Settings {
    fun get(name: String): String?
}

/** Parsing of env values. Bad values stop the app at start-up with a message naming the variable, never its value. */
object EnvValues {
    const val DEFAULT_HOST = "127.0.0.1"
    const val DEFAULT_WEB_PORT = 4300
    const val DEFAULT_API_PORT = 4301
    const val DEFAULT_STORE_PORT = 4302

    /** HOST, defaulting to loopback. Blank counts as unset: an empty bind address means every interface. */
    fun bindHost(value: String?): String {
        val host = value?.trim()?.ifEmpty { null } ?: return DEFAULT_HOST
        require(runCatching { InetAddress.getByName(host) }.isSuccess) { "HOST must be an address of this machine." }
        return host
    }

    fun isLoopbackHost(host: String?): Boolean {
        val bare = host?.trim()?.lowercase()?.removeSurrounding("[", "]") ?: return false
        if (bare == "localhost" || bare == "::1") {
            return true
        }
        return Regex("^127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$").matches(bare.removePrefix("::ffff:"))
    }

    fun port(value: String?, name: String, fallback: Int): Int {
        if (value.isNullOrBlank()) {
            return fallback
        }
        val port = value.trim().toIntOrNull()
        require(port != null && port in 1..65535) { "$name must be a TCP port (1-65535)." }
        return port
    }

    fun long(value: String?, name: String, fallback: Long, minimum: Long): Long {
        if (value.isNullOrBlank()) {
            return fallback
        }
        val parsed = value.trim().toLongOrNull()
        require(parsed != null && parsed >= minimum) { "$name must be an integer of at least $minimum." }
        return parsed
    }

    /** A comma-separated list of bare origins (scheme://host[:port], no path). */
    fun origins(value: String?, name: String, fallback: List<String>): List<String> {
        if (value.isNullOrBlank()) {
            return fallback
        }
        return value.split(',').map { it.trim() }.filter { it.isNotEmpty() }.map { entry ->
            val uri = runCatching { URI(entry) }.getOrNull()
            val scheme = uri?.scheme
            val origin = uri?.let { "${it.scheme}://${it.rawAuthority}" }
            require((scheme == "http" || scheme == "https") && uri.host != null && uri.rawUserInfo == null && origin == entry) {
                "$name entries must be bare http(s) origins, like http://127.0.0.1:4300."
            }
            entry
        }
    }

    /** An http(s) URL without trailing slashes. */
    fun httpUrl(value: String?, name: String, fallback: String): String {
        val raw = value?.trim()?.ifEmpty { null } ?: fallback
        val uri = runCatching { URI(raw) }.getOrNull()
        require(uri != null && (uri.scheme == "http" || uri.scheme == "https") && uri.host != null) {
            "$name must be an http(s) URL."
        }
        return raw.trimEnd('/')
    }

    private val PUBLIC_HTTPS_ORIGIN =
        Regex("^https://((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?::([0-9]{1,5}))?$")

    /**
     * An https origin whose host is a name: no IP address, localhost or *.localhost, user, path, query or fragment
     * (openapi/cases/store-url.json). The form only, not whether the name is public. The web's deploy takes
     * ARCHIVE_STORE_URL by the same rule (web/deployedStore.ts).
     */
    fun isPublicHttpsOrigin(url: String): Boolean {
        val match = PUBLIC_HTTPS_ORIGIN.matchEntire(url) ?: return false
        val port = match.groups[2]?.value?.toInt() ?: 443
        return !match.groupValues[1].lowercase().endsWith(".localhost") && port in 1..65535
    }

    /** The web app's origins on loopback, the default allow list. */
    fun defaultWebOrigins(settings: Settings): List<String> {
        val port = port(settings.get("ARCHIVE_WEB_PORT"), "ARCHIVE_WEB_PORT", DEFAULT_WEB_PORT)
        return listOf("http://127.0.0.1:$port", "http://localhost:$port")
    }
}
