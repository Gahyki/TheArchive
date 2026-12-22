package archive.api.auth

import archive.api.contract.Account
import archive.api.contract.Role
import archive.grant.GrantValues

/**
 * The one shape check for an account, whichever sign-in made it, as the
 * contract's Account: a sub a grant can carry (1 to 255 characters, no
 * control characters), an email the web's z.email() takes, and a first and
 * last name only as a pair, each not blank, at most NAME_MAX_LENGTH
 * characters and without control characters. Names never refuse an account:
 * any that don't fit are dropped, both of them.
 */
object AccountRules {
    /** TheWeb's own limit; it also keeps the session cookie within its size. */
    const val NAME_MAX_LENGTH = 100

    /** zod's email pattern, which web/src/contract/accounts.ts checks /api/me with. */
    private val EMAIL = Regex("""^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$""")

    /** The account, or null when the sub or the email doesn't fit. */
    fun account(sub: String, email: String, role: Role, firstName: String? = null, lastName: String? = null): Account? {
        if (!GrantValues.isText(sub) || !EMAIL.matches(email)) {
            return null
        }
        val first = firstName?.takeIf(::isName)
        val last = lastName?.takeIf(::isName)
        return if (first != null && last != null) Account(sub, email, role, first, last) else Account(sub, email, role)
    }

    private fun isName(value: String): Boolean = value.length <= NAME_MAX_LENGTH && value.isNotBlank() && GrantValues.isText(value)
}
