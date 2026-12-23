import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { hasTestDatabase } from "../helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "../helpers/server.ts"

const { bootstrapKey, layer: TestServer } = testServer(memoryStorage().layer, { MINIPLAN_KEY_PAGE: "open" })

type Headers = Record<string, string>

const send = (method: "GET" | "POST", path: string, headers: Headers = {}, form: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const request = HttpClientRequest.make(method)(path).pipe(
      method === "GET"
        ? (self) => self
        : HttpClientRequest.bodyText(new URLSearchParams(form).toString(), "application/x-www-form-urlencoded"),
      HttpClientRequest.setHeaders(headers)
    )
    const response = yield* HttpClient.execute(request)
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

const group = (name: string, ...members: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    yield* send("POST", "/groups", {}, { name, ownerName: "Sam" })
    const slug = name.toLowerCase()
    const people: Array<Headers> = []
    for (const member of members) {
      const { text } = yield* send("POST", `/groups/${slug}/invites`, {}, { name: member })
      const path = text.match(/<code id="link">[^<]+(\/join\/[A-Za-z0-9_-]{43})<\/code>/)![1]!
      const { headers } = yield* send("POST", path, {}, { name: member })
      people.push({ cookie: (headers["set-cookie"] ?? "").split(";")[0]! })
    }
    return people
  })

const upload = (title: string, draftId?: string, body?: string) =>
  postUpload({ html: page(title, body), ...(draftId === undefined ? {} : { draftId }) }, bootstrapKey).pipe(
    Effect.map(({ body }) => body.draftId as string)
  )

const share = (slug: string, draft: string, method: "POST" | "DELETE" = "POST") =>
  HttpClient.execute(
    HttpClientRequest.make(method)(`/api/groups/${slug}/drafts${method === "DELETE" ? `/${draft}` : ""}`).pipe(
      HttpClientRequest.bearerToken(bootstrapKey),
      method === "POST" ? HttpClientRequest.bodyText(JSON.stringify({ draft }), "application/json") : (self) => self
    )
  ).pipe(Effect.map(({ status }) => assert.strictEqual(status, 200)))

const shareNew = (slug: string, ...titles: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const ids: Array<string> = []
    for (const title of titles) {
      const id = yield* upload(title)
      yield* share(slug, id)
      ids.push(id)
    }
    return ids
  })

const opensOn = (slug: string, who?: Headers) =>
  send("GET", `/groups/${slug}`, who).pipe(Effect.map(({ headers }) => headers["location"]?.split("/d/")[1]))

const read = (slug: string, draft: string, version: number | string, who?: Headers) =>
  send("POST", `/groups/${slug}/d/${draft}/read`, who, { version: String(version) }).pipe(
    Effect.map(({ headers, status }) => ({ status, next: headers["location"]?.split("/d/")[1] }))
  )

