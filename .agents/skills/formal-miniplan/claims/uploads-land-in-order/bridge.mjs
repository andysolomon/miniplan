#!/usr/bin/env node
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const root = process.env.CODE_ROOT
const server = join(root, "apps/server")
const adminUrl = process.env.TEST_DATABASE_URL ?? ""
if (adminUrl === "") {
  console.error("TEST_DATABASE_URL is not set: start Postgres with ./scripts/test-db.sh and export what it prints")
  process.exit(2)
}
registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier, context.parentURL === import.meta.url
      ? { ...context, parentURL: pathToFileURL(join(server, "package.json")).href }
      : context)
})
const load = (path) => import(pathToFileURL(join(server, path)).href)

const Effect = await import("effect/Effect")
const Layer = await import("effect/Layer")
const ManagedRuntime = await import("effect/ManagedRuntime")
const Option = await import("effect/Option")
const Redacted = await import("effect/Redacted")
const { SqlClient } = await import("effect/sql")
const { PgClient } = await import("@effect/sql-pg")
const { layerUrl } = await load("src/db/client.ts")
const { runMigrations } = await load("src/db/migrations.ts")
const { storeUpload } = await load("src/domain/uploads.ts")
const { deleteDraft } = await load("src/domain/drafts.ts")
const { validateUpload } = await load("src/policy/html-policy.ts")
const { DraftStorage } = await load("src/storage/DraftStorage.ts")

const stepMs = Number(process.env.STEP_MS ?? 3000)
const waitMs = Number(process.env.WAIT_MS ?? 400)
const workerCount = Number(process.env.WORKERS ?? 4)
const admin = ManagedRuntime.make(PgClient.layer({ url: Redacted.make(adminUrl) }))
const adminSql = (build) => admin.runPromise(Effect.gen(function*() { return yield* build(yield* SqlClient.SqlClient) }))
const databases = Array.from({ length: workerCount }, () => `formal_uploads_${randomBytes(5).toString("hex")}`)
const dropDatabases = () =>
  Promise.all(databases.map((name) => adminSql((sql) => sql`DROP DATABASE IF EXISTS ${sql(name)} WITH (FORCE)`).catch(() => undefined)))
let closing = false
const closeAndExit = async (code) => {
  closing = true
  await dropDatabases()
  process.exit(code)
}
process.on("SIGTERM", () => void closeAndExit(143))
const crashed = (error) => {
  if (closing) return
  console.error(error)
  void closeAndExit(2)
}
process.on("uncaughtException", crashed)
process.on("unhandledRejection", crashed)
const storage = Layer.succeed(DraftStorage, DraftStorage.of({
  put: () => Effect.void,
  get: () => Effect.succeed(Option.none()),
  check: Effect.void
}))
const makeWorker = async (name) => {
  await adminSql((sql) => sql`CREATE DATABASE ${sql(name)}`)
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const runtime = ManagedRuntime.make(Layer.merge(layerUrl(Redacted.make(url.toString())), storage))
  const run = (effect) => runtime.runPromise(effect)
  const query = (build) => run(Effect.gen(function*() { return yield* build(yield* SqlClient.SqlClient) }))
  await run(runMigrations)
  await query((sql) => sql`INSERT INTO accounts (id, name) VALUES (${account}, 'Formal')`)
  await query((sql) => sql`INSERT INTO api_keys (id, account_id, name, key_hash) VALUES (${key.id}, ${account}, 'formal', 'formal')`)
  return { runtime, run, query }
}

const account = "acct_formal"
const key = { id: "key_formal", name: "formal", accountId: account, accountName: "Formal", flags: ["custom-urls"] }
const page = (content) => `<!doctype html>\n<html>\n<head><title>Plan ${content}</title></head>\n<body>\n<p>${content}</p>\n</body>\n</html>\n`
const validations = Object.fromEntries(["A", "B"].map((content) => [content, validateUpload([{ path: "index.html", html: page(content) }])]))
if (validations.A.contentHash === validations.B.contentHash || !validations.A.ok || !validations.B.ok) {
  console.error("the two Pages must pass the HTML Policy and have different content hashes")
  process.exit(2)
}
const contentOfHash = Object.fromEntries(Object.entries(validations).map(([content, v]) => [v.contentHash, content]))

let compared = 0
const differences = []
let workers = []
const finish = async () => {
  closing = true
  await Promise.all(workers.map((w) => w.runtime.dispose().catch(() => undefined)))
  await dropDatabases()
  await admin.dispose().catch(() => undefined)
}
const fail = async (what, code, model) => {
  if (closing) return new Promise(() => undefined)
  closing = true
  differences.push(`${what}\n  code:  ${JSON.stringify(code)}\n  model: ${JSON.stringify(model)}`)
  console.log(`differ ${differences.length} after ${compared} comparisons. The first:\n${differences[0]}`)
  await closeAndExit(1)
}
const check = async (what, code, model) => {
  compared++
  try { assert.deepEqual(code, model) } catch { await fail(what, code, model) }
}

