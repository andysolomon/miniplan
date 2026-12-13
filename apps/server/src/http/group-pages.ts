import type { GroupDraft } from "../domain/group-drafts.ts"
import { type GroupRow, inviteDays, type InviteRow, maxNameLength, type MemberRow } from "../domain/groups.ts"
import { escapeHtml } from "./web-pages.ts"

export interface Viewer {
  readonly accountId: string
  readonly signedIn: boolean
}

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

const shell = (title: string, body: string, header = "") =>
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — Greatplan</title>
  <style>${styles}</style>
</head>
<body>${header}${body}</body>
</html>`

const top = (viewer: Viewer, name?: string) => `
  <header class="top">
    <a class="brand" href="/groups">Greatplan</a>
    <div class="end">${name ? `<span class="dim who">${escapeHtml(name)}</span>` : ""}${
  viewer.signedIn
    ? "<form method=\"post\" action=\"/groups/sign-out\"><button class=\"text-button\" type=\"submit\">Sign out</button></form>"
    : "<a href=\"/dashboard\">My drafts</a>"
}</div>
  </header>`

const problemLine = (problem: string | undefined) =>
  problem === undefined ? "" : `<p class="problem" role="alert">${escapeHtml(problem)}</p>`

const nameInput = (id: string, label: string, value = "", autocomplete = "off") =>
  `<label>${label}<input name="${id}" value="${escapeHtml(value)}" maxlength="${maxNameLength}" autocomplete="${autocomplete}" required></label>`

export const groupsPage = (
  viewer: Viewer,
  groups: ReadonlyArray<GroupRow & { readonly member_count: number }>,
  canCreate: boolean,
  form: { readonly problem?: string; readonly name?: string; readonly ownerName?: string } = {}
) =>
  shell(
    "Groups",
    `
  <main>
    <h1>Groups</h1>
    ${
      groups.length
        ? `<ul class="rows">${
          groups.map((group) =>
            `<li><a href="/groups/${group.slug}">${escapeHtml(group.name)}</a><span class="dim last">${group.member_count} ${
              group.member_count === 1 ? "person" : "people"
            }</span></li>`
          ).join("")
        }</ul>`
        : `<p class="dim">${
          canCreate ? "You have no Groups yet. Make one, then invite people to it." : "You are not in a Group yet. Ask for an invite link."
        }</p>`
    }${
      canCreate
        ? `
    <section>
      <h2>Make a Group</h2>
      <p class="dim">A Group is the people who read the same Drafts.</p>${problemLine(form.problem)}
      <form class="stack" method="post" action="/groups">
        ${nameInput("name", "Name of the Group", form.name)}
        ${nameInput("ownerName", "Your name, as the others will see it", form.ownerName, "name")}
        <button class="button" type="submit">Make Group</button>
      </form>
    </section>`
        : ""
    }
  </main>`,
    top(viewer)
  )

const dayOf = (date: Date) =>
  date.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })

export const groupPage = (
  viewer: Viewer,
  group: GroupRow & { readonly member_name: string },
  members: ReadonlyArray<MemberRow>,
  invites: ReadonlyArray<InviteRow>,
  problem?: string,
  drafts?: ReadonlyArray<GroupDraft>
) => {
  const owns = group.owner_account_id === viewer.accountId
  return shell(
    group.name,
    `
  <main>
    <h1>${escapeHtml(group.name)}</h1>${
      drafts === undefined ? "" : drafts.length === 0
        ? `
    <p class="dim">No Drafts are shared here yet. Share one of yours with:</p>
    <p><code>miniplan share &lt;draft&gt; --group ${group.slug}</code></p>`
        : `
    <ul class="rows" aria-label="Drafts">${
          drafts.map((draft) =>
            `<li><div style="padding: 4px 0 12px"><a href="/d/${draft.slug ?? draft.draft_id}">${escapeHtml(draft.title)}</a>${
              draft.note === null ? "" : `<p>${escapeHtml(draft.note)}</p>`
            }<p class="dim">Shared by ${escapeHtml(draft.shared_by)}. Version ${draft.version_number}, ${
              dayOf(draft.version_at)
            }, by ${escapeHtml(draft.api_key_name)}</p></div></li>`
          ).join("")
        }</ul>`
    }
    <section>
      <h2>People</h2>
      <ul class="rows">${
      members.map((member) =>
        `<li><span>${escapeHtml(member.name)}</span>${
          member.account_id === viewer.accountId ? "<span class=\"dim last\">You</span>" : ""
        }</li>`
      ).join("")
    }</ul>
    </section>${
      owns
        ? `
    <section>
      <h2>Invite someone</h2>
      <p class="dim">You get a link to send them. It works once, for ${inviteDays} days.</p>${problemLine(problem)}
      <form class="stack" method="post" action="/groups/${group.slug}/invites">
        ${nameInput("name", "Their name")}
        <button class="button" type="submit">Make invite link</button>
      </form>${
          invites.length
            ? `
      <ul class="rows" aria-label="Invites not used yet">${
              invites.map((invite) =>
                `<li><span>${escapeHtml(invite.invitee_name)} <span class="dim">has until ${dayOf(invite.expires_at)}</span></span>
        <form class="last" method="post" action="/groups/${group.slug}/invites/${invite.id}/cancel"><button class="text-button" type="submit" aria-label="Cancel the invite for ${
                  escapeHtml(invite.invitee_name)
                }">Cancel</button></form></li>`
              ).join("")
            }</ul>`
            : ""
        }
    </section>`
        : ""
    }
  </main>`,
    top(viewer, group.member_name)
  )
}

export const newInvitePage = (viewer: Viewer, group: GroupRow & { readonly member_name: string }, name: string, link: string) =>
  shell(
    "Invite link",
    `
  <main>
    <h1>Send this link to ${escapeHtml(name)}</h1>
    <p class="dim">It is shown once. It lets one person into ${escapeHtml(group.name)} and stops working after that, or after ${inviteDays} days.</p>
    <div class="link"><code id="link">${escapeHtml(link)}</code><button class="button hi" id="copy" type="button">Copy link</button></div>
    <p><a href="/groups/${group.slug}">Back to ${escapeHtml(group.name)}</a></p>
    <script>
      document.getElementById("copy").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        try {
          await navigator.clipboard.writeText(document.getElementById("link").textContent);
          button.textContent = "Copied";
        } catch {
          getSelection().selectAllChildren(document.getElementById("link"));
          button.textContent = "Selected, press copy";
        }
      });
    </script>
  </main>`,
    top(viewer, group.member_name)
  )

export const joinPage = (token: string, groupName: string, name: string, problem?: string) =>
  shell(
    `Join ${groupName}`,
    `
  <main class="narrow">
    <h1>Join ${escapeHtml(groupName)}</h1>
    <p class="dim">You will see the Drafts this Group shares. This browser stays signed in, so there is no password.</p>${problemLine(problem)}
    <form class="stack" method="post" action="/join/${escapeHtml(token)}">
      ${nameInput("name", "Your name, as the others will see it", name, "name")}
      <button class="button hi" type="submit">Join ${escapeHtml(groupName)}</button>
    </form>
  </main>`
  )

const messagePage = (title: string, text: string) =>
  shell(title, `
  <main class="narrow">
    <h1>${title}</h1>
    <p class="dim">${text}</p>
  </main>`)

export const inviteGonePage = messagePage(
  "This invite does not work",
  "It was used, cancelled or is too old. Ask the person who sent it for a new link."
)

export const signInPage = messagePage(
  "Open your invite link",
  "This browser is not signed in. Use the invite link you were sent, or ask for a new one. If this miniplan is yours, open this page on the machine it runs on."
)

export const groupNotFoundPage = messagePage(
  "Group not found",
  "There is no Group here that you are in. <a href=\"/groups\">See your Groups</a>."
)
