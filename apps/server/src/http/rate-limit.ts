import * as Option from "effect/Option"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { cleanText } from "../domain/api-keys.ts"

export const clientIp = (request: HttpServerRequest.HttpServerRequest): string | null =>
  cleanText(request.headers["cf-connecting-ip"]) ??
  cleanText(request.headers["x-real-ip"]) ??
  Option.getOrNull(request.remoteAddress)

interface Bucket {
  count: number
  resetAt: number
}

export interface RateLimiter {
  readonly check: (identity: string, now?: number) => { readonly ok: true } | { readonly ok: false; readonly retryAfter: number }
}

export const createRateLimiter = (options: {
  readonly windowMs: number
  readonly max: number
  readonly keyPrefix: string
}): RateLimiter => {
  const buckets = new Map<string, Bucket>()
  return {
    check: (identity, now = Date.now()) => {
      if (options.max <= 0 || options.windowMs <= 0) return { ok: true }
      if (buckets.size > 10_000) {
        for (const [key, bucket] of buckets) {
          if (bucket.resetAt <= now) buckets.delete(key)
        }
      }
      const bucketKey = `${options.keyPrefix}:${identity}`
      const current = buckets.get(bucketKey)
      if (current === undefined || current.resetAt <= now) {
        buckets.set(bucketKey, { count: 1, resetAt: now + options.windowMs })
        return { ok: true }
      }
      current.count += 1
      if (current.count > options.max) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) }
      }
      return { ok: true }
    }
  }
}

export const tooManyRequestsResponse = (retryAfter: number) =>
  HttpServerResponse.jsonUnsafe(
    { ok: false, error: "Upload rate limit exceeded." },
    { status: 429, headers: { "retry-after": String(retryAfter) } }
  )
