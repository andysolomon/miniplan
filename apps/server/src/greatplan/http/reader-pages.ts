import { changesStyles, changesView, type ComparedDraft } from "../../http/changes-page.ts"
import { shell } from "../../http/sign-in-pages.ts"
import { escapeHtml } from "../../http/web-pages.ts"
import type { GroupRow } from "../domain/groups.ts"
import { nextUnread, type ReaderDraft } from "../domain/readings.ts"
import { dayOf, type Viewer } from "./group-pages.ts"

type Group = GroupRow & { readonly member_name: string }

const styles = `
    html, body { height: 100%; }
    body { overflow: hidden; font-size: 15px; line-height: 20px; }
    .reader { display: grid; grid-template-columns: 304px minmax(0, 1fr); height: 100dvh; }
    .side { display: flex; flex-direction: column; min-height: 0; padding: 0 12px 12px; }
    .side .name { display: flex; align-items: center; gap: 10px; min-height: 60px; padding: 0 12px; }
    .side .name a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; }
    .side .name a:hover { text-decoration: underline; }
    .side .name a:first-child { font-weight: 700; }
    .side .name h1 { font-size: 15px; line-height: 20px; font-weight: 500; letter-spacing: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lists { flex: 1; min-height: 0; overflow: auto; padding: 4px; }
    .lists h2 { padding: 14px 10px 6px; font-size: 14px; line-height: 20px; font-weight: 500; letter-spacing: 0; color: var(--dim); }
    .lists li a { display: block; padding: 9px 10px; border-radius: 8px; text-decoration: none; }
    .lists li a:hover { background: var(--surface); }
    .lists li b { display: block; font-weight: 500; }
    .lists .unread b { font-weight: 700; }
    .lists li span { display: block; font-size: 13px; line-height: 18px; color: var(--dim); }
    .lists a[aria-current] { background: var(--fg); color: var(--bg); }
    .lists a[aria-current]:hover { background: var(--fg); }
    .lists a[aria-current] span { color: inherit; }
    .foot { display: flex; align-items: center; gap: 8px; padding: 8px 10px 0; font-size: 14px; color: var(--dim); }
    .foot a, .foot button { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 4px; text-decoration: none; }
    .foot a:hover { color: var(--fg); text-decoration: underline; }
    .foot .last { margin-left: auto; }
    kbd { padding: 0 5px; border: 1px solid var(--line); border-radius: 4px; font: 500 12px/18px var(--mono); color: var(--fg); }
    .stage { display: flex; flex-direction: column; min-width: 0; min-height: 0; max-width: none; margin: 0; padding: 12px 12px 0 0; }
    .sheet { flex: 1; min-height: 0; border-radius: 10px 10px 0 0; overflow: hidden; box-shadow: 0 0 0 1px var(--line); background: #fff; }
    .sheet iframe { display: block; width: 100%; height: 100%; border: 0; }
    .bar { display: flex; align-items: center; gap: 12px; min-height: 68px; padding: 8px 4px 8px 12px; }
    .bar .said { flex: 1; min-width: 0; padding: 2px 0; text-decoration: none; }
    .bar .said h2 { font-size: 15px; line-height: 20px; letter-spacing: 0; }
    .bar .said h2, .bar .said p { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bar .said:hover h2 { text-decoration: underline; text-decoration-thickness: 1px; }
    .bar .said p { font-size: 14px; color: var(--dim); }
    .bar .button { max-width: 260px; }
    .bar .button span { overflow: hidden; text-overflow: ellipsis; }
    .button.quiet { background: var(--surface); border-color: var(--line); color: var(--fg); font-weight: 500; }
    .action { flex: none; min-width: 0; }
    .stale:not(:empty) { position: relative; z-index: 2; padding: 8px 12px; background: var(--bg); color: var(--bad); font-size: 14px; font-weight: 500; }
    .none { align-self: center; margin: auto; max-width: 30em; padding: 32px; }
    .none h2 { font-size: 28px; line-height: 34px; letter-spacing: -.03em; }
    .none p { margin-top: 10px; font-size: 16px; line-height: 24px; color: var(--dim); }
    .none code { display: block; margin-top: 16px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--fg); font: 14px/22px var(--mono); }
    .all { display: none; }
    @media (max-width: 720px) {
      .reader { display: block; }
      .stage { height: 100%; padding: 0; }
      .sheet { border-radius: 0; box-shadow: none; }
      .bar { min-height: 65px; gap: 8px; padding: 10px 12px; border-top: 1px solid var(--line); }
      .bar .copy { display: none; }
      .bar .button { max-width: 46vw; padding: 0 12px; }
      .all { display: inline-flex; }
      .side { display: none; position: fixed; inset: 0 0 65px; z-index: 1; background: var(--bg); }
      .open .side, .side.always { display: flex; }
      .side.always { position: static; height: auto; }
      .reader:has(.always) { overflow: auto; }
      .lists li a { min-height: 56px; }
      .foot kbd { display: none; }
    }
  `

const personLine = (draft: ReaderDraft) => `${draft.shared_by}, through ${draft.api_key_name}`

