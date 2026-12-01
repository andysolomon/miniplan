import { NetworkError } from "./errors.ts"

export interface JsonResponse {
  readonly ok: boolean
  readonly status: number
  // The server's JSON, as sent. Each command reads the fields it needs.
  readonly body: Record<string, any>
}

/**
 * Sends `body` as JSON (GET when absent, unless `method` says otherwise) and
 * returns the status and parsed body. An unreachable server throws
 * `NetworkError`, so callers can tell "could not reach" from "refused".
 */
export const requestJson = async (
  url: string,
  { apiKey, body, method, timeoutMs = 30_000, userAgent }: {
    readonly apiKey?: string | undefined
    readonly body?: unknown
    readonly method?: "GET" | "POST" | "DELETE"
    readonly timeoutMs?: number
    readonly userAgent: string
  }
): Promise<JsonResponse> => {
  const headers: Record<string, string> = { "User-Agent": userAgent }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  if (body !== undefined) headers["Content-Type"] = "application/json"
  const origin = new URL(url).origin

  let response: Response
  try {
    response = await fetch(url, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw new NetworkError(`Could not reach ${origin}: ${reason(error, timeoutMs)}`)
  }

  // The connection can also drop or time out while the body streams in.
  let text: string
  try {
    text = await response.text()
  } catch (error) {
    throw new NetworkError(`Lost the connection to ${origin}: ${reason(error, timeoutMs)}`)
  }
  try {
    return { ok: response.ok, status: response.status, body: JSON.parse(text) }
  } catch {
    return {
      ok: false,
      status: response.status,
      body: { error: `The server returned HTTP ${response.status}: ${text.slice(0, 200)}` }
    }
  }
}

const reason = (error: unknown, timeoutMs: number): string => {
  if (error instanceof Error && error.name === "TimeoutError") return `timed out after ${timeoutMs / 1000}s`
  if (error instanceof Error) {
    const cause = error.cause
    return cause instanceof Error ? cause.message : error.message
  }
  return String(error)
}
