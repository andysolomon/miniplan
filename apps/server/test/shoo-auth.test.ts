import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { afterAll, beforeAll, describe, expect, it as unitIt } from "vitest"
import { buildAuthorizeUrl, buildPkce, resetShooCaches, verifyIdToken } from "../src/domain/shoo.ts"
import { readCookieHeader, signToken, verifyToken } from "../src/http/web-auth.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, testServer } from "./helpers/server.ts"

const b64url = (value: Uint8Array | string): string =>
  Buffer.from(value).toString("base64url")

const startFakeShoo = async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
  const publicJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", use: "sig", alg: "ES256" }
  let nextClaims: Record<string, unknown> = {}
  let issuer = ""

  const signIdToken = async (claims: Record<string, unknown>) => {
    const header = b64url(JSON.stringify({ alg: "ES256", kid: "k1", typ: "JWT" }))
    const payload = b64url(JSON.stringify({
      iss: issuer,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims
    }))
    const signingInput = new TextEncoder().encode(`${header}.${payload}`)
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signingInput)
    )
    return `${header}.${payload}.${b64url(sig)}`
  }

  const server = createServer((req, res) => {
    if (req.url === "/.well-known/openid-configuration") {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ issuer }))
      return
    }
    if (req.url === "/.well-known/jwks.json") {
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ keys: [publicJwk] }))
      return
    }
    if (req.url === "/token" && req.method === "POST") {
      let body = ""
      req.on("data", (chunk) => {
        body += chunk
      })
      req.on("end", async () => {
        const params = new URLSearchParams(body)
        if (params.get("code") === "bad-code") {
          res.statusCode = 400
          res.setHeader("content-type", "application/json")
          res.end(JSON.stringify({ error: "invalid_grant" }))
          return
        }
        const id_token = await signIdToken(nextClaims)
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ id_token }))
      })
      return
    }
    res.statusCode = 404
    res.end()
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`
  issuer = baseUrl

  return {
    baseUrl,
    setClaims: (claims: Record<string, unknown>) => {
      nextClaims = claims
    },
    signIdToken,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("shoo OAuth and signed cookies", () => {
  let fakeShoo: Awaited<ReturnType<typeof startFakeShoo>>

  beforeAll(async () => {
    fakeShoo = await startFakeShoo()
    resetShooCaches()
  })

  afterAll(async () => {
    resetShooCaches()
    await fakeShoo.close()
  })

  unitIt("builds PKCE authorize URLs and verifies signed HMAC tokens", () => {
    const { challenge, state, verifier } = buildPkce()
    expect(verifier.length).toBeGreaterThan(20)
    const authorize = new URL(buildAuthorizeUrl({
      shooBaseUrl: fakeShoo.baseUrl,
      redirectUri: "https://miniplan.example/auth/callback",
      state,
      challenge
    }))
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256")
    expect(authorize.searchParams.get("pii")).toBe("true")

    const token = signToken({ accountId: "acct_1" }, "super-secret", 60)
    expect(verifyToken(token, "super-secret")?.accountId).toBe("acct_1")
    expect(verifyToken(token, "wrong-secret")).toBeNull()
    expect(verifyToken(signToken({ accountId: "acct_1" }, "super-secret", -10), "super-secret")).toBeNull()
    expect(readCookieHeader("a=1; postplan_session=%E0", "postplan_session")).toBeNull()
  })

  unitIt("verifies ES256 id_tokens against JWKS and rejects bad audience or missing pairwise_sub", async () => {
    const valid = await fakeShoo.signIdToken({
      aud: "origin:https://miniplan.example",
      pairwise_sub: "sub_abc123",
      email: "ada@example.com",
      name: "Ada"
    })
    const claims = await verifyIdToken(valid, {
      shooBaseUrl: fakeShoo.baseUrl,
      audOrigin: "https://miniplan.example"
    })
    expect(claims.pairwise_sub).toBe("sub_abc123")
    expect(claims.email).toBe("ada@example.com")

    await expect(
      verifyIdToken(valid, { shooBaseUrl: fakeShoo.baseUrl, audOrigin: "https://other.example" })
    ).rejects.toThrow(/audience/)

    const noSub = await fakeShoo.signIdToken({ aud: "origin:https://miniplan.example" })
    await expect(
      verifyIdToken(noSub, { shooBaseUrl: fakeShoo.baseUrl, audOrigin: "https://miniplan.example" })
    ).rejects.toThrow(/pairwise_sub/)
  })
})

const send = (method: "GET" | "POST", path: string, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.execute(
      HttpClientRequest.make(method)(path).pipe(HttpClientRequest.setHeaders(headers))
    )
    return { status: response.status, headers: response.headers, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

describe.skipIf(!hasTestDatabase)("shoo web sign-in routes", () => {
  const { layer: TestServer } = testServer(memoryStorage().layer, {
    MINIPLAN_SESSION_SECRET: "test-session-secret-0123456789",
    SHOO_BASE_URL: "https://shoo.example"
  })

  layer(TestServer)((it) => {
    it.effect("GET /dashboard renders the shoo sign-in page when signed out", () =>
      Effect.gen(function*() {
        const res = yield* send("GET", "/dashboard")
        assert.strictEqual(res.status, 200)
        assert.include(res.text, "Continue with shoo")
        assert.include(res.text, "/auth/sign-in?next=%2Fdashboard")
      }))

    it.effect("GET /auth/sign-in sets the state cookie and redirects to shoo", () =>
      Effect.gen(function*() {
        const res = yield* send("GET", "/auth/sign-in?next=/cli/auth")
        assert.strictEqual(res.status, 302)
        assert.include(res.headers["location"] ?? "", "https://shoo.example/authorize?")
        assert.include(res.headers["set-cookie"] ?? "", "postplan_auth_state=")
      }))

    it.effect("GET /auth/callback handles access_denied and bad state cleanly", () =>
      Effect.gen(function*() {
        const denied = yield* send("GET", "/auth/callback?error=access_denied")
        assert.strictEqual(denied.status, 403)
        assert.include(denied.text, "Sign-in was cancelled")

        const mismatch = yield* send("GET", "/auth/callback?code=abc&state=wrong")
        assert.strictEqual(mismatch.status, 400)
        assert.include(mismatch.text, "Sign-in expired or state mismatch")
      }))

    it.effect("favicons are served with public cache headers", () =>
      Effect.gen(function*() {
        const svg = yield* send("GET", "/favicon.svg")
        assert.strictEqual(svg.status, 200)
        assert.include(svg.headers["content-type"] ?? "", "image/svg+xml")
        assert.strictEqual(svg.headers["cache-control"], "public, max-age=86400")

        const png = yield* send("GET", "/favicon.png")
        assert.strictEqual(png.status, 200)
        assert.include(png.headers["content-type"] ?? "", "image/png")
        assert.strictEqual(png.headers["cache-control"], "public, max-age=86400")
      }))
  })
})
