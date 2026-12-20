package archive.api

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** What the image Vercel builds from api/Dockerfile relies on, which only that build would show. */
class NativeImageBuildTest {
    private val stages = File("Dockerfile").readText().split(Regex("(?m)^FROM ")).drop(1)
    private val help = Regex("^RUN \\./gradlew --no-daemon --console=plain -Pnative help(?: |$)")

    @Test
    fun `native-image fits Vercel's 8 GB build machine and makes a binary any x86-64 runs`() {
        assertTrue("""buildArgs.addAll("-J-Xmx5g", "-march=compatibility")""" in File("build.gradle.kts").readText())
    }

    @Test
    fun `the binary is built under a UTF-8 locale, and the image sets no HOST and the port Vercel's PORT names`() {
        val (build, image) = stages
        assertTrue(Regex("(?m)^ENV LANG=C\\.UTF-8 LC_ALL=C\\.UTF-8$").containsMatchIn(build))
        assertFalse(Regex("(?m)^ENV .*\\bHOST=").containsMatchIn(image))
        assertTrue(Regex("(?m)^ENV ARCHIVE_API_PORT=8080$").containsMatchIn(image))
    }

    @Test
    fun `Gradle runs on its own files before the sources come, so a source change keeps that layer`() {
        val build = stages[0].lines()
        val helpAt = build.indexOfFirst { help.containsMatchIn(it) }
        assertTrue(helpAt > 0 && build.indexOf("COPY api api") > helpAt, stages[0])
        // Any step that reads the checkout (ADD, a bind mount) before help would tie that layer to the sources.
        assertEquals(
            listOf(
                "COPY gradlew settings.gradle.kts build.gradle.kts gradle.properties ./",
                "COPY gradle gradle",
                "COPY grant/build.gradle.kts grant/build.gradle.kts",
                "COPY openapi/build.gradle.kts openapi/build.gradle.kts",
                "COPY api/build.gradle.kts api/build.gradle.kts",
                "COPY store/build.gradle.kts store/build.gradle.kts",
            ),
            build.take(helpAt).filter { Regex("^(ADD|COPY|RUN) ").containsMatchIn(it) },
        )
    }

    @Test
    fun `nativeCompile starts with no project cache, so it hashes and verifies every cached artifact again`() {
        // help's .gradle keeps the hashes it checked, reused for a file whose size and mtime stay.
        assertEquals(
            listOf("RUN ./gradlew --no-daemon --console=plain -Pnative help && rm -rf .gradle api/build"),
            stages[0].lines().filter { help.containsMatchIn(it) },
        )
        // And the sources' COPY can't bring the checkout's in.
        val ignored = File("../.dockerignore").readLines()
        assertTrue("**/.gradle/" in ignored && "**/build/" in ignored, ignored.joinToString("\n"))
    }
}
