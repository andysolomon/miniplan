import { appendFileSync } from "node:fs"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { type Comparison, compareVersions, type PageChanges, type PageHtml } from "../src/domain/changes.ts"

const runs = Number(process.env.FC_RUNS || 150)
const seed = Number(process.env.FC_SEED || 7)

const knownFindingsThatFailUntilFixed: Record<string, string> = {}


type Kind = "p" | "div" | "li" | "quote" | "h1" | "h2" | "h3" | "pre" | "svg" | "tr"

interface Block {
  readonly kind: Kind
  readonly cells: ReadonlyArray<ReadonlyArray<string>>
}

interface Page {
  readonly tab: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<Block>
}

type Site = ReadonlyMap<string, Page>

const contentWords = ["queue", "bank", "order", "retry", "crash", "totals", "nightly", "team", "message", "restart",
  "Plan", "Maya", "Jon", "invoice", "ledger", "Draft", "timeout", "declined"]
const commonWords = ["the", "a", "of", "and", "to", "is", "in", "on", "it", "for"]
const numbers = ["5", "10", "42", "2026", "$5", "10%", "3.5"]
const cjkWords = ["注文", "毎日", "届", "週", "確認", "日"]

const bareWord = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...contentWords) },
  { weight: 4, arbitrary: fc.constantFrom(...commonWords) },
  { weight: 2, arbitrary: fc.constantFrom(...numbers) },
  { weight: 2, arbitrary: fc.constantFrom(...cjkWords) }
)
const word = fc.tuple(bareWord, fc.constantFrom("", "", "", "", ",", ".", "()", "“”", ":")).map(([text, mark]) =>
  mark.length === 2 ? `${mark[0]}${text}${mark[1]}` : `${text}${mark}`
)
const words = (min: number, max: number) => fc.array(word, { minLength: min, maxLength: max })

const block: fc.Arbitrary<Block> = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.record({
      kind: fc.constantFrom<Kind>("p", "p", "div", "li", "quote", "pre", "svg"),
      cells: fc.oneof(words(1, 6), words(6, 20), words(20, 40)).map((one) => [one])
    })
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constantFrom<Kind>("h1", "h2", "h3"), cells: words(1, 4).map((one) => [one]) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant<Kind>("tr"), cells: fc.array(words(1, 3), { minLength: 2, maxLength: 3 }) }) }
)

const page: fc.Arbitrary<Page> = fc.record({
  title: fc.option(words(1, 4), { nil: undefined }),
  tab: words(0, 3),
  tabRepeatsTitle: fc.boolean(),
  blocks: fc.array(block, { maxLength: 10 })
}).map(({ blocks, tab, tabRepeatsTitle, title }) => ({
  tab: title !== undefined && tabRepeatsTitle ? [...title, ...(tab.length > 0 ? ["—", ...tab] : [])] : tab,
  blocks: title === undefined ? blocks : [{ kind: "h1", cells: [title] }, ...blocks]
}))

const otherPaths = ["notes.html", "docs/index.html", "old.html"]

const site: fc.Arbitrary<Site> = fc.record({
  index: page,
  others: fc.subarray(otherPaths).chain((paths) => fc.tuple(...paths.map((path) => page.map((one) => [path, one] as const))))
}).map(({ index, others }) => new Map([["index.html", index], ...others]))


type Edit =
  | { readonly _tag: "word"; readonly op: "replace" | "insert" | "delete"; readonly block: number; readonly cell: number; readonly at: number; readonly word: string }
  | { readonly _tag: "reword"; readonly block: number; readonly places: ReadonlyArray<{ readonly at: number; readonly word: string }> }
  | { readonly _tag: "insertBlock"; readonly at: number; readonly block: Block }
  | { readonly _tag: "deleteBlock"; readonly at: number }
  | { readonly _tag: "moveBlock"; readonly from: number; readonly to: number }
  | { readonly _tag: "split"; readonly at: number; readonly cut: number }
  | { readonly _tag: "merge"; readonly at: number }
  | { readonly _tag: "kind"; readonly at: number; readonly kind: Kind }
  | { readonly _tag: "tab"; readonly tab: ReadonlyArray<string> }
  | { readonly _tag: "retitle"; readonly title: ReadonlyArray<string>; readonly tab: boolean }

