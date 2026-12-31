import { describe, expect, it } from "vitest"
import { createRateLimiter } from "../src/http/rate-limit.ts"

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
