import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { mintApiKey } from "../src/domain/api-keys.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const { bootstrapKey, layer: TestServer } = testServer(memoryStorage().layer, { MINIPLAN_KEY_PAGE: "open" })

const send = (method: "GET" | "POST", path: string, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(HttpClientRequest.make(method)(path).pipe(HttpClientRequest.setHeaders(headers)))
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

const upload = (body: Record<string, unknown>, key = bootstrapKey) =>
  postUpload(body, key).pipe(Effect.map(({ body }) => body.draftId as string))

const dashboard = send("GET", "/dashboard").pipe(Effect.map(({ text }) => text))

const headings = (html: string) =>
  [...html.matchAll(/<h2>([^<]*)/g)].map((match) => match[1]!.trim())

describe.skipIf(!hasTestDatabase)("the dashboard, switched on", () => {
  layer(TestServer)((it) => {
    it.effect("an empty Account is told how to upload, and the home page links here", () =>
      Effect.gen(function*() {
        const { headers, status, text } = yield* send("GET", "/dashboard")
        assert.strictEqual(status, 200)
        assert.match(headers["content-type"] ?? "", /^text\/html/)
        assert.strictEqual(headers["content-security-policy"], "frame-ancestors 'none'")
        assert.strictEqual(headers["cache-control"], "no-store")
        assert.include(text, "<h1>My drafts</h1>")
        assert.include(text, "No drafts yet.")
        assert.include(text, "Bootstrap Account")
        assert.include((yield* send("GET", "/")).text, "<a href=\"/dashboard\">My drafts</a> · <a href=\"/cli/auth\">CLI setup</a>")
      }))

    it.effect("groups Drafts by repository, with no repository last, and escapes what was uploaded", () =>
      Effect.gen(function*() {
        yield* upload({ html: page("Loose"), description: "<b>bold</b>" })
        const repo = { repoOrg: "andysolomon", repoName: "miniplan" }
        const id = yield* upload({ html: page("In a repo"), metadata: repo })
        yield* upload({ html: page("In a repo, again"), draftId: id, metadata: repo })
        yield* upload({ html: page("Elsewhere"), metadata: { ...repo, repoName: "other", repoHost: "git.example.com" } })

        const text = yield* dashboard
        assert.deepStrictEqual(headings(text), ["andysolomon/other", "andysolomon/miniplan", "No repository"])
        assert.include(text, "href=\"https://github.com/andysolomon/miniplan\"")
        assert.include(text, "href=\"https://git.example.com/andysolomon/other\"")
        assert.match(text, new RegExp(`href="http://[^"]+/d/${id}" [^>]+>In a repo, again</a>`))
        assert.include(text, "<h1>My drafts <span class=\"count\">3</span></h1>")
        assert.match(text, />2 versions<\/span>\s*<span class="row-date mono">\d{4}-\d{2}-\d{2}<span class="row-time"> \d{2}:\d{2}<\/span>/)
        assert.include(text, ">1 version</span>")
        assert.include(text, "<div class=\"row-description muted small\">&lt;b&gt;bold&lt;/b&gt;</div>")
        assert.include(text, "title=\"In a repo, again\"")
        assert.notInclude(text, "<b>bold")
      }))

    it.effect("the star moves a Draft into Favorites and back, and refuses a cross-site POST", () =>
      Effect.gen(function*() {
        const id = yield* upload({ html: page("Starred") })
        const crossSite: ReadonlyArray<Record<string, string>> = [
          { origin: "https://evil.example" },
          { origin: "null" },
          { "sec-fetch-site": "cross-site" }
        ]
        for (const headers of crossSite) {
          const refused = yield* send("POST", `/dashboard/drafts/${id}/favorite`, headers)
          assert.strictEqual(refused.status, 403)
        }
        assert.notInclude(headings(yield* dashboard), "Favorites")

        const favorited = yield* send("POST", `/dashboard/drafts/${id}/favorite`)
        assert.strictEqual(favorited.status, 302)
        assert.strictEqual(favorited.headers["location"], "/dashboard")
        const text = yield* dashboard
        assert.strictEqual(headings(text)[0], "Favorites")
        assert.strictEqual(text.split(">Starred</a>").length, 2)
        assert.include(text, `/dashboard/drafts/${id}/unfavorite`)

        yield* send("POST", `/dashboard/drafts/${id}/unfavorite`)
        assert.notInclude(headings(yield* dashboard), "Favorites")
      }))

    it.effect("through a proxy every dashboard route answers 403, changes nothing, and the home page drops the link", () =>
      Effect.gen(function*() {
        const id = yield* upload({ html: page("Private title") })
        const proxies: ReadonlyArray<Record<string, string>> = [
          { "x-forwarded-for": "100.64.0.9" },
          { "x-forwarded-host": "box.tailnet.ts.net" },
          { "x-real-ip": "100.64.0.9" },
          { forwarded: "for=100.64.0.9" }
        ]
        for (const headers of proxies) {
          const tries = [
            yield* send("GET", "/dashboard", headers),
            yield* send("GET", `/dashboard/drafts/${id}`, headers),
            yield* send("POST", `/dashboard/drafts/${id}/favorite`, headers),
            yield* send("POST", `/dashboard/drafts/${id}/unfavorite`, headers)
          ]
          for (const { headers: sent, status, text } of tries) {
            assert.strictEqual(status, 403, JSON.stringify(headers))
            assert.include(text, "Only on the machine itself")
            assert.notInclude(text, "Private title")
            assert.strictEqual(sent["x-frame-options"], "DENY")
          }
          const home = (yield* send("GET", "/", headers)).text
          assert.notInclude(home, "/dashboard")
          assert.include(home, "<a href=\"/groups\">Groups</a> · <a href=\"/cli/auth\">CLI setup</a>")
        }
        assert.notInclude(headings(yield* dashboard), "Favorites")
        assert.include(yield* dashboard, "Private title")
      }))

    it.effect("Details lists every Version, newest first", () =>
      Effect.gen(function*() {
        const id = yield* upload({ html: page("One"), description: "Described" })
        yield* upload({ html: page("Two"), draftId: id })
        const { status, text } = yield* send("GET", `/dashboard/drafts/${id}`)
        assert.strictEqual(status, 200)
        assert.include(text, "<h1>Two</h1>")
        assert.include(text, "Described")
        assert.deepStrictEqual([...text.matchAll(/\/v\/(\d+)"/g)].map((match) => match[1]), ["2", "1"])
      }))

    it.effect("another Account's Draft and a deleted Draft are not shown; a disabled one is tagged", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO accounts (id, name) VALUES ('acct_other', 'Other')`
        const other = yield* upload({ html: page("Someone else's") }, (yield* mintApiKey("acct_other", "test")).token)
        const deleted = yield* upload({ html: page("Deleted") })
        yield* sql`UPDATE drafts SET deleted_at = now() WHERE id = ${deleted}`
        const disabled = yield* upload({ html: page("Withdrawn") })
        yield* sql`UPDATE drafts SET disabled_at = now() WHERE id = ${disabled}`

        const text = yield* dashboard
        assert.notInclude(text, other)
        assert.notInclude(text, deleted)
        assert.match(text, /Withdrawn<\/a>\s*<span class="tag warn">disabled<\/span>/)
        for (const id of [other, deleted, "doesnotexist"]) {
          const { status, text } = yield* send("GET", `/dashboard/drafts/${id}`)
          assert.strictEqual(status, 404)
          assert.include(text, "Draft not found")
        }
        yield* send("POST", `/dashboard/drafts/${other}/favorite`)
        const [row] = yield* sql<{ favorited_at: Date | null }>`SELECT favorited_at FROM drafts WHERE id = ${other}`
        assert.isNull(row!.favorited_at)
      }))
  })
})
