import { assert, describe as unitDescribe, it as unitIt, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { describe } from "vitest"
import { isSameOrigin, isTrustedHost } from "../src/http/web.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, testServer } from "./helpers/server.ts"

const { bootstrapKey, layer: TestServer } = testServer(memoryStorage().layer, { MINIPLAN_KEY_PAGE: "open" })

const send = (method: "GET" | "POST", path: string, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(HttpClientRequest.make(method)(path).pipe(HttpClientRequest.setHeaders(headers)))
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

const me = (token: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(HttpClientRequest.get("/api/me").pipe(HttpClientRequest.bearerToken(token)))
    return { status: response.status, body: (yield* response.json) as Record<string, any> }
  })

/** The key and its id, read back from the new-key page and the list. */
const tokenOf = (html: string) => html.match(/<code id="key">([^<]+)<\/code>/)?.[1]

describe.skipIf(!hasTestDatabase)("the key page, switched on", () => {
  layer(TestServer)((it) => {
    it.effect("GET /cli/auth shows Connect your CLI, the mint form, and no Bootstrap Key", () =>
      Effect.gen(function*() {
        const { headers, status, text } = yield* send("GET", "/cli/auth")
        assert.strictEqual(status, 200)
        assert.match(headers["content-type"] ?? "", /^text\/html/)
        assert.include(text, "<h1>Connect your CLI</h1>")
        assert.include(text, "<form method=\"post\" action=\"/cli/auth/keys\">")
        assert.match(text, /POSTPLAN_API_URL=http:\/\/[^ <]+ POSTPLAN_API_KEY=&lt;key&gt; npx postplan@0\.0\.6 upload/)
        assert.strictEqual(headers["content-security-policy"], "frame-ancestors 'none'")
        assert.strictEqual(headers["x-frame-options"], "DENY")
        assert.notInclude(text, "key_bootstrap")
        assert.notInclude(text, "Active keys")
      }))

    it.effect("the home page links to CLI setup", () =>
      Effect.gen(function*() {
        const { text } = yield* send("GET", "/")
        assert.include(text, "<a href=\"/cli/auth\">CLI setup</a>")
      }))

    it.effect("POST /cli/auth/keys mints a key for the Bootstrap Account, shown once; revoke ends it", () =>
      Effect.gen(function*() {
        const minted = yield* send("POST", "/cli/auth/keys")
        assert.strictEqual(minted.status, 200)
        assert.include(minted.text, "<h1>Your new API key</h1>")
        assert.strictEqual(minted.headers["x-frame-options"], "DENY")
        const token = tokenOf(minted.text)
        assert.match(token ?? "", /^pp_[A-Za-z0-9_-]{43}$/)

        const before = yield* me(token!)
        assert.strictEqual(before.status, 200)
        assert.strictEqual(before.body.accountId, "acct_bootstrap")
        assert.match(before.body.apiKeyName, /^CLI · \d{4}-\d{2}-\d{2}$/)

        const listed = yield* send("GET", "/cli/auth")
        assert.include(listed.text, "Active keys")
        assert.include(listed.text, `action="/cli/auth/keys/${before.body.apiKeyId}/revoke"`)
        assert.notInclude(listed.text, token!)

        const crossSite = yield* send("POST", `/cli/auth/keys/${before.body.apiKeyId}/revoke`, {
          origin: "https://evil.example"
        })
        assert.strictEqual(crossSite.status, 403)
        assert.strictEqual((yield* me(token!)).status, 200)

        const revoked = yield* send("POST", `/cli/auth/keys/${before.body.apiKeyId}/revoke`)
        assert.strictEqual(revoked.status, 302)
        assert.strictEqual(revoked.headers["location"], "/cli/auth")
        assert.strictEqual((yield* me(token!)).status, 401)
        assert.notInclude((yield* send("GET", "/cli/auth")).text, before.body.apiKeyId)
      }))

    it.effect("the Bootstrap Key cannot be revoked from the page", () =>
      Effect.gen(function*() {
        const revoked = yield* send("POST", "/cli/auth/keys/key_bootstrap/revoke")
        assert.strictEqual(revoked.status, 302)
        assert.strictEqual((yield* me(bootstrapKey)).status, 200)
      }))

    it.effect("a cross-site POST is refused and mints nothing", () =>
      Effect.gen(function*() {
        const before = (yield* send("GET", "/cli/auth")).text.match(/\/revoke"/g)?.length ?? 0
        const refused: ReadonlyArray<Record<string, string>> = [
          { origin: "https://evil.example" },
          { "sec-fetch-site": "cross-site" },
          { origin: "null" }
        ]
        for (const headers of refused) {
          const response = yield* send("POST", "/cli/auth/keys", headers)
          assert.strictEqual(response.status, 403, JSON.stringify(headers))
        }
        const after = (yield* send("GET", "/cli/auth")).text.match(/\/revoke"/g)?.length ?? 0
        assert.strictEqual(after, before)
      }))

    it.effect("the rest of the web routes still answer 503", () =>
      Effect.gen(function*() {
        for (const path of ["/dashboard", "/auth/sign-in"]) {
          assert.strictEqual((yield* send("GET", path)).status, 503, path)
        }
      }))
  })
})

unitDescribe("isSameOrigin", () => {
  unitIt("allows the server's own origin, the configured base, and a request with no Origin", () => {
    assert.isTrue(isSameOrigin({ host: "127.0.0.1:4210", origin: "http://127.0.0.1:4210" }, undefined))
    assert.isTrue(isSameOrigin({ host: "127.0.0.1:4210" }, undefined))
    assert.isTrue(
      isSameOrigin(
        { host: "127.0.0.1:4210", origin: "https://box.tail.ts.net:8477" },
        "https://box.tail.ts.net:8477"
      )
    )
  })

  unitIt("refuses a Host outside loopback and the configured base: DNS rebinding", () => {
    assert.isFalse(isSameOrigin({ host: "evil.example:4210", origin: "http://evil.example:4210" }, undefined))
    assert.isFalse(isSameOrigin({ host: "evil.example:4210" }, "https://box.tail.ts.net:8477"))
    assert.isFalse(isSameOrigin({ origin: "http://127.0.0.1:4210" }, undefined))
  })

  unitIt("trusts loopback names on any port and the configured base's host", () => {
    for (const host of ["127.0.0.1:4210", "localhost:3000", "[::1]:4210", "127.0.0.1"]) {
      assert.isTrue(isTrustedHost(host, undefined), host)
    }
    assert.isTrue(isTrustedHost("box.tail.ts.net:8477", "https://box.tail.ts.net:8477"))
    assert.isFalse(isTrustedHost("box.tail.ts.net:9999", "https://box.tail.ts.net:8477"))
    assert.isFalse(isTrustedHost("127.0.0.1.evil.example", undefined))
    assert.isFalse(isTrustedHost(undefined, undefined))
  })

  unitIt("refuses another origin, an opaque origin and a cross-site fetch", () => {
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", origin: "https://evil.example" }, undefined))
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", origin: "null" }, "https://box.tail.ts.net:8477"))
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", "sec-fetch-site": "cross-site" }, undefined))
  })
})
