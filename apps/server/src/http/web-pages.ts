import type { ListedApiKey } from "../domain/api-keys.ts"
import type { ListedDraft, ListedVersion } from "../domain/drafts.ts"
import type { WebSession } from "./web-auth.ts"

export const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;")

const formatDate = (value: Date | string): string => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 16).replace("T", " ")
}

const webPage = (title: string, body: string, header = "") =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="alternate icon" href="/favicon.png" type="image/png">
  <title>${escapeHtml(title)}</title>
  <meta name="color-scheme" content="dark">
  <style>
    :root { color-scheme: dark; --bg: #000; --fg: #fff; --muted: #8b8b8b; --line: #1c1c1c; --hover: #0b0b0b; --accent: #8ab4ff; --warn: #f5b84a; }
    body { margin: 0; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 15px; -webkit-font-smoothing: antialiased; }
    main { max-width: 900px; margin: 36px auto 80px; padding: 0 20px; }
    main.narrow { max-width: 560px; }
    main.center { text-align: center; margin-top: 120px; }
    h1 { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 18px; }
    h2 { font-size: 13px; font-weight: 600; margin: 32px -8px 4px; padding: 0 8px 8px; border-bottom: 1px solid var(--line); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    p { line-height: 1.6; }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { background: #111; border: 1px solid #262626; border-radius: 5px; padding: 1px 5px; font-size: 13px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    ::selection { background: #2a3f66; }
    .muted { color: var(--muted); }
    .small { font-size: 13px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
    .button { display: inline-block; background: var(--fg); color: var(--bg); border: 0; border-radius: 6px; padding: 9px 16px; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
    .button:hover { background: #d4d4d4; text-decoration: none; }
    .linklike { background: none; border: 0; color: var(--muted); cursor: pointer; font: inherit; font-size: 13px; padding: 0; }
    .linklike:hover { color: var(--fg); }
    .top { display: flex; justify-content: space-between; align-items: center; gap: 12px; max-width: 900px; margin: 0 auto; padding: 2px 20px; border-bottom: 1px solid var(--line); }
    .top nav { display: flex; align-items: center; gap: 18px; }
    .top nav a { display: inline-flex; align-items: center; min-height: 44px; color: var(--muted); font-size: 14px; }
    .top nav a:hover { color: var(--fg); text-decoration: none; }
    .top nav a.active { color: var(--fg); font-weight: 600; }
    .top nav .brand { color: var(--fg); font-weight: 700; letter-spacing: -0.01em; margin-right: 6px; }
    .top form { display: inline-flex; align-items: center; gap: 8px; }
    .avatar { width: 24px; height: 24px; border-radius: 50%; vertical-align: middle; }
    .pii { filter: blur(4px); border-radius: 3px; transition: filter .15s ease; cursor: pointer; }
    .pii:hover, .pii:focus { filter: none; outline: none; }
    .repo-link { font-family: ui-sans-serif, system-ui, sans-serif; font-weight: 400; margin-left: 8px; color: var(--muted); }
    .repo-link:hover { color: var(--fg); }
    .count { margin-left: 4px; color: var(--muted); font-size: 15px; font-weight: 400; letter-spacing: 0; }
    .row { display: grid; grid-template-columns: minmax(0, 496px) 1fr 32px 60px 96px 148px; align-items: baseline; padding: 12px 8px; margin: 0 -8px; border-bottom: 1px solid var(--line); }
    .row:hover { background: var(--hover); }
    .row-main { grid-column: 1; min-width: 0; max-width: 480px; padding-right: 16px; overflow-wrap: anywhere; }
    .row-head { display: flex; align-items: baseline; }
    .row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); font-weight: 600; }
    .row-description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; margin-top: 2px; line-height: 1.4; }
    .row-star { grid-column: 3; }
    .star { min-width: 24px; min-height: 24px; background: none; border: 0; padding: 0; text-align: left; cursor: pointer; font-size: 16px; line-height: 1; color: var(--muted); }
    .star:hover { color: var(--fg); }
    .star.on { color: var(--warn); }
    .row-meta { display: contents; }
    .row-meta > * { color: var(--muted); font-size: 13px; white-space: nowrap; }
    .row-meta a { color: var(--muted); }
    .row-meta a:hover { color: var(--fg); }
    .row-details { grid-column: 4; }
    .row-versions, .row-date { text-align: right; }
    .tag { flex: none; font-size: 12px; margin-left: 8px; }
    .tag.warn { color: var(--warn); }
    table { width: 100%; border-collapse: collapse; margin-top: 18px; }
    th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--line); font-size: 14px; }
    th { color: var(--muted); font-weight: 500; font-size: 12px; }
    tr:hover td { background: var(--hover); }
    .field { display: grid; gap: 6px; margin-bottom: 14px; font-size: 14px; }
    .field input { box-sizing: border-box; width: 100%; min-height: 44px; padding: 0 12px; background: #0b0b0b; color: var(--fg); border: 1px solid #262626; border-radius: 6px; font: inherit; font-size: 16px; }
    .key-name { min-width: 80px; overflow-wrap: anywhere; }
    .keybox { display: flex; gap: 10px; align-items: center; background: #0b0b0b; border: 1px solid #262626; border-radius: 8px; padding: 14px; margin: 14px 0; }
    .keybox code { flex: 1; background: none; border: 0; font-size: 14px; }
    @media (max-width: 720px) {
      main { margin-top: 24px; padding: 0 16px; }
      .top { padding: 2px 16px; }
      .top .account { display: none; }
      .table-scroll { overflow-x: auto; }
      .row { grid-template-columns: minmax(0, 1fr) 44px; padding: 8px 8px 4px; }
      .row-main { padding: 6px 8px 0 0; }
      .row-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; }
      .row-star { grid-column: 2; grid-row: 1; align-self: start; }
      .star { width: 44px; height: 44px; font-size: 18px; text-align: right; }
      .row-meta { grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; gap: 16px; }
      .row-details { order: 1; margin-left: auto; }
      .row-details a { display: inline-flex; align-items: center; min-height: 44px; }
    }
    @media (max-width: 350px) {
      .row-meta { gap: 10px; }
      .row-time { display: none; }
    }
  </style>
</head>
<body>${header}${body}</body>
</html>`

const webSignInUnavailable =
  "Web sign-in is not configured on this deployment."

export const signInProblemPage = webPage(
  "Sign-in problem — miniplan",
  `
      <main class="narrow center">
        <h1>Sign-in problem</h1>
        <p class="muted">${escapeHtml(webSignInUnavailable)}</p>
        <p><a class="button" href="/auth/sign-in">Try again</a></p>
      </main>
    `
)

export const signInPromptPage = (next: string) => {
  const target = `/auth/sign-in?next=${encodeURIComponent(next || "/dashboard")}`
  return webPage(
    "Sign in — miniplan",
    `
      <main class="narrow center">
        <h1>miniplan</h1>
        <p class="muted">Sign in to see the drafts you've published.</p>
        <p><a class="button" href="${escapeHtml(target)}">Continue with shoo</a></p>
        <p class="muted small">Publishing from the CLI needs an API key from your account.</p>
      </main>
    `
  )
}

export const authErrorPage = (message: string) =>
  webPage(
    "Sign-in problem — miniplan",
    `
      <main class="narrow center">
        <h1>Sign-in problem</h1>
        <p class="muted">${escapeHtml(message)}</p>
        <p><a class="button" href="/auth/sign-in">Try again</a></p>
      </main>
    `
  )

const headerIdentity = (accountName: string, session?: WebSession | null): string => {
  if (!session) return `<span class="muted small account">${escapeHtml(accountName)}</span>`
  const avatar = typeof session.pictureUrl === "string" && session.pictureUrl.startsWith("https://")
    ? `<img class="avatar" src="${escapeHtml(session.pictureUrl)}" alt="" referrerpolicy="no-referrer">`
    : ""
  const name = session.accountName && session.accountName !== session.email
    ? `<span class="muted small account">${escapeHtml(session.accountName)}</span>`
    : ""
  const email = session.email
    ? `<span class="muted small account pii" tabindex="0" title="Hover to reveal">${escapeHtml(session.email)}</span>`
    : ""
  return `
      <form method="post" action="/auth/sign-out">
        ${avatar}
        ${name}
        ${email}
        <button class="linklike" type="submit">Sign out</button>
      </form>`
}

const pageHeader = (accountName: string, active: "dashboard" | "cli", session?: WebSession | null) => `
    <header class="top">
      <nav>
        <a href="/dashboard" class="brand">miniplan</a>
        <a href="/dashboard" class="${active === "dashboard" ? "active" : ""}">My drafts</a>
        <a href="/groups">Groups</a>
        <a href="/cli/auth" class="${active === "cli" ? "active" : ""}">CLI setup</a>
      </nav>
      ${headerIdentity(accountName, session)}
    </header>
  `

export const maxKeyNameLength = 60

export interface KeyMaker {
  readonly name: string
  readonly isMember: boolean
  readonly webSession?: WebSession | null
}

const keyPageHeader = (maker: KeyMaker) =>
  maker.isMember
    ? `
    <header class="top">
      <nav>
        <a href="/groups" class="brand">miniplan</a>
        <a href="/groups">Groups</a>
        <a href="/cli/auth" class="active">CLI setup</a>
      </nav>
      <span class="muted small account">${escapeHtml(maker.name)}</span>
    </header>
  `
    : pageHeader(maker.name, "cli", maker.webSession)

const newTab = "target=\"_blank\" rel=\"noopener noreferrer\""

export interface DashboardDraft extends ListedDraft {
  readonly publicUrl: string
}

const draftRow = (draft: DashboardDraft): string => {
  const toggle = draft.favorite
    ? { action: "unfavorite", label: "Remove from favorites", star: "★", className: "star on" }
    : { action: "favorite", label: "Add to favorites", star: "☆", className: "star" }
  const path = `/dashboard/drafts/${escapeHtml(draft.draftId)}`
  const [day = "", time = ""] = formatDate(draft.updatedAt).split(" ")
  return `
          <div class="row">
            <div class="row-main">
              <div class="row-head">
                <a class="row-title" href="${escapeHtml(draft.publicUrl)}" title="${escapeHtml(draft.title)}" ${newTab}>${escapeHtml(draft.title)}</a>
                ${draft.disabled ? "<span class=\"tag warn\">disabled</span>" : ""}
              </div>
              ${draft.description ? `<div class="row-description muted small">${escapeHtml(draft.description)}</div>` : ""}
            </div>
            <form class="row-star" method="post" action="${path}/${toggle.action}">
              <button class="${toggle.className}" type="submit" title="${toggle.label}" aria-label="${toggle.label}">${toggle.star}</button>
            </form>
            <div class="row-meta">
              <span class="row-details"><a href="${path}">Details</a></span>
              <span class="row-versions mono">${draft.versionCount} version${draft.versionCount === 1 ? "" : "s"}</span>
              <span class="row-date mono">${day}<span class="row-time"> ${time}</span></span>
            </div>
          </div>`
}

interface RepoGroup {
  readonly label: string
  href: string | undefined
  readonly drafts: Array<DashboardDraft>
}

const groupByRepo = (drafts: ReadonlyArray<DashboardDraft>): ReadonlyArray<RepoGroup> => {
  const groups = new Map<string, RepoGroup>()
  for (const draft of drafts) {
    const repo = draft.repoOrg && draft.repoName ? `${draft.repoOrg}/${draft.repoName}` : ""
    const group = groups.get(repo) ?? {
      label: repo || "No repository",
      href: repo ? `https://github.com/${repo}` : undefined,
      drafts: []
    }
    groups.set(repo, group)
    if (repo && draft.repoHost) group.href = `https://${draft.repoHost}/${repo}`
    group.drafts.push(draft)
  }
  return [...groups.entries()].sort(([a], [b]) => Number(a === "") - Number(b === "")).map(([, group]) => group)
}

