package archive.api.auth

import archive.api.config.ApiConfig
import archive.api.config.EnvValues
import archive.api.config.Settings
import org.slf4j.LoggerFactory
import org.springframework.boot.cloud.CloudPlatform
import org.springframework.boot.context.properties.bind.Binder
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.env.Environment
import java.net.InetAddress

@Configuration(proxyBeanMethods = false)
class AuthConfig {
    @Bean
    fun accountResolver(environment: Environment, config: ApiConfig): AccountResolver =
        AccountResolvers.pick({ environment.getProperty(it) }, config.host, ForwardedHeaders.trusted(environment), config.webOrigins)
}

/**
 * Picks the AccountResolver. Fail-closed: nothing set up, or local sign-in
 * where it isn't safe, refuses every request. Bad OIDC settings, or OIDC
 * with local sign-in, stop the api. Profiles play no part.
 */
object AccountResolvers {
    private val logger = LoggerFactory.getLogger(AccountResolvers::class.java)

    fun pick(
        settings: Settings,
        bindHost: String,
        forwardedHeadersTrusted: Boolean,
        webOrigins: List<String>,
        log: (String) -> Unit = { logger.warn(it) },
    ): AccountResolver {
        val oidc = OidcSettings.read(settings, webOrigins)
        val dev = settings.get(DevAccounts.ENV)?.trim()
        if (oidc != null) {
            require(dev.isNullOrEmpty()) {
                "${DevAccounts.ENV} and ${OidcSettings.ISSUER_ENV} are both set: local sign-in and OIDC sign-in don't mix. Unset one."
            }
            return RefuseEveryone
        }
        if (dev.isNullOrEmpty()) {
            return RefuseEveryone
        }
        if (!isLoopbackBind(bindHost)) {
            log("${DevAccounts.ENV} is ignored because the api doesn't listen on loopback; every request is refused.")
            return RefuseEveryone
        }
        if (forwardedHeadersTrusted) {
            log("${DevAccounts.ENV} is ignored because the server takes callers' addresses from forwarded headers; every request is refused.")
            return RefuseEveryone
        }
        val account = DevAccounts.parse(dev)
        log("Local sign-in: every request from this machine is ${account.email} (${account.role.wire}).")
        return DevAccountResolver(account, log)
    }

    /** HOST names loopback, and every address it stands for is loopback. */
    fun isLoopbackBind(host: String, lookUp: (String) -> Array<InetAddress> = InetAddress::getAllByName): Boolean {
        if (!EnvValues.isLoopbackHost(host)) {
            return false
        }
        val addresses = runCatching { lookUp(host.trim().removeSurrounding("[", "]")) }.getOrDefault(emptyArray())
        return addresses.isNotEmpty() && addresses.all { it.isLoopbackAddress }
    }
}

/**
 * Whether Tomcat or Spring would take callers' addresses from Forwarded or
 * X-Forwarded-*: a forwarded-headers strategy (or a cloud platform's
 * default), or a Tomcat remote-IP header setting, which adds Tomcat's
 * RemoteIpValve whatever the strategy says. Local sign-in trusts the peer
 * address, so then it stays off.
 */
object ForwardedHeaders {
    private val STRATEGIES = listOf("server.request.header.forwarded.strategy", "server.forward-headers-strategy")
    private val REMOTE_IP_HEADERS = listOf("server.tomcat.remoteip.remote-ip-header", "server.tomcat.remoteip.protocol-header")

    fun trusted(environment: Environment): Boolean {
        val binder = Binder.get(environment)
        val bound = { name: String -> binder.bind(name, String::class.java).orElse(null)?.trim() }
        if (REMOTE_IP_HEADERS.any { !bound(it).isNullOrEmpty() }) {
            return true
        }
        val strategies = STRATEGIES.mapNotNull(bound)
        if (strategies.isEmpty()) {
            return CloudPlatform.getActive(environment)?.isUsingForwardHeaders == true
        }
        return strategies.any { !it.equals("none", ignoreCase = true) }
    }
}
