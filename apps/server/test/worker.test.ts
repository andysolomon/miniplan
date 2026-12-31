import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { describe, expect, it } from "vitest"
import { layerR2, type R2BucketLike } from "../src/storage/DraftStorageR2.ts"
import { DraftStorage } from "../src/storage/service.ts"
import { handleWorkerRequest } from "../src/worker.ts"

const memoryR2 = (): R2BucketLike => {
  const objects = new Map<string, string>()
  return {
    put: async (key, value) => {
      objects.set(key, value)
    },
    get: async (key) => {
      const value = objects.get(key)
      return value === undefined ? null : { text: async () => value }
    },
    list: async () => ({ objects: [] })
  }
}

describe("DraftStorageR2 and Worker entrypoint", () => {
  it("stores, reads, and checks objects against an R2 bucket binding", async () => {
    const bucket = memoryR2()
    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const storage = yield* DraftStorage
        yield* storage.check
        const before = yield* storage.get("drafts/a/v1.html")
        yield* storage.put("drafts/a/v1.html", "<h1>hello</h1>")
        const after = yield* storage.get("drafts/a/v1.html")
        return { before, after }
      }).pipe(Effect.provide(layerR2(bucket)))
    )
    expect(Option.isNone(result.before)).toBe(true)
    expect(Option.getOrUndefined(result.after)).toBe("<h1>hello</h1>")
  })

  it("handles non-DB Worker requests cleanly without opening a Postgres connection", async () => {
    const env = {
      HYPERDRIVE: { connectionString: "postgres://unused:unused@127.0.0.1:1/unused" },
      DRAFTS: memoryR2(),
      MINIPLAN_PUBLIC_BASE_URL: "https://miniplan.example",
      MINIPLAN_SESSION_SECRET: "worker-test-secret-0123456789"
    }

    const livez = await handleWorkerRequest(new Request("https://miniplan.example/livez"), env)
    expect(livez.status).toBe(200)
    expect(await livez.json()).toEqual({ ok: true })

    const home = await handleWorkerRequest(new Request("https://miniplan.example/"), env)
    expect(home.status).toBe(200)
    const homeHtml = await home.text()
    expect(homeHtml).toContain("<h1>miniplan</h1>")
    expect(homeHtml).toContain("https://miniplan.example")

    const favicon = await handleWorkerRequest(new Request("https://miniplan.example/favicon.svg"), env)
    expect(favicon.status).toBe(200)
    expect(favicon.headers.get("cache-control")).toBe("public, max-age=86400")

    const signIn = await handleWorkerRequest(new Request("https://miniplan.example/auth/sign-in?next=/dashboard"), env)
    expect(signIn.status).toBe(302)
    expect(signIn.headers.get("location")).toContain("https://shoo.dev/authorize?")
  })
})
