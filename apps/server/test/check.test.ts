import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { mintApiKey } from "../src/domain/api-keys.ts"
import { SANDBOX_LIMITS } from "../src/domain/check.ts"
import { randomToken } from "../src/domain/hash.ts"
import { prepareDatabase } from "../src/db/startup.ts"
import { AppRoutes } from "../src/http/app.ts"
import { DraftStorage } from "../src/storage/DraftStorage.ts"
import { hasTestDatabase, TestDatabaseLive } from "./helpers/database.ts"

const bootstrapKey = randomToken(32)
const MiB = 1024 * 1024

const start = prepareDatabase.pipe(
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MINIPLAN_BOOTSTRAP_API_KEY: bootstrapKey } })))
)

const TestServer = HttpRouter.serve(AppRoutes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provide(DraftStorage.layerMemory),
  Layer.provideMerge(TestDatabaseLive)
)

const check = (
  body: unknown,
  { contentType = "application/json", key = bootstrapKey as string | null, userAgent = "miniplan/0.1.0" } = {}
) =>
  Effect.gen(function*() {
    let request = HttpClientRequest.post("/api/check").pipe(
      HttpClientRequest.bodyText(typeof body === "string" ? body : JSON.stringify(body), contentType)
    )
    if (key !== null) request = HttpClientRequest.bearerToken(request, key)
    request = HttpClientRequest.setHeader(request, "user-agent", userAgent)
    const response = yield* HttpClient.execute(request)
    return { status: response.status, body: (yield* response.json) as Record<string, any> }
  })

const page = (body: string) => `<!doctype html>\n<html>\n<head><title>Check</title></head>\n<body>\n${body}\n</body>\n</html>\n`

const readiness = {
  ok: true,
  account: { id: "acct_bootstrap", name: "Bootstrap Account", apiKeyName: "Bootstrap API Key" },
  flags: [],
  limits: { maxBytes: 4 * MiB, maxPages: 50 },
  capabilities: {
    inlineScripts: true,
    multiPage: true,
    customUrls: false,
    externalAssets: "https images, video, audio, fonts, and stylesheets",
    blockedInSandbox: SANDBOX_LIMITS
  }
}