const index = fc.nat({ max: 40 })
const edit: fc.Arbitrary<Edit> = fc.oneof(
  { weight: 8, arbitrary: fc.record({ _tag: fc.constant("word" as const), op: fc.constantFrom("replace" as const, "insert" as const, "delete" as const), block: index, cell: index, at: index, word }) },
  { weight: 3, arbitrary: fc.record({ _tag: fc.constant("reword" as const), block: index, places: fc.array(fc.record({ at: index, word }), { minLength: 2, maxLength: 3 }) }) },
  { weight: 2, arbitrary: fc.record({ _tag: fc.constant("insertBlock" as const), at: index, block }) },
  { weight: 2, arbitrary: fc.record({ _tag: fc.constant("deleteBlock" as const), at: index }) },
  { weight: 2, arbitrary: fc.record({ _tag: fc.constant("moveBlock" as const), from: index, to: index }) },
  { weight: 1, arbitrary: fc.record({ _tag: fc.constant("split" as const), at: index, cut: index }) },
  { weight: 1, arbitrary: fc.record({ _tag: fc.constant("merge" as const), at: index }) },
  { weight: 1, arbitrary: fc.record({ _tag: fc.constant("kind" as const), at: index, kind: fc.constantFrom<Kind>("p", "div", "li", "quote", "h2") }) },
  { weight: 1, arbitrary: fc.record({ _tag: fc.constant("tab" as const), tab: words(0, 3) }) },
  { weight: 2, arbitrary: fc.record({ _tag: fc.constant("retitle" as const), title: words(1, 4), tab: fc.boolean() }) }
)

const plain = new Set<Kind>(["p", "div", "li", "quote"])

const applyEdit = (one: Page, change: Edit): Page => {
  const blocks = [...one.blocks]
  const pick = (at: number) => (blocks.length === 0 ? -1 : at % blocks.length)
  switch (change._tag) {
    case "tab":
      return { ...one, tab: change.tab }
    case "retitle": {
      const at = blocks.findIndex((block) => block.kind === "h1")
      if (at < 0) return one
      const old = blocks[at]!.cells[0]!
      blocks[at] = { kind: "h1", cells: [change.title] }
      const repeats = change.tab && old.every((word, offset) => one.tab[offset] === word)
      return { tab: repeats ? [...change.title, ...one.tab.slice(old.length)] : one.tab, blocks }
    }
    case "insertBlock":
      blocks.splice(change.at % (blocks.length + 1), 0, change.block)
      return { ...one, blocks }
    case "deleteBlock": {
      const at = pick(change.at)
      if (at >= 0) blocks.splice(at, 1)
      return { ...one, blocks }
    }
    case "moveBlock": {
      const from = pick(change.from)
      if (from < 0) return one
      const [moved] = blocks.splice(from, 1)
      blocks.splice(change.to % (blocks.length + 1), 0, moved!)
      return { ...one, blocks }
    }
    case "split": {
      const at = pick(change.at)
      const target = blocks[at]
      if (target === undefined || !plain.has(target.kind) || target.cells[0]!.length < 2) return one
      const all = target.cells[0]!
      const cut = 1 + (change.cut % (all.length - 1))
      blocks.splice(at, 1, { kind: target.kind, cells: [all.slice(0, cut)] }, { kind: target.kind, cells: [all.slice(cut)] })
      return { ...one, blocks }
    }
    case "merge": {
      const at = pick(change.at)
      const first = blocks[at]
      const second = blocks[at + 1]
      if (first === undefined || second === undefined || !plain.has(first.kind) || first.kind !== second.kind) return one
      blocks.splice(at, 2, { kind: first.kind, cells: [[...first.cells[0]!, ...second.cells[0]!]] })
      return { ...one, blocks }
    }
    case "kind": {
      const at = pick(change.at)
      const target = blocks[at]
      if (target === undefined || target.kind === "tr") return one
      blocks[at] = { kind: change.kind, cells: target.cells }
      return { ...one, blocks }
    }
    case "reword": {
      const at = pick(change.block)
      const target = blocks[at]
      if (target === undefined) return one
      const cells = target.cells.map((cell) => [...cell])
      const cell = cells[0]!
      for (const place of change.places) if (cell.length > 0) cell[place.at % cell.length] = place.word
      blocks[at] = { ...target, cells }
      return { ...one, blocks }
    }
    case "word": {
      const at = pick(change.block)
      const target = blocks[at]
      if (target === undefined) return one
      const cells = target.cells.map((cell) => [...cell])
      const cell = cells[change.cell % cells.length]!
      if (change.op === "insert") cell.splice(change.at % (cell.length + 1), 0, change.word)
      else if (cell.length === 0) return one
      else if (change.op === "replace") cell[change.at % cell.length] = change.word
      else cell.splice(change.at % cell.length, 1)
      blocks[at] = { ...target, cells }
      return { ...one, blocks }
    }
  }
}