workers = await Promise.all(databases.map(makeWorker))

const statementKinds = [
  [/FROM drafts\s+WHERE slug = /, "findBySlug"],
  [/FROM drafts\s+WHERE id = .*AND account_id = /, "findOwned"],
  [/SELECT id, version_number, content_hash FROM draft_versions/, "readCurrent"],
  [/COALESCE\(MAX\(version_number\), 0\) \+ 1/, "nextNumber"],
  [/INSERT INTO drafts \(/, "insertDraft"],
  [/INSERT INTO draft_versions \(/, "insertVersion"],
  [/UPDATE drafts\s+SET current_version_id/, "setCurrent"],
  [/INSERT INTO (draft_pages|upload_events) \(/, null]
]
const kindOf = (text) => {
  const found = statementKinds.find(([pattern]) => pattern.test(text))
  return found === undefined ? `unexpected: ${text.replace(/\s+/g, " ").trim().slice(0, 60)}` : found[1]
}

const newRunner = (u) => {
  const runner = { u, at: null, done: false, outcome: null, go: null, listeners: [] }
  runner.changed = () => {
    for (const listener of runner.listeners.splice(0)) listener()
  }
  runner.settled = (ms) =>
    runner.done || runner.at !== null
      ? Promise.resolve(true)
      : new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ms)
        runner.listeners.push(() => { clearTimeout(timer); resolve(true) })
      })
  runner.release = () => {
    const go = runner.go
    runner.at = null
    runner.go = null
    go()
  }
  return runner
}
const gate = (runner, kind) =>
  Effect.promise(() => new Promise((resolve) => {
    runner.at = kind
    runner.go = resolve
    runner.changed()
  }))
const gated = (sql, runner) =>
  new Proxy(sql, {
    apply(target, self, args) {
      const statement = Reflect.apply(target, self, args)
      const strings = args[0]
      if (!Array.isArray(strings) || !("raw" in strings)) return statement
      const kind = kindOf(strings.join("$"))
      return kind === null ? statement : Effect.andThen(gate(runner, kind), statement)
    },
    get(target, property) {
      if (property === "withTransaction") {
        return (effect) => target.withTransaction(Effect.tap(effect, () => gate(runner, "commit")))
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    }
  })

const outcomeOf = (exit) => {
  if (exit.ok) {
    const stored = exit.value
    return {
      result: stored.created ? "created" : stored.unchanged ? "unchanged" : "updated",
      draftId: stored.draftId,
      number: stored.versionNumber
    }
  }
  const error = exit.error
  if (error?._tag === "UploadRefused") {
    const why = error.status === 404 ? "notFound"
      : error.status === 409 && error.error.includes("already names draft") ? "elsewhere"
      : error.status === 409 && error.error.includes("just taken") ? "taken"
      : `refused ${error.status}: ${error.error}`
    return { result: why }
  }
  if (error?._tag === "SqlError" && error.reason?._tag === "UniqueViolation") return { result: "failed" }
  return { result: `error: ${String(error?.message ?? error)}` }
}

const start = ({ run }, u, request) => {
  const runner = newRunner(u)
  const fields = { draftId: request.draft === "None" ? null : request.draft, slug: request.slug === "None" ? null : request.slug, uploadKey: null, filename: "plan.html", description: null, metadata: {} }
  const origin = { sourceIp: null, userAgent: null, requestId: u }
  runner.promise = run(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* storeUpload(validations[request.content], fields, key, origin).pipe(
      Effect.provideService(SqlClient.SqlClient, gated(sql, runner)),
      Effect.match({ onFailure: (error) => ({ ok: false, error }), onSuccess: (value) => ({ ok: true, value }) })
    )
  })).catch((error) => ({ ok: false, error })).then((exit) => {
    runner.outcome = outcomeOf(exit)
    runner.done = true
    runner.changed()
  })
  return runner
}

const reset = async ({ query }, state) => {
  await query((sql) => sql`TRUNCATE drafts, draft_versions, draft_pages, upload_events CASCADE`)
  const slug = state.drafts.d1.slug === "None" ? null : state.drafts.d1.slug
  await query((sql) => sql`
    INSERT INTO drafts (id, account_id, title, slug, current_version_id)
    VALUES ('d1', ${account}, 'Plan A', ${slug}, 'version_d1')
  `)
  await query((sql) => sql`
    INSERT INTO draft_versions (id, draft_id, version_number, object_key, content_hash, file_size, created_by_api_key_id, request_id)
    VALUES ('version_d1', 'd1', 1, 'drafts/d1/versions/version_d1.html', ${validations.A.contentHash}, 1, ${key.id}, 'start')
  `)
}

