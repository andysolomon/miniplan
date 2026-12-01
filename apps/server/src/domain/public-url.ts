const normalizeUrl = (value: unknown): string => typeof value === "string" ? value.trim().replace(/\/+$/, "") : ""

export interface UrlBase {
  readonly publicBaseUrl: string | undefined
  readonly requestBaseUrl: string
}

const baseUrl = ({ publicBaseUrl, requestBaseUrl }: UrlBase): string =>
  normalizeUrl(publicBaseUrl) || normalizeUrl(requestBaseUrl)

export const getRequestBaseUrl = (headers: Readonly<Record<string, string | undefined>>): string => {
  const forwardedProto = headers["x-forwarded-proto"]
  const protocol = forwardedProto ? forwardedProto.split(",")[0]!.trim() : "http"
  return `${protocol}://${headers.host}`
}

export const getDraftPublicUrl = (ref: string, base: UrlBase): string => `${baseUrl(base)}/d/${ref}`

export const getDraftRawUrl = (ref: string, base: UrlBase): string => `${baseUrl(base)}/d/${ref}/raw`

export const getDraftVersionUrl = (draftId: string, versionNumber: number, multiPage: boolean, base: UrlBase): string =>
  `${getDraftPublicUrl(draftId, base)}/v/${versionNumber}${multiPage ? "/" : ""}`