describe.skipIf(!hasTestDatabase)("POST /api/check", () => {
  layer(TestServer)((it) => {
    it.effect("with no Pages returns the Account, limits and capabilities", () =>
      Effect.gen(function*() {
        yield* start
        const { body, status } = yield* check({})
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, readiness)
        assert.deepStrictEqual(Object.keys(body), ["ok", "account", "flags", "limits", "capabilities"])
      }))

    it.effect("a body without JSON, or a JSON array, reads as no Pages", () =>
      Effect.gen(function*() {
        assert.deepStrictEqual((yield* check("")).body, readiness)
        assert.deepStrictEqual((yield* check([1])).body, readiness)
        assert.deepStrictEqual((yield* check("{\"html\":\"<form>\"}", { contentType: "text/plain" })).body, readiness)
      }))

    it.effect("a passing page reports its Page, bytes and title with ok true", () =>
      Effect.gen(function*() {
        const html = page("<p>fine</p><script>document.title = 'x'</script>")
        const { body, status } = yield* check({ html })
        assert.strictEqual(status, 200)
        assert.strictEqual(body.ok, true)
        assert.strictEqual(body.totalBytes, Buffer.byteLength(html))
        assert.deepStrictEqual(body.pages, [
          { path: "index.html", bytes: Buffer.byteLength(html), title: "Check", hasScripts: true }
        ])
        assert.deepStrictEqual(body.issues, [])
        assert.deepStrictEqual(body.errors, [])
        assert.deepStrictEqual(body.warnings, [])
      }))

    it.effect("a failing page returns every Issue and publishes nothing", () =>
      Effect.gen(function*() {
        const html = page(
          "<form></form>\n<script src=\"https://cdn.example.com/x.js\"></script>\n<iframe></iframe>\n<form></form>"
        )
        const { body, status } = yield* check({ html })
        assert.strictEqual(status, 200)
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(
          body.issues.map((issue: any) => [issue.code, issue.line, issue.column]),
          [["blocked-tag", 5, 1], ["external-script", 6, 1], ["blocked-tag", 7, 1]]
        )
        assert.deepStrictEqual(body.issues.map((issue: any) => issue.count), [2, 1, 1])
        assert.strictEqual(body.errors.length, 3)

        const sql = yield* SqlClient.SqlClient
        const [counts] = yield* sql<{ readonly drafts: number; readonly versions: number; readonly events: number }>`
          SELECT (SELECT count(*)::int FROM drafts) AS drafts,
                 (SELECT count(*)::int FROM draft_versions) AS versions,
                 (SELECT count(*)::int FROM upload_events) AS events
        `
        assert.deepStrictEqual(counts, { drafts: 0, versions: 0, events: 0 })
      }))

    it.effect("a folder of Pages prefixes Issues with their path", () =>
      Effect.gen(function*() {
        const { body } = yield* check({
          files: [{ path: "index.html", html: page("<p>home</p>") }, { path: "b.html", html: "<form>" }, 7]
        })
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.issues.map((issue: any) => [issue.path, issue.code]), [
          ["b.html", "blocked-tag"],
          ["b.html", "no-title"],
          [undefined, "page-path"]
        ])
      }))

    it.effect("a 5 MiB page is read, and refused with upstream's too-large Issue", () =>
      Effect.gen(function*() {
        const html = `<title>t</title>${"x".repeat(5 * MiB)}`
        const bytes = Buffer.byteLength(html)
        const { body, status } = yield* check({ html })
        assert.strictEqual(status, 200)
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.issues, [{
          level: "error",
          code: "too-large",
          message: `HTML is ${bytes} bytes (5 MiB); the limit for this upload is ${4 * MiB} bytes (4 MiB).`,
          fix: "Ask for the large-uploads flag, or split the report into linked pages. Do not drop requested content.",
          count: 1
        }])
      }))

    it.effect("a small page that takes too much work to check is refused with a too-complex Issue", () =>
      Effect.gen(function*() {
        const started = performance.now()
        const { body, status } = yield* check({ html: `<title>t</title>${"<div>".repeat(60_000)}` })
        assert.isBelow(performance.now() - started, 3000)
        assert.strictEqual(status, 200)
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.issues, [{
          level: "error",
          code: "too-complex",
          message: "HTML takes too much work to check.",
          fix: "Close the tags you open, nest less deeply, and keep one tag to a few hundred attributes.",
          count: 1
        }])
      }))

    it.effect("a body over the read limit (6 x 4 MiB + 1 MiB) is refused with 413 before it is parsed", () =>
      Effect.gen(function*() {
        const error = "Upload is over the 4 MiB HTML limit for this account."
        const { body, status } = yield* check("x".repeat(25 * MiB + 1))
        assert.strictEqual(status, 413)
        assert.deepStrictEqual(body, { ok: false, error, errors: [error] })

        const json = yield* check({ html: "x".repeat(26 * MiB) })
        assert.strictEqual(json.status, 413)
        assert.deepStrictEqual(json.body, { ok: false, error, errors: [error] })
      }))

    for (
      const [userAgent, cli] of [
        ["miniplan/0.1.0", "miniplan"],
        ["curl/8.17.0", "miniplan"],
        ["postplan/0.0.6", "postplan"]
      ] as const
    ) {
      it.effect(`no key and a rejected key tell ${userAgent} to run ${cli} auth login`, () =>
        Effect.gen(function*() {
          const none = yield* check({ html: "<form>" }, { key: null, userAgent })
          assert.strictEqual(none.status, 401)
          assert.deepStrictEqual(none.body, {
            ok: false,
            error: `Uploads need an account. Run \`${cli} auth login\`, then try again.`
          })

          const rejected = yield* check({}, { key: randomToken(32), userAgent })
          assert.strictEqual(rejected.status, 401)
          assert.deepStrictEqual(rejected.body, {
            ok: false,
            error: `API key was rejected. Run \`${cli} auth login\` for a new key.`
          })
        }))
    }

    it.effect("a body that is not a JSON object or array is a 400 with the parser's message", () =>
      Effect.gen(function*() {
        const broken = yield* check("{nope")
        assert.strictEqual(broken.status, 400)
        assert.deepStrictEqual(broken.body, {
          ok: false,
          error: "Expected property name or '}' in JSON at position 1 (line 1 column 2)"
        })

        const string = yield* check("\"x\"")
        assert.strictEqual(string.status, 400)
        assert.deepStrictEqual(string.body, { ok: false, error: "Unexpected token '\"', \"\"x\"\" is not valid JSON" })
      }))

    it.effect("a Slug is unavailable without the custom-urls Flag, and makes ok false", () =>
      Effect.gen(function*() {
        const { body } = yield* check({ slug: "  My-Plan " })
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.slug, {
          slug: "my-plan",
          status: "unavailable",
          message: "Custom URLs are not enabled for this account. Upload without --slug."
        })
      }))

    it.effect("Flags set by hand raise the limit and allow Slugs", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`
          INSERT INTO accounts (id, name, flags)
          VALUES ('acct_flagged', 'Flagged', ARRAY['large-uploads', 'custom-urls'])
        `
        const { token } = yield* mintApiKey("acct_flagged", "flagged")
        yield* sql`
          INSERT INTO drafts (id, account_id, title, slug)
          VALUES ('draftmine001', 'acct_flagged', 'Mine', 'mine'), ('draftother01', 'acct_bootstrap', 'Other', 'theirs')
        `

        const ready = (yield* check({}, { key: token })).body
        assert.deepStrictEqual(ready.flags, ["large-uploads", "custom-urls"])
        assert.deepStrictEqual(ready.limits, { maxBytes: 16 * MiB, maxPages: 50 })
        assert.strictEqual(ready.capabilities.customUrls, true)

        const status = (slug: unknown) =>
          check({ slug }, { key: token }).pipe(Effect.map(({ body }) => [body.ok, body.slug.status]))
        assert.deepStrictEqual(yield* status("fresh-name"), [true, "available"])
        assert.deepStrictEqual(yield* status("mine"), [true, "yours"])
        assert.deepStrictEqual(yield* status("theirs"), [false, "taken"])
        assert.deepStrictEqual(yield* status("api"), [false, "unavailable"])
        assert.deepStrictEqual(yield* status(5), [false, "unavailable"])
      }))
  })
})
