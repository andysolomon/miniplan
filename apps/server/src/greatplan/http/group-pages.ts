import { messagePage, shell } from "../../http/sign-in-pages.ts"
import { escapeHtml } from "../../http/web-pages.ts"
import { type GroupRow, inviteDays, type InviteRow, maxNameLength, type MemberRow } from "../domain/groups.ts"

export interface Viewer {
  readonly accountId: string
  readonly signedIn: boolean
}

const top = (viewer: Viewer, name?: string) => `
  <header class="top">
    <a class="brand" href="/groups">Greatplan</a>
    <div class="end">${name ? `<span class="dim who">${escapeHtml(name)}</span>` : ""}${
  viewer.signedIn
    ? "<a href=\"/cli/auth\">CLI setup</a><form method=\"post\" action=\"/groups/sign-out\"><button class=\"text-button\" type=\"submit\">Sign out</button></form>"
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

export const dayOf = (date: Date) =>
  date.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })

export const peoplePage = (
  viewer: Viewer,
  group: GroupRow & { readonly member_name: string },
  members: ReadonlyArray<MemberRow>,
  invites: ReadonlyArray<InviteRow>,
  problem?: string
) => {
  const owns = group.owner_account_id === viewer.accountId
  return shell(
    group.name,
    `
  <main>
    <h1>${escapeHtml(group.name)}</h1>
    <p><a href="/groups/${group.slug}">Read the Drafts</a></p>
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
    <p><a href="/groups/${group.slug}/people">Back to people and invites</a></p>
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

export const inviteGonePage = messagePage(
  "This invite does not work",
  "It was used, cancelled or is too old. Ask the person who sent it for a new link."
)

export const groupNotFoundPage = messagePage(
  "Group not found",
  "There is no Group here that you are in. <a href=\"/groups\">See your Groups</a>."
)
