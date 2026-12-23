import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import { createHash } from "node:crypto"
import { describe } from "vitest"
import { mintApiKey } from "../src/domain/api-keys.ts"
import { deleteDraft } from "../src/domain/drafts.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { failPutMarker, memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const storage = memoryStorage()
const { bootstrapKey, layer: TestServer } = testServer(storage.layer)
const upload = (body: unknown, key = bootstrapKey) => postUpload(body, key)
const uploadWithKey = (uploadKey: string, body: unknown, key = bootstrapKey) =>
  postUpload(body, key, { "Idempotency-Key": uploadKey })
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

const counts = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* sql<{ readonly drafts: number; readonly versions: number; readonly events: number }>`
    SELECT (SELECT count(*)::int FROM drafts) AS drafts,
           (SELECT count(*)::int FROM draft_versions) AS versions,
           (SELECT count(*)::int FROM upload_events) AS events
  `
  return row!
})

describe.skipIf(!hasTestDatabase)("POST /api/uploads", () => {
  layer(TestServer)((it) => {
    it.effect("a page that fails the HTML Policy returns 422 with its Issues and stores nothing", () =>
      Effect.gen(function*() {
        const before = yield* counts
        const objects = storage.objects.size
        const { body, status } = yield* upload({ html: page("Bad", "<form></form>") })
        assert.strictEqual(status, 422)
        assert.deepStrictEqual(Object.keys(body), ["ok", "errors", "warnings", "issues"])
        assert.strictEqual(body.ok, false)
        assert.deepStrictEqual(body.issues.map((issue: any) => issue.code), ["blocked-tag"])
        assert.strictEqual(body.errors.length, 1)
        assert.deepStrictEqual(yield* counts, before)
        assert.strictEqual(storage.objects.size, objects)
      }))

    it.effect("one valid page creates a Draft with a 12-character id and Version 1, and returns the Receipt", () =>
      Effect.gen(function*() {
        const html = page("First plan")
        const { body, status } = yield* upload({ html, filename: "plan.html" })
        assert.strictEqual(status, 201)
        assert.deepStrictEqual(Object.keys(body), [
          "ok",
          "created",
          "unchanged",
          "draftId",
          "slug",
          "versionId",
          "versionNumber",
          "title",
          "requestId",
          "contentHash",
          "totalBytes",
          "account",
          "publicUrl",
          "rawUrl",
          "versionUrl",
          "warnings"
        ])
        assert.match(body.draftId, /^[0-9a-z]{12}$/)
        assert.match(body.versionId, /^[0-9a-zA-Z]{20}$/)
        const base = body.publicUrl.slice(0, body.publicUrl.indexOf("/d/"))
        assert.deepInclude(body, {
          ok: true,
          created: true,
          unchanged: false,
          slug: null,
          versionNumber: 1,
          title: "First plan",
          requestId: null,
          contentHash: sha256(html),
          totalBytes: Buffer.byteLength(html),
          account: { id: "acct_bootstrap", name: "Bootstrap Account" },
          publicUrl: `${base}/d/${body.draftId}`,
          rawUrl: `${base}/d/${body.draftId}/raw`,
          versionUrl: `${base}/d/${body.draftId}/v/1`,
          warnings: []
        })
        assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)

        const sql = yield* SqlClient.SqlClient
        const versions = yield* sql<{ readonly object_key: string; readonly version_number: number }>`
          SELECT object_key, version_number FROM draft_versions WHERE draft_id = ${body.draftId}
        `
        assert.deepStrictEqual(versions, [{
          object_key: `drafts/${body.draftId}/versions/${body.versionId}.html`,
          version_number: 1
        }])
        assert.strictEqual(storage.objects.get(versions[0]!.object_key), html)
      }))

    it.effect("identical content again keeps Version 1 and creates no row", () =>
      Effect.gen(function*() {
        const html = page("Retry me")
        const first = yield* upload({ html })
        const before = yield* counts
        const again = yield* upload({ html, draftId: first.body.draftId })
        assert.strictEqual(again.status, 200)
        assert.deepInclude(again.body, {
          created: false,
          unchanged: true,
          draftId: first.body.draftId,
          versionId: first.body.versionId,
          versionNumber: 1
        })
        assert.deepStrictEqual(yield* counts, before)

        const sql = yield* SqlClient.SqlClient
        const [rows] = yield* sql<{ readonly n: number }>`
          SELECT count(*)::int AS n FROM draft_versions WHERE draft_id = ${first.body.draftId}
        `
        assert.strictEqual(rows!.n, 1)
      }))

    it.effect("changed content to the same Draft makes Version 2", () =>
      Effect.gen(function*() {
        const first = yield* upload({ html: page("Before") })
        const second = yield* upload({ html: page("After"), draftId: first.body.draftId })
        assert.strictEqual(second.status, 200)
        assert.deepInclude(second.body, {
          created: false,
          unchanged: false,
          draftId: first.body.draftId,
          versionNumber: 2,
          title: "After"
        })
        assert.notStrictEqual(second.body.versionId, first.body.versionId)
        assert.isTrue(second.body.versionUrl.endsWith(`/d/${first.body.draftId}/v/2`))
      }))

    it.effect("two changed uploads to one Draft at the same time become Versions 2 and 3", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        for (let round = 1; round <= 10; round++) {
          const first = yield* upload({ html: page(`Race ${round} v1`) })
          const draftId = first.body.draftId
          const results = yield* Effect.all([
            upload({ html: page(`Race ${round} A`), draftId }),
            upload({ html: page(`Race ${round} B`), draftId })
          ], { concurrency: 2 })
          assert.deepStrictEqual(results.map((result) => result.status), [200, 200], `round ${round}`)
          assert.deepStrictEqual(results.map((result) => result.body.versionNumber).sort(), [2, 3], `round ${round}`)

          const numbers = yield* sql<{ readonly version_number: number }>`
            SELECT version_number FROM draft_versions WHERE draft_id = ${draftId} ORDER BY version_number
          `
          assert.deepStrictEqual(numbers.map((row) => row.version_number), [1, 2, 3], `round ${round}`)
        }
      }))

    it.effect("the same first upload again with its Idempotency-Key gets the first reply and stores nothing", () =>
      Effect.gen(function*() {
        const html = page("Lost reply")
        const first = yield* uploadWithKey("lost-reply", { html })
        const before = yield* counts
        const again = yield* uploadWithKey("lost-reply", { html })
        assert.deepStrictEqual([first.status, again.status], [201, 201])
        assert.deepStrictEqual(again.body, first.body)
        assert.deepStrictEqual(yield* counts, before)
      }))

    it.effect("an edited Page with the Idempotency-Key of a lost first upload is Version 2 of the Draft it made", () =>
      Effect.gen(function*() {
        const first = yield* uploadWithKey("edited-retry", { html: page("Before the edit") })
        const before = yield* counts
        const again = yield* uploadWithKey("edited-retry", { html: page("After the edit") })
        assert.strictEqual(again.status, 200)
        assert.deepInclude(again.body, {
          created: false,
          unchanged: false,
          draftId: first.body.draftId,
          versionNumber: 2,
          title: "After the edit"
        })
        assert.deepStrictEqual(yield* counts, {
          drafts: before.drafts,
          versions: before.versions + 1,
          events: before.events + 1
        })
        const third = yield* uploadWithKey("edited-retry", { html: page("After the edit") })
        assert.deepInclude(third.body, { created: false, unchanged: true, versionNumber: 2 })
      }))

    it.effect("a retry that arrives while the first upload is still being stored lands on the same Draft", () =>
      Effect.gen(function*() {
        for (let round = 1; round <= 10; round++) {
          const before = yield* counts
          const same = { html: page(`Overlap ${round}`) }
          const twins = yield* Effect.all([
            uploadWithKey(`overlap-same-${round}`, same),
            uploadWithKey(`overlap-same-${round}`, same)
          ], { concurrency: 2 })
          assert.deepStrictEqual(twins.map((result) => result.status), [201, 201], `round ${round}`)
          assert.deepStrictEqual(twins[0].body, twins[1].body, `round ${round}`)

          const edited = yield* Effect.all([
            uploadWithKey(`overlap-edited-${round}`, { html: page(`Overlap ${round} A`) }),
            uploadWithKey(`overlap-edited-${round}`, { html: page(`Overlap ${round} B`) })
          ], { concurrency: 2 })
          assert.deepStrictEqual(edited.map((result) => result.status).sort(), [200, 201], `round ${round}`)
          assert.deepStrictEqual(edited.map((result) => result.body.versionNumber).sort(), [1, 2], `round ${round}`)
          assert.strictEqual(edited[0].body.draftId, edited[1].body.draftId, `round ${round}`)

          assert.deepStrictEqual(yield* counts, {
            drafts: before.drafts + 2,
            versions: before.versions + 3,
            events: before.events + 3
          }, `round ${round}`)
        }
      }))

    it.effect("an Idempotency-Key belongs to its Account: the same key on another Account makes that Account's Draft", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO accounts (id, name) VALUES ('acct_same_key', 'Same key')`
        const other = yield* mintApiKey("acct_same_key", "other")
        const html = page("One key, two Accounts")
        const mine = yield* uploadWithKey("shared-key", { html })
        const theirs = yield* uploadWithKey("shared-key", { html }, other.token)
        assert.deepStrictEqual([mine.status, theirs.status], [201, 201])
        assert.notStrictEqual(theirs.body.draftId, mine.body.draftId)
        assert.strictEqual(theirs.body.account.id, "acct_same_key")
      }))

    it.effect("a retry after its Draft was deleted makes a new Draft, and leaves the deleted one deleted", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const html = page("Deleted before the retry")
        const first = yield* uploadWithKey("deleted-first", { html })
        assert.isTrue(yield* deleteDraft("acct_bootstrap", first.body.draftId))
        const again = yield* uploadWithKey("deleted-first", { html })
        assert.strictEqual(again.status, 201)
        assert.notStrictEqual(again.body.draftId, first.body.draftId)
        const [old] = yield* sql<{ readonly deleted: boolean }>`
          SELECT deleted_at IS NOT NULL AS deleted FROM drafts WHERE id = ${first.body.draftId}
        `
        assert.isTrue(old!.deleted)
      }))

    it.effect("a Draft id wins over an Idempotency-Key, and an unknown Draft id is still 404", () =>
      Effect.gen(function*() {
        const keyed = yield* uploadWithKey("not-this-one", { html: page("Keyed") })
        const named = yield* upload({ html: page("Named") })
        const updated = yield* uploadWithKey("not-this-one", { html: page("Named again"), draftId: named.body.draftId })
        assert.deepInclude(updated.body, { created: false, draftId: named.body.draftId, versionNumber: 2 })
        const missing = yield* uploadWithKey("not-this-one", { html: page("Nowhere"), draftId: "zzzzzzzzzzzz" })
        assert.strictEqual(missing.status, 404)
        const still = yield* uploadWithKey("not-this-one", { html: page("Keyed") })
        assert.deepStrictEqual(still.body, keyed.body)
      }))

    it.effect("uploads without an Idempotency-Key, or with an empty one, each make a Draft, as upstream's do", () =>
      Effect.gen(function*() {
        const html = page("No key")
        const results = [yield* upload({ html }), yield* upload({ html }), yield* uploadWithKey(" ", { html })]
        assert.deepStrictEqual(results.map((result) => result.status), [201, 201, 201])
        assert.strictEqual(new Set(results.map((result) => result.body.draftId)).size, 3)
      }))

    it.effect("an Idempotency-Key over 200 characters is refused with 400 and stores nothing", () =>
      Effect.gen(function*() {
        const before = yield* counts
        const { body, status } = yield* uploadWithKey("k".repeat(201), { html: page("Long key") })
        assert.strictEqual(status, 400)
        assert.deepStrictEqual(body, { ok: false, error: "Idempotency-Key is at most 200 characters." })
        assert.deepStrictEqual(yield* counts, before)
        assert.strictEqual((yield* uploadWithKey("k".repeat(200), { html: page("Long key") })).status, 201)
      }))

    it.effect("an unknown Draft id returns 404 and stores nothing", () =>
      Effect.gen(function*() {
        const before = yield* counts
        const { body, status } = yield* upload({ html: page("Nowhere"), draftId: "zzzzzzzzzzzz" })
        assert.strictEqual(status, 404)
        assert.deepStrictEqual(body, { ok: false, error: "Draft not found." })
        assert.deepStrictEqual(yield* counts, before)
      }))

    it.effect("another Account's Draft cannot be updated", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO accounts (id, name) VALUES ('acct_other', 'Other')`
        const other = yield* mintApiKey("acct_other", "other")
        const mine = yield* upload({ html: page("Mine") })

        const { body, status } = yield* upload({ html: page("Theirs"), draftId: mine.body.draftId }, other.token)
        assert.strictEqual(status, 404)
        assert.deepStrictEqual(body, { ok: false, error: "Draft not found." })
        const [version] = yield* sql<{ readonly n: number }>`
          SELECT count(*)::int AS n FROM draft_versions WHERE draft_id = ${mine.body.draftId}
        `
        assert.strictEqual(version!.n, 1)
      }))

    it.effect("the description and the Provenance fields are stored on the Draft, Version and event", () =>
      Effect.gen(function*() {
        const metadata = {
          gitBranch: "feat/W-000005",
          gitCommitSha: "abc123",
          gitCommitSubject: "feat: upload",
          gitDirty: true,
          repoOrg: "andysolomon",
          repoName: "miniplan",
          repoHost: "github.com",
          ciRunUrl: "https://ci.example/run/1",
          ciActor: "robot",
          cliVersion: "0.0.6"
        }
        const { body } = yield* upload({
          html: page("Provenance", "<p>x</p><img src=\"https://images.example.com/a.png\" alt=\"\">"),
          filename: "plan.html",
          description: "  A plan with provenance  ",
          metadata
        })

        const sql = yield* SqlClient.SqlClient
        const [draft] = yield* sql`
          SELECT title, description, repo_org, repo_name, repo_host, current_version_id
          FROM drafts WHERE id = ${body.draftId}
        `
        assert.deepStrictEqual(draft, {
          title: "Provenance",
          description: "A plan with provenance",
          repo_org: "andysolomon",
          repo_name: "miniplan",
          repo_host: "github.com",
          current_version_id: body.versionId
        })

        const [version] = yield* sql`
          SELECT created_by_api_key_id, cli_version, git_branch, git_commit_sha, git_commit_subject, git_dirty,
                 original_filename, has_inline_script, external_image_hosts, ci_run_url, ci_actor, page_count,
                 user_agent IS NOT NULL AS has_user_agent, source_ip IS NOT NULL AS has_source_ip
          FROM draft_versions WHERE id = ${body.versionId}
        `
        assert.deepStrictEqual(version, {
          created_by_api_key_id: "key_bootstrap",
          cli_version: "0.0.6",
          git_branch: "feat/W-000005",
          git_commit_sha: "abc123",
          git_commit_subject: "feat: upload",
          git_dirty: true,
          original_filename: "plan.html",
          has_inline_script: false,
          external_image_hosts: ["images.example.com"],
          ci_run_url: "https://ci.example/run/1",
          ci_actor: "robot",
          page_count: 1,
          has_user_agent: true,
          has_source_ip: true
        })

        const [event] = yield* sql`
          SELECT event_type, api_key_id, metadata_json FROM upload_events WHERE draft_version_id = ${body.versionId}
        `
        assert.deepStrictEqual(event, { event_type: "draft.created", api_key_id: "key_bootstrap", metadata_json: metadata })
      }))

    it.effect("two uploads that name one new Slug at the same time become Versions 1 and 2 of one Draft", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO accounts (id, name, flags) VALUES ('acct_racer', 'Racer', ARRAY['custom-urls'])`
        const { token } = yield* mintApiKey("acct_racer", "racer")
        for (let round = 1; round <= 10; round++) {
          const slug = `race-plan-${round}`
          const results = yield* Effect.all([
            upload({ html: page(`Slug race ${round} A`), slug }, token),
            upload({ html: page(`Slug race ${round} B`), slug }, token)
          ], { concurrency: 2 })
          assert.deepStrictEqual(results.map((result) => result.status).sort(), [200, 201], `round ${round}`)
          assert.deepStrictEqual(results.map((result) => result.body.versionNumber).sort(), [1, 2], `round ${round}`)
          assert.strictEqual(results[0].body.draftId, results[1].body.draftId, `round ${round}`)
          assert.deepStrictEqual(results.map((result) => result.body.slug), [slug, slug], `round ${round}`)
        }
      }))

    it.effect("two Accounts that name one new Slug at the same time: one gets it, the other is told whose it is", () =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* sql`
          INSERT INTO accounts (id, name, flags)
          VALUES ('acct_left', 'Left', ARRAY['custom-urls']), ('acct_right', 'Right', ARRAY['custom-urls'])
        `
        const left = yield* mintApiKey("acct_left", "left")
        const right = yield* mintApiKey("acct_right", "right")
        for (let round = 1; round <= 10; round++) {
          const slug = `rival-plan-${round}`
          const results = yield* Effect.all([
            upload({ html: page(`Rival ${round} A`), slug }, left.token),
            upload({ html: page(`Rival ${round} B`), slug }, right.token)
          ], { concurrency: 2 })
          assert.deepStrictEqual(results.map((result) => result.status).sort(), [201, 409], `round ${round}`)
          assert.deepStrictEqual(
            results.find((result) => result.status === 409)!.body,
            { ok: false, error: `The custom URL "${slug}" belongs to another account.` },
            `round ${round}`
          )
        }
      }))

    it.effect("a Slug without the custom-urls Flag is refused with 403 before anything is stored", () =>
      Effect.gen(function*() {
        const before = yield* counts
        const { body, status } = yield* upload({ html: page("Slugged"), slug: "my-plan" })
        assert.strictEqual(status, 403)
        assert.deepStrictEqual(body, {
          ok: false,
          error: "Custom URLs are not enabled for this account. Upload without --slug."
        })
        assert.deepStrictEqual(yield* counts, before)
      }))

    it.effect("a failed put leaves no Draft or Version row", () =>
      Effect.gen(function*() {
        const before = yield* counts
        const { body, status } = yield* upload({ html: page("Broken storage", `<p>x</p>${failPutMarker}`) })
        assert.strictEqual(status, 500)
        assert.deepStrictEqual(body, { ok: false, error: "Internal server error." })
        assert.deepStrictEqual(yield* counts, before)
      }))
  })
})
