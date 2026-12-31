import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { describe, expect, it } from "vitest"
import { createRateLimiter } from "../src/http/rate-limit.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

describe("rate limiter", () => {
  it("allows up to max requests in a window and returns retryAfter when exceeded", () => {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 2, keyPrefix: "upload-ip" })
    expect(limiter.check("1.2.3.4", 1_000)).toEqual({ ok: true })
    expect(limiter.check("1.2.3.4", 2_000)).toEqual({ ok: true })
    expect(limiter.check("1.2.3.4", 3_000)).toEqual({ ok: false, retryAfter: 8 })
    expect(limiter.check("5.6.7.8", 3_000)).toEqual({ ok: true })
    expect(limiter.check("1.2.3.4", 11_000)).toEqual({ ok: true })
  })

  it("can be disabled with max <= 0", () => {
    const limiter = createRateLimiter({ windowMs: 10_000, max: 0, keyPrefix: "off" })
    expect(limiter.check("1.2.3.4", 1_000)).toEqual({ ok: true })
    expect(limiter.check("1.2.3.4", 1_000)).toEqual({ ok: true })
  })
})

describe.skipIf(!hasTestDatabase)("HTTP upload rate limits", () => {
  const { bootstrapKey, layer: TestServer } = testServer(memoryStorage().layer, {
    UPLOAD_RATE_LIMIT_MAX: "2",
    UPLOAD_RATE_LIMIT_WINDOW_MS: "60000",
    UPLOAD_IP_RATE_LIMIT_MAX: "5",
    UPLOAD_IP_RATE_LIMIT_WINDOW_MS: "60000"
  })

  layer(TestServer)((it) => {
    it.effect("returns 429 with Retry-After once an API key exceeds its upload limit", () =>
      Effect.gen(function*() {
        const first = yield* postUpload({ html: page("One") }, bootstrapKey)
        const second = yield* postUpload({ html: page("Two") }, bootstrapKey)
        assert.strictEqual(first.status, 201)
        assert.strictEqual(second.status, 201)

        const thirdResponse = yield* HttpClient.execute(
          HttpClientRequest.post("/api/uploads").pipe(
            HttpClientRequest.bodyText(JSON.stringify({ html: page("Three") }), "application/json"),
            HttpClientRequest.bearerToken(bootstrapKey)
          )
        )
        assert.strictEqual(thirdResponse.status, 429)
        assert.isDefined(thirdResponse.headers["retry-after"])
        const body = (yield* thirdResponse.json) as Record<string, unknown>
        assert.deepStrictEqual(body, { ok: false, error: "Upload rate limit exceeded." })
      }))
  })
})
