import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { publicBaseUrl } from "../config.ts"
import { type DraftRow, findPublicDraftVersion, type PageRow, type VersionRow } from "../domain/drafts.ts"
import { getDraftRefFromHost } from "../domain/public-url.ts"
import { DraftStorage } from "../storage/service.ts"

export const htmlType = "text/html; charset=utf-8"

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

export const notFound = HttpServerResponse.text(notFoundPage, { status: 404, contentType: htmlType })

const internalError = HttpServerResponse.jsonUnsafe({ ok: false, error: "Internal server error." }, { status: 500 })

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
  readonly segments: ReadonlyArray<string>
}

const draftTarget = (path: string, hostRef: string | null): DraftTarget | undefined => {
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
  if (hostRef !== null) return { ref: hostRef, segments }
  if (segments[0] !== "d" || !segments[1]) return undefined
  return { ref: segments[1].toLowerCase(), segments: segments.slice(2) }
}

const sendPage = Effect.fn("sendPage")(function*(draft: DraftRow, version: VersionRow, page: PageRow) {
  const storage = yield* DraftStorage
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

export const serveDraft = Effect.fn("serveDraft")(function*(
  request: HttpServerRequest.HttpServerRequest,
  configuredBase: string | undefined
) {
  if (request.method !== "GET" && request.method !== "HEAD") return notFound
  const sql = yield* SqlClient.SqlClient
  const queryStart = request.url.indexOf("?")
  const path = queryStart === -1 ? request.url : request.url.slice(0, queryStart)
  const query = queryStart === -1 ? "" : request.url.slice(queryStart)
  const redirectTo = (location: string) => HttpServerResponse.redirect(`${location}${query}`, { status: 302 })

  const hostRef = getDraftRefFromHost(configuredBase, request.headers["host"])
  const target = draftTarget(path, hostRef)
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

  if (rawWithSlash && multiPage) return redirectTo(path.slice(0, -1))

  if (pagePath === "" || pagePath === "index.html") {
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

export const serveDraftSafely = (
  request: HttpServerRequest.HttpServerRequest,
  configuredBase: string | undefined,
  sql: SqlClient.SqlClient,
  storage: DraftStorage["Service"]
) =>
  serveDraft(request, configuredBase).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.provideService(DraftStorage, storage),
    Effect.catchCause((cause) => Effect.logError("serving a draft failed", cause).pipe(Effect.as(internalError)))
  )

export const ServeRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)

    yield* router.add("*", "/*", (request) => serveDraftSafely(request, configuredBase, sql, storage))
  })
)
