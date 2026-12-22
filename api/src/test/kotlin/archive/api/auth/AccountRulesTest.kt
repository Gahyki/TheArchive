package archive.api.auth

import archive.api.contract.Role
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/** Both sign-ins take the same accounts: the contract's Account, whose email the web checks with zod's z.email(). */
class AccountRulesTest {
    private fun oidc(email: String) =
        Oidc.accountFrom(mapOf("sub" to "user_1", "email" to email, "email_verified" to true, Oidc.ROLE_CLAIM to "owner"))

    @Test
    fun `local sign-in and OIDC agree on every email`() {
        for (email in listOf("owner@example.com", "first.last+tag@mail.example.com", "o'neil@example.com", "a_b-c@sub-domain.example.org")) {
            assertEquals(email, DevAccounts.parse("$email:owner").email, email)
            assertEquals(email, oidc(email)?.email, email)
        }
        for (email in listOf(
            "a%b@example.com",
            "a@b",
            "a@example.c",
            "a@example.123",
            "a..b@example.com",
            ".a@example.com",
            "a.@example.com",
            "a@-example.com",
            "a b@example.com",
            "a@@example.com",
        )) {
            assertFailsWith<IllegalArgumentException>(email) { DevAccounts.parse("$email:owner") }
            assertNull(oidc(email), email)
        }
    }

    @Test
    fun `names are kept only as a pair, each 1 to 100 characters, not blank and without control characters, and never refuse the account`() {
        fun names(first: String?, last: String?) =
            AccountRules.account("user_1", "owner@example.com", Role.OWNER, first, last)?.let { it.firstName to it.lastName }
        assertEquals("Robin" to "Example", names("Robin", "Example"))
        assertEquals("W".repeat(100) to "Zo\u00eb O'Brien-Smith", names("W".repeat(100), "Zo\u00eb O'Brien-Smith"))
        for ((first, last) in listOf(
            "Robin" to null,
            null to "Example",
            null to null,
            "W".repeat(101) to "Example",
            "Robin" to "M".repeat(101),
            "" to "Example",
            " " to "Example",
            "Robin" to "\u00a0",
            "Ro\u0000bin" to "Example",
            "Robin" to "Ex\u0085ample",
            "Robin" to "Ex\tample",
        )) {
            assertEquals(null to null, names(first, last), "$first $last")
        }
        assertEquals(null to null, DevAccounts.parse("owner@example.com:owner").let { it.firstName to it.lastName })
    }

    @Test
    fun `a sub is 1 to 255 characters without control characters, as grants need`() {
        assertEquals("x".repeat(255), AccountRules.account("x".repeat(255), "owner@example.com", Role.OWNER)?.sub)
        for (sub in listOf("", "x".repeat(256), "a\u0000b", "a\u007fb", "a\u0085b")) {
            assertNull(AccountRules.account(sub, "owner@example.com", Role.OWNER), sub)
        }
    }
}
