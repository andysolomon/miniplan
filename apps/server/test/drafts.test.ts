import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { mintApiKey } from "../src/domain/api-keys.ts"
import { newInternalId } from "../src/domain/ids.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { get, memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const storage = memoryStorage()
const { layer: TestServer } = testServer(storage.layer)

/** A JSON request to the API with `key`, or with no `Authorization` header. */
const call = (method: "GET" | "POST" | "DELETE", path: string, { body, key }: { body?: unknown; key?: string } = {}) =>
  Effect.gen(function*() {
    let request = HttpClientRequest.make(method)(path)
    if (body !== undefined) request = HttpClientRequest.bodyText(request, JSON.stringify(body), "application/json")
    if (key !== undefined) request = HttpClientRequest.bearerToken(request, key)
    const response = yield* HttpClient.execute(request)
    return { status: response.status, body: (yield* response.json) as Record<string, any> }
  })

/** A new Account with one API Key, so each test lists only its own Drafts. */
const newAccount = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const id = `acct_${newInternalId()}`
  yield* sql`INSERT INTO accounts (id, name) VALUES (${id}, ${id})`
  const key = yield* mintApiKey(id, "test")
  return { id, key: key.token }
})

const uploadAs = (key: string, body: Record<string, unknown>) =>
  postUpload(body, key).pipe(Effect.map(({ body }) => body))

const listIds = (key: string) =>
  call("GET", "/api/drafts", { key }).pipe(Effect.map(({ body }) => body.drafts.map((draft: any) => draft.draftId)))

