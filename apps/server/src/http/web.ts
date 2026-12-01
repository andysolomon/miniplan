import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"
import { keyPage, publicBaseUrl } from "../config.ts"
import { bootstrapAccountId, bootstrapApiKeyId, listApiKeys, type ListedApiKey, mintApiKey, revokeApiKey } from "../domain/api-keys.ts"
import { getRequestBaseUrl } from "../domain/public-url.ts"

/**
 * The web side of upstream's `src/web.js` and the home route in `src/api.js`.
 *
 * miniplan has no web sign-in (it needs shoo and `POSTPLAN_SESSION_SECRET`),
 * so every route behind upstream's `requireConfigured` answers what upstream
 * answers without that secret: 503 and its sign-in problem page. Sign-out
 * needs no secret upstream, so it still clears the cookie and goes home.
 *
 * The one exception is the "Connect your CLI" page at `/cli/auth`. With
 * `MINIPLAN_KEY_PAGE=open` it mints and revokes keys for the Bootstrap
 * Account, with no sign-in, for a deployment only trusted people can reach.
 */

const htmlType = "text/html; charset=utf-8"

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;")

/** Upstream's `webPage`, with the styles these pages use. */
const webPage = (title: string, body: string, header = "") =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="color-scheme" content="dark">
  <style>
    :root { color-scheme: dark; --bg: #000; --fg: #fff; --muted: #8b8b8b; --line: #1c1c1c; --hover: #0b0b0b; --accent: #8ab4ff; }
    body { margin: 0; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 15px; -webkit-font-smoothing: antialiased; }
    main { max-width: 900px; margin: 36px auto 80px; padding: 0 20px; }
    main.narrow { max-width: 560px; }
    main.center { text-align: center; margin-top: 120px; }
    h1 { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 18px; }
    h2 { font-size: 13px; font-weight: 600; margin: 32px -8px 4px; padding: 0 8px 8px; border-bottom: 1px solid var(--line); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    p { line-height: 1.6; }
    a { color: var(--accent); text-decoration: none; }
    code { background: #111; border: 1px solid #262626; border-radius: 5px; padding: 1px 5px; font-size: 13px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    .muted { color: var(--muted); }
    .small { font-size: 13px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
    .button { display: inline-block; background: var(--fg); color: var(--bg); border: 0; border-radius: 6px; padding: 9px 16px; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
    .linklike { background: none; border: 0; color: var(--muted); cursor: pointer; font: inherit; font-size: 13px; padding: 0; }
    .linklike:hover { color: var(--fg); }
    .top { display: flex; justify-content: space-between; align-items: center; gap: 12px; max-width: 900px; margin: 0 auto; padding: 14px 20px; border-bottom: 1px solid var(--line); }
    .top nav { display: flex; align-items: center; gap: 18px; }
    .top nav a { color: var(--muted); font-size: 14px; }
    .top nav a.active { color: var(--fg); font-weight: 600; }
    .top nav .brand { color: var(--fg); font-weight: 700; }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; }
    th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--line); font-size: 14px; }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    .keybox { display: flex; gap: 10px; align-items: center; background: #0b0b0b; border: 1px solid #262626; border-radius: 8px; padding: 14px; margin: 14px 0; }
    .keybox code { flex: 1; background: none; border: 0; font-size: 14px; }
  </style>
</head>
<body>${header}${body}</body>
</html>`

/** Upstream's `requireConfigured` message, word for word. */
const webSignInUnavailable =
  "Web sign-in is not configured on this deployment (POSTPLAN_SESSION_SECRET / POSTPLAN_PUBLIC_BASE_URL)."

/** Upstream's `renderAuthError` with that message. */
const signInProblemPage = webPage(
  "Sign-in problem — Postplan",
  `
      <main class="narrow center">
        <h1>Sign-in problem</h1>
        <p class="muted">${escapeHtml(webSignInUnavailable)}</p>
        <p><a class="button" href="/auth/sign-in">Try again</a></p>
      </main>
    `
)

const unavailable = HttpServerResponse.text(signInProblemPage, { status: 503, contentType: htmlType })

/** The routes the key page answers when it is open. */
const keyPageRoutes: ReadonlyArray<readonly ["GET" | "POST", HttpRouter.PathInput]> = [
  ["GET", "/cli/auth"],
  ["POST", "/cli/auth/keys"],
  ["POST", "/cli/auth/keys/:apiKeyId/revoke"]
]

/** Every route upstream puts behind `requireConfigured`. */
export const webRoutes: ReadonlyArray<readonly ["GET" | "POST", HttpRouter.PathInput]> = [
  ["GET", "/auth/sign-in"],
  ["GET", "/auth/callback"],
  ["GET", "/dashboard"],
  ["GET", "/dashboard/drafts/:draftId"],
  ["POST", "/dashboard/drafts/:draftId/favorite"],
  ["POST", "/dashboard/drafts/:draftId/unfavorite"],
  ...keyPageRoutes
]

/** Upstream's `clearSessionCookie`. */
const clearSessionCookie = [
  "postplan_session=",
  "Path=/",
  "HttpOnly",
  "SameSite=Lax",
  "Max-Age=0",
  ...(process.env.NODE_ENV === "development" ? [] : ["Secure"])
].join("; ")

/** Upstream's `formatDate`: `2026-12-01 08:03`, in UTC. */
const formatDate = (value: Date | string): string => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 16).replace("T", " ")
}

const pageHeader = `
    <header class="top">
      <nav>
        <a href="/" class="brand">miniplan</a>
        <a href="/cli/auth" class="active">CLI setup</a>
      </nav>
      <span class="muted small">Bootstrap Account</span>
    </header>
  `

/** The commands a page shows, naming the address Drafts are opened at. */
const loginCommand = (baseUrl: string) => `npx miniplan auth login --api-url ${baseUrl}`

/** Upstream's `renderCliAuth`, for the Bootstrap Account. */
const cliAuthPage = (baseUrl: string, keys: ReadonlyArray<ListedApiKey>) => {
  const rows = keys.map((key) => `
          <tr>
            <td>${escapeHtml(key.name)}</td>
            <td class="muted mono small">${escapeHtml(formatDate(key.created_at))}</td>
            <td class="muted mono small">${key.last_used_at ? escapeHtml(formatDate(key.last_used_at)) : "never used"}</td>
            <td>
              <form method="post" action="/cli/auth/keys/${escapeHtml(key.id)}/revoke">
                <button class="linklike" type="submit">Revoke</button>
              </form>
            </td>
          </tr>`).join("")
  return webPage(
    "CLI setup — miniplan",
    `
      <main class="narrow">
        <h1>Connect your CLI</h1>
        <p class="muted">Run <code>${escapeHtml(loginCommand(baseUrl))}</code>, generate a key, then paste it into the waiting prompt.</p>
        <form method="post" action="/cli/auth/keys">
          <button class="button" type="submit">Generate a new API key</button>
        </form>
        <p class="muted small">Each visit can mint a fresh key. Keys are shown once.</p>
        ${
      keys.length
        ? `<h2>Active keys</h2>
        <table>
          <tr><th>Name</th><th>Created</th><th>Last used</th><th></th></tr>${rows}
        </table>`
        : ""
    }
      </main>
    `,
    pageHeader
  )
}

/** Upstream's `renderCliAuthKey`. */
const newKeyPage = (baseUrl: string, token: string, keyName: string) =>
  webPage(
    "Your new API key — miniplan",
    `
      <main class="narrow">
        <h1>Your new API key</h1>
        <p class="muted">Named <strong>${escapeHtml(keyName)}</strong>. Shown once: copy it now and paste it into your terminal.</p>
        <div class="keybox">
          <code id="key">${escapeHtml(token)}</code>
          <button class="button" id="copy" type="button">Copy</button>
        </div>
        <p class="muted small">Terminal: <code>${escapeHtml(loginCommand(baseUrl))}</code>, or <code>npx miniplan auth set &lt;key&gt; --api-url ${
      escapeHtml(baseUrl)
    }</code>.</p>
        <p class="small"><a href="/cli/auth">Back to CLI setup</a></p>
        <script>
          document.getElementById("copy").addEventListener("click", async () => {
            await navigator.clipboard.writeText(document.getElementById("key").textContent);
            document.getElementById("copy").textContent = "Copied";
          });
        </script>
      </main>
    `,
    pageHeader
  )

const forbidden = HttpServerResponse.text("Cross-site request refused.", { status: 403 })

/**
 * The key page has no session cookie to protect it, so a POST from another
 * site is refused: an `Origin` must name this server, and a browser's
 * `Sec-Fetch-Site: cross-site` is refused outright. A request with neither
 * header, such as curl, is not a browser and is allowed.
 */
export const isSameOrigin = (
  headers: Readonly<Record<string, string | undefined>>,
  configuredBase: string | undefined
): boolean => {
  if (headers["sec-fetch-site"] === "cross-site") return false
  const origin = headers["origin"]
  if (origin === undefined) return true
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    return false
  }
  if (host === headers["host"]) return true
  if (configuredBase === undefined) return false
  try {
    return host === new URL(configuredBase).host
  } catch {
    return false
  }
}

/**
 * The home page: what upstream's `renderHome` shows, naming miniplan and its
 * own CLI, with links to CLI setup when the key page is open and to the README.
 */
const homePage = (baseUrl: string, keyPageOpen: boolean) =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>miniplan</title>
  <meta name="color-scheme" content="dark">
  <style>
    body { margin: 0; background: #000; color: #fff; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
    .home { max-width: 760px; margin: 64px auto; padding: 0 20px; }
    h1 { margin: 0 0 12px; font-size: 40px; line-height: 1.1; letter-spacing: -0.02em; }
    p { color: #a3a3a3; font-size: 17px; line-height: 1.6; }
    a { color: #8ab4ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    pre { overflow-x: auto; padding: 14px; border: 1px solid #262626; background: #0b0b0b; border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  </style>
</head>
<body>
  <main class="home">
    <h1>miniplan</h1>
    <p>Static HTML draft publishing for agents, on our own server.</p>
    <pre>npx miniplan upload ./plan.html</pre>
    <p>${keyPageOpen ? "<a href=\"/cli/auth\">CLI setup</a> · " : ""}<a href="https://github.com/andysolomon/miniplan#readme">README</a></p>
    <p>Health: <a href="/healthz">/healthz</a></p>
    <p>Public base URL: ${escapeHtml(baseUrl)}</p>
  </main>
</body>
</html>`

const html = (body: string) => HttpServerResponse.text(body, { contentType: htmlType })

export const WebRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const sql = yield* SqlClient.SqlClient
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "") || undefined
    const keyPageOpen = yield* keyPage
    const baseUrlOf = (request: HttpServerRequest.HttpServerRequest) =>
      configuredBase ?? getRequestBaseUrl(request.headers)
    const withSql = Effect.provideService(SqlClient.SqlClient, sql)
    const internal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logError("the key page failed", cause).pipe(
            Effect.as(HttpServerResponse.text("Internal server error.", { status: 500 }))
          )
        )
      )

    yield* router.add("GET", "/", (request) => Effect.succeed(html(homePage(baseUrlOf(request), keyPageOpen))))

    for (const [method, path] of webRoutes) {
      if (keyPageOpen && keyPageRoutes.some(([m, p]) => m === method && p === path)) continue
      yield* router.add(method, path, unavailable)
    }

    if (keyPageOpen) {
      yield* router.add("GET", "/cli/auth", (request) =>
        listApiKeys(bootstrapAccountId).pipe(
          Effect.map((keys) => html(cliAuthPage(baseUrlOf(request), keys))),
          withSql,
          internal
        ))

      yield* router.add("POST", "/cli/auth/keys", (request) => {
        if (!isSameOrigin(request.headers, configuredBase)) return Effect.succeed(forbidden)
        const keyName = `CLI · ${new Date().toISOString().slice(0, 10)}`
        return mintApiKey(bootstrapAccountId, keyName).pipe(
          Effect.map((minted) => html(newKeyPage(baseUrlOf(request), minted.token, minted.name))),
          withSql,
          internal
        )
      })

      yield* router.add("POST", "/cli/auth/keys/:apiKeyId/revoke", (request) =>
        Effect.gen(function*() {
          if (!isSameOrigin(request.headers, configuredBase)) return forbidden
          const { apiKeyId } = yield* HttpRouter.params
          if (apiKeyId !== undefined && apiKeyId !== bootstrapApiKeyId) {
            yield* revokeApiKey(bootstrapAccountId, apiKeyId)
          }
          return HttpServerResponse.redirect("/cli/auth", { status: 302 })
        }).pipe(withSql, internal))
    }

    yield* router.add(
      "POST",
      "/auth/sign-out",
      HttpServerResponse.redirect("/", { status: 302, headers: { "set-cookie": clearSessionCookie } })
    )
  })
)