const draftSection = (heading: string, drafts: ReadonlyArray<DashboardDraft>) => `
        <section>
          <h2>${heading}</h2>${drafts.map(draftRow).join("")}
        </section>`

export const dashboardPage = (
  accountName: string,
  drafts: ReadonlyArray<DashboardDraft>,
  session?: WebSession | null
) => {
  const favorites = drafts.filter((draft) => draft.favorite)
  const sections = [
    ...(favorites.length ? [draftSection("Favorites", favorites)] : []),
    ...groupByRepo(drafts.filter((draft) => !draft.favorite)).map((group) =>
      draftSection(
        escapeHtml(group.label) +
          (group.href ? ` <a class="small repo-link" href="${escapeHtml(group.href)}" ${newTab}>GitHub ↗</a>` : ""),
        group.drafts
      )
    )
  ]
  return webPage(
    "My drafts — miniplan",
    `
      <main>
        <h1>My drafts${drafts.length ? ` <span class="count">${drafts.length}</span>` : ""}</h1>${
      sections.join("") ||
      `
        <p class="muted">No drafts yet. Publish one with <code>miniplan upload plan.html</code> using a key from <a href="/cli/auth">CLI setup</a>.</p>`
    }
      </main>
    `,
    pageHeader(accountName, "dashboard", session)
  )
}

