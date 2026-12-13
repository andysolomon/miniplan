import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { describe } from "vitest"
import { hasTestDatabase } from "./helpers/database.ts"
import { get, memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const storage = memoryStorage()
const { bootstrapKey, layer: TestServer } = testServer(storage.layer)
const upload = (body: unknown) => postUpload(body, bootstrapKey)

const report = (details = page("Details")) => [
  { path: "details.html", html: details },
  { path: "docs/index.html", html: page("Docs") },
  { path: "index.html", html: page("Report", "<a href=\"details\">details</a> <a href=\"docs/\">docs</a>") }
]

const versionCount = (draftId: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly n: number }>`
      SELECT count(*)::int AS n FROM draft_versions WHERE draft_id = ${draftId}
    `
    return row!.n
  })

const pageRows = (versionId: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly path: string }>`
      SELECT path FROM draft_pages WHERE draft_version_id = ${versionId} ORDER BY path
    `
    return rows.map((row) => row.path)
  })

describe.skipIf(!hasTestDatabase)("multi-page Drafts", () => {
  layer(TestServer)((it) => {
    it.effect("a folder makes one Version whose Receipt lists every Page, with draft_pages rows for all but index.html", () =>
      Effect.gen(function*() {
        const { body, status } = yield* upload({ files: report() })
        assert.strictEqual(status, 201)
        assert.strictEqual(body.versionNumber, 1)
        assert.strictEqual(body.title, "Report")
        assert.isTrue(body.versionUrl.endsWith(`/d/${body.draftId}/v/1/`))
        assert.deepStrictEqual(body.pages, [
          { path: "details.html", url: `${body.publicUrl}/details.html` },
          { path: "docs/index.html", url: `${body.publicUrl}/docs/index.html` },
          { path: "index.html", url: `${body.publicUrl}/index.html` }
        ])
        assert.strictEqual(yield* versionCount(body.draftId), 1)
        assert.deepStrictEqual(yield* pageRows(body.versionId), ["details.html", "docs/index.html"])
      }))

    it.effect("a Page is served by file name, by clean URL and as a directory index", () =>
      Effect.gen(function*() {
        const files = report()
        const { body } = yield* upload({ files })
        const root = `/d/${body.draftId}`
        const html = (path: string) => files.find((file) => file.path === path)!.html
        for (
          const [url, path] of [
            [`${root}/`, "index.html"],
            [`${root}/index.html`, "index.html"],
            [`${root}/details.html`, "details.html"],
            [`${root}/details`, "details.html"],
            [`${root}/docs/`, "docs/index.html"],
            [`${root}/docs/index.html`, "docs/index.html"]
          ] as const
        ) {
          const response = yield* get(url)
          assert.strictEqual(response.status, 200, url)
          assert.strictEqual(response.text, html(path), url)
        }
      }))

    it.effect("a directory without its slash redirects to it, keeping the query", () =>
      Effect.gen(function*() {
        const { body } = yield* upload({ files: report() })
        const root = `/d/${body.draftId}`
        for (
          const [from, to] of [
            [`${root}/docs`, `${root}/docs/`],
            [`${root}/docs?x=1`, `${root}/docs/?x=1`],
            [`${root}/v/1/docs`, `${root}/v/1/docs/`],
            [`${root}/raw/`, `${root}/raw`]
          ]
        ) {
          const response = yield* get(from!)
          assert.strictEqual(response.status, 302, from)
          assert.strictEqual(response.headers.location, to, from)
        }
      }))

    it.effect("v/1 pins the Version after Version 2 changes details.html", () =>
      Effect.gen(function*() {
        const before = page("Details before")
        const after = page("Details after")
        const first = yield* upload({ files: report(before) })
        const second = yield* upload({ files: report(after), draftId: first.body.draftId })
        assert.strictEqual(second.body.versionNumber, 2)
        const root = `/d/${first.body.draftId}`
        assert.strictEqual((yield* get(`${root}/v/1/details`)).text, before)
        assert.strictEqual((yield* get(`${root}/v/1/details.html`)).text, before)
        assert.strictEqual((yield* get(`${root}/v/2/details`)).text, after)
        const current = yield* get(`${root}/details`)
        assert.strictEqual(current.text, after)
        assert.strictEqual(current.headers["x-postplan-draft-version"], "2")
      }))

    it.effect("changing one Page makes a new Version; changing nothing, or only the order, does not", () =>
      Effect.gen(function*() {
        const first = yield* upload({ files: report() })
        const draftId = first.body.draftId
        assert.strictEqual(yield* versionCount(draftId), 1)

        const same = yield* upload({ files: report().reverse(), draftId })
        assert.deepInclude(same.body, { unchanged: true, versionNumber: 1, contentHash: first.body.contentHash })
        assert.strictEqual(yield* versionCount(draftId), 1)

        const changed = yield* upload({ files: report(page("Details, edited")), draftId })
        assert.deepInclude(changed.body, { unchanged: false, versionNumber: 2 })
        assert.notStrictEqual(changed.body.contentHash, first.body.contentHash)
        assert.strictEqual(yield* versionCount(draftId), 2)
      }))

    it.effect("a folder without index.html is refused with 422 and upstream's error", () =>
      Effect.gen(function*() {
        const files = report().filter((file) => file.path !== "index.html")
        const { body, status } = yield* upload({ files })
        assert.strictEqual(status, 422)
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.errors, ["Uploads need an index.html page."])
        assert.deepStrictEqual(body.issues, [
          { level: "error", code: "missing-index", message: "Uploads need an index.html page.", count: 1 }
        ])
      }))

    it.effect("51 Pages are refused with 422 and nothing is stored", () =>
      Effect.gen(function*() {
        const objects = storage.objects.size
        const files = [
          { path: "index.html", html: page("Many") },
          ...Array.from({ length: 50 }, (_, i) => ({ path: `p${i}.html`, html: page(`Page ${i}`) }))
        ]
        const { body, status } = yield* upload({ files })
        assert.strictEqual(status, 422)
        assert.deepStrictEqual(body.errors, ["Upload has 51 pages; the limit is 50."])
        assert.strictEqual(storage.objects.size, objects)

        const fifty = yield* upload({ files: files.slice(0, 50) })
        assert.strictEqual(fifty.status, 201)
        assert.strictEqual(fifty.body.pages.length, 50)
      }))

    it.effect("a Page that takes too much work to check is refused with 422, and the next upload is served", () =>
      Effect.gen(function*() {
        const attributes = Array.from({ length: 100_000 }, (_, at) => `a${at}`).join(" ")
        const files = [
          { path: "index.html", html: page("Report") },
          { path: "wide.html", html: `<title>Wide</title><div ${attributes}>` }
        ]
        const started = performance.now()
        const { body, status } = yield* upload({ files })
        assert.isBelow(performance.now() - started, 3000)
        assert.strictEqual(status, 422)
        assert.deepStrictEqual(body.issues.map((issue: any) => [issue.path, issue.code]), [["wide.html", "too-complex"]])
        assert.strictEqual((yield* upload({ files: files.slice(0, 1) })).status, 201)
      }))

    it.effect("Pages over the combined HTML limit are refused with 422, though each is under it", () =>
      Effect.gen(function*() {
        const filler = "x".repeat(2.5 * 1024 * 1024)
        const files = [
          { path: "index.html", html: page("Big", `<p>${filler}</p>`) },
          { path: "more.html", html: page("More", `<p>${filler}</p>`) }
        ]
        const { body, status } = yield* upload({ files })
        assert.strictEqual(status, 422)
        assert.deepStrictEqual(body.issues.map((issue: any) => issue.code), ["too-large"])
        assert.match(body.errors[0], /the limit for this upload is 4194304 bytes \(4 MiB\)/)
      }))
  })
})