const edits = fc.array(fc.record({ page: fc.constantFrom("index.html", ...otherPaths), edit }), { minLength: 1, maxLength: 5 })

const pageChanges = fc.oneof(
  { weight: 1, arbitrary: fc.constant<"add" | "remove" | "keep">("add") },
  { weight: 1, arbitrary: fc.constant<"add" | "remove" | "keep">("remove") },
  { weight: 6, arbitrary: fc.constant<"add" | "remove" | "keep">("keep") }
)

const editedSite = (before: Site, list: ReadonlyArray<{ readonly page: string; readonly edit: Edit }>, added: Page, change: "add" | "remove" | "keep"): Site => {
  const after = new Map(before)
  for (const { edit: one, page: path } of list) {
    const target = after.get(path)
    if (target !== undefined) after.set(path, applyEdit(target, one))
  }
  const optional = otherPaths.find((path) => (change === "add" ? !after.has(path) : after.has(path)))
  if (change === "add" && optional !== undefined) after.set(optional, added)
  if (change === "remove" && optional !== undefined) after.delete(optional)
  return after
}


const random = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const renderPage = (one: Page, noise: number): string => {
  const next = random(noise)
  const chance = (p: number) => next() < p
  const choose = <A>(items: ReadonlyArray<A>): A => items[Math.floor(next() * items.length)]!
  const space = (inPre: boolean) => (inPre ? choose([" ", "  "]) : choose([" ", " ", "\n  ", " \t", "&nbsp;", "  "]))
  const letters = (text: string) =>
    text.replace(/[a-z]/g, (letter) => (chance(0.05) ? `&#x${letter.charCodeAt(0).toString(16)};` : letter))
      .replace(/^([A-Za-z]{2})([a-z]{2,})/, (all, head: string, tail: string) => (chance(0.1) ? `${head}&shy;${tail}` : all))
  const inline = (text: string, svg: boolean) => {
    if (!chance(0.2)) return letters(text)
    const tag = svg ? "tspan" : choose(["b", "em", "strong", "span", "i", "code"])
    return `<${tag}>${letters(text)}</${tag}>`
  }
  const line = (list: ReadonlyArray<string>, svg = false, inPre = false) =>
    list.map((one) => inline(one, svg)).join(space(inPre))
  const noiseBlock = () =>
    choose([
      "<!-- a note -->",
      "<style>p { color: red }</style>",
      `<p hidden>${choose(contentWords)} secret</p>`,
      "<template><p>later words</p></template>",
      "\n"
    ])
  const wrap = (html: string) => {
    if (!chance(0.25)) return html
    const tag = choose(["div", "section", "article"])
    return `<${tag} class="x">${html}</${tag}>`
  }
  const render = (one: Block): string => {
    const words = one.cells[0]!
    switch (one.kind) {
      case "p":
        return `<p>${line(words)}</p>`
      case "div":
        return `<div>${line(words)}</div>`
      case "li":
        return `<ul><li>${line(words)}</li></ul>`
      case "quote":
        return `<blockquote><p>${line(words)}</p></blockquote>`
      case "h1":
      case "h2":
      case "h3":
        return `<${one.kind}>${line(words)}</${one.kind}>`
      case "pre":
        return `<pre>${line(words, false, true)}</pre>`
      case "svg":
        return `<svg><text>${line(words, true)}</text></svg>`
      case "tr":
        return `<table><tr>${one.cells.map((cell) => `<td>${line(cell)}</td>`).join(space(false))}</tr></table>`
    }
  }
  const body = one.blocks.map((one) => `${chance(0.2) ? noiseBlock() : ""}${wrap(render(one))}`).join("\n")
  const title = one.tab.length > 0 ? `<title>${one.tab.join(" ")}</title>` : ""
  return `<!doctype html>\n<html>\n<head>${title}</head>\n<body>\n${body}\n${chance(0.2) ? noiseBlock() : ""}</body>\n</html>\n`
}