export interface DraftDetail {
  readonly title: string
  readonly description: string | null
  readonly publicUrl: string
  readonly versionBaseUrl: string
}

export const draftDetailPage = (
  accountName: string,
  draft: DraftDetail,
  versions: ReadonlyArray<ListedVersion>,
  session?: WebSession | null
) => {
  const rows = versions.map((version) => `
          <tr>
            <td class="mono"><a href="${escapeHtml(draft.versionBaseUrl)}/v/${version.versionNumber}" ${newTab}>v${version.versionNumber}</a></td>
            <td>${escapeHtml(version.commitSubject ?? "")}${version.dirty ? " <span class=\"tag warn\">dirty</span>" : ""}</td>
            <td class="muted mono small">${escapeHtml(version.branch ?? "")} ${escapeHtml((version.commitSha ?? "").slice(0, 7))}</td>
            <td class="muted mono small">${escapeHtml(formatDate(version.createdAt))}</td>
          </tr>`).join("")
  return webPage(
    `${draft.title} — miniplan`,
    `
      <main>
        <p class="small"><a href="/dashboard">← My drafts</a></p>
        <h1>${escapeHtml(draft.title)}</h1>
        ${draft.description ? `<p class="muted">${escapeHtml(draft.description)}</p>` : ""}
        <p><a href="${escapeHtml(draft.publicUrl)}" ${newTab}>${escapeHtml(draft.publicUrl)}</a></p>
        <div class="table-scroll">
          <table>
            <tr><th>Version</th><th>Commit</th><th>Ref</th><th>Published</th></tr>${rows}
          </table>
        </div>
      </main>
    `,
    pageHeader(accountName, "dashboard", session)
  )
}

