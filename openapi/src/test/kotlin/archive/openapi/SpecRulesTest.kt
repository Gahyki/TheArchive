package archive.openapi

import tools.jackson.databind.JsonNode
import tools.jackson.dataformat.yaml.YAMLMapper
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Rules both specs keep, so both apps and the web can rely on them. */
class SpecRulesTest {
    @Test
    fun `operation ids are unique`() {
        for (spec in listOf(OpenApiSpec.api, OpenApiSpec.store)) {
            val ids = spec.operations.map { it.id }
            assertEquals(ids.size, ids.toSet().size, "${spec.name} has duplicate operation ids")
        }
    }

    @Test
    fun `api paths are all under api and state-changing ones need an account, but sign-out`() {
        for (operation in OpenApiSpec.api.operations) {
            assertTrue(operation.pathTemplate.startsWith("/api/"), operation.toString())
            val auth = operation.node.path("x-auth").asString()
            assertTrue(auth in setOf("none", "account", "sign-in"), "$operation has x-auth $auth")
            if (operation.method != "GET" && operation.id != "signOut") {
                assertEquals("account", auth, operation.toString())
            }
        }
        val byAuth = OpenApiSpec.api.operations.groupBy({ it.node.path("x-auth").asString() }, { it.id })
        assertEquals(listOf("health"), byAuth["none"])
        assertEquals(listOf("signIn", "signInCallback", "signOut"), byAuth["sign-in"])
    }

    @Test
    fun `every store route but health needs a grant`() {
        for (operation in OpenApiSpec.store.operations) {
            val grant = operation.node.path("x-grant").asString()
            if (operation.id == "health") {
                assertEquals("none", grant)
            } else {
                assertTrue(grant in setOf("upload", "complete", "view", "delete"), "$operation has x-grant $grant")
                assertTrue(operation.node.path("security").size() > 0, "$operation declares no security")
            }
        }
    }

    @Test
    fun `every operation documents a 500, and every JSON error is an ApiError`() {
        for (spec in listOf(OpenApiSpec.api, OpenApiSpec.store)) {
            for (operation in spec.operations) {
                val responses = operation.node.path("responses")
                assertTrue(responses.has("500"), "$operation has no 500")
                for ((status, raw) in responses.properties()) {
                    if (status.toInt() < 400) {
                        continue
                    }
                    val content = spec.resolveNode(raw).path("content")
                    if (operation.method == "HEAD") {
                        assertTrue(content.isMissingNode, "$operation $status: HEAD answers have no body")
                        continue
                    }
                    val schema = content.path("application/json").path("schema").path("\$ref").asString("")
                    assertEquals("#/components/schemas/ApiError", schema, "$operation $status")
                }
            }
        }
    }

    private val specs = listOf(OpenApiSpec.api, OpenApiSpec.store)

    private fun document(spec: OpenApiSpec): JsonNode = YAMLMapper.builder().build().readTree(javaClass.getResource("/openapi/${spec.name}")!!.readText())

    /** Every object schema under node, by JSON pointer, with whether it allows no extra fields. */
    private fun objectSchemas(node: JsonNode, pointer: String, found: MutableMap<String, Boolean>) {
        if (node.has("\$ref")) {
            return
        }
        if (node.path("type").asString("") == "object" || node.has("properties")) {
            found[pointer] = node.path("additionalProperties").let { it.isBoolean && !it.asBoolean() }
        }
        for ((name, child) in node.path("properties").properties()) {
            objectSchemas(child, "$pointer/properties/${OpenApiSpec.escape(name)}", found)
        }
        node.get("items")?.let { objectSchemas(it, "$pointer/items", found) }
        for (key in listOf("allOf", "oneOf", "anyOf")) {
            node.path(key).values().forEachIndexed { index, child -> objectSchemas(child, "$pointer/$key/$index", found) }
        }
    }

    private fun contentSchemas(content: JsonNode, pointer: String, found: MutableMap<String, Boolean>) {
        for ((type, media) in content.properties()) {
            objectSchemas(media.path("schema"), "$pointer/content/${OpenApiSpec.escape(type)}/schema", found)
        }
    }

