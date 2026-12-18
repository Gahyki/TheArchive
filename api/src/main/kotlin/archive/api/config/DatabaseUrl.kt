package archive.api.config

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/** A postgres:// URL (as Neon and the local container give it) turned into what the JDBC driver takes. */
data class DatabaseUrl(val jdbcUrl: String, val user: String?, val password: String?) {
    override fun toString(): String = "DatabaseUrl(<hidden>)"

    companion object {
        /** Messages never repeat the URL: it carries the password. */
        fun parse(text: String): DatabaseUrl {
            val trimmed = text.trim()
            if (trimmed.startsWith("jdbc:postgresql://")) {
                return DatabaseUrl(trimmed, null, null)
            }
            val uri = runCatching { URI(trimmed) }.getOrNull()
            require(uri != null && (uri.scheme == "postgres" || uri.scheme == "postgresql") && uri.host != null) {
                "DATABASE_URL must be a postgres:// URL."
            }
            val port = if (uri.port == -1) "" else ":${uri.port}"
            val query = uri.rawQuery?.let { "?$it" }.orEmpty()
            val userInfo = uri.rawUserInfo?.split(':', limit = 2)
            return DatabaseUrl(
                jdbcUrl = "jdbc:postgresql://${uri.host}$port${uri.rawPath.orEmpty()}$query",
                user = userInfo?.getOrNull(0)?.let(::decode),
                password = userInfo?.getOrNull(1)?.let(::decode),
            )
        }

        private fun decode(part: String): String = URLDecoder.decode(part.replace("+", "%2B"), StandardCharsets.UTF_8)
    }
}
