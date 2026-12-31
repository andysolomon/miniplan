import { escapeHtml } from "./web-pages.ts"

const styles = `
    :root {
      color-scheme: dark light;
      --bg: #000; --fg: #fff; --dim: #a1a1aa; --line: #27272a; --surface: #0e0e11;
      --hi: #ff2e93; --on-hi: #000; --bad: #ff5a5f;
      --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --sans: "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      --ease: cubic-bezier(.2, .7, .2, 1); --t-micro: 160ms;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #fbfaf7; --fg: #141416; --dim: #5d5d66; --line: #e4e2dc; --surface: #fff;
        --hi: #d1006b; --on-hi: #fff; --bad: #c62f34;
      }
    }
    * { box-sizing: border-box; margin: 0; }
    body { background: var(--bg); color: var(--fg); font: 16px/24px var(--sans); font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; overflow-wrap: anywhere; }
    a { color: inherit; text-underline-offset: .2em; text-decoration-thickness: 1px; }
    button, input { font: inherit; color: inherit; }
    :focus-visible { outline: 2px solid var(--hi); outline-offset: 2px; border-radius: 3px; }
    h1, h2 { font-weight: 600; text-wrap: balance; }
    h1 { font-size: 40px; line-height: 44px; letter-spacing: -.035em; }
    h2 { font-size: 19px; line-height: 26px; letter-spacing: -.015em; }
    ul { list-style: none; padding: 0; }
    .dim { color: var(--dim); }
    .top { display: flex; align-items: center; gap: 4px 20px; min-height: 56px; padding: 0 32px; font-size: 14px; }
    .top a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; }
    .top a:hover { text-decoration: underline; }
    .top .brand { font-weight: 700; }
    .top .end { margin-left: auto; display: flex; align-items: center; gap: 16px; }
    main { max-width: 760px; margin: 0 auto; padding: 48px 32px 96px; }
    main.narrow { max-width: 480px; }
    main > p { margin-top: 12px; max-width: 34em; }
    section { margin-top: 48px; padding-top: 24px; border-top: 1px solid var(--line); }
    section > p { margin-top: 4px; max-width: 34em; }
    .rows { margin-top: 12px; }
    .rows li { display: flex; align-items: center; gap: 16px; min-height: 52px; border-top: 1px solid var(--line); }
    .rows li:first-child { border-top: 0; }
    .rows a { display: flex; align-items: center; min-height: 52px; font-weight: 600; text-decoration: none; }
    .rows a:hover { text-decoration: underline; }
    .rows .last { margin-left: auto; flex: none; }
    form.stack { display: grid; gap: 16px; margin-top: 24px; max-width: 420px; }
    label { display: grid; gap: 6px; font-weight: 500; }
    input { width: 100%; min-height: 44px; padding: 0 12px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; font-weight: 400; }
    .button { justify-self: start; display: inline-flex; align-items: center; min-height: 44px; padding: 0 16px; border: 1px solid var(--fg); border-radius: 8px; background: var(--fg); color: var(--bg); font-weight: 600; font-size: 15px; text-decoration: none; cursor: pointer; white-space: nowrap; }
    .button.hi { background: var(--hi); border-color: var(--hi); color: var(--on-hi); }
    .button:hover { opacity: .85; }
    .button:active { opacity: .7; }
    .text-button { min-height: 44px; padding: 0; border: 0; background: none; color: var(--dim); cursor: pointer; }
    .text-button:hover { color: var(--fg); text-decoration: underline; }
    .problem { margin-top: 16px; color: var(--bad); font-weight: 500; }
    .link { display: flex; align-items: center; gap: 12px; margin-top: 24px; padding: 12px 12px 12px 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
    .link code { flex: 1; min-width: 0; font: 14px/22px var(--mono); }
    @media (prefers-reduced-motion: no-preference) { .button, .text-button { transition: opacity var(--t-micro) var(--ease), color var(--t-micro) var(--ease); } }
    @media (max-width: 720px) {
      .top { padding: 0 16px; }
      .top .who { display: none; }
      main { padding: 24px 16px 64px; }
      h1 { font-size: 32px; line-height: 36px; }
      .link { flex-direction: column; align-items: stretch; }
      .link .button { justify-content: center; }
    }
  `

export const shell = (title: string, body: string, header = "", pageStyles = "") =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="alternate icon" href="/favicon.png" type="image/png">
  <title>${escapeHtml(title)} — Greatplan</title>
  <style>${styles}${pageStyles}</style>
</head>
<body>${header}${body}</body>
</html>`

export const messagePage = (title: string, text: string) =>
  shell(title, `
  <main class="narrow">
    <h1>${title}</h1>
    <p class="dim">${text}</p>
  </main>`)

export const signInPage = messagePage(
  "Open your invite link",
  "This browser is not signed in. Use the invite link you were sent, or ask for a new one. If this miniplan is yours, open this page on the machine it runs on."
)

export const ownerOnlyPage = messagePage(
  "Only on the machine itself",
  "My drafts and the owner's API Keys open only in a browser on the machine that runs miniplan. <a href=\"/groups\">See your Groups</a>."
)
