import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { DraftStorage } from "../storage/DraftStorage.ts"

/**
 * Draft serving, ported from upstream's `serveDraft`, `sendPage` and
 * `findPublicDraftVersion`. Every client gets the exact uploaded bytes: no
 * browser detection, wrapper or interstitial. Only the response headers
 * differ between a script-free page and a scripted one.
 */

const htmlType = "text/html; charset=utf-8"

/** Upstream's `renderNotFound`, the body of every 404 on a draft route. */
const notFoundPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Draft not found</title>
  <meta name="color-scheme" content="dark">
  <style>
    body {
      margin: 0;
      background: #000;
      color: #fff;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }

    .home {
      max-width: 760px;
      margin: 64px auto;
      padding: 0 20px;
    }

    h1 {
      margin: 0 0 12px;
      font-size: 40px;
      line-height: 1.1;
      letter-spacing: -0.02em;
    }

    p {
      color: #a3a3a3;
      font-size: 17px;
      line-height: 1.6;
    }
  </style>
</head>
<body>
      <main class="home">
        <h1>Draft not found</h1>
        <p>The requested draft is unavailable.</p>
      </main>
    </body>
</html>`

const notFound = HttpServerResponse.text(notFoundPage, { status: 404, contentType: htmlType })

const internalError = HttpServerResponse.jsonUnsafe({ ok: false, error: "Internal server error." }, { status: 500 })

/**
 * Upstream's `draftContentSecurityPolicy`. A scripted page gets a response
 * sandbox without `allow-same-origin`: its scripts can change its own DOM but
 * run in an opaque origin. Images, media, fonts and stylesheets may load from
 * any https host.
 */
export const draftContentSecurityPolicy = (allowInlineScripts: boolean): string => {
  const inline = allowInlineScripts ? "'unsafe-inline'" : "'none'"
  const directives = [
    "default-src 'none'",
    `script-src ${inline}`,
    `script-src-attr ${inline}`,
    "style-src 'unsafe-inline' https:",
    "img-src https: data:",
    "media-src https: data:",
    "font-src https: data:",
    "connect-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri https:",
    "form-action 'none'"
  ]
  if (allowInlineScripts) {
    directives.push("sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox")
  }
  return directives.join("; ")
}

interface DraftTarget {
  readonly ref: string
  /** The path below the Draft root: `/d/<ref>` gives `[]`, `/d/<ref>/` gives `[""]`. */
  readonly segments: ReadonlyArray<string>
}

/**
 * Upstream's `draftTarget`, apex form only. Each segment is decoded once; an
 * undecodable segment or an encoded "/" names no Draft.
 */
const draftTarget = (path: string): DraftTarget | undefined => {
  const segments: Array<string> = []
  for (const raw of path.split("/").slice(1)) {
    let segment: string
    try {
      segment = decodeURIComponent(raw)
    } catch {
      return undefined
    }
    if (segment.includes("/")) return undefined
    segments.push(segment)
  }
  if (segments[0] !== "d" || !segments[1]) return undefined
  return { ref: segments[1].toLowerCase(), segments: segments.slice(2) }
}

interface DraftRow {
  readonly id: string
  readonly current_version_id: string | null
}

/** The fields a Page is served from, on a Version row (its index.html) or a `draft_pages` row. */
interface PageRow {
  readonly object_key: string
  readonly has_inline_script: boolean | null
}

interface VersionRow extends PageRow {
  readonly id: string
  readonly version_number: number
  readonly page_count: number | null
}

/**
 * Draft routes: `/d/<ref>`, `/d/<ref>/raw`, `/d/<ref>/v/<n>`, the same under
 * `v/<n>/`, and Page paths. Any other request answers upstream's 404 page,
 * with the global headers, whatever its method.
 *
 * A wildcard on the plain router: the find-my-way router always prefers the
 * API's static routes, so this only sees paths nothing else claims.
 */
export const ServeRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage

    /** `ref` is a Draft id or a Slug; the formats never overlap. Deleted and Disabled Drafts are not found. */
    const findPublicDraftVersion = Effect.fn("findPublicDraftVersion")(
      function*(ref: string, versionNumber: number | undefined) {
        const [draft] = yield* sql<DraftRow>`
          SELECT * FROM drafts
          WHERE (id = ${ref} OR slug = ${ref}) AND deleted_at IS NULL AND disabled_at IS NULL
          LIMIT 1
        `
        if (draft === undefined) return undefined
        const [version] = versionNumber === undefined
          ? yield* sql<VersionRow>`SELECT * FROM draft_versions WHERE id = ${draft.current_version_id} LIMIT 1`
          : yield* sql<VersionRow>`
              SELECT * FROM draft_versions WHERE draft_id = ${draft.id} AND version_number = ${versionNumber} LIMIT 1
            `
        return version === undefined ? undefined : { draft, version }
      }
    )

    /**
     * One Page with its headers: the Version row for index.html, or a
     * `draft_pages` row. miniplan has no anonymous Uploads, so every Version
     * was made with an API Key and a scripted Page may run its scripts.
     */
    const sendPage = Effect.fn("sendPage")(function*(draft: DraftRow, version: VersionRow, page: PageRow) {
      const html = yield* storage.get(page.object_key).pipe(
        Effect.flatMap(Option.match({
          onNone: () => Effect.die(new Error(`object ${page.object_key} is missing`)),
          onSome: Effect.succeed
        }))
      )
      return HttpServerResponse.text(html, {
        contentType: htmlType,
        headers: {
          "content-security-policy": draftContentSecurityPolicy(page.has_inline_script === true),
          "x-postplan-draft-id": draft.id,
          "x-postplan-draft-version": String(Number(version.version_number))
        }
      })
    })

    /**
     * Below the Draft root, `v/<n>/` pins a Version, `raw` (or `raw/`) names
     * the index Page, and anything else names a Page of a multi-page Version.
     */
    const serveDraft = Effect.fn("serveDraft")(function*(request: HttpServerRequest.HttpServerRequest) {
      // Upstream serves Drafts on GET only; every other method gets its 404 page.
      if (request.method !== "GET" && request.method !== "HEAD") return notFound
      const queryStart = request.url.indexOf("?")
      const path = queryStart === -1 ? request.url : request.url.slice(0, queryStart)
      const query = queryStart === -1 ? "" : request.url.slice(queryStart)
      // Redirects stay inside the Draft and keep the query. Every target
      // starts with the Draft root, so it can never become "//host".
      const redirectTo = (location: string) => HttpServerResponse.redirect(`${location}${query}`, { status: 302 })

      const target = draftTarget(path)
      if (target === undefined) return notFound

      let parts = target.segments
      let versionNumber: number | undefined
      if (parts[0] === "v") {
        if (!/^[1-9]\d{0,8}$/.test(parts[1] ?? "")) return notFound
        versionNumber = Number(parts[1])
        parts = parts.slice(2)
      }
      const rawWithSlash = parts[0] === "raw" && parts.length === 2 && parts[1] === ""
      if (parts[0] === "raw" && (parts.length === 1 || rawWithSlash)) parts = [""]

      const found = yield* findPublicDraftVersion(target.ref, versionNumber)
      if (found === undefined) return notFound
      const { draft, version } = found

      const multiPage = Number(version.page_count || 1) > 1
      const pagePath = parts.join("/")

      // Relative links on ".../raw/" would resolve under "raw/"; ".../raw"
      // resolves them against the Draft root, like the index Page itself.
      if (rawWithSlash && multiPage) return redirectTo(path.slice(0, -1))

      if (pagePath === "" || pagePath === "index.html") {
        // Relative links between Pages only resolve from a URL ending in "/".
        // A single-page Draft is served at its root as it is.
        if (parts.length === 0 && multiPage) return redirectTo(`${path}/`)
        return yield* sendPage(draft, version, version)
      }
      if (!multiPage) return notFound

      const candidates = pagePath.endsWith("/")
        ? [`${pagePath}index.html`]
        : pagePath.endsWith(".html")
        ? [pagePath]
        : [`${pagePath}.html`, `${pagePath}/index.html`]
      const rows = yield* sql<PageRow & { readonly path: string }>`
        SELECT * FROM draft_pages WHERE draft_version_id = ${version.id} AND path IN ${sql.in(candidates)}
      `
      const page = candidates.map((candidate) => rows.find((row) => row.path === candidate)).find(Boolean)
      if (page === undefined) return notFound
      if (page.path === `${pagePath}/index.html`) return redirectTo(`${path}/`)
      return yield* sendPage(draft, version, page)
    })

    yield* router.add(
      "*",
      "/*",
      (request) =>
        serveDraft(request).pipe(
          Effect.catchCause((cause) => Effect.logError("serving a draft failed", cause).pipe(Effect.as(internalError)))
        )
    )
  })
)
