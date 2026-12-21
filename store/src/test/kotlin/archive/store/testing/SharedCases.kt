package archive.store.testing

import tools.jackson.databind.JsonNode
import kotlin.test.assertTrue

/**
 * The cases in one group of a shared cases file (openapi/cases): "sizes", or "displayNames.valid" for
 * one inside another. A missing or empty group fails, so a renamed one can't pass by running none.
 */
fun JsonNode.group(name: String): Collection<JsonNode> {
    val node = name.split('.').fold(this) { parent, key -> parent.path(key) }
    assertTrue(node.size() > 0, "no cases in $name")
    return node.values()
}