    @Test
    fun `every object schema allows no extra fields`() {
        for (spec in specs) {
            val document = document(spec)
            val found = linkedMapOf<String, Boolean>()
            for ((name, schema) in document.path("components").path("schemas").properties()) {
                objectSchemas(schema, "/components/schemas/$name", found)
            }
            for ((name, response) in document.path("components").path("responses").properties()) {
                contentSchemas(response.path("content"), "/components/responses/$name", found)
            }
            for (operation in spec.operations) {
                contentSchemas(operation.node.path("requestBody").path("content"), "${operation.pointer}/requestBody", found)
                for ((status, response) in operation.node.path("responses").properties()) {
                    contentSchemas(response.path("content"), "${operation.pointer}/responses/$status", found)
                }
            }
            assertTrue("/components/schemas/ApiError/properties/error" in found, "${spec.name}: the walk reached nested objects")
            assertEquals(emptyList(), found.filterValues { !it }.keys.map { "${spec.name}#$it" }, "object schemas without additionalProperties: false")
        }
    }

    @Test
    fun `every success answer refuses a field its schema doesn't have`() {
        val root = "00000000-0000-4000-8000-000000000001"
        val blobId = "0123456789abcdef0123456789abcdef"
        val time = "2026-01-01T00:00:00.000Z"
        val folder = """{"id":"$root","parentId":null,"name":"Archive","visibility":"public","ownerSub":"s","createdAt":"$time"}"""
        val asset = """{"id":"$root","folderId":"$root","name":"a.jpg","kind":"image","mime":"image/jpeg","size":1,"uploadedAt":"$time",""" +
            """"uploaderSub":"s","uploaderEmail":"a@example.com","capturedOn":{"year":2010},"capturedOnSource":"file",""" +
            """"people":[{"id":"$root","name":"Ana"}],"derivative":"not-needed"}"""
        val upload = """{"id":"$root","folderId":"$root","name":"a.jpg","size":1,"mime":"image/jpeg","status":"pending",""" +
            """"createdAt":"$time","expiresAt":"$time","assetId":null}"""
        val examples = mapOf(
            OpenApiSpec.api to mapOf(
                "HealthResponse" to """{"status":"ok"}""",
                "StatusResponse" to """{"state":"on","checkedAt":"$time","maxAgeSeconds":60}""",
                "MeResponse" to """{"account":{"sub":"s","email":"a@example.com","role":"owner","firstName":"Sam","lastName":"Example"}}""",
                "FolderListResponse" to """{"folders":[$folder]}""",
                "Folder" to folder,
                "AssetListResponse" to """{"folder":$folder,"assets":[$asset],"nextCursor":null}""",
                "Asset" to asset,
                "ViewGrantResponse" to """{"assetId":"$root","blobId":"$blobId","storeUrl":"https://store.example","grant":"g","expiresAt":"$time"}""",
                "PeopleListResponse" to """{"people":[{"id":"$root","name":"Ana"}]}""",
                "UploadGrantResponse" to """{"upload":$upload,"storeUrl":"https://store.example","grant":"g","grantExpiresAt":"$time","chunkBytes":8388608}""",
            ),
            OpenApiSpec.store to mapOf(
                "HealthResponse" to """{"status":"ok"}""",
                "BlobInfo" to """{"blobId":"$blobId","kind":"image","mime":"image/jpeg","size":1,"capturedOn":null,"derivative":"not-needed",""" +
                    """"renditions":{"original":{"mime":"image/jpeg","size":1}}}""",
            ),
        )
        for ((spec, byName) in examples) {
            val named = spec.operations.flatMap { operation ->
                operation.node.path("responses").properties().filter { it.key.startsWith("2") }.mapNotNull { (_, response) ->
                    spec.resolveNode(response).path("content").path("application/json").path("schema").path("\$ref").stringValue(null)
                }
            }.map { it.removePrefix("#/components/schemas/") }.toSet()
            assertEquals(named, byName.keys, "${spec.name}: an example for each success schema")
            for ((name, example) in byName) {
                assertEquals(emptyList(), spec.checkSchema(name, example), "${spec.name} $name")
                assertTrue(spec.checkSchema(name, example.replaceFirst("{", "{\"zzExtra\":1,")).isNotEmpty(), "${spec.name} $name took an extra field")
            }
        }
    }

    @Test
    fun `the shapes both specs share are the same in each`() {
        for (name in listOf("AcceptedMime", "AssetKind", "DerivativeState", "PartialDate", "HealthResponse", "ErrorCode", "ApiError", "BlobId")) {
            assertEquals(OpenApiSpec.api.schemaNode(name), OpenApiSpec.store.schemaNode(name), name)
        }
    }
}
