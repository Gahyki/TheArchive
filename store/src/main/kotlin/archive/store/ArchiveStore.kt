package archive.store

import org.springframework.boot.SpringApplication
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration
import kotlin.system.exitProcess

/** No built-in user: every route but /health checks a grant, and nothing else lets a caller in. */
@SpringBootApplication(exclude = [UserDetailsServiceAutoConfiguration::class])
class ArchiveStore

/**
 * The store as served: settings from env, JVM -D options and the jar's own
 * application.properties; never from program arguments, and from no other
 * file, the working dir's included, unless env or -D names one
 * (spring.config.*, logging.config).
 */
fun storeApplication(): SpringApplication = SpringApplication(ArchiveStore::class.java).apply {
    setAddCommandLineProperties(false)
    setDefaultProperties(mapOf("spring.config.location" to "classpath:/"))
}

/** serve (the default), init or info; settings come from env, never from arguments (see StoreConfig). */
fun main(args: Array<String>) {
    if (args.isEmpty() || args.contentEquals(arrayOf("serve"))) {
        storeApplication().run()
        return
    }
    exitProcess(StoreCli.run(args.toList(), System::getenv, System.out, System.err))
}
