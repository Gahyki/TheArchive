package archive.api.auth

import archive.api.contract.Account
import jakarta.servlet.http.HttpServletRequest

/**
 * Who is calling. Whether Archive admits that account is AccessPolicy.admits, not this.
 * cookies: Set-Cookie values the answer carries, whatever it is (a session read again, a cleared one).
 */
sealed interface Resolution {
    val cookies: List<String>

    data class SignedIn(val account: Account, override val cookies: List<String> = emptyList()) : Resolution {
        override fun toString() = "SignedIn(account=$account, cookies=${cookies.size})"
    }

    data class Refused(val reason: Refusal, override val cookies: List<String> = emptyList()) : Resolution {
        override fun toString() = "Refused(reason=$reason, cookies=${cookies.size})"
    }
}

/**
 * NOT_LOOPBACK: local sign-in is on, but the request didn't come straight from this machine.
 * SESSION_ENDED: the session cookie is bad or past its 24 hours, or reading the role again said no.
 */
enum class Refusal { NOT_CONFIGURED, NO_CREDENTIALS, NOT_LOOPBACK, SESSION_ENDED }

/**
 * The one sign-in seam, picked in AuthConfig. Today: refuse everyone
 * (RefuseEveryone), or the fail-closed local sign-in (DevAccountResolver,
 * ARCHIVE_DEV_ACCOUNT on a loopback listener only). Later: an OpenID Connect
 * client of app.gahyki.com (Oidc.kt says where it plugs in).
 */
fun interface AccountResolver {
    fun resolve(request: HttpServletRequest): Resolution
}

object RefuseEveryone : AccountResolver {
    override fun resolve(request: HttpServletRequest) = Resolution.Refused(Refusal.NOT_CONFIGURED)
}

/** Routes that must work before anyone is signed in (OIDC later: start, callback, sign-out). Empty until then. */
object SignInRoutes {
    /** Where the provider sends the browser back; ARCHIVE_OIDC_REDIRECT_URL's path. */
    const val CALLBACK = "/api/auth/callback"

    val PUBLIC_PATHS: List<String> = emptyList()
}
