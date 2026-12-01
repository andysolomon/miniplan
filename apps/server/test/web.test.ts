import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { describe } from "vitest"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, testServer } from "./helpers/server.ts"

/** Upstream's `requireConfigured` message, copied from `.upstream/package/src/web.js`. */
const webSignInUnavailable =
  "Web sign-in is not configured on this deployment (POSTPLAN_SESSION_SECRET / POSTPLAN_PUBLIC_BASE_URL)."

// An empty configuration, so a shell that exports MINIPLAN_KEY_PAGE cannot change these tests.
const { layer: TestServer } = testServer(memoryStorage().layer, {})

const send = (method: "GET" | "POST", path: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(HttpClientRequest.make(method)(path))
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

describe.skipIf(!hasTestDatabase)("web routes and the home page", () => {
  layer(TestServer)((it) => {
    it.effect("GET / is a short HTML home page that names miniplan and links to the README", () =>
      Effect.gen(function*() {
        const { headers, status, text } = yield* send("GET", "/")
        assert.strictEqual(status, 200)
        assert.match(headers["content-type"] ?? "", /^text\/html/)
        assert.include(text, "<h1>miniplan</h1>")
        assert.include(text, "href=\"https://github.com/andysolomon/miniplan#readme\"")
        assert.match(text, /<pre>POSTPLAN_API_URL=http:\/\/[^ <]+:\d+ POSTPLAN_API_KEY=&lt;key&gt; npx postplan@0\.0\.6 upload \.\/plan\.html<\/pre>/)
        // No base URL is configured here, so the page names the address the request came in on.
        assert.match(text, /Public base URL: http:\/\/[^ <]+:\d+</)
        // The key page is off by default, so the home page does not link to it.
        assert.notInclude(text, "href=\"/cli/auth\"")
        assert.strictEqual(headers["cache-control"], "no-store")
      }))

    for (
      const [method, path] of [
        ["GET", "/auth/sign-in"],
        ["GET", "/auth/callback?code=x&state=y"],
        ["GET", "/dashboard"],
        ["GET", "/dashboard/drafts/abc123def456"],
        ["POST", "/dashboard/drafts/abc123def456/favorite"],
        ["POST", "/dashboard/drafts/abc123def456/unfavorite"],
        ["GET", "/cli/auth"],
        ["POST", "/cli/auth/keys"],
        ["POST", "/cli/auth/keys/key_1/revoke"]
      ] as const
    ) {
      it.effect(`${method} ${path} is 503 with upstream's sign-in problem page`, () =>
        Effect.gen(function*() {
          const { headers, status, text } = yield* send(method, path)
          assert.strictEqual(status, 503)
          assert.match(headers["content-type"] ?? "", /^text\/html/)
          assert.include(text, "<h1>Sign-in problem</h1>")
          assert.include(text, webSignInUnavailable)
          assert.include(text, "<a class=\"button\" href=\"/auth/sign-in\">Try again</a>")
        }))
    }

    it.effect("POST /auth/sign-out clears the session cookie and goes home", () =>
      Effect.gen(function*() {
        const { headers, status } = yield* send("POST", "/auth/sign-out")
        assert.strictEqual(status, 302)
        assert.strictEqual(headers["location"], "/")
        assert.match(headers["set-cookie"] ?? "", /^postplan_session=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/)
      }))

    it.effect("a web path with the wrong method falls through to the Draft 404 page", () =>
      Effect.gen(function*() {
        const { status, text } = yield* send("POST", "/dashboard")
        assert.strictEqual(status, 404)
        assert.include(text, "Draft not found")
      }))
  })
})
