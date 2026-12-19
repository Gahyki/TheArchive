package archive.api

import archive.api.config.ApiConfig
import archive.api.config.DatabaseUrl
import archive.api.config.EnvValues
import archive.api.contract.UploadLimits
import archive.api.testing.TestJson
import tools.jackson.databind.JsonNode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConfigTest {
    private fun config(vararg values: Pair<String, String>) = ApiConfig.from(mapOf(*values)::get)

    @Test
    fun `defaults bind loopback and point at the local store`() {
        val config = config()
        assertEquals("127.0.0.1", config.host)
        assertEquals(4301, config.port)
        assertNull(config.databaseUrl)
        assertEquals("http://127.0.0.1:4302", config.storeUrl)
        assertEquals(config.storeUrl, config.storeInternalUrl)
        assertEquals(listOf("http://127.0.0.1:4300", "http://localhost:4300"), config.webOrigins)
        assertEquals(UploadLimits.DEFAULT_MAX_FILE_BYTES, config.maxFileBytes)
    }

    @Test
    fun `a blank HOST still binds loopback`() {
        assertEquals("127.0.0.1", config("HOST" to "").host)
        assertEquals("127.0.0.1", config("HOST" to "  ").host)
        assertEquals("::1", config("HOST" to "::1").host)
    }

    @Test
    fun `ports and origins follow the env`() {
        val config = config("ARCHIVE_API_PORT" to "5001", "ARCHIVE_STORE_PORT" to "5002", "ARCHIVE_WEB_PORT" to "5000")
        assertEquals(5001, config.port)
        assertEquals("http://127.0.0.1:5002", config.storeUrl)
        assertEquals(listOf("http://127.0.0.1:5000", "http://localhost:5000"), config.webOrigins)
        assertEquals("https://store.example/base", config("ARCHIVE_STORE_URL" to "https://store.example/base/").storeUrl)
    }

    @Test
    fun `bad values stop start-up and the message names the variable`() {
        for ((name, value) in listOf(
            "ARCHIVE_API_PORT" to "70000",
            "ARCHIVE_API_PORT" to "http",
            "ARCHIVE_STORE_URL" to "ftp://store",
            "ARCHIVE_WEB_ORIGINS" to "http://127.0.0.1:4300/path",
            "ARCHIVE_MAX_FILE_BYTES" to "0",
            "HOST" to "nohost.invalid",
        )) {
            val error = assertFailsWith<IllegalArgumentException> { config(name to value) }
            assertTrue(name in error.message.orEmpty(), error.message)
            assertFalse(value in error.message.orEmpty(), error.message)
            assertNull(error.cause)
        }
    }

    @Test
    fun `loopback hosts are recognised and nothing else is`() {
        for (host in listOf("127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]", "::ffff:127.0.0.1")) {
            assertTrue(EnvValues.isLoopbackHost(host), host)
        }
        for (host in listOf(null, "", "0.0.0.0", "::", "192.0.2.10", "example.com", "127.0.0.1.example.com")) {
            assertFalse(EnvValues.isLoopbackHost(host), host.toString())
        }
    }

    @Test
    fun `origins must be bare http(s) origins`() {
        assertEquals(
            listOf("https://a.example", "http://127.0.0.1:4300"),
            EnvValues.origins("https://a.example, http://127.0.0.1:4300", "X", emptyList()),
        )
        assertEquals(listOf("http://d.example"), EnvValues.origins(null, "X", listOf("http://d.example")))
        for (bad in listOf("https://a.example/", "javascript:alert(1)", "not a url", "http://user@a.example")) {
            assertFailsWith<IllegalArgumentException>(bad) { EnvValues.origins(bad, "X", emptyList()) }
        }
    }

    @Test
    fun `database URLs become JDBC targets and never show their password`() {
        val url = DatabaseUrl.parse("postgres://archive:fake%40secret@127.0.0.1:5432/archive?sslmode=require")
        assertEquals("jdbc:postgresql://127.0.0.1:5432/archive?sslmode=require", url.jdbcUrl)
        assertEquals("archive", url.user)
        assertEquals("fake@secret", url.password)
        assertFalse("secret" in url.toString())
        val error = assertFailsWith<IllegalArgumentException> { DatabaseUrl.parse("mysql://u:fake-password@h/db") }
        assertFalse("fake-password" in error.message.orEmpty())
        assertFalse("fake-password" in config("DATABASE_URL" to "postgres://u:fake-password@h/db").toString())
    }

    @Test
    fun `loopback and jdbc URLs pass through as they are`() {
        assertEquals("jdbc:postgresql://localhost/app", DatabaseUrl.parse("postgres://u:fake-pw@localhost/app").jdbcUrl)
        assertEquals(
            "jdbc:postgresql://[::1]:5432/app?sslmode=disable&channel_binding=disable",
            DatabaseUrl.parse("postgresql://u:fake-pw@[::1]:5432/app?sslmode=disable&channel_binding=disable").jdbcUrl,
        )
        val jdbc = "jdbc:postgresql://db.example.com/app?sslmode=disable"
        assertEquals(DatabaseUrl(jdbc, null, null), DatabaseUrl.parse(jdbc))
    }

    @Test
    fun `a database off loopback is reached only with its certificate checked against the JDK's trust store`() {
        val neon = DatabaseUrl.parse(
            "postgresql://neondb_owner:fake-secret@ep-example-123456-pooler.us-east-1.aws.neon.example/neondb" +
                "?sslmode=require&channel_binding=require",
        )
        assertEquals(
            "jdbc:postgresql://ep-example-123456-pooler.us-east-1.aws.neon.example/neondb" +
                "?channelBinding=require&sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory",
            neon.jdbcUrl,
        )
        assertEquals("neondb_owner", neon.user)
        assertEquals("fake-secret", neon.password)
        assertEquals(
            "jdbc:postgresql://db.example.com:6543/app?options=x&sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory",
            DatabaseUrl.parse(
                "postgres://u:fake-pw@db.example.com:6543/app?sslmode=verify-ca&sslfactory=org.postgresql.ssl.NonValidatingFactory&options=x",
            ).jdbcUrl,
        )
    }

    @Test
    fun `a database off loopback with no sslmode, or a weaker one, stops start-up, and the message shows no part of the URL`() {
        val weak = listOf("?sslmode=disable", "?sslmode=allow", "?sslmode=prefer", "?sslmode=REQUIRE", "?sslmode=require&sslmode=disable")
        for (query in listOf("", "?channel_binding=require", "?sslmode=") + weak) {
            val error = assertFailsWith<IllegalArgumentException>(query) {
                DatabaseUrl.parse("postgres://u:fake-secret@db.example.com/app$query")
            }
            for (named in listOf("DATABASE_URL", "require", "verify-ca", "verify-full")) {
                assertTrue(named in error.message.orEmpty(), error.message)
            }
            for (part in listOf("fake-secret", "db.example.com", "/app")) {
                assertFalse(part in error.message.orEmpty(), error.message)
            }
        }
        val inQuery = assertFailsWith<IllegalArgumentException> { DatabaseUrl.parse("postgres://u@db.example.com/app?password=fake-secret&sslmode=prefer") }
        assertFalse("fake-secret" in inQuery.message.orEmpty(), inQuery.message)
    }

    @Test
    fun `the host, port and database come only from before the query, so a loopback URL can't reach another server`() {
        val params = listOf("host=db.example.com", "Host=db.example.com", "PGHOST=db.example.com", "port=6543", "dbname=other", "service=other")
        for (param in params) {
            val error = assertFailsWith<IllegalArgumentException>(param) {
                DatabaseUrl.parse("postgres://u:fake-secret@127.0.0.1:5432/app?$param")
            }
            assertFalse("db.example.com" in error.message.orEmpty() || "fake-secret" in error.message.orEmpty(), error.message)
        }
    }

    @Test
    fun `env values follow the shared cases`() {
        val cases = TestJson.mapper.readTree(javaClass.getResource("/openapi/cases/env.json")!!.readText())
        fun value(case: JsonNode) = case.path("value").takeUnless { it.isNull }?.asString()
        fun check(case: JsonNode, expected: (JsonNode) -> Any, read: () -> Any) {
            if (case.path("refused").asBoolean()) {
                assertFailsWith<IllegalArgumentException>(case.toString()) { read() }
            } else {
                assertEquals(expected(case.path("expected")), read(), case.toString())
            }
        }
        for (case in cases.path("bindHost")) {
            check(case, { it.asString() }) { EnvValues.bindHost(value(case)) }
        }
        for (case in cases.path("port")) {
            check(case, { it.asInt() }) { EnvValues.port(value(case), "X_PORT", case.path("fallback").asInt()) }
        }
        for (case in cases.path("long")) {
            check(case, { it.asLong() }) { EnvValues.long(value(case), "X_BYTES", case.path("fallback").asLong(), case.path("minimum").asLong()) }
        }
        for (case in cases.path("origins")) {
            check(case, { node -> node.toList().map { it.asString() } }) { EnvValues.origins(value(case), "X_ORIGINS", case.path("fallback").toList().map { it.asString() }) }
        }
    }
}