const renderSite = (one: Site, noise: number): Array<PageHtml> =>
  [...one].map(([path, page], at) => ({ path, html: renderPage(page, noise * 31 + at) }))


const tokens = (text: string): Array<string> => text.match(/[぀-ヿ㐀-鿿豈-﫿]|[^\s぀-ヿ㐀-鿿豈-﫿\p{P}\p{S}]+/gu) ?? []

const pageTokens = (one: Page) => one.blocks.flatMap((block) => block.cells.flat().flatMap(tokens))
const blockTokens = (one: Block) => one.cells.flat().flatMap(tokens)
const tabTokens = (one: Page) => one.tab.flatMap(tokens)

const bag = (list: ReadonlyArray<string>) => {
  const counts = new Map<string, number>()
  for (const token of list) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

const sameList = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) =>
  one.length === other.length && one.every((token, at) => token === other[at])

const sameBag = (one: ReadonlyArray<string>, other: ReadonlyArray<string>) => sameList([...one].sort(), [...other].sort())

const contains = (stream: ReadonlyArray<string>, piece: ReadonlyArray<string>) => {
  if (piece.length === 0) return true
  for (let at = 0; at + piece.length <= stream.length; at++) {
    if (piece.every((token, offset) => stream[at + offset] === token)) return true
  }
  return false
}

const pageOf = (comparison: Comparison, path: string): PageChanges | undefined =>
  comparison._tag === "changed" ? comparison.pages.find((one) => one.path === path) : undefined

const show = (comparison: Comparison) =>
  comparison._tag !== "changed"
    ? comparison
    : comparison.pages.map((one) => ({
      path: one.path,
      state: one.state,
      changes: one.changes.map((change) =>
        `${change.place}${change.heading ? ` "${change.heading}"` : ""}: ${change.runs.map((run) => (run.kind === "removed" ? `[-${run.text}-]` : run.kind === "added" ? `{+${run.text}+}` : run.text)).join(" ")}`
      )
    }))

class Broken extends Error {}

const fail = (rule: string, comparison: Comparison): never => {
  throw new Broken(`${rule}\nthe code said: ${JSON.stringify(show(comparison), null, 1)}`)
}

const compare = (before: Site, after: Site, noise: readonly [number, number]) =>
  compareVersions(renderSite(before, noise[0]), renderSite(after, noise[1]))

const smallEnough = (comparison: Comparison) => {
  if (comparison._tag === "too-large" || comparison._tag === "unreadable") fail(`a small Draft came back ${comparison._tag}`, comparison)
}

const anyWordsDiffer = (before: Site, after: Site) =>
  [...new Set([...before.keys(), ...after.keys()])].some((path) => {
    const one = before.get(path)
    const other = after.get(path)
    if (one === undefined || other === undefined) return true
    return !sameBag(pageTokens(one), pageTokens(other)) || !sameBag(tabTokens(one), tabTokens(other))
  })


const noise = fc.tuple(fc.nat(), fc.nat())
const edited = fc.record({ before: site, list: edits, added: page, change: pageChanges, noise })