describe.skipIf(!hasTestDatabase)("Draft management", () => {
  layer(TestServer)((it) => {
    it.effect("GET /api/drafts lists the Account's Drafts newest first, with upstream's fields", () =>
      Effect.gen(function*() {
        const { key } = yield* newAccount
        const first = yield* uploadAs(key, { html: page("First"), description: "the first one" })
        yield* uploadAs(key, { html: page("First, again"), draftId: first.draftId })
        const second = yield* uploadAs(key, { html: page("Second") })

        const { body, status } = yield* call("GET", "/api/drafts", { key })
        assert.strictEqual(status, 200)
        assert.strictEqual(body.ok, true)
        assert.deepStrictEqual(body.drafts.map((draft: any) => draft.draftId), [second.draftId, first.draftId])
        const listed = body.drafts[1]
        assert.deepStrictEqual(Object.keys(listed), [
          "draftId",
          "slug",
          "title",
          "description",
          "repoOrg",
          "repoName",
          "repoHost",
          "latestVersionNumber",
          "versionCount",
          "createdAt",
          "updatedAt",
          "latestVersionAt",
          "disabled",
          "favorite",
          "publicUrl",
          "rawUrl"
        ])
        assert.deepInclude(listed, {
          slug: null,
          title: "First, again",
          description: "the first one",
          latestVersionNumber: 2,
          versionCount: 2,
          disabled: false,
          favorite: false,
          publicUrl: first.publicUrl,
          rawUrl: first.rawUrl
        })
        assert.match(listed.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
      }))

    it.effect("a Favorite moves a Draft to the top without touching updated_at, and unfavoriting moves it back", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const { key } = yield* newAccount
        const old = yield* uploadAs(key, { html: page("Old") })
        const recent = yield* uploadAs(key, { html: page("Recent") })
        const updatedAt = () =>
          sql<{ readonly updated_at: Date }>`SELECT updated_at FROM drafts WHERE id = ${old.draftId}`.pipe(
            Effect.map(([row]) => row!.updated_at.getTime())
          )
        const before = yield* updatedAt()
        assert.deepStrictEqual(yield* listIds(key), [recent.draftId, old.draftId])

        // The CLI lowercases a ref; the server does too.
        const favorited = yield* call("POST", `/api/drafts/${old.draftId.toUpperCase()}/favorite`, {
          key,
          body: { favorite: true }
        })
        assert.deepStrictEqual(favorited, {
          status: 200,
          body: { ok: true, draftId: old.draftId, favorite: true }
        })
        assert.deepStrictEqual(yield* listIds(key), [old.draftId, recent.draftId])
        assert.strictEqual(yield* updatedAt(), before)
        const listed = (yield* call("GET", "/api/drafts", { key })).body.drafts[0]
        assert.strictEqual(listed.favorite, true)

        const unfavorited = yield* call("POST", `/api/drafts/${old.draftId}/favorite`, {
          key,
          body: { favorite: false }
        })
        assert.deepStrictEqual(unfavorited.body, { ok: true, draftId: old.draftId, favorite: false })
        assert.deepStrictEqual(yield* listIds(key), [recent.draftId, old.draftId])
      }))

    it.effect("favorite refuses a body without a boolean with upstream's 400", () =>
      Effect.gen(function*() {
        const { key } = yield* newAccount
        const draft = yield* uploadAs(key, { html: page("Flag me") })
        for (const body of [{ favorite: "yes" }, {}, null]) {
          const response = yield* call("POST", `/api/drafts/${draft.draftId}/favorite`, { key, body })
          assert.deepStrictEqual(response, {
            status: 400,
            body: { ok: false, error: "favorite must be true or false." }
          }, JSON.stringify(body))
        }
      }))

    it.effect("GET /api/drafts/:ref/source returns the Current Version's Pages, owned only for the owner's key", () =>
      Effect.gen(function*() {
        const owner = yield* newAccount
        const other = yield* newAccount
        const v1 = page("Source v1")
        const v2 = page("Source v2")
        const draft = yield* uploadAs(owner.key, { html: v1 })
        yield* uploadAs(owner.key, { html: v2, draftId: draft.draftId })

        const mine = yield* call("GET", `/api/drafts/${draft.draftId.toUpperCase()}/source`, { key: owner.key })
        assert.strictEqual(mine.status, 200)
        assert.deepStrictEqual(mine.body, {
          ok: true,
          draftId: draft.draftId,
          slug: null,
          title: "Source v2",
          versionNumber: 2,
          owned: true,
          pages: [{ path: "index.html", html: v2 }]
        })
        for (const key of [other.key, undefined, "pp_not-a-real-key"]) {
          const response = yield* call("GET", `/api/drafts/${draft.draftId}/source`, { key })
          assert.strictEqual(response.status, 200)
          assert.strictEqual(response.body.owned, false)
          assert.deepStrictEqual(response.body.pages, [{ path: "index.html", html: v2 }])
        }
      }))

    it.effect("the source of a multi-page Draft lists index.html first, then the rest by path", () =>
      Effect.gen(function*() {
        const { key } = yield* newAccount
        const files = [
          { path: "b.html", html: page("B") },
          { path: "a/index.html", html: page("A") },
          { path: "index.html", html: page("Index") }
        ]
        const draft = yield* uploadAs(key, { files })
        const { body } = yield* call("GET", `/api/drafts/${draft.draftId}/source`, { key })
        assert.deepStrictEqual(body.pages.map((page: any) => page.path), ["index.html", "a/index.html", "b.html"])
        for (const sent of files) {
          assert.strictEqual(body.pages.find((page: any) => page.path === sent.path).html, sent.html)
        }
      }))

    it.effect("DELETE /api/drafts/:draftId stops serving, leaves the list, frees the Slug and keeps the row", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const { key } = yield* newAccount
        const draft = yield* uploadAs(key, { html: page("Doomed") })
        const keep = yield* uploadAs(key, { html: page("Kept") })
        yield* sql`UPDATE drafts SET slug = ${`doomed-${draft.draftId}`} WHERE id = ${draft.draftId}`

        const deleted = yield* call("DELETE", `/api/drafts/${draft.draftId}`, { key })
        assert.deepStrictEqual(deleted, { status: 200, body: { ok: true } })
        assert.strictEqual((yield* get(`/d/${draft.draftId}/`)).status, 404)
        assert.strictEqual((yield* get(`/d/${draft.draftId}`)).status, 404)
        assert.deepStrictEqual(yield* listIds(key), [keep.draftId])
        assert.strictEqual((yield* call("GET", `/api/drafts/${draft.draftId}/source`)).status, 404)
        const [row] = yield* sql<{ readonly slug: string | null; readonly deleted: boolean }>`
          SELECT slug, deleted_at IS NOT NULL AS deleted FROM drafts WHERE id = ${draft.draftId}
        `
        assert.deepStrictEqual(row, { slug: null, deleted: true })

        const again = yield* call("DELETE", `/api/drafts/${draft.draftId}`, { key })
        assert.deepStrictEqual(again, { status: 404, body: { ok: false, error: "Draft not found." } })
      }))

    it.effect("POST /api/drafts/:draftId/disable stops serving and records the reason, without deleting", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const { key } = yield* newAccount
        const plain = yield* uploadAs(key, { html: page("Disable me") })
        const reasoned = yield* uploadAs(key, { html: page("Disable me too") })

        assert.deepStrictEqual(yield* call("POST", `/api/drafts/${plain.draftId}/disable`, { key }), {
          status: 200,
          body: { ok: true }
        })
        yield* call("POST", `/api/drafts/${reasoned.draftId}/disable`, { key, body: { reason: "  Leaked a name.  " } })

        for (const id of [plain.draftId, reasoned.draftId]) {
          const served = yield* get(`/d/${id}`)
          assert.strictEqual(served.status, 404)
          assert.include(served.text, "<h1>Draft not found</h1>")
          assert.strictEqual((yield* get(`/d/${id}/v/1/raw`)).status, 404)
          assert.strictEqual((yield* call("GET", `/api/drafts/${id}/source`)).status, 404)
        }
        const rows = yield* sql<
          { readonly id: string; readonly disabled: boolean; readonly deleted: boolean; readonly reason: string }
        >`
          SELECT id, disabled_at IS NOT NULL AS disabled, deleted_at IS NOT NULL AS deleted, disabled_reason AS reason
          FROM drafts WHERE id IN ${sql.in([plain.draftId, reasoned.draftId])} ORDER BY created_at
        `
        assert.deepStrictEqual(rows, [
          { id: plain.draftId, disabled: true, deleted: false, reason: "Disabled by owner." },
          { id: reasoned.draftId, disabled: true, deleted: false, reason: "Leaked a name." }
        ])
        const { body } = yield* call("GET", "/api/drafts", { key })
        assert.deepStrictEqual(body.drafts.map((draft: any) => [draft.draftId, draft.disabled]), [
          [reasoned.draftId, true],
          [plain.draftId, true]
        ])
      }))

    it.effect("every management route answers 404 for another Account's Draft and changes nothing", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const owner = yield* newAccount
        const other = yield* newAccount
        const draft = yield* uploadAs(owner.key, { html: page("Not yours") })
        const state = () =>
          sql`SELECT favorited_at, deleted_at, disabled_at, disabled_reason, updated_at FROM drafts WHERE id = ${draft.draftId}`
        const before = yield* state()

        assert.deepStrictEqual(yield* listIds(other.key), [])
        const notFound = { ok: false, error: "Draft not found." }
        assert.deepStrictEqual(
          yield* call("POST", `/api/drafts/${draft.draftId}/favorite`, { key: other.key, body: { favorite: true } }),
          { status: 404, body: { ok: false, error: "Draft not found on your account." } }
        )
        assert.deepStrictEqual(yield* call("DELETE", `/api/drafts/${draft.draftId}`, { key: other.key }), {
          status: 404,
          body: notFound
        })
        assert.deepStrictEqual(yield* call("POST", `/api/drafts/${draft.draftId}/disable`, { key: other.key }), {
          status: 404,
          body: notFound
        })

        assert.deepStrictEqual(yield* state(), before)
        assert.strictEqual((yield* get(`/d/${draft.draftId}`)).status, 200)
        assert.deepStrictEqual(yield* listIds(owner.key), [draft.draftId])
      }))

    it.effect("the management routes need an API Key; the source route does not", () =>
      Effect.gen(function*() {
        const unauthorized = { status: 401, body: { ok: false, error: "Missing or invalid API key." } }
        assert.deepStrictEqual(yield* call("GET", "/api/drafts"), unauthorized)
        assert.deepStrictEqual(yield* call("DELETE", "/api/drafts/zzzzzzzzzzzz"), unauthorized)
        assert.deepStrictEqual(yield* call("POST", "/api/drafts/zzzzzzzzzzzz/disable"), unauthorized)
        assert.deepStrictEqual(
          yield* call("POST", "/api/drafts/zzzzzzzzzzzz/favorite", { body: { favorite: true } }),
          unauthorized
        )
        assert.deepStrictEqual(yield* call("GET", "/api/drafts/zzzzzzzzzzzz/source"), {
          status: 404,
          body: { ok: false, error: "Draft not found." }
        })
      }))
  })
})
