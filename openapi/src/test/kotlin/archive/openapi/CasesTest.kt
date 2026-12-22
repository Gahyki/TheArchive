package archive.openapi

import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The shared cases (openapi/cases) the api, the store and the web read by file and group name:
 * a renamed file or group would run no cases there and still pass, so the names are held here.
 */
class CasesTest {
    private val json = JsonMapper.builder().build()

    private fun file(name: String): JsonNode = json.readTree(javaClass.getResource("/openapi/cases/$name")!!.readText())

    @Test
    fun `the case files and their groups are the ones the tests read, and none is empty`() {
        val groups = mapOf(
            "access.json" to setOf("about", "accounts", "folders", "assets", "admits", "cases"),
            "bytes.json" to setOf("about", "sizes", "counts"),
            "env.json" to setOf("about", "bindHost", "port", "long", "origins"),
            "formats.json" to setOf("about", "sniffedFitsDeclared"),
            "names.json" to setOf("about", "displayNames", "personNames"),
            "partial-dates.json" to setOf("about", "valid", "invalid", "newestFirst", "future"),
            "sort.json" to setOf("about", "cases"),
            "store-url.json" to setOf("about", "publicHttps"),
        )
        val dir = Path.of(javaClass.getResource("/openapi/cases")!!.toURI())
        assertEquals(groups.keys.sorted(), Files.list(dir).use { files -> files.map { it.fileName.toString() }.sorted().toList() })
        for ((name, expected) in groups) {
            val node = file(name)
            assertEquals(expected, node.propertyNames().toSet(), name)
            for ((group, value) in node.properties()) {
                assertTrue(if (value.isString) value.asString().isNotBlank() else value.size() > 0, "$name: $group is empty")
                for ((inner, list) in value.properties()) {
                    assertTrue(!list.isArray || list.size() > 0, "$name: $group.$inner is empty")
                }
            }
        }
        assertEquals(setOf("valid", "invalid"), file("names.json").path("displayNames").propertyNames().toSet())
        assertEquals(setOf("normalize", "sameKey", "differentKey", "valid", "invalid"), file("names.json").path("personNames").propertyNames().toSet())
        assertEquals(setOf("input", "expected"), file("partial-dates.json").path("newestFirst").propertyNames().toSet())
        assertEquals(setOf("about", "now", "cases"), file("partial-dates.json").path("future").propertyNames().toSet())
    }

    @Test
    fun `every env case has a value and either the value it reads as or a refusal`() {
        val inputs = mapOf(
            "bindHost" to setOf("value"),
            "port" to setOf("value", "fallback"),
            "long" to setOf("value", "fallback", "minimum"),
            "origins" to setOf("value", "fallback"),
        )
        val env = file("env.json")
        for ((group, needed) in inputs) {
            for (case in env.path(group).values()) {
                val outcomes = case.propertyNames().filter { it == "expected" || it == "refused" }
                assertEquals(1, outcomes.size, "$group: $case")
                assertEquals(needed + outcomes, case.propertyNames().toSet(), "$group: $case")
                assertTrue(case.path("value").isNull || case.path("value").isString, "$group: $case")
                assertTrue(!case.has("refused") || case.path("refused").asBoolean(false), "$group: $case")
            }
        }
    }

    @Test
    fun `every store URL case has a value and either the origin it names or a refusal`() {
        for (case in file("store-url.json").path("publicHttps").values()) {
            assertTrue(case.path("value").isString, case.toString())
            assertTrue(
                case.propertyNames().toSet() == setOf("value", "origin") && case.path("origin").isString ||
                    case.propertyNames().toSet() == setOf("value", "refused") && case.path("refused").asBoolean(false),
                case.toString(),
            )
        }
    }
}
