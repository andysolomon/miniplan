import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { publicBaseUrl } from "../config.ts"
import { getRequestBaseUrl } from "../domain/public-url.ts"

/**
 * The web side of upstream's `src/web.js` and the home route in `src/api.js`.
 *
 * miniplan has no web sign-in (it needs shoo and `POSTPLAN_SESSION_SECRET`),
 * so every route behind upstream's `requireConfigured` answers what upstream
 * answers without that secret: 503 and its sign-in problem page. Sign-out
 * needs no secret upstream, so it still clears the cookie and goes home.
 */

const htmlType = "text/html; charset=utf-8"

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;")

/** Upstream's `webPage`, with only the styles the sign-in problem page uses. */
const webPage = (title: string, body: string) =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="color-scheme" content="dark">
  <style>
    :root { color-scheme: dark; --bg: #000; --fg: #fff; --muted: #8b8b8b; --accent: #8ab4ff; }
    body { margin: 0; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 15px; -webkit-font-smoothing: antialiased; }
    main { max-width: 900px; margin: 36px auto 80px; padding: 0 20px; }
    main.narrow { max-width: 560px; }
    main.center { text-align: center; margin-top: 120px; }
    h1 { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 18px; }
    p { line-height: 1.6; }
    a { color: var(--accent); text-decoration: none; }
    .muted { color: var(--muted); }
    .button { display: inline-block; background: var(--fg); color: var(--bg); border: 0; border-radius: 6px; padding: 9px 16px; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
  </style>
</head>
<body>${body}</body>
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

/** Every route upstream puts behind `requireConfigured`. */
export const webRoutes: ReadonlyArray<readonly ["GET" | "POST", HttpRouter.PathInput]> = [
  ["GET", "/auth/sign-in"],
  ["GET", "/auth/callback"],
  ["GET", "/dashboard"],
  ["GET", "/dashboard/drafts/:draftId"],
  ["POST", "/dashboard/drafts/:draftId/favorite"],
  ["POST", "/dashboard/drafts/:draftId/unfavorite"],
  ["GET", "/cli/auth"],
  ["POST", "/cli/auth/keys"],
  ["POST", "/cli/auth/keys/:apiKeyId/revoke"]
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

/**
 * The home page: what upstream's `renderHome` shows, naming miniplan, with a
 * link to the README in place of the dashboard links.
 */
const homePage = (baseUrl: string) =>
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
    <p>A Postplan-compatible draft service, running in a local kind cluster.</p>
    <pre>POSTPLAN_API_URL=${escapeHtml(baseUrl)} POSTPLAN_API_KEY=&lt;key&gt; npx postplan@0.0.6 upload ./plan.html</pre>
    <p>Setup, commands and what is deferred: <a href="https://github.com/andysolomon/miniplan#readme">README</a></p>
    <p>Health: <a href="/healthz">/healthz</a></p>
    <p>Public base URL: ${escapeHtml(baseUrl)}</p>
  </main>
</body>
</html>`

export const WebRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    const configuredBase = Option.getOrUndefined(yield* publicBaseUrl)?.trim().replace(/\/+$/, "")

    yield* router.add(
      "GET",
      "/",
      (request) =>
        Effect.succeed(
          HttpServerResponse.text(homePage(configuredBase || getRequestBaseUrl(request.headers)), {
            contentType: htmlType
          })
        )
    )

    for (const [method, path] of webRoutes) {
      yield* router.add(method, path, unavailable)
    }

    yield* router.add(
      "POST",
      "/auth/sign-out",
      HttpServerResponse.redirect("/", { status: 302, headers: { "set-cookie": clearSessionCookie } })
    )
  })
)