const rowLine = (draft: ReaderDraft) =>
  !draft.unread ? personLine(draft) : draft.readVersion === undefined ? "New to you" : `You read Version ${draft.readVersion}`

const row = (group: Group, draft: ReaderDraft, openId: string | undefined) =>
  `<li><a href="/groups/${group.slug}/d/${draft.draft_id}"${draft.unread ? " class=\"unread\"" : ""}${
    draft.draft_id === openId ? " aria-current=\"page\"" : ""
  }><b>${escapeHtml(draft.title)}</b><span>${escapeHtml(rowLine(draft))}</span></a></li>`

export const readerList = (group: Group, drafts: ReadonlyArray<ReaderDraft>, openId: string | undefined) => {
  const unread = drafts.filter((draft) => draft.unread)
  const read = drafts.filter((draft) => !draft.unread)
  const rows = (some: ReadonlyArray<ReaderDraft>) => `<ul>${some.map((draft) => row(group, draft, openId)).join("")}</ul>`
  return (unread.length ? `<h2>${unread.length} to read</h2>${rows(unread)}` : "") +
    (read.length ? `<h2>${unread.length ? "Read" : "You have read everything"}</h2>${rows(read)}` : "")
}

const script = `
      const reader = document.querySelector(".reader");
      const all = document.getElementById("all");
      const copy = document.getElementById("copy");
      all?.addEventListener("click", () => all.setAttribute("aria-expanded", String(reader.classList.toggle("open"))));
      copy?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(copy.dataset.link);
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Could not copy";
        }
        setTimeout(() => { copy.textContent = "Copy link"; }, 1500);
      });
      addEventListener("keydown", (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === "Escape" && reader.classList.contains("open")) all.click();
        const key = event.key.toLowerCase();
        if (key === "j" || key === "k") document.getElementById(key === "j" ? "later" : "earlier")?.click();
      });

      const part = (id) => document.getElementById(id);
      let failures = 0;
      let timer;
      let asking = false;
      const say = (text) => { if (part("stale").textContent !== text) part("stale").textContent = text; };
      const show = (parts) => {
        const focused = document.activeElement;
        const held = focused?.id ? "#" + focused.id : focused?.matches("#lists a") ? '#lists a[href="' + focused.getAttribute("href") + '"]' : undefined;
        for (const id of ["lists", "foot", "action"]) {
          const fresh = document.createElement("template");
          fresh.innerHTML = parts[id];
          if (part(id) && part(id).innerHTML !== fresh.innerHTML) part(id).replaceChildren(fresh.content);
        }
        if (all) all.textContent = parts.all;
        if (held && !focused.isConnected) document.querySelector(held)?.focus({ preventScroll: true });
      };
      const ask = async () => {
        clearTimeout(timer);
        if (document.hidden || asking) return;
        asking = true;
        let ended = false;
        try {
          const response = await fetch(reader.dataset.list, { cache: "no-store", signal: AbortSignal.timeout(8000) });
          ended = response.status === 401;
          if (!response.ok) throw new Error(String(response.status));
          const parts = await response.json();
          if (reader.dataset.first && parts.lists) return location.assign(reader.dataset.first);
          show(parts);
          failures = 0;
          say("");
        } catch {
          failures += 1;
          if (ended) say("This browser is no longer signed in. Reload the page.");
          else if (failures > 1) say("This list is out of date. Trying again.");
        } finally {
          asking = false;
        }
        if (!ended) timer = setTimeout(ask, 10000);
      };
      document.addEventListener("visibilitychange", () => { if (!document.hidden) ask(); });
      timer = setTimeout(ask, 10000);
    `

const readerFoot = (viewer: Viewer, group: Group, drafts: ReadonlyArray<ReaderDraft>, openId: string | undefined) => {
  const at = drafts.findIndex((draft) => draft.draft_id === openId)
  const step = (id: string, label: string, key: string, draft: ReaderDraft | undefined) =>
    draft === undefined ? "" : `<a id="${id}" href="/groups/${group.slug}/d/${draft.draft_id}">${label} <kbd>${key}</kbd></a>`
  return `${
    openId === undefined
      ? ""
      : step("earlier", "Up", "K", drafts[at - 1]) + step("later", "Down", "J", drafts[at + 1])
  }<a class="last" href="/groups/${group.slug}/people">${
    group.owner_account_id === viewer.accountId ? "People and invites" : "People"
  }</a>`
}

const readerAction = (group: Group, drafts: ReadonlyArray<ReaderDraft>, openId: string, shownVersion: number) => {
  const open = drafts.find((draft) => draft.draft_id === openId)
  const next = nextUnread(drafts, openId)
  const link = (draft: ReaderDraft, label: string) =>
    `<a class="button hi" id="next" href="/groups/${group.slug}/d/${draft.draft_id}"><span>${escapeHtml(label)}</span></a>`
  if (open !== undefined && (open.readVersion ?? 0) < shownVersion) {
    return `<form method="post" action="/groups/${group.slug}/d/${openId}/read"><input type="hidden" name="version" value="${shownVersion}"><button class="button hi" id="next" type="submit"><span>${
      next ? `Next: ${escapeHtml(next.title)}` : "Mark as read"
    }</span></button></form>`
  }
  if (open?.unread) return link(open, `Read Version ${open.version_number}`)
  return next ? link(next, `Next: ${next.title}`) : "<span class=\"dim\" id=\"next\">All read</span>"
}