describe.skipIf(!hasTestDatabase)("the Reader", () => {
  layer(TestServer)((it) => {
    it.effect("opens on the first unread Draft, and reading one goes to the next", () =>
      Effect.gen(function*() {
        const [maya] = yield* group("Order", "Maya")
        const [third, second, first] = yield* shareNew("order", "Third", "Second", "First")
        assert.strictEqual(yield* opensOn("order", maya), first)

        const opened = yield* send("GET", `/groups/order/d/${first}`, maya)
        assert.strictEqual(opened.status, 200)
        assert.include(opened.text, "<h2>3 to read</h2>")
        assert.include(opened.text, "Next: Second")
        assert.include(opened.text, "New to you")
        assert.include(opened.text, `/d/${first}/v/1"`)
        assert.strictEqual(yield* opensOn("order", maya), first)

        assert.deepStrictEqual(yield* read("order", first!, 1, maya), { status: 303, next: second })
        assert.strictEqual(yield* opensOn("order", maya), second)
        assert.deepStrictEqual(yield* read("order", third!, 1, maya), { status: 303, next: second })
        const last = yield* send("GET", `/groups/order/d/${second}`, maya)
        assert.include(last.text, "<h2>1 to read</h2>")
        assert.include(last.text, "Mark as read")
        assert.deepStrictEqual(yield* read("order", second!, 1, maya), { status: 303, next: second })
      }))

    it.effect("a reading counts for one person and one Version", () =>
      Effect.gen(function*() {
        const [maya, jon] = yield* group("Versions", "Maya", "Jon")
        const [other, plan] = yield* shareNew("versions", "Other", "Plan")
        yield* read("versions", plan!, 1, maya)
        assert.strictEqual(yield* opensOn("versions", maya), other)
        assert.strictEqual(yield* opensOn("versions", jon), plan)
        assert.strictEqual(yield* opensOn("versions"), plan)

        yield* upload("Plan", plan, "<p>changed</p>")
        assert.strictEqual(yield* opensOn("versions", maya), plan)
        const { text } = yield* send("GET", `/groups/versions/d/${plan}`, maya)
        assert.include(text, "You read Version 1")
        assert.include((yield* send("GET", `/groups/versions/d/${plan}?view=draft`, maya)).text, `/d/${plan}/v/2"`)
      }))

    it.effect("a Version that arrives while someone reads stays unread, and a reading never goes back", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* group("Meanwhile")
        const [plan] = yield* shareNew("meanwhile", "Plan")
        const reading = sql<{ version_number: number }>`SELECT version_number FROM draft_readings WHERE draft_id = ${plan!}`
        yield* upload("Plan", plan, "<p>two</p>")
        assert.deepStrictEqual(yield* read("meanwhile", plan!, 1), { status: 303, next: plan })
        assert.include((yield* send("GET", `/groups/meanwhile/d/${plan}`)).text, "<h2>1 to read</h2>")

        yield* read("meanwhile", plan!, 2)
        yield* read("meanwhile", plan!, 1)
        assert.deepStrictEqual(yield* reading, [{ version_number: 2 }])

        assert.strictEqual((yield* read("meanwhile", plan!, 99)).status, 303)
        for (const version of ["", "0", "-1", "two", "1e3", "9999999999"]) {
          assert.strictEqual((yield* read("meanwhile", plan!, version)).status, 400)
        }
        assert.deepStrictEqual(yield* reading, [{ version_number: 2 }])
      }))

    it.effect("a Draft in two Groups is read once", () =>
      Effect.gen(function*() {
        yield* group("Left")
        yield* group("Right")
        const [plan] = yield* shareNew("left", "Plan")
        yield* share("right", plan!)
        yield* read("left", plan!, 1)
        assert.include((yield* send("GET", `/groups/right/d/${plan}`)).text, "You have read everything")
      }))

    it.effect("an empty Group, a Group that is all read and a Draft that is gone say so", () =>
      Effect.gen(function*() {
        const [maya] = yield* group("Words", "Maya")
        const empty = yield* send("GET", "/groups/words", maya)
        assert.strictEqual(empty.status, 200)
        assert.include(empty.text, "No Drafts are shared here yet")
        assert.include(empty.text, "miniplan share &lt;draft&gt; --group words")
        assert.notInclude(empty.text, "<iframe")

        const [gone, kept] = yield* shareNew("words", "Gone", "Kept")
        yield* read("words", kept!, 1, maya)
        yield* read("words", gone!, 1, maya)
        const all = yield* send("GET", `/groups/words/d/${yield* opensOn("words", maya)}`, maya)
        assert.include(all.text, "<h2>You have read everything</h2>")
        assert.include(all.text, "All read")
        assert.notInclude(all.text, "to read</h2>")

        yield* share("words", gone!, "DELETE")
        for (const ref of [gone, "nosuchdraft0"]) {
          const missing = yield* send("GET", `/groups/words/d/${ref}`, maya)
          assert.strictEqual(missing.status, 404)
          assert.include(missing.text, "This Draft is no longer here")
          assert.include(missing.text, `/groups/words/d/${kept}`)
          assert.notInclude(missing.text, "<iframe")
          assert.strictEqual((yield* read("words", ref!, 1, maya)).status, 404)
        }
      }))

    it.effect("the list can be asked for again while a Draft stays open", () =>
      Effect.gen(function*() {
        const [maya] = yield* group("Live", "Maya")
        const list = (draft?: string, version = 1) =>
          send("GET", `/groups/live/list${draft === undefined ? "" : `?open=${draft}&version=${version}`}`, maya).pipe(
            Effect.map(({ headers, status, text }) => {
              assert.strictEqual(status, 200)
              assert.strictEqual(headers["cache-control"], "no-store")
              return JSON.parse(text) as { lists: string; foot: string; action: string; all: string }
            })
          )
        assert.strictEqual((yield* list()).lists, "")

        const [plan] = yield* shareNew("live", "Plan")
        assert.include((yield* list(plan)).action, "Mark as read")
        const [other] = yield* shareNew("live", "Other")
        const arrived = yield* list(plan)
        assert.include(arrived.lists, `/groups/live/d/${other}`)
        assert.include(arrived.lists, "<h2>2 to read</h2>")
        assert.include(arrived.action, "Next: Other")
        assert.include(arrived.foot, "id=\"earlier\"")
        assert.strictEqual(arrived.all, "All 2")

        yield* upload("Plan", plan, "<p>two</p>")
        assert.include((yield* list(plan)).action, "name=\"version\" value=\"1\"")
        yield* read("live", plan!, 1, maya)
        const newer = (yield* list(plan)).action
        assert.include(newer, "Read Version 2")
        assert.notInclude(newer, "<form")

        yield* share("live", plan!, "DELETE")
        const gone = yield* list(plan)
        assert.notInclude(gone.lists, plan!)
        assert.notInclude(gone.action, plan!)
        assert.include(gone.action, "Next: Other")
        assert.notInclude(JSON.stringify(yield* list("\"><script>x")), "<script")
      }))

    it.effect("only Members of the Group can open or read, and a cross-site POST changes nothing", () =>
      Effect.gen(function*() {
        const [maya] = yield* group("Inside", "Maya")
        const [eve] = yield* group("Outside", "Eve")
        const [plan] = yield* shareNew("inside", "Plan")
        const path = `/groups/inside/d/${plan}`
        assert.strictEqual((yield* send("GET", path, eve)).status, 404)
        assert.strictEqual((yield* send("GET", "/groups/inside/people", eve)).status, 404)
        assert.strictEqual((yield* read("inside", plan!, 1, eve)).status, 404)
        const proxied = { "x-forwarded-for": "100.64.0.9" }
        assert.strictEqual((yield* send("GET", "/groups/inside/list", eve)).status, 404)
        assert.strictEqual((yield* send("GET", "/groups/inside/list", proxied)).status, 401)
        assert.strictEqual((yield* send("GET", path, proxied)).status, 401)
        assert.strictEqual((yield* read("inside", plan!, 1, proxied)).status, 401)
        assert.strictEqual((yield* read("inside", plan!, 1, { ...maya, origin: "null" })).status, 403)
        assert.include((yield* send("GET", path, maya)).text, "<h2>1 to read</h2>")
      }))

    it.effect("the Draft is framed without access to the page around it, and only this server can be framed", () =>
      Effect.gen(function*() {
        yield* group("Sealed")
        const [plan] = yield* shareNew("sealed", "Plan")
        const { headers, text } = yield* send("GET", `/groups/sealed/d/${plan}`)
        const frame = text.match(/<iframe[^>]*>/)![0]
        assert.include(frame, "sandbox=\"allow-scripts allow-popups allow-popups-to-escape-sandbox\"")
        const policy = headers["content-security-policy"] ?? ""
        assert.include(policy, "frame-src 'self'")
        assert.include(policy, "frame-ancestors 'none'")
      }))
  })
})
