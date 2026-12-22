package archive.api.auth

import archive.api.config.ApiConfig
import archive.api.config.Settings
import archive.api.grants.GrantIssuer
import archive.api.grants.GrantIssuers
import archive.api.grants.GrantsNotSetUp
import archive.api.testing.RequiresDatabase
import archive.api.testing.TestDatabase
import archive.grant.GrantKeys
import archive.grant.Grants
import org.junit.jupiter.api.extension.ExtendWith
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.system.CapturedOutput
import org.springframework.boot.test.system.OutputCaptureExtension
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import java.time.Clock
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue

/**
 * The app passes HOST to the sign-in picker and the grant issuer: an api bound
 * off loopback signs nobody in, ARCHIVE_DEV_ACCOUNT or not, and signs no grant
 * while the store's URL is this machine's, though a grant key is set, which the
 * app's own logger writes at ERROR. With the app's log levels loaded, the same
 * logger writes "Grants are on." at INFO. MOCK starts no server, so nothing
 * listens on 0.0.0.0.
 */
@ExtendWith(OutputCaptureExtension::class)
@SpringBootTest(
    webEnvironment = SpringBootTest.WebEnvironment.MOCK,
    properties = [
        "HOST=0.0.0.0",
        "ARCHIVE_DEV_ACCOUNT=owner@example.com:owner",
        "ARCHIVE_OIDC_ISSUER=",
        "ARCHIVE_OIDC_CLIENT_ID=",
        "ARCHIVE_OIDC_CLIENT_SECRET=",
        "ARCHIVE_OIDC_REDIRECT_URL=",
        "ARCHIVE_SESSION_SECRET=",
        "ARCHIVE_STORE_URL=",
        "ARCHIVE_STORE_INTERNAL_URL=",
    ],
)
@ExtendWith(RequiresDatabase::class)
class OffLoopbackWiringTest(@Autowired private val resolver: AccountResolver, @Autowired private val grants: GrantIssuer) {
    @Test
    fun `an api bound off loopback signs nobody in`() {
        assertSame(RefuseEveryone, resolver)
    }

    @Test
    fun `an api bound off loopback with a grant key and no store URL keeps grants off, and its log says so once, at ERROR, as it says grants on at INFO`(output: CapturedOutput) {
        assertSame(GrantsNotSetUp, grants)
        val atStart = grantLines(output)
        assertEquals(1, atStart.size, atStart.joinToString("\n"))
        assertTrue(GRANTS_OFF.containsMatchIn(atStart.single()), atStart.single())

        val key = Settings(mapOf(Grants.PRIVATE_KEY_ENV to GrantKeys.privateKeyPem(GrantKeys.generate().private))::get)
        val config = ApiConfig.from(mapOf("HOST" to "0.0.0.0", "ARCHIVE_STORE_URL" to "https://store.example.com")::get)
        GrantIssuers.fromEnv(key, Clock.systemUTC(), config)
        val after = grantLines(output).drop(1)
        assertEquals(1, after.size, after.joinToString("\n"))
        assertTrue(GRANTS_ON.containsMatchIn(after.single()), after.single())
    }

    private fun grantLines(output: CapturedOutput) = output.all.lines().filter { "Grants are" in it }

    companion object {
        private val GRANTS_OFF =
            Regex(""" ERROR .* : Grants are off: ARCHIVE_GRANT_PRIVATE_KEY is set and HOST isn't loopback, but ARCHIVE_STORE_URL isn't """)
        private val GRANTS_ON = Regex(""" INFO .* : Grants are on\.$""")

        @JvmStatic
        @DynamicPropertySource
        fun settings(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_URL") { TestDatabase.fresh() }
            registry.add(Grants.PRIVATE_KEY_ENV) { GrantKeys.privateKeyPem(GrantKeys.generate().private) }
        }
    }
}
