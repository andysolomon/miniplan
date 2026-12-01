import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import { type Issue, type PageInput, validateUpload } from "../policy/html-policy.ts"
import type { AuthenticatedKey } from "./api-keys.ts"
import type { UploadCapabilities } from "./capabilities.ts"
import { normalizeSlug, type SlugStatus, slugStatus } from "./slug.ts"

/**
 * What scripted Drafts cannot do, reported by Check so agents can plan around
 * the sandbox before they build a page. Upstream's `SANDBOX_LIMITS`.
 */
export const SANDBOX_LIMITS = [
  "script src (external scripts)",
  "fetch, XHR, WebSocket, and EventSource",
  "localStorage, sessionStorage, indexedDB, and cookies",
  "alert, confirm, and prompt",
  "workers",
  "forms",
  "iframes, embeds, and objects",
  "meta refresh"
]

/** The body of `POST /api/check`, as upstream builds it in `handleCheck`. */
export interface CheckReport {
  ok: boolean
  readonly account: { readonly id: string; readonly name: string; readonly apiKeyName: string }
  readonly flags: ReadonlyArray<string>
  readonly limits: { readonly maxBytes: number; readonly maxPages: number }
  readonly capabilities: {
    readonly inlineScripts: true
    readonly multiPage: boolean
    readonly customUrls: boolean
    readonly externalAssets: string
    readonly blockedInSandbox: ReadonlyArray<string>
  }
  totalBytes?: number
  pages?: ReadonlyArray<{
    readonly path: string
    readonly bytes: number
    readonly title: string | null
    readonly hasScripts: boolean
  }>
  issues?: ReadonlyArray<Issue>
  errors?: ReadonlyArray<string>
  warnings?: ReadonlyArray<string>
  slug?: SlugStatus
}

/** An Upload body carries one document (`html`) or a folder of Pages (`files`). */
export const requestPages = (body: Record<string, unknown>): Array<PageInput> => {
  if (Array.isArray(body.files)) {
    return body.files.map((file: unknown) => {
      const page = Predicate.isObject(file) ? file as Record<string, unknown> : {}
      return { path: page.path, html: page.html }
    })
  }
  return [{ path: "index.html", html: body.html }]
}

/**
 * A Check: what the caller can publish and, when the body carries Pages,
 * whether they would pass. Publishes nothing; reads `drafts` only for a Slug.
 */
export const checkReport = Effect.fn("checkReport")(
  function*(body: Record<string, unknown>, key: AuthenticatedKey, capabilities: UploadCapabilities) {
    const report: CheckReport = {
      ok: true,
      account: { id: key.accountId, name: key.accountName, apiKeyName: key.name },
      flags: capabilities.flags,
      limits: { maxBytes: capabilities.maxBytes, maxPages: capabilities.maxPages },
      capabilities: {
        // Always true; kept for older CLIs that print it.
        inlineScripts: true,
        multiPage: capabilities.maxPages > 1,
        customUrls: capabilities.customUrls,
        externalAssets: "https images, video, audio, fonts, and stylesheets",
        blockedInSandbox: SANDBOX_LIMITS
      }
    }

    if (body.html !== undefined || body.files !== undefined) {
      const validation = validateUpload(requestPages(body), capabilities)
      report.ok = validation.ok
      report.totalBytes = validation.totalBytes
      report.pages = validation.pages.map((page) => ({
        path: page.path,
        bytes: page.bytes,
        title: page.title,
        hasScripts: page.hasScripts
      }))
      report.issues = validation.issues
      report.errors = validation.errors
      report.warnings = validation.warnings
    }

    const slug = normalizeSlug(body.slug)
    if (slug !== null) {
      report.slug = yield* slugStatus(slug, key.accountId, capabilities)
      if (report.slug.status === "unavailable" || report.slug.status === "taken") {
        report.ok = false
      }
    }

    return report
  }
)
