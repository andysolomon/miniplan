import type { Change, Comparison, PageChanges, Run } from "../domain/changes.ts"
import { escapeHtml } from "./web-pages.ts"

export interface ComparedDraft {
  readonly draftId: string
  readonly from: number
  readonly to: number
  readonly comparison: Comparison
}

export const changesStyles = `
    .views { display: flex; gap: 20px; padding: 0 12px; margin-top: -8px; }
    .views a { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; color: var(--dim); text-decoration: none; }
    .views a:hover { color: var(--fg); text-decoration: underline; }
    .views a[aria-current] { color: var(--fg); font-weight: 600; box-shadow: inset 0 -2px var(--fg); }
    .changes { flex: 1; min-height: 0; overflow: hidden auto; padding: 44px 48px 64px; border-radius: 10px 10px 0 0; box-shadow: 0 0 0 1px var(--line); background: var(--surface); }
    .changes:focus-visible { outline-offset: -2px; border-radius: 10px 10px 0 0; }
    .changes > * { max-width: 48rem; }
    .changes h2 { font-size: 28px; line-height: 34px; letter-spacing: -.03em; }
    .changes h2 + p { margin-top: 8px; color: var(--dim); }
    .changes section { margin-top: 32px; padding: 0; border: 0; }
    .changes h3 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 14px; line-height: 20px; font-weight: 400; color: var(--dim); }
    .changes h3.page { margin-top: 48px; padding-top: 20px; border-top: 1px solid var(--line); font-size: 17px; line-height: 24px; font-weight: 600; color: var(--fg); }
    .changes h3.page + section { margin-top: 20px; }
    .changes section p { margin-top: 4px; font-size: 21px; line-height: 31px; letter-spacing: -.012em; }
    .changes section p + p { margin-top: 16px; }
    .changes del { color: var(--dim); text-decoration: line-through; text-decoration-thickness: 1px; }
    .changes ins { text-decoration: underline; text-decoration-color: var(--hi); text-decoration-thickness: 3px; text-underline-offset: .18em; text-decoration-skip-ink: none; font-weight: 600; }
    .changes .end { margin-top: 40px; color: var(--dim); }
    .changes .versions { display: flex; flex-wrap: wrap; gap: 4px 20px; margin-top: 20px; }
    .changes .versions a { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; }
    @media (max-width: 720px) {
      .views { margin-top: 0; }
      .changes { padding: 24px 16px 40px; border-radius: 0; box-shadow: none; border-top: 1px solid var(--line); background: var(--bg); }
      .changes h2 { font-size: 24px; line-height: 30px; }
      .changes section p { font-size: 19px; line-height: 28px; }
    }
  `

const runHtml = (run: Run, at: number) => {
  const text = escapeHtml(run.text)
  return (at > 0 && run.spaced ? " " : "") +
    (run.kind === "removed" ? `<del>${text}</del>` : run.kind === "added" ? `<ins>${text}</ins>` : text)
}

const placeName = (change: Change) =>
  change.place === "below"
    ? change.heading
    : { tab: "Title in the browser tab", title: "Title", heading: "Heading", start: "Before the first heading" }[change.place]

const sections = (changes: ReadonlyArray<Change>) => {
  const groups: Array<{ readonly name: string; readonly lines: Array<string> }> = []
  for (const change of changes) {
    const name = placeName(change)
    const line = `<p dir="auto">${change.runs.map(runHtml).join("")}</p>`
    const last = groups.at(-1)
    if (last?.name === name) last.lines.push(line)
    else groups.push({ name, lines: [line] })
  }
  return groups.map(({ lines, name }) => `
        <section><h3 dir="auto">${escapeHtml(name)}</h3>${lines.join("")}</section>`).join("")
}

const pageSections = (page: PageChanges, named: boolean) =>
  (named
    ? `
        <h3 class="page">${
      page.path === "index.html" ? "First Page" : `Page ${escapeHtml(page.path)}`
    }${page.state === "changed" ? "" : ` was ${page.state}`}</h3>`
    : "") + sections(page.changes)

const versionLinks = ({ draftId, from, to }: ComparedDraft) =>
  `<p class="versions">${
    [from, to].map((version) =>
      `<a href="/d/${draftId}/v/${version}" target="_blank" rel="noopener">Open Version ${version}</a>`
    ).join("")
  }</p>`

const body = (compared: ComparedDraft) => {
  const { comparison, from, to } = compared
  const versions = `<p>You read Version ${from}. This is Version ${to}.</p>`
  switch (comparison._tag) {
    case "same":
      return `<h2>${
        comparison.scripts
          ? "The words are the same, but a script changed."
          : comparison.links
          ? "The words are the same, but a link or a picture changed."
          : comparison.moved
          ? "Some parts moved. The words are the same."
          : "Only the look changed. The words are the same."
      }</h2>${versions}${
        comparison.scripts ? "<p class=\"end\">The script can change what the Draft shows, so look at the whole Draft.</p>" : ""
      }`
    case "too-large":
      return `<h2>These two Versions are too large to compare.</h2>${versions}${versionLinks(compared)}`
    case "unreadable":
      return `<h2>These two Versions cannot be compared. One of them cannot be read.</h2>${versions}${versionLinks(compared)}`
    case "changed": {
      const named = comparison.pages.length > 1 || comparison.pages.some(({ path }) => path !== "index.html")
      return `<h2>What changed since you read it</h2>${versions}${
        comparison.pages.map((page) => pageSections(page, named)).join("")
      }${
        comparison.notShown
          ? `<p class="end">${comparison.notShown} more ${
            comparison.notShown === 1 ? "change is" : "changes are"
          } not shown here. Read the whole Draft.</p>`
          : ""
      }`
    }
  }
}

export const changesView = (compared: ComparedDraft) =>
  `<div class="changes" role="region" aria-label="What changed" tabindex="0">${body(compared)}
      </div>`