const uploads = ["u1", "u2"]
const codeState = async ({ query }, runners) => {
  const versions = await query((sql) => sql`SELECT draft_id, version_number, content_hash, request_id FROM draft_versions`)
  const drafts = await query((sql) => sql`
    SELECT d.id, d.deleted_at IS NULL AS live, d.slug, v.version_number AS current
    FROM drafts d LEFT JOIN draft_versions v ON v.id = d.current_version_id
  `)
  const madeBy = new Map(versions.filter((v) => v.draft_id !== "d1" && Number(v.version_number) === 1).map((v) => [v.draft_id, v.request_id]))
  const modelId = (id) => id === "d1" ? "d1" : madeBy.get(id) ?? `unknown ${id}`
  return {
    drafts: Object.fromEntries(drafts.map((d) => [modelId(d.id), { live: d.live, slug: d.slug ?? "None", current: Number(d.current) }]).sort()),
    versions: versions.map((v) => `${modelId(v.draft_id)} ${v.version_number} ${contentOfHash[v.content_hash] ?? v.content_hash}`).sort(),
    pc: Object.fromEntries(uploads.map((u) => [u, runners[u].done ? "done" : runners[u].at ?? "running"])),
    result: Object.fromEntries(uploads.map((u) => [u, runners[u].outcome?.result ?? "None"])),
    receipt: Object.fromEntries(uploads.map((u) => {
      const outcome = runners[u].outcome
      return [u, outcome?.draftId === undefined ? "None" : `${modelId(outcome.draftId)} ${outcome.number}`]
    }))
  }
}
const modelState = (s) => ({
  drafts: Object.fromEntries(Object.entries(s.drafts).filter(([, d]) => d.made).map(([id, d]) => [id, { live: d.live, slug: d.slug, current: d.current }]).sort()),
  versions: s.versions.set.map((v) => `${v.draft} ${v.number} ${v.content}`).sort(),
  pc: s.pc,
  result: s.result,
  receipt: Object.fromEntries(uploads.map((u) => [u, s.receipt[u] === "None" ? "None" : `${s.receipt[u].draft} ${s.receipt[u].number}`]))
})

const edges = readFileSync(process.env.EDGES, "utf8").trim().split("\n").map((line) => JSON.parse(line))
const walks = readFileSync(process.env.WALKS, "utf8").trim().split("\n").map((line) => JSON.parse(line))
const keyOf = (s) => JSON.stringify(s)
const actorOf = ({ action, from, to }) => action === "Delete" ? "owner" : uploads.find((u) => from.pc[u] !== to.pc[u])

const startAll = async (w, state) => {
  await reset(w, state)
  const runners = Object.fromEntries(uploads.map((u) => [u, start(w, u, state.req[u])]))
  for (const u of uploads) {
    if (!(await runners[u].settled(stepMs))) await fail(`${u} never reached its first statement`, "running", state.pc[u])
  }
  return runners
}
const settleAll = async (runners) => {
  const all = Object.values(runners)
  for (let round = 0; all.some((runner) => !runner.done); round++) {
    if (round > 100) await fail("the uploads never finished", all.map((runner) => runner.at), "done")
    for (const runner of all) if (runner.at !== null) runner.release()
    await Promise.race(all.filter((runner) => !runner.done).map((runner) => runner.settled(stepMs)))
  }
  await Promise.all(all.map((runner) => runner.promise))
}
const deleteNow = ({ run }) => run(deleteDraft(account, "d1")).then(() => "deleted", (error) => `error: ${error?.message ?? error}`)
const within = (promise, ms) => Promise.race([promise.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), ms))])

const takeStep = async (w, edge, runners) => {
  const actor = actorOf(edge)
  if (actor === "owner") {
    const removal = deleteNow(w)
    if (!(await within(removal, stepMs))) await fail(`Delete waited, from ${keyOf(modelState(edge.from))}`, "waiting", "deleted")
    const outcome = await removal
    if (outcome !== "deleted") await fail(`Delete from ${keyOf(modelState(edge.from))}`, outcome, "deleted")
    return
  }
  const runner = runners[actor]
  if (runner.at !== edge.from.pc[actor]) await fail(`${edge.action} ${actor}: the code is at another statement`, runner.at, edge.from.pc[actor])
  runner.release()
  if (!(await runner.settled(stepMs))) {
    await fail(`${edge.action} ${actor} waited for a lock, from ${keyOf(modelState(edge.from))}`, "waiting", edge.to.pc[actor])
  }
}