interface Case {
  readonly before: Site
  readonly after: Site
  readonly noise: readonly [number, number]
}

const editedCase: fc.Arbitrary<Case> = edited.map(({ added, before, change, list, noise }) => ({
  before,
  after: editedSite(before, list, added, change),
  noise
}))

const headingBecameParagraphFoundWithSeed1: Case = {
  before: new Map([["index.html", {
    tab: [],
    blocks: [
      { kind: "h2", cells: [["Budget", "plan"]] },
      { kind: "p", cells: [["We", "spend", "$5", "on", "the", "bank."]] },
      { kind: "h2", cells: [["Risks"]] },
      { kind: "p", cells: [["Nothing", "yet."]] }
    ]
  }]]),
  after: new Map([["index.html", {
    tab: [],
    blocks: [{ kind: "p", cells: [["Budget"]] }, { kind: "h2", cells: [["Risks"]] }, { kind: "p", cells: [["Nothing", "yet."]] }]
  }]]),
  noise: [0, 0]
}

const titleRenamedWithOldTitleKeptFoundWithSeed23: Case = {
  before: new Map([["index.html", {
    tab: ["Budget"],
    blocks: [{ kind: "h1", cells: [["Budget"]] }, { kind: "p", cells: [["We", "spend", "$5", "on", "the", "bank."]] }]
  }]]),
  after: new Map([["index.html", {
    tab: ["Costs"],
    blocks: [
      { kind: "p", cells: [["Budget"]] },
      { kind: "h1", cells: [["Costs"]] },
      { kind: "p", cells: [["We", "spend", "$5", "on", "the", "bank."]] }
    ]
  }]]),
  noise: [0, 0]
}

const titleFoldedIntoParagraphFoundWithSeed7: Case = {
  before: new Map([["index.html", {
    tab: ["Budget", "plan", "2026"],
    blocks: [{ kind: "h1", cells: [["Budget", "plan", "2026"]] }, { kind: "p", cells: [["We", "spend", "$5", "on", "the", "bank."]] }]
  }]]),
  after: new Map([["index.html", {
    tab: ["Costs"],
    blocks: [
      { kind: "h1", cells: [["Costs"]] },
      { kind: "p", cells: [["Budget", "plan", "2026:", "we", "spend", "$5", "on", "the", "bank."]] }
    ]
  }]]),
  noise: [0, 0]
}

interface Property {
  readonly says: string
  readonly cases: fc.Arbitrary<Case>
  readonly examples?: ReadonlyArray<Case>
  readonly check: (one: Case) => void
}

