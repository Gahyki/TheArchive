package archive.api

import java.io.File
import java.util.Properties
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** What the image Vercel builds from api/Dockerfile relies on, which only that build would show. */
class NativeImageBuildTest {
    private val stages = File("Dockerfile").readText().split(Regex("(?im)^\\s*FROM\\s")).drop(1)

    // A stage's lines but the FROM and comments, as written.
    private fun code(stage: String) = stage.lines().drop(1).filter { it.isNotBlank() && !it.trimStart().startsWith("#") }

    @Test
    fun `native-image fits Vercel's 8 GB build machine and makes a binary any x86-64 runs`() {
        assertTrue("""buildArgs.addAll("-J-Xmx5g", "-march=compatibility")""" in File("build.gradle.kts").readText())
    }

    @Test
    fun `the image runs as a non-root user, sets no HOST and sets the port Vercel's PORT names, line by line`() {
        assertEquals(2, stages.size)
        assertEquals(
            listOf(
                "COPY --from=build /src/api/build/native/nativeCompile/ /app/",
                "USER 65532:65532",
                "ENV ARCHIVE_API_PORT=8080",
                "EXPOSE 8080",
                "ENTRYPOINT [\"/app/archive-api\"]",
            ),
            code(stages[1]),
        )
    }

    @Test
    fun `both stages come from images pinned by digest`() {
        assertEquals(2, stages.size)
        for (stage in stages) {
            val from = stage.lines().first()
            assertTrue(Regex("^[^\\s@]+@sha256:[0-9a-f]{64}(?: AS \\w+)?$").matches(from), from)
        }
    }


    @Test
    fun `the build context is only what the Dockerfile copies, never an env file, a key or build output`() {
        val rules = File("../.dockerignore").readLines().filter { it.isNotBlank() && !it.startsWith("#") }
        assertEquals("*", rules.first())
        val allowed = rules.filter { it.startsWith("!") }.map { it.removePrefix("!").removeSuffix("/") }
        val copied = stages[0].lines()
            .filter { it.startsWith("COPY ") && !it.startsWith("COPY --") }
            .flatMap { it.removePrefix("COPY ").split(" ").dropLast(1) }
        assertEquals(allowed.toSet(), copied.filter { source -> allowed.none { source.startsWith("$it/") } }.toSet())
        // A later rule wins, so each of these comes after the last one that lets a folder back in.
        val lastAllowed = rules.indexOfLast { it.startsWith("!") }
        for (rule in listOf("**/.env", "**/.env.*", "**/*.pem", "**/build/", "**/.kotlin/")) {
            assertTrue(rules.indexOf(rule) > lastAllowed, rule)
        }
    }


    @Test
    fun `the key script never ships in the api`() {
        // grant's main classes do; its keys source set, which scripts/grant-keys.sh runs, doesn't.
        Class.forName("archive.grant.GrantKeys")
        assertFailsWith<ClassNotFoundException> { Class.forName("archive.grant.GrantKeyFileKt") }
        assertFailsWith<ClassNotFoundException> { Class.forName("archive.grant.GrantKeyFile") }
    }


    @Test
    fun `the build stage runs under a UTF-8 locale and downloads from Gradle's own files and every project's build file, before the sources come, so a source change keeps that layer`() {
        val settings = File("../settings.gradle.kts").readText()
        val projects = Regex("\\binclude\\(([^)]*)\\)").findAll(settings)
            .flatMap { it.groupValues[1].split(",") }
            .map { it.trim().removeSurrounding("\"") }
            .filter { it.isNotEmpty() }
            .toList()
        assertTrue(projects.isNotEmpty() && projects.all { Regex("[A-Za-z0-9_-]+").matches(it) }, "no project names in:\n$settings")
        // A step that reads the checkout before the download ties that layer to the sources; api/build goes so the
        // project holds only the files the step copied in.
        assertEquals(
            listOf(
                "ENV LANG=C.UTF-8 LC_ALL=C.UTF-8",
                "WORKDIR /src",
                "COPY gradlew settings.gradle.kts build.gradle.kts gradle.properties ./",
                "COPY gradle gradle",
            ) +
                projects.map { "COPY $it/build.gradle.kts $it/build.gradle.kts" } +
                listOf(
                    "RUN ./gradlew --no-daemon --console=plain -Pnative :api:downloadNativeDependencies && rm -rf .gradle api/build",
                    "COPY grant grant",
                    "COPY openapi openapi",
                    "COPY api api",
                    "RUN ./gradlew --no-daemon -q --offline -Pnative :api:nativeCompile",
                ),
            code(stages[0]),
        )
    }

    @Test
    fun `nativeCompile starts with no project cache or build output from the checkout, and the project's Gradle properties set no project cache dir or verification mode, as system properties either`() {
        // .gradle keeps the hashes Gradle checked, reused for a file whose size and mtime stay. The last matching line wins.
        val ignored = File("../.dockerignore").readLines().map { it.trim() }
        val lastKept = ignored.indexOfLast { it.startsWith("!") }
        assertTrue(ignored.indexOf("**/.gradle/") > lastKept && ignored.indexOf("**/build/") > lastKept, ignored.joinToString("\n"))
        val properties = Properties().apply { File("../gradle.properties").reader().use { load(it) } }
        assertEquals(
            emptySet(),
            properties.stringPropertyNames().map { it.removePrefix("systemProp.") }.toSet() intersect
                setOf("org.gradle.projectcachedir", "org.gradle.dependency.verification"),
        )
    }

    @Test
    fun `the download caches the reachability metadata at the coordinates the GraalVM plugin looks up, and nativeCompile takes it as an input, so it never fetches it from GitHub`() {
        // The plugin builds them from its own version; when they aren't cached it downloads a zip that nothing verifies.
        val code = File("build.gradle.kts").readText()
            .replace(Regex("(?s)/\\*.*?\\*/"), "")
            .replace(Regex("(?m)//.*$"), "")
            .replace(Regex("\\s"), "")
        listOf(
            "valmetadataRepository=configurations.create(\"nativeMetadataRepository\")",
            "dependencies.add(metadataRepository.name,\"org.graalvm.buildtools:graalvm-reachability-metadata:" +
                "\${org.graalvm.buildtools.VersionInfo.NBT_VERSION}:repository@zip\"",
            "tasks.named(\"nativeCompile\"){inputs.files(metadataRepository)",
            "metadataRepository.name,).forEach{configurations.getByName(it).files}",
        ).forEach { assertTrue(it in code, it) }
    }
}
