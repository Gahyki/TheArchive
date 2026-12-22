package archive.api.contract

import com.fasterxml.jackson.annotation.JsonValue

/** TheWeb's roles, highest first. Archive admits owner and premium; members are refused. */
enum class Role(@get:JsonValue val wire: String) {
    OWNER("owner"),
    PREMIUM("premium"),
    MEMBER("member"),
    ;

    companion object {
        fun fromWire(value: String): Role? = entries.firstOrNull { it.wire == value }
    }
}

/**
 * sub: the stable account id from sign-in. email: shown as the uploader, never checked. firstName and lastName: the
 * provider's given_name and family_name, shown in the account panel, never checked; both or neither (AccountRules).
 * toString shows no email or name, so neither does Resolution.SignedIn's or Spring's token's, whose principal it is.
 */
data class Account(val sub: String, val email: String, val role: Role, val firstName: String? = null, val lastName: String? = null) {
    override fun toString() = "Account(sub=$sub, role=${role.wire})"
}

data class MeResponse(val account: Account)
