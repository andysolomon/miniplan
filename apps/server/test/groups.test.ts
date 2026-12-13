import { assert, describe as unitDescribe, it as unitIt, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"
import { request as httpRequest } from "node:http"
import { describe } from "vitest"
import { groupSlug } from "../src/domain/groups.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, testServer } from "./helpers/server.ts"

const publicHost = "plans.example.test"

const { layer: TestServer } = testServer(memoryStorage().layer, {
  MINIPLAN_KEY_PAGE: "open",
  POSTPLAN_PUBLIC_BASE_URL: `https://${publicHost}`
})

const remote = { "x-forwarded-proto": "https", "x-forwarded-for": "100.64.0.9" }

const send = (
  method: "GET" | "POST",
  path: string,
  { form, headers = {} }: { form?: Record<string, string>; headers?: Record<string, string> } = {}
) =>
  Effect.gen(function*() {
    const request = HttpClientRequest.make(method)(path).pipe(
      form === undefined
        ? (self) => self
        : HttpClientRequest.bodyText(new URLSearchParams(form).toString(), "application/x-www-form-urlencoded"),
      HttpClientRequest.setHeaders(headers)
    )
    const response = yield* HttpClient.execute(request)
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

const getWithHost = (path: string, host: string) =>
  Effect.gen(function*() {
    const { address } = yield* HttpServer.HttpServer
    if (address._tag === "UnixPathAddress") return yield* Effect.die(new Error("the test server listens on a path"))
    const { port } = address
    return yield* Effect.callback<{ readonly status: number; readonly text: string }>((resume) => {
      httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
        let text = ""
        response.setEncoding("utf8").on("data", (chunk) => (text += chunk))
          .on("end", () => resume(Effect.succeed({ status: response.statusCode ?? 0, text })))
      }).end()
    })
  })

const makeGroup = (name: string, ownerName = "Sam") => send("POST", "/groups", { form: { name, ownerName } })

const invite = (slug: string, name: string) =>
  send("POST", `/groups/${slug}/invites`, { form: { name } }).pipe(
    Effect.map(({ text }) => text.match(/<code id="link">https:\/\/plans\.example\.test(\/join\/[A-Za-z0-9_-]{43})<\/code>/)![1]!)
  )

const cookieFrom = (headers: Record<string, string | undefined>) => (headers["set-cookie"] ?? "").split(";")[0]!

const join = (path: string, name: string) =>
  send("POST", path, { form: { name }, headers: remote }).pipe(
    Effect.map(({ headers }) => ({ ...remote, cookie: cookieFrom(headers) }))
  )

unitDescribe("groupSlug", () => {
  unitIt("makes a path from a name, and an id when no letter survives", () => {
    assert.strictEqual(groupSlug("  Checkout Team! "), "checkout-team")
    assert.strictEqual(groupSlug("Équipe Café"), "equipe-cafe")
    assert.match(groupSlug("決済"), /^[a-z0-9]{12}$/)
  })
})

describe.skipIf(!hasTestDatabase)("Groups", () => {
  layer(TestServer)((it) => {
    it.effect("the owner makes a Group, and a second one by that name is refused", () =>
      Effect.gen(function*() {
        assert.include((yield* send("GET", "/groups")).text, "You have no Groups yet.")
        const made = yield* makeGroup("Checkout <b>")
        assert.strictEqual(made.status, 303)
        assert.strictEqual(made.headers["location"], "/groups/checkout-b")
        const { headers, status, text } = yield* send("GET", "/groups/checkout-b")
        assert.strictEqual(status, 200)
        assert.include(text, "<h1>Checkout &lt;b&gt;</h1>")
        assert.include(text, "Sam")
        assert.include(headers["content-security-policy"] ?? "", "frame-ancestors 'none'")
        assert.strictEqual(headers["referrer-policy"], "same-origin")

        const again = yield* makeGroup("checkout B")
        assert.strictEqual(again.status, 409)
        assert.include(again.text, "is taken")
        assert.include(again.text, "value=\"checkout B\"")
        assert.strictEqual((yield* makeGroup("  ")).status, 400)
        assert.include((yield* send("GET", "/groups")).text, "1 person")
      }))

    it.effect("an invite link signs one person in, and looking at it spends nothing", () =>
      Effect.gen(function*() {
        yield* makeGroup("Payments")
        const path = yield* invite("payments", "Maya")
        const owner = yield* send("GET", "/groups/payments")
        assert.include(owner.text, "Cancel the invite for Maya")
        assert.notInclude(owner.text, path)

        assert.strictEqual((yield* send("GET", path, { headers: remote })).status, 200)
        const look = yield* send("GET", path, { headers: remote })
        assert.include(look.text, "<h1>Join Payments</h1>")
        assert.include(look.text, "value=\"Maya\"")
        assert.strictEqual((yield* send("POST", path, { form: { name: " " }, headers: remote })).status, 400)

        const joined = yield* send("POST", path, { form: { name: "Maya R" }, headers: remote })
        assert.strictEqual(joined.status, 303)
        assert.strictEqual(joined.headers["location"], "/groups/payments")
        const cookie = joined.headers["set-cookie"] ?? ""
        assert.match(cookie, /^miniplan_session=[A-Za-z0-9_-]{43};/)
        for (const flag of ["HttpOnly", "SameSite=Lax", "Secure", "Path=/", "Max-Age=31536000"]) assert.include(cookie, flag)

        const member = { ...remote, cookie: cookieFrom(joined.headers) }
        const group = yield* send("GET", "/groups/payments", { headers: member })
        assert.strictEqual(group.status, 200)
        assert.match(group.text, /<span>Maya R<\/span><span class="dim last">You<\/span>/)
        assert.notInclude(group.text, "Invite someone")
        assert.notInclude((yield* send("GET", "/groups", { headers: member })).text, "Make a Group")

        for (const method of ["GET", "POST"] as const) {
          const used = yield* send(method, path, { form: method === "POST" ? { name: "Eve" } : undefined!, headers: remote })
          assert.strictEqual(used.status, 410)
          assert.include(used.text, "This invite does not work")
        }
        assert.strictEqual((yield* send("GET", path, { headers: member })).headers["location"], "/groups/payments")
      }))

    it.effect("only one of two people can use the same link", () =>
      Effect.gen(function*() {
        yield* makeGroup("Race")
        const path = yield* invite("race", "First")
        const tries = yield* Effect.all(
          ["A", "B", "C"].map((name) => send("POST", path, { form: { name }, headers: remote })),
          { concurrency: "unbounded" }
        )
        assert.deepStrictEqual(tries.map(({ status }) => status).sort(), [303, 410, 410])
        const sql = yield* SqlClient.SqlClient
        const [count] = yield* sql<{ n: number }>`
          SELECT count(*)::int AS n FROM group_members m JOIN groups g ON g.id = m.group_id WHERE g.slug = 'race'
        `
        assert.strictEqual(count!.n, 2)
      }))

    it.effect("a cancelled, expired or unknown invite is refused", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("Refusals")
        const cancelled = yield* invite("refusals", "Jon")
        const { text } = yield* send("GET", "/groups/refusals")
        const action = text.match(/action="(\/groups\/refusals\/invites\/[^"]+\/cancel)"/)![1]!
        assert.strictEqual((yield* send("POST", action)).status, 303)
        const expired = yield* invite("refusals", "Priya")
        yield* sql`UPDATE group_invites SET expires_at = now() - interval '1 second' WHERE invitee_name = 'Priya'`
        for (const path of [cancelled, expired, "/join/nothing"]) {
          assert.strictEqual((yield* send("GET", path)).status, 410)
          assert.strictEqual((yield* send("POST", path, { form: { name: "X" } })).status, 410)
        }
        assert.notInclude((yield* send("GET", "/groups/refusals")).text, "Priya")
      }))

    it.effect("someone in another Group gets 404, and only the owner can invite, cancel or make a Group", () =>
      Effect.gen(function*() {
        yield* makeGroup("Ours")
        yield* makeGroup("Theirs")
        const member = yield* join(yield* invite("theirs", "Kim"), "Kim")
        const other = yield* send("GET", "/groups/ours", { headers: member })
        assert.strictEqual(other.status, 404)
        assert.strictEqual((yield* send("GET", "/groups/none", { headers: member })).text, other.text)
        assert.strictEqual((yield* send("POST", "/groups/ours/invites", { form: { name: "X" }, headers: member })).status, 404)
        for (const path of ["/groups/theirs/invites", "/groups/theirs/invites/x/cancel", "/groups"]) {
          const refused = yield* send("POST", path, { form: { name: "X", ownerName: "Y" }, headers: member })
          assert.strictEqual(refused.status, 403)
        }
      }))

    it.effect("a signed-in person joins a second Group as the same Account, and a repeat invite is not spent", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("One")
        yield* makeGroup("Two")
        const member = yield* join(yield* invite("one", "Lee"), "Lee")
        const second = yield* send("POST", yield* invite("two", "Lee"), { form: { name: "Lee T" }, headers: member })
        assert.strictEqual(second.status, 303)
        assert.isUndefined(second.headers["set-cookie"])
        const { text } = yield* send("GET", "/groups", { headers: member })
        assert.include(text, "/groups/one")
        assert.include(text, "/groups/two")

        const repeat = yield* invite("one", "Lee again")
        assert.strictEqual((yield* send("POST", repeat, { form: { name: "Lee" }, headers: member })).headers["location"], "/groups/one")
        const [row] = yield* sql<{ used_at: Date | null }>`SELECT used_at FROM group_invites WHERE invitee_name = 'Lee again'`
        assert.isNull(row!.used_at)
      }))

    it.effect("without a session, only loopback is the owner", () =>
      Effect.gen(function*() {
        yield* makeGroup("Private")
        const proxied: ReadonlyArray<Record<string, string>> = [
          remote,
          { "x-forwarded-for": "100.64.0.9" },
          { ...remote, cookie: "miniplan_session=forged" }
        ]
        for (const headers of proxied) {
          for (const path of ["/groups", "/groups/private"]) {
            const { status, text } = yield* send("GET", path, { headers })
            assert.strictEqual(status, 401)
            assert.include(text, "Open your invite link")
          }
        }
        assert.strictEqual((yield* getWithHost("/groups/private", publicHost)).status, 401)
        assert.strictEqual((yield* getWithHost("/groups/private", "evil.example")).status, 403)
        assert.include((yield* getWithHost("/groups/private", "127.0.0.1:4210")).text, "<h1>Private</h1>")
      }))

    it.effect("a cross-site POST is refused and changes nothing", () =>
      Effect.gen(function*() {
        yield* makeGroup("Cross")
        const path = yield* invite("cross", "Ann")
        const crossSite: ReadonlyArray<Record<string, string>> = [
          { origin: "https://evil.example" },
          { origin: "null" },
          { "sec-fetch-site": "cross-site" }
        ]
        for (const headers of crossSite) {
          for (const target of ["/groups", "/groups/cross/invites", "/groups/sign-out", path]) {
            const refused = yield* send("POST", target, { form: { name: "Evil", ownerName: "Evil" }, headers })
            assert.strictEqual(refused.status, 403)
          }
        }
        assert.strictEqual((yield* send("GET", path)).status, 200)
        assert.notInclude((yield* send("GET", "/groups")).text, "Evil")
      }))

    it.effect("signing out ends the session, not only the cookie", () =>
      Effect.gen(function*() {
        yield* makeGroup("Leaving")
        const member = yield* join(yield* invite("leaving", "Noor"), "Noor")
        assert.strictEqual((yield* send("GET", "/groups/leaving", { headers: member })).status, 200)
        const out = yield* send("POST", "/groups/sign-out", { headers: member })
        assert.strictEqual(out.status, 303)
        assert.match(out.headers["set-cookie"] ?? "", /^miniplan_session=;.*Max-Age=0/)
        assert.strictEqual((yield* send("GET", "/groups/leaving", { headers: member })).status, 401)
      }))

    it.effect("tokens are stored as hashes, and an oversized form is not read", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("Secrets")
        const path = yield* invite("secrets", "Bo")
        const token = path.slice("/join/".length)
        const stored = JSON.stringify(yield* sql`SELECT * FROM group_invites`)
        assert.notInclude(stored, token)
        assert.strictEqual((yield* send("POST", path, { form: { name: "x".repeat(20_000) }, headers: remote })).status, 400)
        const long = yield* send("POST", path, { form: { name: "y".repeat(200) }, headers: remote })
        assert.strictEqual(long.status, 303)
        const [row] = yield* sql<{ n: number }>`SELECT max(length(name))::int AS n FROM group_members`
        assert.strictEqual(row!.n, 60)
      }))
  })
})
