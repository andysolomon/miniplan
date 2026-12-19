import { assert, describe as unitDescribe, it as unitIt, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { isSameOrigin, isTrustedHost, onLoopback } from "../src/http/web.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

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
        assert.match(text, /MINIPLAN_API_URL=http:\/\/[^ <]+ MINIPLAN_API_KEY=&lt;key&gt; miniplan upload/)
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
        assert.include(minted.text, "<h1>Your new miniplan API key</h1>")
        assert.strictEqual(minted.headers["x-frame-options"], "DENY")
        const token = tokenOf(minted.text)
        assert.match(token ?? "", /^MP_[A-Za-z0-9_-]{43}$/)
        assert.include(minted.text, `MINIPLAN_API_KEY=${token} miniplan upload`)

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

    it.effect("sign-in still answers 503", () =>
      Effect.gen(function*() {
        for (const path of ["/auth/sign-in", "/auth/callback"]) {
          assert.strictEqual((yield* send("GET", path)).status, 503, path)
        }
      }))
  })
})

const { bootstrapKey: ownerKey, layer: MemberServer } = testServer(memoryStorage().layer, { MINIPLAN_KEY_PAGE: "open" })

const post = (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const request = HttpClientRequest.post(path).pipe(
      HttpClientRequest.bodyText(new URLSearchParams(form).toString(), "application/x-www-form-urlencoded"),
      HttpClientRequest.setHeaders(headers)
    )
    const response = yield* HttpClient.execute(request)
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

const signIn = (name: string) =>
  Effect.gen(function*() {
    yield* post("/groups", { name: "Keys", ownerName: "Sam" })
    const { text } = yield* post("/groups/keys/invites", { name })
    const path = text.match(/<code id="link">[^<]+(\/join\/[A-Za-z0-9_-]{43})<\/code>/)![1]!
    const { headers } = yield* post(path, { name })
    const cookie = (headers["set-cookie"] ?? "").split(";")[0]!
    assert.match(cookie, /^miniplan_session=[A-Za-z0-9_-]{43}$/)
    return { cookie }
  })

const makeKey = (name: string, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const { status, text } = yield* post("/cli/auth/keys", { name }, headers)
    assert.strictEqual(status, 200)
    const token = tokenOf(text)!
    const { body } = yield* me(token)
    return { token, text, id: body.apiKeyId as string, name: body.apiKeyName as string, accountId: body.accountId as string }
  })

const callApi = (method: "DELETE" | "POST", path: string, token: string) =>
  HttpClient.execute(HttpClientRequest.make(method)(path).pipe(HttpClientRequest.bearerToken(token))).pipe(
    Effect.map(({ status }) => status)
  )