const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
  : JSON.stringify(v)
const sets = (v) => Array.isArray(v) ? v.map(sets)
  : v !== null && typeof v === "object" ? ("set" in v ? { set: v.set.map((x) => stable(sets(x))).sort() } : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sets(x)])))
  : v
const swap = (text) => text.replaceAll("\"u1\"", "\"@\"").replaceAll("\"u2\"", "\"u1\"").replaceAll("\"@\"", "\"u2\"")
const sameUpToSwap = edges.map((edge) => {
  const one = stable(sets(edge))
  const other = stable(sets(JSON.parse(swap(JSON.stringify(edge)))))
  return one < other ? one : other
})
const covered = new Set()
const chosen = walks.filter((walk) => {
  if (walk.every((index) => covered.has(sameUpToSwap[index]))) return false
  for (const index of walk) covered.add(sameUpToSwap[index])
  return true
})

const walkOne = async (w, walk) => {
  const first = edges[walk[0]].from
  const runners = await startAll(w, first)
  await check(`the start ${keyOf(modelState(first))}`, await codeState(w, runners), modelState(first))
  for (const index of walk) {
    const edge = edges[index]
    await takeStep(w, edge, runners)
    await check(`${edge.action} by ${actorOf(edge)} from ${keyOf(modelState(edge.from))}`, await codeState(w, runners), modelState(edge.to))
  }
  await settleAll(runners)
}

const incoming = new Set(edges.map((e) => keyOf(e.to)))
const steps = new Map()
const parent = new Map()
for (const [index, e] of edges.entries()) {
  const from = keyOf(e.from)
  if (!steps.has(from)) steps.set(from, { state: e.from, out: [] })
  steps.get(from).out.push(index)
}
const queue = [...steps.keys()].filter((k) => !incoming.has(k))
for (const k of queue) parent.set(k, null)
while (queue.length > 0) {
  const k = queue.shift()
  for (const index of steps.get(k)?.out ?? []) {
    const to = keyOf(edges[index].to)
    if (!parent.has(to)) { parent.set(to, index); queue.push(to) }
  }
}
const pathTo = (k) => {
  const path = []
  for (let at = k; parent.get(at) !== null; at = keyOf(edges[parent.get(at)].from)) path.unshift(parent.get(at))
  return path
}
const waits = new Map()
for (const [k, { state, out }] of steps) {
  const moving = new Set(out.map((index) => actorOf(edges[index])))
  for (const u of uploads) {
    if (state.pc[u] === "done" || moving.has(u)) continue
    const other = uploads.find((x) => x !== u)
    const kind = `${u} at ${state.pc[u]} while ${other} is at ${state.pc[other]}, d1 locked by ${state.locks.d1}`
    if (!waits.has(kind)) waits.set(kind, { k, state, actor: u })
  }
  if (!state.deleted && !moving.has("owner")) {
    const kind = `the owner deletes d1 while it is ${state.drafts.d1.live ? "locked by " + state.locks.d1 : "gone"}`
    if (!waits.has(kind)) waits.set(kind, { k, state, actor: "owner" })
  }
}

const waitOne = async (w, [kind, { k, state, actor }]) => {
  const path = pathTo(k)
  const runners = await startAll(w, path.length === 0 ? state : edges[path[0]].from)
  for (const index of path) await takeStep(w, edges[index], runners)
  await check(`the way to ${kind}`, await codeState(w, runners), modelState(state))
  if (actor === "owner") {
    const removal = deleteNow(w)
    const went = await within(removal, waitMs)
    if (state.drafts.d1.live) {
      compared++
      if (went) await fail(`${kind}: the model has the delete wait`, "deleted at once", "waits")
    } else {
      await check(`${kind}: deleting again changes nothing`, await codeState(w, runners), modelState(state))
    }
    await settleAll(runners)
    await removal
    return
  }
  runners[actor].release()
  compared++
  if (await runners[actor].settled(waitMs)) {
    await fail(`${kind}: the model has ${actor} wait`, runners[actor].done ? runners[actor].outcome : `went on to ${runners[actor].at}`, "waits")
  }
  await settleAll(runners)
}

const jobs = [
  ...chosen.map((walk) => (w) => walkOne(w, walk)),
  ...[...waits].map((wait) => (w) => waitOne(w, wait))
]
let next = 0
await Promise.all(workers.map(async (w) => {
  while (next < jobs.length) await jobs[next++](w)
}))

await finish()
console.log(`compared ${compared} states of storeUpload and deleteDraft on Postgres: ${chosen.length} walks that take each of the ${edges.length} steps or its twin with u1 and u2 swapped, and ${waits.size} kinds of wait`)
