import { assert, describe as unitDescribe, it as unitIt, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"
import { request as httpRequest } from "node:http"
import { describe } from "vitest"
import { mintApiKey } from "../../src/domain/api-keys.ts"
import { groupSlug } from "../../src/greatplan/domain/groups.ts"
import { hasTestDatabase } from "../helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "../helpers/server.ts"

const publicHost = "plans.example.test"

const { bootstrapKey, layer: TestServer } = testServer(memoryStorage().layer, {
  MINIPLAN_KEY_PAGE: "open",
  MINIPLAN_PUBLIC_BASE_URL: `https://${publicHost}`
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

const api = (method: "GET" | "POST" | "DELETE", path: string, key: string | undefined, body?: unknown) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(
      HttpClientRequest.make(method)(path).pipe(
        key === undefined ? (self) => self : HttpClientRequest.bearerToken(key),
        body === undefined ? (self) => self : HttpClientRequest.bodyText(JSON.stringify(body), "application/json")
      )
    )
    return { status: response.status, body: (yield* response.json) as Record<string, any> }
  })

const share = (group: string, draft: unknown, note?: unknown, key = bootstrapKey) =>
  api("POST", `/api/groups/${encodeURIComponent(group)}/drafts`, key, { draft, note })

const unshare = (group: string, draft: string, key = bootstrapKey) =>
  api("DELETE", `/api/groups/${encodeURIComponent(group)}/drafts/${draft}`, key)

const upload = (title: string, key = bootstrapKey) =>
  postUpload({ html: page(title) }, key).pipe(Effect.map(({ body }) => body.draftId as string))

const groupText = (slug: string) =>
  Effect.gen(function*() {
    const { headers, text } = yield* send("GET", `/groups/${slug}`)
    return headers["location"] === undefined ? text : (yield* send("GET", headers["location"])).text
  })

const listText = (slug: string) =>
  groupText(slug).pipe(Effect.map((text) => text.match(/<div class="lists"[^>]*>(.*?)<\/div>/s)![1]!))

const memberKey = (memberName: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const [member] = yield* sql<{ readonly account_id: string }>`
      SELECT account_id FROM group_members WHERE name = ${memberName}
    `
    return (yield* mintApiKey(member!.account_id, `${memberName}'s agent`)).token
  })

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
        assert.strictEqual(made.headers["location"], "/groups/checkout-b/people")
        const { headers, status, text } = yield* send("GET", "/groups/checkout-b/people")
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
        const owner = yield* send("GET", "/groups/payments/people")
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
        const group = yield* send("GET", "/groups/payments/people", { headers: member })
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
        const { text } = yield* send("GET", "/groups/refusals/people")
        const action = text.match(/action="(\/groups\/refusals\/invites\/[^"]+\/cancel)"/)![1]!
        assert.strictEqual((yield* send("POST", action)).status, 303)
        const expired = yield* invite("refusals", "Priya")
        yield* sql`UPDATE group_invites SET expires_at = now() - interval '1 second' WHERE invitee_name = 'Priya'`
        for (const path of [cancelled, expired, "/join/nothing"]) {
          assert.strictEqual((yield* send("GET", path)).status, 410)
          assert.strictEqual((yield* send("POST", path, { form: { name: "X" } })).status, 410)
        }
        assert.notInclude((yield* send("GET", "/groups/refusals/people")).text, "Priya")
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
          for (const path of ["/groups", "/groups/private", "/groups/private/people"]) {
            const { status, text } = yield* send("GET", path, { headers })
            assert.strictEqual(status, 401)
            assert.include(text, "Open your invite link")
          }
        }
        assert.strictEqual((yield* getWithHost("/groups/private", publicHost)).status, 401)
        assert.strictEqual((yield* getWithHost("/groups/private", "evil.example")).status, 403)
        assert.include((yield* getWithHost("/groups/private", "127.0.0.1:4210")).text, "<h1 title=\"Private\">Private</h1>")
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

    it.effect("sharing a Draft lists it, and sharing it again changes the note and nothing else", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("Share Team")
        const empty = yield* groupText("share-team")
        assert.include(empty, "No Drafts are shared here yet")
        assert.include(empty, "miniplan share &lt;draft&gt; --group share-team")

        const draftId = yield* upload("Launch plan")
        const shared = yield* share("SHARE team", draftId.toUpperCase(), "  Read\n this \u0000 first ")
        assert.deepStrictEqual(shared, {
          status: 200,
          body: {
            ok: true,
            group: { slug: "share-team", name: "Share Team" },
            draft: { draftId, title: "Launch plan" },
            groupUrl: `https://${publicHost}/groups/share-team`
          }
        })
        const rows = sql<{ note: string | null; shared_at: Date }>`SELECT note, shared_at FROM group_drafts WHERE draft_id = ${draftId}`
        const [first] = yield* rows
        assert.strictEqual(first!.note, "Read this first")
        const listed = yield* groupText("share-team")
        assert.notInclude(listed, "No Drafts are shared here yet")
        assert.include(listed, `href="https://${publicHost}/d/${draftId}"`)
        assert.include(listed, "<p>Read this first · Version 1, from Sam, through Bootstrap API Key, ")

        assert.strictEqual((yield* share("share-team", draftId)).status, 200)
        assert.deepStrictEqual(yield* rows, [first!])
        assert.strictEqual((yield* share("share-team", draftId, "Now final")).status, 200)
        assert.deepStrictEqual(yield* rows, [{ note: "Now final", shared_at: first!.shared_at }])
        assert.strictEqual((yield* listText("share-team")).split("Launch plan").length, 2)
        assert.strictEqual((yield* share("share-team", draftId, "")).status, 200)
        assert.deepStrictEqual(yield* rows, [{ note: null, shared_at: first!.shared_at }])
      }))

    it.effect("a Draft can be shared by its Slug, and unsharing takes it out of one Group only", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("Here")
        yield* makeGroup("There")
        const draftId = yield* upload("Both")
        yield* sql`UPDATE drafts SET slug = 'both-plan' WHERE id = ${draftId}`
        assert.strictEqual((yield* share("here", "both-plan")).body.draft.draftId, draftId)
        assert.strictEqual((yield* share("there", draftId)).status, 200)
        assert.include(yield* groupText("here"), `href="https://${publicHost}/d/both-plan"`)
        assert.deepStrictEqual(yield* unshare("Here", "BOTH-PLAN"), { status: 200, body: { ok: true } })
        assert.include(yield* groupText("here"), "No Drafts are shared here yet")
        assert.include(yield* groupText("there"), `href="https://${publicHost}/d/both-plan"`)
        assert.strictEqual((yield* unshare("here", draftId)).status, 200)
      }))

    it.effect("a Group is found by its name whatever the name holds, unless two Groups share that name", () =>
      Effect.gen(function*() {
        const draftId = yield* upload("Names")
        const long = "決済チーム".repeat(12)
        for (const name of ["Web / Mobile 100%", "Équipe Où", long]) {
          assert.strictEqual((yield* makeGroup(name)).status, 303)
          assert.strictEqual((yield* share(name.toUpperCase(), draftId)).body.group?.name, name)
          assert.strictEqual((yield* unshare(name, draftId)).status, 200)
        }
        const twin = (yield* makeGroup("双子")).headers["location"]!.split("/")[2]!
        yield* makeGroup("双子")
        assert.strictEqual((yield* share("双子", draftId)).status, 404)
        assert.strictEqual((yield* share(twin, draftId)).body.group.slug, twin)
      }))

    it.effect("only a Member who owns the Draft can share or unshare it, and 404 does not say why", () =>
      Effect.gen(function*() {
        yield* makeGroup("Guarded")
        yield* makeGroup("Elsewhere")
        yield* join(yield* invite("guarded", "Ola"), "Ola")
        const ola = yield* memberKey("Ola")
        const samDraft = yield* upload("Sam's")
        const olaDraft = yield* upload("Ola's", ola)
        assert.strictEqual((yield* share("guarded", samDraft, "Sam's note")).status, 200)

        const refusal = { status: 404, body: { ok: false, error: "Draft or Group not found." } }
        for (
          const [group, draft, key] of [
            ["guarded", samDraft, ola],
            ["guarded", olaDraft, bootstrapKey],
            ["elsewhere", olaDraft, ola],
            ["no-such-group", samDraft, bootstrapKey],
            ["guarded", "nosuchdraft0", bootstrapKey]
          ] as const
        ) {
          assert.deepStrictEqual(yield* share(group, draft, "taken over", key), refusal)
          assert.deepStrictEqual(yield* unshare(group, draft, key), refusal)
        }
        const text = yield* groupText("guarded")
        assert.include(text, "Sam's note")
        assert.notInclude(text, "Ola's")

        assert.strictEqual((yield* share("guarded", olaDraft, undefined, ola)).status, 200)
        assert.match(yield* groupText("guarded"), /Version 1, from Ola, through Ola's agent, /)
        assert.deepStrictEqual((yield* api("GET", "/api/groups", ola)).body, { groups: [{ slug: "guarded", name: "Guarded" }] })
        const owned = (yield* api("GET", "/api/groups", bootstrapKey)).body.groups as ReadonlyArray<{ slug: string }>
        assert.includeMembers(owned.map(({ slug }) => slug), ["elsewhere", "guarded"])
      }))

    it.effect("a missing or wrong key is 401 on every Group route", () =>
      Effect.gen(function*() {
        for (const key of [undefined, "MP_wrong"]) {
          for (
            const [method, path] of [
              ["GET", "/api/groups"],
              ["POST", "/api/groups/x/drafts"],
              ["DELETE", "/api/groups/x/drafts/y"]
            ] as const
          ) {
            assert.deepStrictEqual(yield* api(method, path, key), {
              status: 401,
              body: { ok: false, error: "Missing or invalid API key." }
            })
          }
        }
      }))

    it.effect("a note has at most 200 characters, and a request without a Draft is 400", () =>
      Effect.gen(function*() {
        yield* makeGroup("Notes")
        const draftId = yield* upload("Noted")
        assert.deepStrictEqual(yield* share("notes", draftId, "x".repeat(201)), {
          status: 400,
          body: { ok: false, error: "A note is at most 200 characters." }
        })
        assert.include(yield* groupText("notes"), "No Drafts are shared here yet")
        assert.strictEqual((yield* share("notes", draftId, "🎉".repeat(200))).status, 200)
        assert.strictEqual((yield* share("notes", draftId, 7)).status, 400)
        for (const draft of [undefined, "", 7]) assert.strictEqual((yield* share("notes", draft)).status, 400)
        assert.strictEqual((yield* api("POST", "/api/groups/notes/drafts", bootstrapKey)).status, 400)
        assert.include(yield* groupText("notes"), "🎉".repeat(200))
      }))

    it.effect("a deleted or disabled Draft leaves the list, and cannot be shared again", () =>
      Effect.gen(function*() {
        yield* makeGroup("Leavers")
        const [kept, deleted, disabled] = yield* Effect.all([upload("Kept"), upload("Deleted one"), upload("Disabled one")])
        for (const draft of [kept, deleted, disabled]) assert.strictEqual((yield* share("leavers", draft)).status, 200)
        assert.strictEqual((yield* api("DELETE", `/api/drafts/${deleted}`, bootstrapKey)).status, 200)
        assert.strictEqual((yield* api("POST", `/api/drafts/${disabled}/disable`, bootstrapKey, {})).status, 200)
        const text = yield* groupText("leavers")
        assert.include(text, "Kept")
        assert.notInclude(text, "Deleted one")
        assert.notInclude(text, "Disabled one")
        for (const draft of [deleted, disabled]) assert.strictEqual((yield* share("leavers", draft)).status, 404)
      }))

    it.effect("the newest Version or share comes first", () =>
      Effect.gen(function*() {
        yield* makeGroup("Order")
        const older = yield* upload("Alpha")
        const newer = yield* upload("Beta")
        yield* share("order", older)
        yield* share("order", newer)
        const titles = listText("order").pipe(Effect.map((text) => text.match(/Alpha 2|Alpha|Beta/g)))
        assert.deepStrictEqual(yield* titles, ["Beta", "Alpha"])
        yield* postUpload({ html: page("Alpha 2"), draftId: older }, bootstrapKey)
        assert.deepStrictEqual(yield* titles, ["Alpha 2", "Beta"])
        assert.include(yield* groupText("order"), "Version 2, from ")
      }))

    it.effect("titles, notes, names and key names are escaped on the page", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* makeGroup("Escapes", "<u>Sam</u>")
        const { token } = yield* mintApiKey("acct_bootstrap", "<s>key</s>")
        const draftId = yield* upload("Plain", token)
        yield* sql`UPDATE drafts SET title = '<img src=x onerror=1>' WHERE id = ${draftId}`
        yield* share("escapes", draftId, "<script>alert(\"1\")</script>")
        const text = yield* groupText("escapes")
        assert.include(text, "&lt;img src=x onerror=1&gt;")
        assert.include(text, "&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt;")
        assert.include(text, "from &lt;u&gt;Sam&lt;/u&gt;, through &lt;s&gt;key&lt;/s&gt;")
        for (const raw of ["<img", "<script>alert", "<u>", "<s>"]) assert.notInclude(text, raw)
      }))
  })
})
