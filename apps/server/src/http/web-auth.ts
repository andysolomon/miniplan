import { createHmac, timingSafeEqual } from "node:crypto"
import type { HttpServerRequest } from "effect/http"

export const webSessionCookie = "postplan_session"
export const authStateCookie = "postplan_auth_state"

const sessionTtlSeconds = 30 * 24 * 60 * 60
const authStateTtlSeconds = 10 * 60

export interface WebSession {
  readonly accountId: string
  readonly accountName: string
  readonly email: string | null
  readonly pictureUrl: string | null
}

export interface AuthState {
  readonly state: string
  readonly verifier: string
  readonly next: string
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000)

const hmac = (value: string, secret: string): string =>
  createHmac("sha256", secret).update(value).digest("base64url")

export const signToken = (payload: Record<string, unknown>, secret: string, ttlSeconds: number): string => {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: nowSeconds() + ttlSeconds })).toString("base64url")
  return `${body}.${hmac(body, secret)}`
}

export const verifyToken = (token: string, secret: string): Record<string, unknown> | null => {
  if (!token.includes(".")) return null
  const [body, signature] = token.split(".")
  if (body === undefined || signature === undefined) return null
  const expected = hmac(body, secret)
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp < nowSeconds()) return null
    return payload
  } catch {
    return null
  }
}

const serializeCookie = (name: string, value: string, maxAge: number): string => {
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`
  ]
  if (process.env.NODE_ENV !== "development") attributes.push("Secure")
  return attributes.join("; ")
}

export const createSessionCookie = (session: WebSession, secret: string): string =>
  serializeCookie(
    webSessionCookie,
    signToken(
      {
        accountId: session.accountId,
        accountName: session.accountName,
        email: session.email,
        pictureUrl: session.pictureUrl
      },
      secret,
      sessionTtlSeconds
    ),
    sessionTtlSeconds
  )

export const clearSessionCookie = (): string => serializeCookie(webSessionCookie, "", 0)

export const createAuthStateCookie = (state: AuthState, secret: string): string =>
  serializeCookie(authStateCookie, signToken({ ...state }, secret, authStateTtlSeconds), authStateTtlSeconds)

export const clearAuthStateCookie = (): string => serializeCookie(authStateCookie, "", 0)

export const readCookieHeader = (cookieHeader: string | undefined, name: string): string | null => {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=")
    if (eq === -1) continue
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim())
      } catch {
        return null
      }
    }
  }
  return null
}

export const readWebSession = (
  request: HttpServerRequest.HttpServerRequest,
  secret: string | undefined
): WebSession | null => {
  if (!secret) return null
  const token = readCookieHeader(request.headers["cookie"], webSessionCookie)
  if (!token) return null
  const payload = verifyToken(token, secret)
  if (payload === null || typeof payload.accountId !== "string" || payload.accountId === "") return null
  return {
    accountId: payload.accountId,
    accountName: typeof payload.accountName === "string" ? payload.accountName : "",
    email: typeof payload.email === "string" ? payload.email : null,
    pictureUrl: typeof payload.pictureUrl === "string" ? payload.pictureUrl : null
  }
}

export const readAuthState = (
  request: HttpServerRequest.HttpServerRequest,
  secret: string | undefined
): AuthState | null => {
  if (!secret) return null
  const token = readCookieHeader(request.headers["cookie"], authStateCookie)
  if (!token) return null
  const payload = verifyToken(token, secret)
  if (
    payload === null ||
    typeof payload.state !== "string" ||
    typeof payload.verifier !== "string" ||
    typeof payload.next !== "string"
  ) {
    return null
  }
  return { state: payload.state, verifier: payload.verifier, next: payload.next }
}
