import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe, it } from "vitest"
import { draftContentSecurityPolicy } from "../src/http/serve.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { get, memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const storage = memoryStorage()
const { bootstrapKey, layer: TestServer } = testServer(storage.layer)
const upload = (body: unknown) => postUpload(body, bootstrapKey)

const scriptFree = [
  "default-src 'none'",
  "script-src 'none'",
  "script-src-attr 'none'",
  "style-src 'unsafe-inline' https:",
  "img-src https: data:",
  "media-src https: data:",
  "font-src https: data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri https:",
  "form-action 'none'"
].join("; ")

const scripted = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "script-src-attr 'unsafe-inline'",
  "style-src 'unsafe-inline' https:",
  "img-src https: data:",
  "media-src https: data:",
  "font-src https: data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri https:",
  "form-action 'none'",
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox"
].join("; ")

describe("draftContentSecurityPolicy", () => {
  it("is the exact policy upstream 0.0.6 sends for each kind of page", () => {
    assert.strictEqual(draftContentSecurityPolicy(false), scriptFree)
    assert.strictEqual(draftContentSecurityPolicy(true), scripted)
  })
})

describe.skipIf(!hasTestDatabase)("GET /d/<ref>", () => {
  layer(TestServer)((it) => {
    it.effect("the Draft URL, /raw and /v/1/raw serve the uploaded bytes exactly", () =>
      Effect.gen(function*() {
        // Bytes a re-encoding would change: non-ASCII text and CRLF line ends.
        const html = page("Bytes", "<p>naïve café, 日本語</p>\r\n<p>two</p>")
        const { body } = yield* upload({ html })
        const root = `/d/${body.draftId}`
        for (const path of [root, `${root}/`, `${root}/raw`, `${root}/raw/`, `${root}/v/1`, `${root}/v/1/raw`]) {
          const response = yield* get(path)
          assert.strictEqual(response.status, 200, path)
          assert.strictEqual(response.text, html, path)
          assert.strictEqual(response.headers["content-type"], "text/html; charset=utf-8", path)
        }
      }))

    it.effect("a single-page Draft is served at its root without a redirect, as upstream serves it", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Root") })
        const response = yield* get(`/d/${body.draftId}`)
        assert.strictEqual(response.status, 200)
        assert.isUndefined(response.headers.location)
      }))

    it.effect("a script-free page carries the Draft headers and script-src 'none'", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Plain") })
        const { headers } = yield* get(`/d/${body.draftId}`)
        assert.strictEqual(headers["x-postplan-draft-id"], body.draftId)
        assert.strictEqual(headers["x-postplan-draft-version"], "1")
        assert.strictEqual(headers["cache-control"], "no-store")
        assert.strictEqual(headers["x-content-type-options"], "nosniff")
        assert.strictEqual(headers["content-security-policy"], scriptFree)
      }))

    it.effect("a page with inline script gets the sandbox policy", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Scripted", "<p id=x></p><script>x.textContent = 'hi'</script>") })
        const { headers } = yield* get(`/d/${body.draftId}/raw`)
        assert.strictEqual(headers["content-security-policy"], scripted)
        assert.strictEqual(headers["cache-control"], "no-store")
      }))

    it.effect("Version 1 stays addressable after Version 2, and the root serves Version 2", () =>
      Effect.gen(function*() {
        const one = page("One")
        const two = page("Two")
        const { body } = yield* upload({ html: one })
        yield* upload({ html: two, draftId: body.draftId })
        const root = `/d/${body.draftId}`

        const v1 = yield* get(`${root}/v/1/raw`)
        assert.strictEqual(v1.text, one)
        assert.strictEqual(v1.headers["x-postplan-draft-version"], "1")
        const v2 = yield* get(`${root}/v/2/raw`)
        assert.strictEqual(v2.text, two)
        const current = yield* get(root)
        assert.strictEqual(current.text, two)
        assert.strictEqual(current.headers["x-postplan-draft-version"], "2")
      }))

    it.effect("an unknown Draft, Version or Page answers upstream's 404 page", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Known") })
        const root = `/d/${body.draftId}`
        for (
          const path of [
            "/d/zzzzzzzzzzzz",
            "/d/zzzzzzzzzzzz/raw",
            `${root}/v/9`,
            `${root}/v/0`,
            `${root}/v/x/raw`,
            `${root}/other.html`,
            "/d/",
            "/elsewhere"
          ]
        ) {
          const response = yield* get(path)
          assert.strictEqual(response.status, 404, path)
          assert.include(response.text, "<h1>Draft not found</h1>", path)
          assert.strictEqual(response.headers["content-type"], "text/html; charset=utf-8", path)
          assert.strictEqual(response.headers["cache-control"], "no-store", path)
        }
      }))

    it.effect("a Draft id matches in any case", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Case") })
        const response = yield* get(`/d/${body.draftId.toUpperCase()}`)
        assert.strictEqual(response.status, 200)
      }))

    it.effect("a Deleted or Disabled Draft is not served", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const deleted = (yield* upload({ html: page("Deleted") })).body.draftId
        const disabled = (yield* upload({ html: page("Disabled") })).body.draftId
        yield* sql`UPDATE drafts SET deleted_at = now() WHERE id = ${deleted}`
        yield* sql`UPDATE drafts SET disabled_at = now() WHERE id = ${disabled}`
        assert.strictEqual((yield* get(`/d/${deleted}`)).status, 404)
        assert.strictEqual((yield* get(`/d/${disabled}`)).status, 404)
      }))

    it.effect("a method other than GET on a Draft gets the 404 page with the global headers", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ html: page("Post me") })
        const response = yield* HttpClient.execute(HttpClientRequest.post(`/d/${body.draftId}`))
        assert.strictEqual(response.status, 404)
        assert.include(yield* response.text, "<h1>Draft not found</h1>")
        assert.strictEqual(response.headers["cache-control"], "no-store")
        assert.strictEqual(response.headers["x-content-type-options"], "nosniff")
      }))

    // A smoke test only: #7 owns the multi-page cases.
    it.effect("a two-page Draft redirects its root to a slash and serves a Page by clean URL", () =>
      Effect.gen(function*() {
        const index = page("Report", "<a href=\"details\">details</a>")
        const details = page("Details")
        const { body, status } = yield* upload({
          files: [{ path: "index.html", html: index }, { path: "details.html", html: details }]
        })
        assert.strictEqual(status, 201)
        assert.isTrue(body.versionUrl.endsWith("/v/1/"))
        assert.deepStrictEqual(body.pages.map((page: any) => page.path), ["index.html", "details.html"])
        const root = `/d/${body.draftId}`
        const redirect = yield* get(root)
        assert.strictEqual(redirect.status, 302)
        assert.strictEqual(redirect.headers.location, `${root}/`)
        assert.strictEqual((yield* get(`${root}/`)).text, index)
        assert.strictEqual((yield* get(`${root}/details`)).text, details)
        assert.strictEqual((yield* get(`${root}/v/1/details.html`)).text, details)
      }))

    it.effect("the API's routes still win over the Draft wildcard", () =>
      Effect.gen(function*() {
        const response = yield* get("/livez")
        assert.strictEqual(response.status, 200)
        assert.strictEqual(response.text, "{\"ok\":true}")
      }))
  })
})