const allLabel = (drafts: ReadonlyArray<ReaderDraft>) => `All ${drafts.length}`

export const readerParts = (
  viewer: Viewer,
  group: Group,
  drafts: ReadonlyArray<ReaderDraft>,
  openId: string | undefined,
  shownVersion: number
) => ({
  lists: readerList(group, drafts, openId),
  foot: readerFoot(viewer, group, drafts, openId),
  action: openId === undefined ? "" : readerAction(group, drafts, openId, shownVersion),
  all: allLabel(drafts)
})

const side = (viewer: Viewer, group: Group, drafts: ReadonlyArray<ReaderDraft>, openId?: string) => `
    <nav class="side${openId === undefined ? " always" : ""}" aria-label="Drafts in ${escapeHtml(group.name)}">
      <div class="name"><a href="/groups">Greatplan</a><span class="dim">/</span><h1 title="${escapeHtml(group.name)}">${
  escapeHtml(group.name)
}</h1></div>
      <div class="lists" id="lists">${readerList(group, drafts, openId)}</div>
      <div class="foot" id="foot">${readerFoot(viewer, group, drafts, openId)}</div>
    </nav>`

const staleLine = "<p class=\"stale\" id=\"stale\" role=\"status\"></p>"

export type ReaderView = "only-draft" | "draft" | ComparedDraft

const viewLinks = (group: Group, open: ReaderDraft, view: ReaderView) => {
  if (view === "only-draft") return ""
  const path = `/groups/${group.slug}/d/${open.draft_id}`
  const link = (href: string, label: string, current: boolean) =>
    `<a href="${href}"${current ? " aria-current=\"page\"" : ""}>${label}</a>`
  return `<nav class="views" aria-label="Ways to read this Draft">${link(path, "What changed", view !== "draft")}${
    link(`${path}?view=draft`, "Whole Draft", view === "draft")
  }</nav>
      `
}

export const readerPage = (
  viewer: Viewer,
  group: Group,
  drafts: ReadonlyArray<ReaderDraft>,
  open: ReaderDraft,
  publicUrl: string,
  view: ReaderView
) =>
  shell(
    `${open.title}, ${group.name}`,
    `
  <div class="reader" data-list="/groups/${group.slug}/list?open=${open.draft_id}&amp;version=${open.version_number}">${side(viewer, group, drafts, open.draft_id)}
    <main class="stage">
      ${viewLinks(group, open, view)}${
      typeof view === "object"
        ? changesView(view)
        : `<div class="sheet"><iframe src="/d/${open.draft_id}/v/${open.version_number}" title="${escapeHtml(open.title)}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe></div>`
    }
      ${staleLine}
      <div class="bar">
        <button class="button quiet all" id="all" type="button" aria-expanded="false">${allLabel(drafts)}</button>
        <a class="said" href="${escapeHtml(publicUrl)}" target="_blank" rel="noopener" title="Open on its own page"><h2>${escapeHtml(open.title)}</h2><p>${
      open.note ? `${escapeHtml(open.note)} · ` : ""
    }Version ${open.version_number}, from ${escapeHtml(personLine(open))}, ${dayOf(open.version_at)}</p></a>
        <button class="button quiet copy" id="copy" type="button" data-link="${escapeHtml(publicUrl)}">Copy link</button>
        <div class="action" id="action">${readerAction(group, drafts, open.draft_id, open.version_number)}</div>
      </div>
    </main>
  </div>
  <script>${script}</script>`,
    "",
    view === "only-draft" ? styles : styles + changesStyles
  )

const withoutDraft = (viewer: Viewer, group: Group, drafts: ReadonlyArray<ReaderDraft>, words: string) =>
  shell(
    group.name,
    `
  <div class="reader" data-list="/groups/${group.slug}/list"${drafts.length === 0 ? ` data-first="/groups/${group.slug}"` : ""}>${side(viewer, group, drafts)}
    <main class="stage"><div class="none">${words}</div>${staleLine}</main>
  </div>
  <script>${script}</script>`,
    "",
    styles
  )

export const emptyReaderPage = (viewer: Viewer, group: Group) =>
  withoutDraft(
    viewer,
    group,
    [],
    `<h2>No Drafts are shared here yet</h2><p>Upload one, then share it from a terminal:</p><code>miniplan share &lt;draft&gt; --group ${group.slug}</code>`
  )

export const draftGonePage = (viewer: Viewer, group: Group, drafts: ReadonlyArray<ReaderDraft>) =>
  withoutDraft(
    viewer,
    group,
    drafts,
    `<h2>This Draft is no longer here</h2><p>It was taken out of ${escapeHtml(group.name)}, or its owner withdrew it.${
      drafts.length ? " Pick another from the list." : ""
    }</p>`
  )
