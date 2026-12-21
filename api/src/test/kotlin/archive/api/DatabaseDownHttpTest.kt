package archive.api

import archive.api.testing.ApiHttpTest
import archive.api.testing.TestAccounts
import archive.api.testing.TestDatabase
import archive.openapi.OddRequests
import org.junit.jupiter.api.extension.ExtendWith
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.system.CapturedOutput
import org.springframework.boot.test.system.OutputCaptureExtension
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.TestPropertySource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** A database that stops answering gets 503 database_unavailable, which the web retries, never a 500. */
@TestPropertySource(properties = ["archive.test.app=database-down"])
@ExtendWith(OutputCaptureExtension::class)
class DatabaseDownHttpTest : ApiHttpTest() {
    @Autowired
    lateinit var jdbc: JdbcClient

    private fun admin(vararg statements: String) = TestDatabase.connect(TestDatabase.adminUrl!!).use { connection ->
        statements.forEach { connection.createStatement().execute(it) }
    }

    @Test
    fun `while Postgres refuses connections, reads and writes answer 503 and log one WARN each naming only the class, health stays up, and the api recovers`(output: CapturedOutput) {
        val name = jdbc.sql("select current_database()").query(String::class.java).single()
        val start = output.all.length
        admin(
            "alter database $name allow_connections false",
            "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$name' and pid <> pg_backend_pid()",
        )
        val outage = try {
            // Dead connections fail at once; once the pool has none, no new one comes in time (5 s).
            repeat(2) {
                val read = http.get("/api/folders", TestAccounts.headers(TestAccounts.OWNER))
                assertEquals(503, read.status, read.toString())
                assertEquals("database_unavailable", read.errorCode())
            }
            assertEquals(200, http.get("/api/health").status)
            val write = http.post(
                "/api/folders",
                """{"parentId":"00000000-0000-4000-8000-000000000001","name":"Trips"}""",
                TestAccounts.headers(TestAccounts.OWNER, origin = true),
            )
            assertEquals(503, write.status, write.toString())
            assertEquals("database_unavailable", write.errorCode())
            output.all.substring(start)
        } finally {
            admin("alter database $name allow_connections true")
        }
        // The pool drops each dead connection as a request finds it (it holds at most 5); then the api answers again.
        val after = (1..6).map { http.get("/api/folders", TestAccounts.headers(TestAccounts.OWNER)).status }
        assertEquals(200, after.last(), after.toString())
        val lines = outage.lines().filter { ERRORS in it }
        assertEquals(3, lines.size, lines.joinToString("\n"))
        assertTrue(lines.all { LINE.containsMatchIn(it) }, lines.joinToString("\n"))
        val leaked = OddRequests.leaks(output.all.substring(start), listOf(name, "SQL [", "\tat ")).filter { ERRORS in it }
        assertEquals(emptyList(), leaked)
    }

    private companion object {
        const val ERRORS = "archive.api.http.ApiErrors"

        /** One line per request, naming only the class of what went wrong. */
        val LINE = Regex(""" WARN .* : The database didn't answer \([A-Za-z]+\)\.$""")
    }
}
