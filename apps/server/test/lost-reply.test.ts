import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpServer } from "effect/http"
import { SqlClient } from "effect/sql"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request as httpRequest, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe } from "vitest"
import { DraftStorage } from "../src/storage/DraftStorage.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, page, testServer } from "./helpers/server.ts"

const cli = fileURLToPath(new URL("../../../packages/cli/src/main.ts", import.meta.url))

let onPut = () => Promise.resolve()
const watchedStorage = Layer.effect(
  DraftStorage,
  Effect.map(DraftStorage, (storage) =>
    DraftStorage.of({
      ...storage,
      put: (key, html) => Effect.andThen(Effect.promise(() => onPut()), storage.put(key, html))
    }))
).pipe(Layer.provide(memoryStorage().layer))

const { bootstrapKey, layer: TestServer } = testServer(watchedStorage)

const startRelay = (serverUrl: string, onReply: () => "keep" | "pass") =>
  Effect.acquireRelease(
    Effect.promise(() =>
      new Promise<Server>((resolve) => {
        const relay = createServer((incoming, outgoing) => {
          const { headers, method, url } = incoming
          const forwarded = httpRequest(new URL(url!, serverUrl), { headers, method: method! }, async (reply) => {
            const chunks: Array<Buffer> = []
            for await (const chunk of reply) chunks.push(chunk as Buffer)
            if (onReply() === "keep") return
            outgoing.writeHead(reply.statusCode!, reply.headers)
            outgoing.end(Buffer.concat(chunks))
          })
          forwarded.on("error", () => outgoing.destroy())
          outgoing.on("close", () => outgoing.writableEnded || forwarded.destroy())
          incoming.pipe(forwarded)
        })
        relay.listen(0, "127.0.0.1", () => resolve(relay))
      })
    ),
    (relay) =>
      Effect.sync(() => {
        relay.closeAllConnections()
        relay.close()
      })
  )

const temporaryHome = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "miniplan-lost-reply-"))),
  (home) => Effect.sync(() => rmSync(home, { recursive: true, force: true }))
)

const uploadStoppedAt = Effect.fn(function*(moment: "while storing" | "after storing", html: string) {
  const home = yield* temporaryHome
  let reached = () => {}
  const stopNow = new Promise<"stop">((resolve) => reached = () => resolve("stop"))
  let stopping = true
  const serverUrl = HttpServer.formatAddress((yield* HttpServer.HttpServer).address)
  const relay = yield* startRelay(serverUrl, () => {
    if (!stopping) return "pass"
    reached()
    return "keep"
  })
  onPut = () => {
    if (!stopping || moment === "after storing") return Promise.resolve()
    reached()
    return new Promise(() => {})
  }

  const upload = (html: string) => {
    writeFileSync(join(home, "plan.html"), html)
    const child = spawn(process.execPath, [cli, "upload", "plan.html", "--json"], {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        MINIPLAN_API_URL: `http://127.0.0.1:${(relay.address() as AddressInfo).port}`,
        MINIPLAN_API_KEY: bootstrapKey
      }
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => stdout += chunk)
    child.stderr.on("data", (chunk) => stderr += chunk)
    const ended = new Promise<{ code: number | null; stopped: boolean; stdout: string; stderr: string }>((resolve) =>
      child.on("close", (code, signal) => resolve({ code, stopped: signal === "SIGINT", stdout, stderr }))
    )
    return { ended, pressCtrlC: () => child.kill("SIGINT") }
  }

  const first = upload(html)
  assert.strictEqual(yield* Effect.promise(() => Promise.race([stopNow, first.ended])), "stop")
  first.pressCtrlC()
  assert.isTrue((yield* Effect.promise(() => first.ended)).stopped)
  stopping = false

  return Effect.fn(function*(html: string) {
    const { code, stderr, stdout } = yield* Effect.promise(() => upload(html).ended)
    assert.strictEqual(code, 0, stderr)
    return JSON.parse(stdout) as Record<string, any>
  })
})

const draftsTitled = Effect.fn(function*(title: string) {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<{ readonly id: string; readonly versions: number }>`
    SELECT d.id, (SELECT count(*)::int FROM draft_versions v WHERE v.draft_id = d.id) AS versions
    FROM drafts d WHERE d.title = ${title}
  `
})

describe.skipIf(!hasTestDatabase)("a first upload with the miniplan CLI, stopped with Ctrl-C and run again", () => {
  layer(TestServer, { excludeTestServices: true })((it) => {
    it.effect("after the Draft was stored: the reply is the one that was lost, and there is one Draft", () =>
      Effect.gen(function*() {
        const uploadAgain = yield* uploadStoppedAt("after storing", page("Stored"))
        const [made] = yield* draftsTitled("Stored")
        const receipt = yield* uploadAgain(page("Stored"))
        assert.deepInclude(receipt, { action: "created", draftId: made!.id, versionNumber: 1 })
        assert.deepStrictEqual(yield* draftsTitled("Stored"), [{ id: made!.id, versions: 1 }])
      }).pipe(Effect.scoped))

    it.effect("after the Draft was stored and the Page was edited: the edit is Version 2 of that Draft", () =>
      Effect.gen(function*() {
        const uploadAgain = yield* uploadStoppedAt("after storing", page("Edited"))
        const [made] = yield* draftsTitled("Edited")
        const receipt = yield* uploadAgain(page("Edited", "<p>better</p>"))
        assert.deepInclude(receipt, { action: "updated", draftId: made!.id, versionNumber: 2 })
        assert.deepStrictEqual(yield* draftsTitled("Edited"), [{ id: made!.id, versions: 2 }])
      }).pipe(Effect.scoped))

    it.effect("while the Draft was being stored: there is one Draft", () =>
      Effect.gen(function*() {
        const uploadAgain = yield* uploadStoppedAt("while storing", page("Unfinished"))
        const receipt = yield* uploadAgain(page("Unfinished"))
        assert.deepInclude(receipt, { action: "created", versionNumber: 1 })
        assert.deepStrictEqual(yield* draftsTitled("Unfinished"), [{ id: receipt.draftId, versions: 1 }])
      }).pipe(Effect.scoped))
  })
})
