package archive.api.auth

import archive.api.grants.GrantIssuer
import archive.api.grants.GrantsNotSetUp
import archive.api.testing.RequiresDatabase
import archive.api.testing.TestDatabase
import archive.grant.GrantKeys
import archive.grant.Grants
import org.junit.jupiter.api.extension.ExtendWith
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import kotlin.test.Test
import kotlin.test.assertSame

/**
 * The app passes HOST to the sign-in picker and the grant issuer: an api bound
 * off loopback signs nobody in, ARCHIVE_DEV_ACCOUNT or not, and signs no grant
 * while the store's URL is this machine's, though a grant key is set. MOCK
 * starts no server, so nothing listens on 0.0.0.0.
 */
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
    fun `an api bound off loopback with a grant key and no store URL keeps grants off`() {
        assertSame(GrantsNotSetUp, grants)
    }

    companion object {
        @JvmStatic
        @DynamicPropertySource
        fun settings(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_URL") { TestDatabase.fresh() }
            registry.add(Grants.PRIVATE_KEY_ENV) { GrantKeys.privateKeyPem(GrantKeys.generate().private) }
        }
    }
}
