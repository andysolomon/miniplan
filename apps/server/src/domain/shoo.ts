import { createHash, type webcrypto } from "node:crypto"
import { randomToken } from "./hash.ts"

interface JwkEntry {
  readonly kty?: string
  readonly crv?: string
  readonly x?: string
  readonly y?: string
  readonly kid?: string
  readonly alg?: string
  readonly use?: string
}

interface JwksCacheEntry {
  readonly keys: ReadonlyArray<JwkEntry>
}

export interface ShooClaims {
  readonly pairwise_sub: string
  readonly email?: unknown
  readonly email_verified?: unknown
  readonly name?: unknown
  readonly picture?: unknown
  readonly pii_sub?: unknown
  readonly [key: string]: unknown
}

const jwksCaches = new Map<string, Promise<JwksCacheEntry>>()
const issuerCaches = new Map<string, Promise<string>>()

export const resetShooCaches = (): void => {
  jwksCaches.clear()
  issuerCaches.clear()
}

export const buildPkce = (): { readonly verifier: string; readonly challenge: string; readonly state: string } => {
  const verifier = randomToken(32)
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  return { verifier, challenge, state: randomToken(24) }
}

export const buildAuthorizeUrl = (options: {
  readonly shooBaseUrl: string
  readonly redirectUri: string
  readonly state: string
  readonly challenge: string
}): string => {
  const url = new URL(`${options.shooBaseUrl}/authorize`)
  url.searchParams.set("redirect_uri", options.redirectUri)
  url.searchParams.set("state", options.state)
  url.searchParams.set("code_challenge", options.challenge)
  url.searchParams.set("code_challenge_method", "S256")
  url.searchParams.set("pii", "true")
  return url.toString()
}

export const exchangeCode = async (options: {
  readonly shooBaseUrl: string
  readonly code: string
  readonly verifier: string
  readonly redirectUri: string
}): Promise<{ readonly id_token: string }> => {
  const response = await fetch(`${options.shooBaseUrl}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      redirect_uri: options.redirectUri,
      code: options.code,
      code_verifier: options.verifier
    }),
    signal: AbortSignal.timeout(10_000)
  })
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new Error(`shoo token exchange failed: ${String(body.error || response.status)}`)
  }
  if (typeof body.id_token !== "string") {
    throw new Error("shoo token exchange returned no id_token.")
  }
  return { id_token: body.id_token }
}

const decodeBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/")
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index)
  return bytes
}

const decodeJsonPart = (part: string): Record<string, unknown> => {
  const parsed = JSON.parse(new TextDecoder().decode(decodeBase64Url(part)))
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JWT segment is not an object.")
  }
  return parsed as Record<string, unknown>
}

const fetchJwks = (shooBaseUrl: string, forceRefresh = false): Promise<JwksCacheEntry> => {
  if (!forceRefresh) {
    const cached = jwksCaches.get(shooBaseUrl)
    if (cached !== undefined) return cached
  }
  const request = (async () => {
    const response = await fetch(`${shooBaseUrl}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) throw new Error(`shoo JWKS fetch failed: ${response.status}`)
    const body = (await response.json()) as { keys?: ReadonlyArray<JwkEntry> }
    if (!Array.isArray(body.keys)) throw new Error("shoo JWKS document has no keys.")
    return { keys: body.keys }
  })().catch((error) => {
    jwksCaches.delete(shooBaseUrl)
    throw error
  })
  jwksCaches.set(shooBaseUrl, request)
  return request
}

const fetchIssuer = (shooBaseUrl: string): Promise<string> => {
  const cached = issuerCaches.get(shooBaseUrl)
  if (cached !== undefined) return cached
  const request = (async () => {
    const response = await fetch(`${shooBaseUrl}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000)
    })
    if (!response.ok) throw new Error(`shoo discovery failed: ${response.status}`)
    const body = (await response.json()) as { issuer?: unknown }
    if (typeof body.issuer !== "string" || body.issuer === "") {
      throw new Error("shoo discovery document has no issuer.")
    }
    return body.issuer
  })().catch((error) => {
    issuerCaches.delete(shooBaseUrl)
    throw error
  })
  issuerCaches.set(shooBaseUrl, request)
  return request
}

const candidateKeys = (keys: ReadonlyArray<JwkEntry>, kid: unknown): ReadonlyArray<JwkEntry> =>
  keys.filter((key) =>
    key.kty === "EC" &&
    key.crv === "P-256" &&
    typeof key.x === "string" &&
    typeof key.y === "string" &&
    (key.use === undefined || key.use === "sig") &&
    (key.alg === undefined || key.alg === "ES256") &&
    (typeof kid !== "string" || kid === "" || key.kid === kid)
  )

const verifyWithAny = async (
  keys: ReadonlyArray<JwkEntry>,
  signingInput: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>
): Promise<boolean> => {
  for (const jwk of keys) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk as webcrypto.JsonWebKey,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      )
      if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, cryptoKey, signature, signingInput)) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

const audienceMatches = (aud: unknown, expected: string): boolean =>
  aud === expected || (Array.isArray(aud) && aud.includes(expected))

export const verifyIdToken = async (
  idToken: string,
  options: { readonly shooBaseUrl: string; readonly audOrigin: string }
): Promise<ShooClaims> => {
  const parts = idToken.split(".")
  if (parts.length !== 3) throw new Error("shoo id_token is malformed.")
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
  const header = decodeJsonPart(headerPart)
  if (header.alg !== "ES256") throw new Error("shoo id_token alg must be ES256.")

  const signingBytes = new TextEncoder().encode(`${headerPart}.${payloadPart}`)
  const signingInput = new Uint8Array(new ArrayBuffer(signingBytes.byteLength))
  signingInput.set(signingBytes)
  const signature = decodeBase64Url(signaturePart)

  const jwks = await fetchJwks(options.shooBaseUrl)
  let verified = await verifyWithAny(candidateKeys(jwks.keys, header.kid), signingInput, signature)
  if (!verified) {
    const refreshed = await fetchJwks(options.shooBaseUrl, true)
    verified = await verifyWithAny(candidateKeys(refreshed.keys, header.kid), signingInput, signature)
  }
  if (!verified) throw new Error("shoo id_token signature verification failed.")

  const payload = decodeJsonPart(payloadPart)
  const issuer = await fetchIssuer(options.shooBaseUrl)
  if (payload.iss !== issuer) throw new Error("shoo id_token issuer mismatch.")

  const expectedAudience = `origin:${new URL(options.audOrigin).origin}`
  if (!audienceMatches(payload.aud, expectedAudience)) {
    throw new Error("shoo id_token audience mismatch.")
  }

  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.exp !== "number" || payload.exp <= now) {
    throw new Error("shoo id_token is expired.")
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > now)) {
    throw new Error("shoo id_token is not yet valid.")
  }
  if (typeof payload.pairwise_sub !== "string" || payload.pairwise_sub === "") {
    throw new Error("shoo id_token is missing pairwise_sub.")
  }
  return payload as ShooClaims
}
