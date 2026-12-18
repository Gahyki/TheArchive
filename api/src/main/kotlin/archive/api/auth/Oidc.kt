package archive.api.auth

import archive.api.contract.Account
import archive.api.contract.Role

/**
 * Where real sign-in plugs in (not built yet). app.gahyki.com becomes an
 * OpenID Connect provider, and the api a client of it:
 *
 * - env: ARCHIVE_OIDC_ISSUER (https://app.gahyki.com), plus a client id, a
 *   client secret, the redirect URL and a session secret (32 or more random
 *   bytes, for sealing the session cookie). AccountResolvers.pick returns
 *   the OIDC resolver when the issuer is set; today it stops the api instead.
 * - routes, listed in SignInRoutes.PUBLIC_PATHS: start (authorization code
 *   flow with PKCE; state, nonce and the verifier in an HttpOnly,
 *   SameSite=Lax cookie), callback (a GET redirect: check state, swap the
 *   code, verify the ID token against the issuer's JWKS: iss, aud = the
 *   client id, nonce, exp), then a session cookie (HttpOnly, Secure,
 *   SameSite=Lax) sealed with the session secret, holding the claims, the
 *   refresh token and when the role was last read. Sign-out is a POST from
 *   the app, so it passes the Origin check.
 * - the resolver reads that session and maps the claims with accountFrom.
 *   Members get as far as AccessPolicy.admits, which refuses them (403).
 * - a premium account that lapses loses Archive within 5 minutes: when the
 *   role is older than that, the resolver reads it again (refresh token and
 *   userinfo) before answering. A failed read, or a member role, ends the
 *   session. Sessions end after 24 hours regardless.
 * - access uses only sub and role; email is shown (as the uploader), never
 *   checked, and only a verified one is taken.
 * - with a session cookie, any cross-site GET that changes state would need
 *   CSRF protection beyond the Origin check (there are none).
 */
object Oidc {
    const val ISSUER_ENV = "ARCHIVE_OIDC_ISSUER"

    /** The ID token (or userinfo) claim that carries TheWeb's role: owner, premium or member. */
    const val ROLE_CLAIM = "role"

    /** The account in verified claims; null when a claim is missing or doesn't fit, the email isn't verified, or the role is unknown. */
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
        return AccountRules.account(sub, email, role)
    }
}