const properties: Record<string, Property> = {
  changed_when_words_differ: {
    says: "when a Page gains or loses a word, or a Page is added or removed, the answer is not \"same\"",
    cases: editedCase,
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      if (anyWordsDiffer(before, after) && comparison._tag !== "changed") fail("words differ, and the answer is not \"changed\"", comparison)
    }
  },

  every_changed_word_is_shown: {
    says: "each word a Page's body loses is in a removed run, each word it gains is in an added run, and each added or removed Page is named",
    cases: editedCase,
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      if (comparison._tag !== "changed") return
      if (comparison.notShown > 0) fail("a small Draft has changes that are not shown", comparison)
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        const one = before.get(path)
        const other = after.get(path)
        const shown = pageOf(comparison, path)
        if (one === undefined || other === undefined) {
          const state = one === undefined ? "added" : "removed"
          if (shown?.state !== state) fail(`Page ${path} was ${state} and is not named so`, comparison)
          continue
        }
        const changes = shown?.state === "changed" ? shown.changes : []
        const shownIn = (places: ReadonlyArray<string>, kind: string) =>
          bag(changes.filter((change) => places.includes(change.place)).flatMap((change) => change.runs.filter((run) => run.kind === kind).flatMap((run) => tokens(run.text))))
        const removed = shownIn(["title", "heading", "start", "below"], "removed")
        const added = shownIn(["title", "heading", "start", "below"], "added")
        const was = bag(pageTokens(one))
        const is = bag(pageTokens(other))
        for (const token of new Set([...was.keys(), ...is.keys()])) {
          const less = (was.get(token) ?? 0) - (is.get(token) ?? 0)
          if (less > 0 && (removed.get(token) ?? 0) < less) fail(`${path}: "${token}" is on the Page ${less} fewer times, and is shown removed ${removed.get(token) ?? 0} times`, comparison)
          if (less < 0 && (added.get(token) ?? 0) < -less) fail(`${path}: "${token}" is on the Page ${-less} more times, and is shown added ${added.get(token) ?? 0} times`, comparison)
        }
      }
    }
  },

  tab_title_change_is_shown: {
    says: "each word the browser tab's title loses or gains is in the old or new text of the tab's change, or of a title or heading change",
    cases: editedCase,
    examples: [titleRenamedWithOldTitleKeptFoundWithSeed23, titleFoldedIntoParagraphFoundWithSeed7],
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      for (const [path, one] of before) {
        const other = after.get(path)
        if (other === undefined) continue
        const changes = (pageOf(comparison, path)?.changes ?? []).filter((change) => ["tab", "title", "heading"].includes(change.place))
        const shown = (kind: string) => bag(changes.flatMap((change) => change.runs.filter((run) => run.kind === kind || run.kind === "same").flatMap((run) => tokens(run.text))))
        const removed = shown("removed")
        const added = shown("added")
        const was = bag(tabTokens(one))
        const is = bag(tabTokens(other))
        for (const token of new Set([...was.keys(), ...is.keys()])) {
          const less = (was.get(token) ?? 0) - (is.get(token) ?? 0)
          if (less > 0 && (removed.get(token) ?? 0) < less) fail(`${path}: the tab lost "${token}", and no tab, title or heading change shows it in the old text`, comparison)
          if (less < 0 && (added.get(token) ?? 0) < -less) fail(`${path}: the tab gained "${token}", and no tab, title or heading change shows it in the new text`, comparison)
        }
      }
    }
  },

  shown_words_are_in_the_page: {
    says: "each change spells a stretch of the old Page in its same and removed runs, and of the new Page in its same and added runs",
    cases: editedCase,
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      if (comparison._tag !== "changed") return
      for (const shown of comparison.pages) {
        const one = before.get(shown.path)
        const other = after.get(shown.path)
        if (shown.state !== "changed" || one === undefined || other === undefined) continue
        for (const change of shown.changes) {
          const [was, is] = change.place === "tab" ? [tabTokens(one), tabTokens(other)] : [pageTokens(one), pageTokens(other)]
          for (const [side, stream, kind] of [["old", was, "removed"], ["new", is, "added"]] as const) {
            const pieces: Array<Array<string>> = [[]]
            for (const run of change.runs) {
              if (run.kind === "cut") pieces.push([])
              else if (run.kind === "same" || run.kind === kind) pieces.at(-1)!.push(...tokens(run.text))
            }
            for (const piece of pieces) {
              if (!contains(stream, piece)) fail(`${shown.path}: "${piece.join(" ")}" is shown as text of the ${side} Page, and is not in it`, comparison)
            }
          }
        }
      }
    }
  },

  headings_are_headings: {
    says: "a change shown below a heading names a heading of the old or the new Page",
    cases: editedCase,
    examples: [headingBecameParagraphFoundWithSeed1],
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      if (comparison._tag !== "changed") return
      for (const shown of comparison.pages) {
        const headings = [before.get(shown.path), after.get(shown.path)].flatMap((one) => one?.blocks ?? [])
          .filter((block) => /^h\d$/.test(block.kind)).map(blockTokens)
        for (const change of shown.state === "changed" ? shown.changes : []) {
          if (change.place !== "below") continue
          const cut = change.heading.endsWith("…")
          const heading = tokens(change.heading)
          if (!headings.some((list) => sameList(cut ? list.slice(0, heading.length) : list, heading))) {
            fail(`${shown.path}: the change is shown below "${change.heading}", and no heading says that`, comparison)
          }
        }
      }
    }
  },

  same_when_only_markup_changed: {
    says: "when only markup, spacing, entities, comments, styles or hidden parts change, the answer is \"same\", not moved",
    cases: fc.record({ before: site, noise }).map(({ before, noise }) => ({ before, after: before, noise })),
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      if (comparison._tag !== "same" || comparison.moved) fail("only the markup changed, and the answer is not \"same\"", comparison)
    }
  },

  reordered_words_are_shown: {
    says: "when the words of one paragraph change order, the answer is \"changed\"",
    cases: fc.record({ before: site, pick: fc.nat(), turn: fc.nat(), noise }).map(({ before, noise, pick, turn }) => {
      const one = before.get("index.html")!
      const blocks = [...one.blocks]
      const at = blocks.length === 0 ? -1 : pick % blocks.length
      const target = blocks[at]
      if (target !== undefined && target.kind !== "tr") {
        const list = target.cells[0]!
        const by = list.length < 2 ? 0 : 1 + (turn % (list.length - 1))
        blocks[at] = { ...target, cells: [[...list.slice(by), ...list.slice(0, by)]] }
      }
      return { before, after: new Map([...before, ["index.html", { ...one, blocks }]]), noise }
    }),
    check: ({ after, before, noise }) => {
      const comparison = compare(before, after, noise)
      smallEnough(comparison)
      const one = before.get("index.html")!.blocks
      const other = after.get("index.html")!.blocks
      const reordered = one.some((block, at) => !sameList(blockTokens(block), blockTokens(other[at]!)))
      if (reordered && comparison._tag !== "changed") fail("a paragraph's words changed order, and the answer is not \"changed\"", comparison)
    }
  }
}


