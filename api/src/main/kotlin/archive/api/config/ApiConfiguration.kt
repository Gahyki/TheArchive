package archive.api.config

import archive.api.http.JsonErrorPages
import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory
import org.springframework.boot.web.server.WebServerFactoryCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.Ordered
import org.springframework.core.env.Environment
import java.net.InetAddress
import java.time.Clock
import javax.sql.DataSource

@Configuration(proxyBeanMethods = false)
class ApiConfiguration {
    @Bean
    fun apiConfig(environment: Environment): ApiConfig = ApiConfig.from { name -> environment.getProperty(name) }

    @Bean
    fun clock(): Clock = Clock.systemUTC()

    /** A small pool: on Vercel each instance holds its own (use Neon's pooled URL there). */
    @Bean
    fun dataSource(config: ApiConfig): DataSource {
        val url = DatabaseUrl.parse(config.databaseUrl ?: error("DATABASE_URL is not set; the api needs Postgres."))
        val hikari = HikariConfig().apply {
            jdbcUrl = url.jdbcUrl
            username = url.user
            password = url.password
            maximumPoolSize = 5
            connectionTimeout = 5_000
            poolName = "archive"
            // Postgres errors then carry no row values (Detail, Where), so a logged one can't hold what was sent.
            addDataSourceProperty("logServerErrorDetail", "false")
        }
        return HikariDataSource(hikari)
    }

    @Bean
    fun jsonErrorPages() = JsonErrorPages()

    @Bean
    fun bindAddress(config: ApiConfig, environment: Environment) = BindAddress(config, environment)
}

/**
 * The listener binds HOST (127.0.0.1 when unset or blank), whatever
 * server.address says. The port is ARCHIVE_API_PORT unless server.port is set
 * (tests use 0).
 */
class BindAddress(private val config: ApiConfig, private val environment: Environment) :
    WebServerFactoryCustomizer<TomcatServletWebServerFactory>, Ordered {
    override fun customize(factory: TomcatServletWebServerFactory) {
        factory.address = InetAddress.getByName(config.host)
        if (environment.getProperty("server.port") == null) {
            factory.port = config.port
        }
    }

    override fun getOrder() = Ordered.LOWEST_PRECEDENCE
}
