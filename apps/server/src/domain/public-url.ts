import { slugProblem } from "./slug.ts"

const DRAFT_ID_PATTERN = /^[a-z0-9]{12}$/

const normalizeUrl = (value: unknown): string => typeof value === "string" ? value.trim().replace(/\/+$/, "") : ""

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, "")

const parseUrl = (value: unknown): URL | null => {
  const normalized = normalizeUrl(value)
  if (!normalized) return null
  try {
    return new URL(normalized)
  } catch {
    return null
  }
}

const parseWildcardBaseUrl = (value: unknown): URL | null => {
  const url = parseUrl(value)
  if (!url || !url.hostname.startsWith("*.")) return null
  return url
}

const parseHost = (value: unknown): string | null => {
  const normalized = typeof value === "string" ? value.trim() : ""
  if (!normalized) return null
  try {
    return new URL(`http://${normalized}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

export interface UrlBase {
  readonly publicBaseUrl: string | undefined
  readonly requestBaseUrl: string
}

export const getRequestBaseUrl = (headers: Readonly<Record<string, string | undefined>>): string => {
  const forwardedProto = headers["x-forwarded-proto"]
  const protocol = forwardedProto ? forwardedProto.split(",")[0]!.trim() : "http"
  return `${protocol}://${headers.host}`
}

export const getHomeUrl = ({ publicBaseUrl, requestBaseUrl }: UrlBase): string => {
  const configured = normalizeUrl(publicBaseUrl)
  const wildcard = parseWildcardBaseUrl(configured)
  if (wildcard !== null) {
    wildcard.hostname = wildcard.hostname.slice(2)
    wildcard.pathname = "/"
    wildcard.search = ""
    wildcard.hash = ""
    return stripTrailingSlash(wildcard.toString())
  }
  return configured || normalizeUrl(requestBaseUrl)
}

export const getDraftPublicUrl = (ref: string, base: UrlBase): string => {
  const configured = normalizeUrl(base.publicBaseUrl)
  const wildcard = parseWildcardBaseUrl(configured)
  if (wildcard !== null) {
    wildcard.hostname = `${ref}.${wildcard.hostname.slice(2)}`
    wildcard.pathname = "/"
    wildcard.search = ""
    wildcard.hash = ""
    return stripTrailingSlash(wildcard.toString())
  }
  const baseUrl = configured || normalizeUrl(base.requestBaseUrl)
  return `${baseUrl}/d/${ref}`
}

export const getDraftRawUrl = (ref: string, base: UrlBase): string => {
  const configured = normalizeUrl(base.publicBaseUrl)
  const wildcard = parseWildcardBaseUrl(configured)
  if (wildcard !== null) {
    wildcard.hostname = wildcard.hostname.slice(2)
    wildcard.pathname = `/d/${ref}/raw`
    wildcard.search = ""
    wildcard.hash = ""
    return wildcard.toString()
  }
  const baseUrl = configured || normalizeUrl(base.requestBaseUrl)
  return `${baseUrl}/d/${ref}/raw`
}

export const getDraftVersionUrl = (draftId: string, versionNumber: number, multiPage: boolean, base: UrlBase): string =>
  `${getDraftPublicUrl(draftId, base)}/v/${versionNumber}${multiPage ? "/" : ""}`

export const getDraftRefFromHost = (publicBaseUrl: string | undefined, host: string | undefined): string | null => {
  const wildcard = parseWildcardBaseUrl(publicBaseUrl)
  if (wildcard === null) return null
  const rootHost = wildcard.hostname.slice(2).toLowerCase()
  const requestHost = parseHost(host)
  if (requestHost === null || !requestHost.endsWith(`.${rootHost}`)) return null
  const label = requestHost.slice(0, -(rootHost.length + 1))
  if (DRAFT_ID_PATTERN.test(label) || slugProblem(label) === null) return label
  return null
}