const render = (one: Case) => ({ before: renderSite(one.before, one.noise[0]), after: renderSite(one.after, one.noise[1]) })

const shapeOfCase = (one: Case) => {
  const comparison = compare(one.before, one.after, one.noise)
  const places = comparison._tag === "changed" ? [...new Set(comparison.pages.flatMap((page) => page.changes.map((change) => change.place)))].sort().join("+") : ""
  return `${comparison._tag}${comparison._tag === "same" && comparison.moved ? " moved" : ""} ${places}`.trim()
}

describe("What changed, on generated Drafts (the claim what-changed-shows-every-change; FC_RUNS, FC_SEED, FC_STATS)", () => {
  for (const [name, property] of Object.entries(properties)) {
    const known = name in knownFindingsThatFailUntilFixed
    it(known ? `${name}, a known finding: ${knownFindingsThatFailUntilFixed[name]}` : name, { timeout: 600_000 }, async () => {
      if (process.env.FC_STATS) fc.logStatistics(await fc.statistics(property.cases, shapeOfCase, { numRuns: runs, seed }))
      let details: fc.RunDetails<[Case]> | undefined
      const keep: fc.Plugin<[Case]> = () => ({ onAllRunsComplete: (run) => void (details = run) })
      await fc.assert(fc.property(property.cases, (one) => property.check(one)), {
        numRuns: runs,
        seed,
        plugins: [keep],
        examples: (property.examples ?? []).map((one) => [one] as [Case])
      })
        .catch(() => undefined)
      if (details === undefined) throw new Error("fast-check gave no run details")
      const failure = details.failed
        ? {
          seed: details.seed,
          path: "counterpath" in details ? details.counterpath : undefined,
          error: details.errorInstance instanceof Error ? details.errorInstance.message : String(details.errorInstance),
          ...(details.counterexample ? render(details.counterexample[0]) : {})
        }
        : undefined
      if (process.env.FORMAL_REPORT) {
        appendFileSync(process.env.FORMAL_REPORT, `${JSON.stringify({ name, known, runs: details.numRuns, failure })}\n`)
      }
      if (known) expect(failure, `${name} is listed as a known finding and now holds: remove it from knownFindingsThatFailUntilFixed and from the claim's findings`).toBeDefined()
      else expect(failure, `${property.says}\n${JSON.stringify(failure, null, 1)}`).toBeUndefined()
    })
  }
})
