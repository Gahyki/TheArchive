package archive.api.auth

import archive.api.contract.Account
import archive.api.contract.Role

/**
 * Sign-in from app.gahyki.com, an OpenID Connect provider, with the api as
 * its client (a confidential one: client_secret_basic, the code flow with
 * PKCE S256, RS256 ID tokens).
 *
 * - env: OidcSettings, read by AccountResolvers.pick, which gives the
 *   OidcResolver when ARCHIVE_OIDC_ISSUER is set.
 * - routes: SignInController (start, callback, sign-out), in
 *   SignInRoutes.PUBLIC_PATHS.
 * - scope: openid, email, and profile for the first and last name (TheWeb
 *   sends given_name and family_name only when the account has both).
 * - cookies (OidcClient): the sign-in state for 10 minutes, then the session
 *   (sub, email, role, the names when there are both, the refresh token, when
 *   it began and when the role was read), both sealed (SealedCookie).
 *   Sessions end after 24 hours.
 * - OidcResolver reads the role again once it is 5 minutes old, so an account
 *   that lapses, signs out at app.gahyki.com or is removed loses Archive
 *   within 5 minutes, and a name changed there is in its answers from then on
 *   (an open page shows it once it loads again). Members get a session, then
 *   403 from AccessPolicy.admits, until that read ends it.
 * - access uses only sub and role; email is shown (as the uploader), never
 *   checked, and only a verified one is taken; the names are shown, never
 *   checked, and never refuse anyone.
 * - CSRF: every POST, sign-out too, needs the Origin check; the only GETs
 *   that change anything are start and callback, and the callback signs in
 *   only with the state its state cookie holds.
 */
object Oidc {
    /** The ID token (or userinfo) claim that carries TheWeb's role: owner, premium or member. */
    const val ROLE_CLAIM = "role"

    /** The profile scope's claims: the first and last name. */
    const val GIVEN_NAME_CLAIM = "given_name"
    const val FAMILY_NAME_CLAIM = "family_name"

    /**
     * The account in verified claims; null when a claim is missing or doesn't fit, the email isn't verified, or the role
     * is unknown. The names are taken only when both fit (AccountRules); otherwise the account has none.
     */
    fun accountFrom(claims: Any?): Account? {
        if (claims !is Map<*, *>) {
            return null
        }
        val sub = claims["sub"] as? String
        val email = claims["email"] as? String
        val role = (claims[ROLE_CLAIM] as? String)?.let(Role::fromWire)
        if (sub == null || email == null || role == null || claims["email_verified"] != true) {
            return null
        }
        return AccountRules.account(sub, email, role, claims[GIVEN_NAME_CLAIM] as? String, claims[FAMILY_NAME_CLAIM] as? String)
    }
}
