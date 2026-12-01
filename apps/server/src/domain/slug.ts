import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"
import type { UploadCapabilities } from "./capabilities.ts"

/** Upstream's patterns and reserved names (`src/public-url.js`). */
const DRAFT_ID_PATTERN = /^[a-z0-9]{12}$/
// One DNS label: 3-40 characters of a-z, 0-9 and inner hyphens.
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/
const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "blog",
  "cdn",
  "cli",
  "d",
  "dashboard",
  "docs",
  "files",
  "help",
  "login",
  "mail",
  "postplan",
  "raw",
  "signin",
  "static",
  "status",
  "support",
  "www"
])

/** Why a Slug cannot be used, or null when its format is fine. */
export const slugProblem = (slug: unknown): string | null => {
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) {
    return "Custom URLs are 3-40 characters of a-z, 0-9, and inner hyphens."
  }
  // DNS reserves "--" in the third and fourth characters for punycode.
  if (slug.slice(2, 4) === "--") {
    return "Custom URLs cannot have hyphens as the third and fourth characters."
  }
  if (DRAFT_ID_PATTERN.test(slug)) {
    return "Custom URLs cannot be 12 letters and numbers; that is the draft ID format."
  }
  if (RESERVED_SLUGS.has(slug)) {
    return `"${slug}" is reserved.`
  }
  return null
}

/**
 * Null when no Slug was sent. Any other value is checked, so a blank or
 * non-string Slug is refused, not ignored.
 */
export const normalizeSlug = (value: unknown): string | null => {
  if (value === undefined || value === null) return null
  return typeof value === "string" ? value.trim().toLowerCase() : ""
}

export interface SlugStatus {
  readonly slug: string
  readonly status: "available" | "yours" | "taken" | "unavailable"
  readonly message?: string
}

/** Whether `slug` is free for `accountId`, as `/api/check` reports it. */
export const slugStatus = Effect.fn("slugStatus")(
  function*(slug: string, accountId: string, capabilities: UploadCapabilities) {
    if (!capabilities.customUrls) {
      return {
        slug,
        status: "unavailable",
        message: "Custom URLs are not enabled for this account. Upload without --slug."
      } satisfies SlugStatus
    }
    const problem = slugProblem(slug)
    if (problem !== null) return { slug, status: "unavailable", message: problem } satisfies SlugStatus

    const sql = yield* SqlClient.SqlClient
    const [owner] = yield* sql<{ readonly account_id: string }>`
      SELECT account_id FROM drafts WHERE slug = ${slug} AND deleted_at IS NULL LIMIT 1
    `
    if (owner === undefined) return { slug, status: "available" } satisfies SlugStatus
    if (owner.account_id === accountId) return { slug, status: "yours" } satisfies SlugStatus
    return {
      slug,
      status: "taken",
      message: `The custom URL "${slug}" belongs to another account.`
    } satisfies SlugStatus
  }
)