const countKeys = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM api_keys WHERE revoked_at IS NULL`
  return row!.n
})

describe.skipIf(!hasTestDatabase)("the key page for a Member", () => {
  layer(MemberServer)((it) => {
    it.effect("a Member makes, lists and revokes API Keys of their own Account only", () =>
      Effect.gen(function*() {
        const owners = yield* makeKey("owner laptop")
        assert.strictEqual(owners.accountId, "acct_bootstrap")
        const maya = yield* signIn("Maya")
        const jon = yield* signIn("Jon")

        const empty = yield* send("GET", "/cli/auth", maya)
        assert.strictEqual(empty.status, 200)
        assert.notInclude(empty.text, "Active keys")
        assert.notInclude(empty.text, owners.id)

        const mayas = yield* makeKey("builder", maya)
        const jons = yield* makeKey("reviewer", jon)
        assert.strictEqual(new Set([owners.accountId, mayas.accountId, jons.accountId]).size, 3)

        const pages = [
          { keys: yield* send("GET", "/cli/auth", maya), own: mayas },
          { keys: yield* send("GET", "/cli/auth", jon), own: jons },
          { keys: yield* send("GET", "/cli/auth"), own: owners }
        ]
        for (const { keys, own } of pages) {
          for (const key of [mayas, jons, owners]) {
            assert.strictEqual(keys.text.includes(`/cli/auth/keys/${key.id}/revoke`), key === own)
            assert.notInclude(keys.text, key.token)
          }
        }

        for (const id of [jons.id, owners.id, "key_bootstrap"]) {
          assert.strictEqual((yield* post(`/cli/auth/keys/${id}/revoke`, {}, maya)).status, 302)
        }
        assert.strictEqual((yield* post(`/cli/auth/keys/${mayas.id}/revoke`, {})).status, 302)
        for (const token of [mayas.token, jons.token, owners.token, ownerKey]) {
          assert.strictEqual((yield* me(token)).status, 200)
        }

        assert.strictEqual((yield* post(`/cli/auth/keys/${mayas.id}/revoke`, {}, maya)).headers["location"], "/cli/auth")
        assert.strictEqual((yield* me(mayas.token)).status, 401)
        assert.notInclude((yield* send("GET", "/cli/auth", maya)).text, mayas.id)
      }))

    it.effect("an expired, ended, forged or empty session gets 401 and never the owner's keys", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const owners = yield* makeKey("owner desktop")
        const expired = yield* signIn("Priya")
        const priyas = yield* makeKey("old", expired)
        yield* sql`UPDATE web_sessions SET expires_at = now() - interval '1 second' WHERE account_id = ${priyas.accountId}`
        const ended = yield* signIn("Noor")
        yield* post("/groups/sign-out", {}, ended)
        const before = yield* countKeys

        for (const { cookie } of [expired, ended, { cookie: "miniplan_session=forged" }, { cookie: "miniplan_session=" }]) {
          const tries = [
            yield* send("GET", "/cli/auth", { cookie }),
            yield* post("/cli/auth/keys", { name: "Evil" }, { cookie }),
            yield* post(`/cli/auth/keys/${owners.id}/revoke`, {}, { cookie }),
            yield* post(`/cli/auth/keys/${priyas.id}/revoke`, {}, { cookie })
          ]
          for (const { headers, status, text } of tries) {
            assert.strictEqual(status, 401, cookie)
            assert.include(text, "Open your invite link")
            assert.notInclude(text, owners.id)
            assert.notInclude(text, "MP_")
            assert.strictEqual(headers["x-frame-options"], "DENY")
            assert.isUndefined(headers["set-cookie"])
          }
        }
        assert.strictEqual(yield* countKeys, before)
      }))

    it.effect("through a proxy a browser with no session gets 401 and never the owner's keys; a Member's session still works", () =>
      Effect.gen(function*() {
        const owners = yield* makeKey("owner tablet")
        const before = yield* countKeys
        const proxies: ReadonlyArray<Record<string, string>> = [
          { "x-forwarded-for": "100.64.0.9" },
          { "x-forwarded-host": "box.tailnet.ts.net" },
          { "x-real-ip": "100.64.0.9" },
          { forwarded: "for=100.64.0.9" }
        ]
        for (const proxy of proxies) {
          const tries = [
            yield* send("GET", "/cli/auth", proxy),
            yield* post("/cli/auth/keys", { name: "Evil" }, proxy),
            yield* post(`/cli/auth/keys/${owners.id}/revoke`, {}, proxy)
          ]
          for (const { headers, status, text } of tries) {
            assert.strictEqual(status, 401, JSON.stringify(proxy))
            assert.include(text, "Open your invite link")
            assert.notInclude(text, owners.id)
            assert.notInclude(text, "MP_")
            assert.strictEqual(headers["x-frame-options"], "DENY")
          }
        }
        assert.strictEqual(yield* countKeys, before)
        assert.strictEqual((yield* me(owners.token)).status, 200)

        const proxied = { ...(yield* signIn("Rae")), ...proxies[0] }
        const raes = yield* makeKey("phone", proxied)
        assert.notStrictEqual(raes.accountId, "acct_bootstrap")
        const listed = yield* send("GET", "/cli/auth", proxied)
        assert.strictEqual(listed.status, 200)
        assert.include(listed.text, `/cli/auth/keys/${raes.id}/revoke`)
        assert.notInclude(listed.text, owners.id)
      }))

    it.effect("a cross-site POST with a Member's session is refused and changes nothing", () =>
      Effect.gen(function*() {
        const ann = yield* signIn("Ann")
        const key = yield* makeKey("builder", ann)
        const before = yield* countKeys
        const crossSite: ReadonlyArray<Record<string, string>> = [
          { origin: "https://evil.example" },
          { origin: "null" },
          { "sec-fetch-site": "cross-site" }
        ]
        for (const headers of crossSite) {
          for (const path of ["/cli/auth/keys", `/cli/auth/keys/${key.id}/revoke`]) {
            assert.strictEqual((yield* post(path, { name: "Evil" }, { ...ann, ...headers })).status, 403)
          }
        }
        assert.strictEqual(yield* countKeys, before)
        assert.strictEqual((yield* me(key.token)).status, 200)
      }))

    it.effect("a key keeps the name its maker gives it, up to 60 characters, escaped on the page", () =>
      Effect.gen(function*() {
        const lee = yield* signIn("Lee")
        for (const headers of [lee, {}]) {
          assert.include((yield* send("GET", "/cli/auth", headers)).text, "<input name=\"name\" maxlength=\"60\"")
          assert.strictEqual((yield* makeKey("  builder  two ", headers)).name, "builder two")
          assert.strictEqual((yield* makeKey("x".repeat(61), headers)).name, "x".repeat(60))
          for (const none of ["", "   "]) {
            assert.match((yield* makeKey(none, headers)).name, /^CLI · \d{4}-\d{2}-\d{2}$/)
          }
          const risky = yield* makeKey("<img src=x> & \"co\"", headers)
          assert.strictEqual(risky.name, "<img src=x> & \"co\"")
          for (const text of [risky.text, (yield* send("GET", "/cli/auth", headers)).text]) {
            assert.include(text, "&lt;img src=x&gt; &amp; &quot;co&quot;")
            assert.notInclude(text, "<img")
          }
        }
      }))

    it.effect("a Member sees their name and Groups, not My drafts; the Group pages link to CLI setup", () =>
      Effect.gen(function*() {
        const kim = yield* signIn("Kim <b>")
        for (const { text } of [yield* send("GET", "/cli/auth", kim), yield* post("/cli/auth/keys", {}, kim)]) {
          assert.include(text, "Kim &lt;b&gt;</span>")
          assert.include(text, "<a href=\"/groups\">Groups</a>")
          assert.notInclude(text, "/dashboard")
          assert.notInclude(text, "Bootstrap Account")
        }
        const owner = (yield* send("GET", "/cli/auth")).text
        assert.include(owner, "<a href=\"/dashboard\" class=\"\">My drafts</a>")
        assert.include(owner, "Bootstrap Account</span>")

        for (const path of ["/groups", "/groups/keys/people"]) {
          assert.include((yield* send("GET", path, kim)).text, "<a href=\"/cli/auth\">CLI setup</a>")
          assert.notInclude((yield* send("GET", path)).text, "/cli/auth")
        }
      }))

    it.effect("a Draft uploaded with a Member's key is theirs, and another Member cannot change or delete it", () =>
      Effect.gen(function*() {
        const maker = yield* makeKey("builder", yield* signIn("Bo"))
        const other = yield* makeKey("builder", yield* signIn("Eve"))
        const { body: receipt, status } = yield* postUpload({ html: page("Bo's plan") }, maker.token)
        assert.strictEqual(status, 201)
        assert.deepStrictEqual(receipt.account, { id: maker.accountId, name: "Bo" })

        const update = yield* postUpload({ html: page("Eve's plan"), draftId: receipt.draftId }, other.token)
        assert.strictEqual(update.status, 404)
        const disable = `/api/drafts/${receipt.draftId}/disable`
        assert.strictEqual(yield* callApi("POST", disable, other.token), 404)
        assert.strictEqual(yield* callApi("DELETE", `/api/drafts/${receipt.draftId}`, other.token), 404)
        const served = yield* send("GET", `/d/${receipt.draftId}/v/1/raw`)
        assert.strictEqual(served.status, 200)
        assert.include(served.text, "Bo's plan")
        assert.strictEqual(yield* callApi("DELETE", `/api/drafts/${receipt.draftId}`, maker.token), 200)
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

  unitIt("onLoopback needs a loopback Host and no sign of a proxy", () => {
    assert.isTrue(onLoopback({ host: "127.0.0.1:4210" }))
    assert.isTrue(onLoopback({ host: "localhost:3000", "x-forwarded-proto": "http" }))
    assert.isFalse(onLoopback({ host: "box.tail.ts.net:8477" }))
    assert.isFalse(onLoopback({}))
    for (const header of ["x-forwarded-for", "x-forwarded-host", "x-real-ip", "forwarded"]) {
      assert.isFalse(onLoopback({ host: "127.0.0.1:4210", [header]: "100.64.0.9" }), header)
    }
  })

  unitIt("refuses another origin, an opaque origin and a cross-site fetch", () => {
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", origin: "https://evil.example" }, undefined))
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", origin: "null" }, "https://box.tail.ts.net:8477"))
    assert.isFalse(isSameOrigin({ host: "127.0.0.1:4210", "sec-fetch-site": "cross-site" }, undefined))
  })
})