const uploadCommand = (baseUrl: string, key: string) =>
  `MINIPLAN_API_URL=${baseUrl} MINIPLAN_API_KEY=${key} miniplan upload ./plan.html`

export const cliAuthPage = (maker: KeyMaker, baseUrl: string, keys: ReadonlyArray<ListedApiKey>) => {
  const rows = keys.map((key) => `
          <tr>
            <td class="key-name">${escapeHtml(key.name)}</td>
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
        <p class="muted">Generate a miniplan API key, then pass it to the CLI: <code>${escapeHtml(uploadCommand(baseUrl, "<key>"))}</code></p>
        <form method="post" action="/cli/auth/keys">
          <label class="field">Name of the key, if you want one<input name="name" maxlength="${maxKeyNameLength}" placeholder="builder" autocomplete="off"></label>
          <button class="button" type="submit">Generate a new miniplan API key</button>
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
    keyPageHeader(maker)
  )
}

export const newKeyPage = (maker: KeyMaker, baseUrl: string, token: string, keyName: string) =>
  webPage(
    "Your new miniplan API key — miniplan",
    `
      <main class="narrow">
        <h1>Your new miniplan API key</h1>
        <p class="muted">Named <strong class="key-name">${escapeHtml(keyName)}</strong>. Shown once: copy it now and paste it into your terminal.</p>
        <div class="keybox">
          <code id="key">${escapeHtml(token)}</code>
          <button class="button" id="copy" type="button">Copy</button>
        </div>
        <p class="muted small">Terminal: <code>${escapeHtml(uploadCommand(baseUrl, token))}</code></p>
        <p class="small"><a href="/cli/auth">Back to CLI setup</a></p>
        <script>
          document.getElementById("copy").addEventListener("click", async () => {
            await navigator.clipboard.writeText(document.getElementById("key").textContent);
            document.getElementById("copy").textContent = "Copied";
          });
        </script>
      </main>
    `,
    keyPageHeader(maker)
  )

const homeLinks = {
  owner: "<a href=\"/dashboard\">My drafts</a> · <a href=\"/cli/auth\">CLI setup</a> · <a href=\"/groups\">Groups</a>",
  visitor: "<a href=\"/groups\">Groups</a> · <a href=\"/cli/auth\">CLI setup</a>",
  closed: "<a href=\"https://github.com/andysolomon/miniplan#readme\">README</a>"
}

export const homePage = (baseUrl: string, pages: keyof typeof homeLinks) =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="alternate icon" href="/favicon.png" type="image/png">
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
    <p>Authenticated static HTML draft publishing for agents.</p>
    <pre>miniplan upload ./plan.html</pre>
    <p>${homeLinks[pages]}</p>
    <p>Health: <a href="/healthz">/healthz</a></p>
    <p>Public base URL: ${escapeHtml(baseUrl)}</p>
  </main>
</body>
</html>`
