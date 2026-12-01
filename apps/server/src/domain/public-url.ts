/**
 * Draft URLs, as upstream's `src/public-url.js` builds them, in the
 * non-wildcard form only: every Draft lives under `<base>/d/<ref>`. miniplan
 * v1 has no subdomain routing, so a wildcard base URL is not supported.
 *
 * The base is `POSTPLAN_PUBLIC_BASE_URL` when it is set, and otherwise the
 * address the request came in on.
 */

/** Upstream's `normalizeUrl`: trimmed, without trailing slashes, or "" for a non-string. */
const normalizeUrl = (value: unknown): string => typeof value === "string" ? value.trim().replace(/\/+$/, "") : ""

export interface UrlBase {
  /** `POSTPLAN_PUBLIC_BASE_URL`, when set. */
  readonly publicBaseUrl: string | undefined
  /** The request's own origin, from `getRequestBaseUrl`. */
  readonly requestBaseUrl: string
}

const baseUrl = ({ publicBaseUrl, requestBaseUrl }: UrlBase): string =>
  normalizeUrl(publicBaseUrl) || normalizeUrl(requestBaseUrl)

/**
 * The origin a request came in on. The first `X-Forwarded-Proto` value wins
 * over plain `http`, as upstream's `getRequestBaseUrl` reads it.
 */
export const getRequestBaseUrl = (headers: Readonly<Record<string, string | undefined>>): string => {
  const forwardedProto = headers["x-forwarded-proto"]
  const protocol = forwardedProto ? forwardedProto.split(",")[0]!.trim() : "http"
  return `${protocol}://${headers.host}`
}

/** `<base>/d/<ref>`. `ref` is a Draft id or a Slug; both name the same Draft. */
export const getDraftPublicUrl = (ref: string, base: UrlBase): string => `${baseUrl(base)}/d/${ref}`

/** `<base>/d/<ref>/raw`. */
export const getDraftRawUrl = (ref: string, base: UrlBase): string => `${baseUrl(base)}/d/${ref}/raw`

/**
 * `<base>/d/<draft id>/v/<n>`, with a trailing slash for a multi-page Version
 * so relative links between its Pages resolve. Built from the Draft id, never
 * a Slug: a Slug can be renamed and later name another Draft.
 */
export const getDraftVersionUrl = (draftId: string, versionNumber: number, multiPage: boolean, base: UrlBase): string =>
  `${getDraftPublicUrl(draftId, base)}/v/${versionNumber}${multiPage ? "/" : ""}`
