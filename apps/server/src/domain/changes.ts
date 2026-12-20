import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { SqlClient } from "effect/sql"
import { defaultTreeAdapter, type DefaultTreeAdapterMap, type DefaultTreeAdapterTypes, type TreeAdapter } from "parse5"
import { parseDocument, ParseTooCostly, workFor } from "../policy/bounded-parse.ts"
import { DraftStorage } from "../storage/DraftStorage.ts"

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

export interface PageHtml {
  readonly path: string
  readonly html: string
}

export interface Run {
  readonly kind: "same" | "removed" | "added" | "cut"
  readonly text: string
  readonly spaced: boolean
}

export interface Change {
  readonly place: "tab" | "title" | "heading" | "start" | "below"
  readonly heading: string
  readonly runs: ReadonlyArray<Run>
}

export interface PageChanges {
  readonly path: string
  readonly state: "changed" | "added" | "removed"
  readonly changes: ReadonlyArray<Change>
}

export type Comparison =
  | { readonly _tag: "same"; readonly moved: boolean; readonly scripts: boolean; readonly links: boolean }
  | { readonly _tag: "changed"; readonly pages: ReadonlyArray<PageChanges>; readonly notShown: number }
  | { readonly _tag: "too-large" }
  | { readonly _tag: "unreadable" }

export const maxCompareBytes = 4 * 1024 * 1024
const maxWords = 200_000
const maxBlocks = 60_000
const maxDepth = 600
const maxParseSteps = 16_000_000
const maxCompareSteps = 40_000_000
const maxTableCells = 1_000_000
const maxShownWords = 20_000
const maxShownChanges = 300

const longMoveWords = 8
const samePlaceWords = 12
const commonBlocks = 32
const contextWords = 8
const maxHeadingWords = 24

class TooLarge extends Error {}

const spend = (budget: { left: number }, steps: number) => {
  budget.left -= steps
  if (budget.left < 0) throw new TooLarge()
}

const skippedTags = new Set(["style", "template", "noscript", "iframe", "datalist", "defs", "desc", "metadata"])

const inlineTags = new Set(
  `a abbr acronym b bdi bdo big br cite code data del dfn em font i img input ins kbd mark math nobr output picture q
  rp rt ruby s samp small source span strike strong sub sup svg td th time tt u var wbr`.split(/\s+/)
)

const linkAttributes = new Set(["href", "src", "srcset", "poster", "alt"])

const codeTags = new Set(["pre", "code", "kbd", "samp"])

const joinedTags = new Set(["code", "kbd", "samp", "span", "b", "i", "em", "strong", "tspan"])

const commonWords = new Set(
  `a about after all also an and any are as at be been before but by can could did do does each for from had has have
  he her his how i if in into is it its may more most must no not now of on one only or other our out over she should
  so some such than that the their them then there these they this those to up was we were what when where which who
  will with would you your`.split(/\s+/)
)

const cell = "\u0001"
const invisible = /[­​⁠﻿]/g
const unspacedScript = /[぀-ヿ㐀-鿿豈-﫿]/
const opening = new Set("([{\"'“‘«¿¡「『（")
const closing = new Set(".,;:!?)]}\"'”’»…。、，！？」』）")

interface Block {
  readonly words: ReadonlyArray<number>
  readonly glued: ReadonlyArray<boolean>
  readonly level: number
  readonly under: number
}

interface PageText {
  readonly title: Block
  readonly blocks: ReadonlyArray<Block>
  readonly scripts: string
  readonly links: string
}

class Vocabulary {
  readonly ids = new Map<string, number>()
  readonly texts: Array<string> = []
  readonly content: Array<boolean> = []
  readonly parsing = { left: maxParseSteps }
  readonly parserWork = workFor(maxCompareBytes)
  readonly comparing = { left: maxCompareSteps }
  words = 0
  blocks = 0

  id(text: string): number {
    const known = this.ids.get(text)
    if (known !== undefined) return known
    const id = this.texts.length
    this.ids.set(text, id)
    this.texts.push(text)
    this.content.push(!commonWords.has(text.toLowerCase()) && /[\p{L}\p{N}]/u.test(text))
    return id
  }
}

const splitWords = (text: string, vocabulary: Vocabulary): Pick<Block, "words" | "glued"> => {
  const words: Array<number> = []
  const glued: Array<boolean> = []
  const add = (word: string, glue: boolean) => {
    if (++vocabulary.words > maxWords) throw new TooLarge()
    words.push(vocabulary.id(word))
    glued.push(glue)
  }
  const separator = vocabulary.id(cell)
  for (const word of text.replace(invisible, "").split(/\s+/)) {
    if (word === "") continue
    if (word === cell) {
      if (words.length && words.at(-1) !== separator) add(cell, false)
      continue
    }
    let start = 0
    let end = word.length
    while (start < end && opening.has(word[start]!)) start++
    while (end > start && closing.has(word[end - 1]!)) end--
    if (start === end) {
      add(word, false)
      continue
    }
    if (start > 0) add(word.slice(0, start), false)
    const core = word.slice(start, end)
    if (unspacedScript.test(core)) {
      let first = true
      for (const part of core.match(/[぀-ヿ㐀-鿿豈-﫿]|[^぀-ヿ㐀-鿿豈-﫿]+/g)!) {
        add(part, !first || start > 0)
        first = false
      }
    } else {
      add(core, start > 0)
    }
    if (end < word.length) add(word.slice(end), true)
  }
  if (words.at(-1) === separator) {
    words.pop()
    glued.pop()
  }
  return { words, glued }
}

const parsePage = (html: string, vocabulary: Vocabulary) => {
  let depth = 0
  const treeAdapter: TreeAdapter<DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createElement: (tagName, namespace, attributes) => {
      spend(vocabulary.parsing, 10 + depth)
      return defaultTreeAdapter.createElement(tagName, namespace, attributes)
    },
    onItemPush: () => {
      if (++depth > maxDepth) throw new TooLarge()
    },
    onItemPop: () => {
      depth--
    }
  }
  return parseDocument(html, vocabulary.parserWork, { treeAdapter })
}

const isElement = (node: Node): node is Element => "tagName" in node

const isText = (node: Node): node is DefaultTreeAdapterTypes.TextNode => node.nodeName === "#text"

const svgBlocks = new Set(["text", "foreignObject"])

const isBlock = (node: Node) =>
  isElement(node) &&
  (node.namespaceURI === "http://www.w3.org/2000/svg" && node.tagName !== "svg"
    ? svgBlocks.has(node.tagName)
    : !inlineTags.has(node.tagName))

const rawText = (element: Element) => element.childNodes.map((child) => (isText(child) ? child.value : "")).join("")

const needsSpace = (left: string, right: string) =>
  (/\p{Lu}/u.test(right) && /[\p{Ll}\p{N}]/u.test(left)) || (/\p{N}/u.test(right) && /\p{Ll}/u.test(left))

const readPage = (html: string, vocabulary: Vocabulary): PageText => {
  const blocks: Array<Block> = []
  let title = ""
  let scripts = ""
  let links = ""
  let text = ""
  let level = 0
  let pre = 0
  let code = 0
  let under = -1
  let lastLetter = ""
  let seam = false

  const write = (value: string) => {
    if (value === "") return
    if (seam && code === 0 && needsSpace(lastLetter, value[0]!)) text += " "
    seam = false
    text += value
    lastLetter = value.at(-1)!
  }

  const flush = () => {
    if (text !== "") {
      const split = splitWords(text, vocabulary)
      if (split.words.length) {
        if (++vocabulary.blocks > maxBlocks) throw new TooLarge()
        blocks.push({ ...split, level, under })
        if (level > 0) under = blocks.length - 1
      }
    }
    text = ""
    lastLetter = ""
  }

  const stack: Array<Node | (() => void)> = [parsePage(html, vocabulary)]
  while (stack.length) {
    const node = stack.pop()!
    if (typeof node === "function") {
      node()
      continue
    }
    if (isText(node)) {
      if (pre === 0) {
        write(node.value)
      } else {
        node.value.split("\n").forEach((line, at) => {
          if (at > 0) flush()
          write(line)
        })
      }
      continue
    }
    if (!("childNodes" in node)) continue
    const tag = isElement(node) ? node.tagName.toLowerCase() : ""
    if (isElement(node)) {
      if (tag === "script") scripts += `${rawText(node)}\n`
      if (tag === "title" && title === "" && node.namespaceURI === "http://www.w3.org/1999/xhtml") title = rawText(node)
      if (tag === "script" || tag === "title" || skippedTags.has(tag)) continue
      if (node.attrs.some((attribute) => attribute.name === "hidden")) continue
      for (const { name, value } of node.attrs) {
        if (linkAttributes.has(name)) links += `${name}=${value}\n`
        else if (name.startsWith("on")) scripts += `${value}\n`
      }
      if (tag === "br") {
        if (pre > 0) flush()
        else write(" ")
        continue
      }
      if (tag === "td" || tag === "th") write(` ${cell} `)
      if (isBlock(node)) {
        flush()
        const outside = level
        if (/^h[1-6]$/.test(tag)) level = Number(tag[1])
        if (tag === "pre") pre++
        stack.push(() => {
          flush()
          level = outside
          if (tag === "pre") pre--
        })
      } else if (tag !== "sub" && tag !== "sup") {
        seam = true
        stack.push(() => void (seam = true))
      }
      if (codeTags.has(tag)) {
        code++
        stack.push(() => void code--)
      }
    }
    const children = node.childNodes
    const apart = pre === 0 && !joinedTags.has(tag) && !children.some((child) => isText(child) && child.value.trim() !== "")
    const between = apart && children.some(isBlock) ? flush : () => write(" ")
    for (let at = children.length - 1; at >= 0; at--) {
      stack.push(children[at]!)
      if (apart && at > 0) stack.push(between)
    }
  }
  flush()
  return { title: { ...splitWords(title, vocabulary), level: 0, under: -1 }, blocks, scripts, links }
}

const inOrder = (pairs: ReadonlyArray<readonly [number, number]>) => {
  const tails: Array<number> = []
  const before = new Int32Array(pairs.length)
  pairs.forEach(([, b], at) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (pairs[tails[middle]!]![1] < b) low = middle + 1
      else high = middle
    }
    before[at] = low === 0 ? -1 : tails[low - 1]!
    tails[low] = at
  })
  const kept: Array<readonly [number, number]> = []
  for (let at = tails.at(-1) ?? -1; at !== -1; at = before[at]!) kept.push(pairs[at]!)
  return kept.reverse()
}

const align = (
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  weight: (key: number) => number,
  budget: { left: number }
): Int32Array => {
  const matches = new Int32Array(a.length).fill(-1)
  const ranges: Array<readonly [number, number, number, number]> = [[0, a.length, 0, b.length]]
  while (ranges.length) {
    let [a0, a1, b0, b1] = ranges.pop()!
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) matches[a0++] = b0++
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) matches[--a1] = --b1
    const height = a1 - a0
    const width = b1 - b0
    if (height === 0 || width === 0) continue

    if (height * width <= maxTableCells) {
      spend(budget, height * width)
      const row = width + 1
      const best = new Int32Array((height + 1) * row)
      for (let i = height - 1; i >= 0; i--) {
        const key = a[a0 + i]!
        const gain = weight(key) * 8
        for (let j = width - 1; j >= 0; j--) {
          const at = i * row + j
          best[at] = key === b[b0 + j]!
            ? best[at + row + 1]! + gain + (i === j || height - i === width - j ? 1 : 0)
            : Math.max(best[at + row]!, best[at + 1]!)
        }
      }
      for (let i = 0, j = 0; i < height && j < width;) {
        const at = i * row + j
        if (a[a0 + i] === b[b0 + j]) matches[a0 + i++] = b0 + j++
        else if (best[at + row]! >= best[at + 1]!) i++
        else j++
      }
      continue
    }

    spend(budget, (height + width) * 10)
    const seen = new Map<number, { a: number; b: number }>()
    for (let i = a0; i < a1; i++) seen.set(a[i]!, { a: seen.has(a[i]!) ? -1 : i, b: -1 })
    for (let j = b0; j < b1; j++) {
      const found = seen.get(b[j]!)
      if (found !== undefined) found.b = found.b === -1 ? j : -2
    }
    const anchors = inOrder([...seen.values()].filter((at) => at.a >= 0 && at.b >= 0).map((at) => [at.a, at.b] as const))
    if (anchors.length === 0) continue
    let from: readonly [number, number] = [a0, b0]
    for (const [i, j] of anchors) {
      matches[i] = j
      ranges.push([from[0], i, from[1], j])
      from = [i + 1, j + 1]
    }
    ranges.push([from[0], a1, from[1], b1])
  }
  return matches
}

interface Segment {
  readonly same: boolean
  readonly a0: number
  a1: number
  readonly b0: number
  b1: number
}

const segmentsOf = (before: Block, after: Block, vocabulary: Vocabulary): Array<Segment> => {
  const matches = align(before.words, after.words, (word) => (vocabulary.content[word] ? 4 : 1), vocabulary.comparing)
  const segments: Array<Segment> = []
  const add = (same: boolean, a0: number, a1: number, b0: number, b1: number) => {
    if (a0 === a1 && b0 === b1) return
    const last = segments.at(-1)
    if (last?.same === same) {
      last.a1 = a1
      last.b1 = b1
    } else {
      segments.push({ same, a0, a1, b0, b1 })
    }
  }
  let a = 0
  let b = 0
  matches.forEach((to, at) => {
    if (to === -1) return
    add(false, a, at, b, to)
    add(true, at, at + 1, to, to + 1)
    a = at + 1
    b = to + 1
  })
  add(false, a, before.words.length, b, after.words.length)

  const length = (words: ReadonlyArray<number>, from: number, to: number) => {
    let total = 0
    for (let at = from; at < to; at++) total += vocabulary.texts[words[at]!]!.length
    return total
  }
  const separator = vocabulary.id(cell)
  const size = (segment: Segment) =>
    Math.max(length(before.words, segment.a0, segment.a1), length(after.words, segment.b0, segment.b1))
  const isNoise = (kept: Segment, left: number, right: number) => {
    if (kept.a1 - kept.a0 > 200) return false
    const words = before.words.slice(kept.a0, kept.a1)
    if (words.includes(separator)) return false
    const most = words.some((word) => vocabulary.content[word]) ? Math.min(left, right) / 2 : (left + right) / 4
    return length(before.words, kept.a0, kept.a1) <= most
  }
  const cleaned: Array<Segment & { size: number }> = []
  for (const segment of segments) {
    let next = { ...segment, size: segment.same ? 0 : size(segment) }
    while (!next.same && cleaned.length >= 2 && isNoise(cleaned.at(-1)!, cleaned.at(-2)!.size, next.size)) {
      const kept = cleaned.pop()!
      const left = cleaned.pop()!
      next = {
        same: false,
        a0: left.a0,
        a1: next.a1,
        b0: left.b0,
        b1: next.b1,
        size: left.size + length(before.words, kept.a0, kept.a1) + next.size
      }
    }
    cleaned.push(next)
  }
  return cleaned
}

const textOf = (block: Block, vocabulary: Vocabulary, from = 0, to = block.words.length) => {
  let text = ""
  for (let at = from; at < to; at++) {
    const word = vocabulary.texts[block.words[at]!]!
    text += (at > from && !block.glued[at] ? " " : "") + (word === cell ? "·" : word)
  }
  return text
}

const shortText = (block: Block, vocabulary: Vocabulary) =>
  block.words.length <= maxHeadingWords ? textOf(block, vocabulary) : `${textOf(block, vocabulary, 0, maxHeadingWords)}…`

const runsOf = (before: Block | undefined, after: Block | undefined, vocabulary: Vocabulary): ReadonlyArray<Run> => {
  const run = (kind: Run["kind"], block: Block, from: number, to: number): Run => ({
    kind,
    text: textOf(block, vocabulary, from, to),
    spaced: !block.glued[from]
  })
  if (before === undefined) return after === undefined ? [] : [run("added", after, 0, after.words.length)]
  if (after === undefined) return [run("removed", before, 0, before.words.length)]
  const segments = segmentsOf(before, after, vocabulary)
  return segments.flatMap((segment, at): Array<Run> => {
    const { a0, a1, b0, b1 } = segment
    if (!segment.same) {
      return [
        ...(a0 === a1 ? [] : [run("removed", before, a0, a1)]),
        ...(b0 === b1 ? [] : [run("added", after, b0, b1)])
      ]
    }
    const head = at === 0 ? 0 : contextWords
    const tail = at === segments.length - 1 ? 0 : contextWords
    if (b1 - b0 <= head + tail + 4) return [run("same", after, b0, b1)]
    return [
      ...(head ? [run("same", after, b0, b0 + head)] : []),
      { kind: "cut", text: "…", spaced: true },
      ...(tail ? [run("same", after, b1 - tail, b1)] : [])
    ]
  })
}

interface Side {
  readonly blocks: ReadonlyArray<Block>
  readonly partner: Int32Array
  readonly gaps: Int32Array
  readonly perBlock: ReadonlyMap<number, ReadonlyMap<number, number>>
}

interface Pairs {
  readonly toAfter: Int32Array
  readonly toBefore: Int32Array
  readonly anchors: Int32Array
  readonly beforeGap: Int32Array
  readonly afterGap: Int32Array
  readonly joinedBefore: ReadonlyMap<number, ReadonlyArray<number>>
  readonly joinedAfter: ReadonlyMap<number, ReadonlyArray<number>>
}

const pairBlocks = (before: ReadonlyArray<Block>, after: ReadonlyArray<Block>, vocabulary: Vocabulary): Pairs => {
  const keys = new Map<string, number>()
  const lengths: Array<number> = []
  const keyOf = (block: Block) => {
    const text = `${block.level > 0 ? "heading" : "text"} ${block.words.join(" ")}`
    const known = keys.get(text)
    if (known !== undefined) return known
    lengths.push(block.words.length)
    keys.set(text, keys.size)
    return keys.size - 1
  }
  const beforeKeys = before.map(keyOf)
  const afterKeys = after.map(keyOf)
  const anchors = align(beforeKeys, afterKeys, (key) => 1 + Math.min(lengths[key]!, 50), vocabulary.comparing)
  const toAfter = Int32Array.from(anchors)
  const toBefore = new Int32Array(after.length).fill(-1)
  const pair = (i: number, j: number) => {
    toAfter[i] = j
    toBefore[j] = i
  }
  anchors.forEach((j, i) => j === -1 || pair(i, j))

  const beforeGap = new Int32Array(before.length)
  const afterGap = new Int32Array(after.length)
  const separator = vocabulary.id(cell)
  const flat = (blocks: ReadonlyArray<Block>, from: number, to: number) =>
    blocks.slice(from, to).flatMap((block) => block.words.filter((word) => word !== separator)).join(" ")
  const regrouped = new Set<number>()
  let gap = 0
  let a = 0
  let b = 0
  const closeGap = (i: number, j: number) => {
    beforeGap.fill(gap, a, i)
    afterGap.fill(gap, b, j)
    if (i > a && j > b && flat(before, a, i) === flat(after, b, j)) regrouped.add(gap)
    gap++
    a = i + 1
    b = j + 1
  }
  anchors.forEach((j, i) => j === -1 || closeGap(i, j))
  closeGap(before.length, after.length)

  const gone = -2
  before.forEach((_, i) => toAfter[i] === -1 && regrouped.has(beforeGap[i]!) && (toAfter[i] = gone))
  after.forEach((_, j) => toBefore[j] === -1 && regrouped.has(afterGap[j]!) && (toBefore[j] = gone))

  const moved = new Map<number, Array<number>>()
  for (let i = before.length - 1; i >= 0; i--) {
    if (toAfter[i] !== -1 || before[i]!.words.length < longMoveWords) continue
    const alike = moved.get(beforeKeys[i]!)
    if (alike === undefined) moved.set(beforeKeys[i]!, [i])
    else alike.push(i)
  }
  after.forEach((_, j) => {
    const i = toBefore[j] === -1 ? moved.get(afterKeys[j]!)?.pop() : undefined
    if (i !== undefined) pair(i, j)
  })

  const counts = (blocks: ReadonlyArray<Block>, partner: Int32Array) => {
    const spread = new Map<number, number>()
    const perBlock = new Map<number, Map<number, number>>()
    blocks.forEach((block, at) => {
      if (partner[at] !== -1) return
      const own = new Map<number, number>()
      for (const word of block.words) if (vocabulary.content[word]) own.set(word, (own.get(word) ?? 0) + 1)
      for (const word of own.keys()) spread.set(word, (spread.get(word) ?? 0) + 1)
      perBlock.set(at, own)
    })
    return { spread, perBlock }
  }
  const removed = counts(before, toAfter)
  const added = counts(after, toBefore)
  const telling = (word: number) =>
    (removed.spread.get(word) ?? 0) <= commonBlocks && (added.spread.get(word) ?? 0) <= commonBlocks
  const places = new Map<number, Array<readonly [number, number]>>()
  const totals = new Map<number, number>()
  for (const [i, own] of removed.perBlock) {
    let total = 0
    for (const [word, count] of own) {
      if (!telling(word)) continue
      total += count
      const found = places.get(word)
      if (found === undefined) places.set(word, [[i, count]])
      else found.push([i, count])
    }
    totals.set(i, total)
  }
  const candidates: Array<{ readonly i: number; readonly j: number; readonly score: number }> = []
  for (const [j, own] of added.perBlock) {
    const shared = new Map<number, number>()
    let total = 0
    for (const [word, count] of own) {
      if (!telling(word)) continue
      total += count
      const found = places.get(word) ?? []
      spend(vocabulary.comparing, 5 * found.length)
      for (const [i, other] of found) shared.set(i, (shared.get(i) ?? 0) + Math.min(count, other))
    }
    const best: Array<{ readonly i: number; readonly j: number; readonly score: number }> = []
    for (const [i, both] of shared) {
      const other = totals.get(i)!
      const contained = both >= 3 ? 0.8 * both / Math.min(total, other) : 0
      const score = Math.max(2 * both / (total + other), contained)
      if (score >= 0.3 && before[i]!.level > 0 === after[j]!.level > 0) best.push({ i, j, score })
    }
    candidates.push(...best.sort((x, y) => y.score - x.score || Math.abs(x.i - j) - Math.abs(y.i - j)).slice(0, 8))
  }
  candidates.sort((x, y) => y.score - x.score || Math.abs(x.i - x.j) - Math.abs(y.i - y.j) || x.j - y.j || x.i - y.i)

  for (const { i, j } of candidates) {
    if (beforeGap[i] === afterGap[j] && toAfter[i] === -1 && toBefore[j] === -1) pair(i, j)
  }

  const joinSplit = (own: Side, other: Side) => {
    const joined = new Map<number, Array<number>>()
    const rootOf = new Map<number, number>()
    const join = (at: number, beside: number) => {
      const words = own.perBlock.get(at)
      if (words === undefined || own.partner[at] !== -1 || own.gaps[beside] !== own.gaps[at]) return
      const root = rootOf.get(beside) ?? beside
      if (own.blocks[at]!.level > 0 !== own.blocks[root]!.level > 0) return
      const whole = other.perBlock.get(own.partner[root]!)
      if (whole === undefined) return
      let total = 0
      let both = 0
      for (const [word, count] of words) {
        total += count
        both += Math.min(count, whole.get(word) ?? 0)
      }
      if (both < 3 || both < total * 0.6) return
      own.partner[at] = gone
      rootOf.set(at, root)
      joined.set(root, [...(joined.get(root) ?? []), at])
    }
    for (let at = 1; at < own.partner.length; at++) join(at, at - 1)
    for (let at = own.partner.length - 2; at >= 0; at--) join(at, at + 1)
    return joined
  }
  const beforeSide = { blocks: before, partner: toAfter, gaps: beforeGap, perBlock: removed.perBlock }
  const afterSide = { blocks: after, partner: toBefore, gaps: afterGap, perBlock: added.perBlock }
  const joinedAfter = joinSplit(afterSide, beforeSide)
  const joinedBefore = joinSplit(beforeSide, afterSide)

  const pairInPlace = (i: number, step: 1 | -1) => {
    if (toAfter[i] !== -1) return
    const beside = i - step
    const partner = beside < 0 ? -1 : beside >= before.length ? after.length : toAfter[beside]!
    if (partner < 0 && beside >= 0) return
    const j = partner + step
    const one = before[i]!
    const other = after[j]
    if (other === undefined || toBefore[j] !== -1 || one.level > 0 !== other.level > 0) return
    if (Math.max(one.words.length, other.words.length) <= samePlaceWords) pair(i, j)
  }
  for (let i = 0; i < before.length; i++) pairInPlace(i, 1)
  for (let i = before.length - 1; i >= 0; i--) pairInPlace(i, -1)

  for (const { i, j, score } of [...candidates, ...candidates]) {
    if (score < 0.6 || toAfter[i] !== -1 || toBefore[j] !== -1) continue
    const besideIt = [-1, 1].some((step) => toAfter[i + step] !== undefined && toAfter[i + step] === j + step)
    if (besideIt || Math.min(before[i]!.words.length, after[j]!.words.length) >= longMoveWords) pair(i, j)
  }
  return { toAfter, toBefore, anchors, beforeGap, afterGap, joinedBefore, joinedAfter }
}

const sameWords = (one: ReadonlyArray<number>, other: ReadonlyArray<number>) =>
  one.length === other.length && one.every((word, at) => word === other[at])

const comparePage = (beforeHtml: string, afterHtml: string, vocabulary: Vocabulary) => {
  const before = readPage(beforeHtml, vocabulary)
  const after = readPage(afterHtml, vocabulary)
  const { afterGap, anchors, beforeGap, joinedAfter, joinedBefore, toAfter, toBefore } = pairBlocks(before.blocks, after.blocks, vocabulary)
  const changes: Array<Change & { readonly at: number }> = []
  let moved = false

  const add = (at: number, one: Block | undefined, other: Block | undefined) => {
    const block = other ?? one!
    const heading = other !== undefined || one!.under === -1
      ? after.blocks[block.under]
      : after.blocks[toAfter[one!.under]!] ?? before.blocks[one!.under]
    const place = block.level === 1 && block.under === -1
      ? "title"
      : block.level > 0
      ? "heading"
      : heading === undefined
      ? "start"
      : "below"
    changes.push({
      at,
      place,
      heading: place === "below" ? shortText(heading!, vocabulary) : "",
      runs: runsOf(one, other, vocabulary)
    })
  }

  const whole = (blocks: ReadonlyArray<Block>, at: number, joined: ReadonlyArray<number> | undefined): Block => {
    const block = blocks[at]!
    if (joined === undefined) return block
    const parts = [at, ...joined].sort((x, y) => x - y).map((part) => blocks[part]!)
    return { ...block, words: parts.flatMap(({ words }) => words), glued: parts.flatMap(({ glued }) => glued) }
  }

  after.blocks.forEach((block, j) => {
    const i = toBefore[j]!
    if (i === -1) add(j, undefined, block)
    if (i < 0) return
    const one = whole(before.blocks, i, joinedBefore.get(i))
    const other = whole(after.blocks, j, joinedAfter.get(j))
    if (!sameWords(one.words, other.words)) add(j, one, other)
    else if (anchors[i] !== j) moved = true
  })
  let last = -1
  before.blocks.forEach((block, i) => {
    const j = toAfter[i]!
    if (anchors[i] === j || afterGap[j] === beforeGap[i]) last = Math.max(last, j)
    if (toAfter[i] === -1) add(last + 0.5, block, undefined)
  })
  changes.sort((one, other) => one.at - other.at)

  if (!sameWords(before.title.words, after.title.words)) {
    const firstHeading = (page: PageText) => {
      const block = page.blocks.find(({ level }) => level === 1)
      return block === undefined ? "" : textOf(block, vocabulary)
    }
    const rest = (page: PageText) => textOf(page.title, vocabulary).replace(firstHeading(page), () => cell)
    const alreadyShown = changes.some(({ place }) => place === "title") && rest(before).includes(cell) && rest(before) === rest(after)
    if (!alreadyShown) {
      const part = (page: PageText) => (page.title.words.length ? page.title : undefined)
      changes.unshift({ at: -1, place: "tab", heading: "", runs: runsOf(part(before), part(after), vocabulary) })
    }
  }
  return { changes, moved, scripts: before.scripts !== after.scripts, links: before.links !== after.links }
}

const shownWords = (change: Change) => change.runs.reduce((total, run) => total + run.text.split(" ").length, 0)

export const compareVersions = (before: ReadonlyArray<PageHtml>, after: ReadonlyArray<PageHtml>): Comparison => {
  const isChanged = (page: PageHtml, others: ReadonlyArray<PageHtml>) =>
    others.find(({ path }) => path === page.path)?.html !== page.html
  const changedBefore = before.filter((page) => isChanged(page, after))
  const changedAfter = after.filter((page) => isChanged(page, before))
  const size = [...changedBefore, ...changedAfter].reduce((total, { html }) => total + html.length, 0)
  if (size > maxCompareBytes) return { _tag: "too-large" }

  const vocabulary = new Vocabulary()
  const pages: Array<PageChanges> = []
  let moved = false
  let scripts = false
  let links = false
  let shown = 0
  let words = 0
  let notShown = 0
  try {
    for (const page of changedAfter) {
      const old = changedBefore.find(({ path }) => path === page.path)
      if (old === undefined) {
        pages.push({ path: page.path, state: "added", changes: [] })
        continue
      }
      const compared = comparePage(old.html, page.html, vocabulary)
      moved ||= compared.moved
      scripts ||= compared.scripts
      links ||= compared.links
      const changes = compared.changes.filter((change) => {
        if (shown < maxShownChanges && words < maxShownWords) {
          shown++
          words += shownWords(change)
          return true
        }
        notShown++
        return false
      })
      if (changes.length) pages.push({ path: page.path, state: "changed", changes })
    }
  } catch (error) {
    if (error instanceof TooLarge || error instanceof ParseTooCostly) return { _tag: "too-large" }
    throw error
  }
  for (const { path } of changedBefore) {
    if (!after.some((page) => page.path === path)) pages.push({ path, state: "removed", changes: [] })
  }
  return pages.length ? { _tag: "changed", pages, notShown } : { _tag: "same", moved, scripts, links }
}

interface StoredPage {
  readonly path: string
  readonly object_key: string
  readonly content_hash: string
  readonly file_size: number
}

export const changesBetween = Effect.fn("changesBetween")(
  function*(draftId: string, fromVersion: number, toVersion: number) {
    const sql = yield* SqlClient.SqlClient
    const storage = yield* DraftStorage

    const storedPages = (versionNumber: number) =>
      sql<StoredPage>`
        SELECT 'index.html' AS path, v.object_key, 'version ' || v.id AS content_hash,
          v.file_size - COALESCE((SELECT SUM(p.file_size) FROM draft_pages p WHERE p.draft_version_id = v.id), 0)::int
            AS file_size
        FROM draft_versions v
        WHERE v.draft_id = ${draftId} AND v.version_number = ${versionNumber}
        UNION ALL
        SELECT p.path, p.object_key, p.content_hash, p.file_size
        FROM draft_pages p
        JOIN draft_versions v ON v.id = p.draft_version_id
        WHERE v.draft_id = ${draftId} AND v.version_number = ${versionNumber}
        ORDER BY path
      `
    const before = yield* storedPages(fromVersion)
    const after = yield* storedPages(toVersion)
    if (before.length === 0 || after.length === 0) return { _tag: "unreadable" } satisfies Comparison

    const changed = (pages: ReadonlyArray<StoredPage>, others: ReadonlyArray<StoredPage>) =>
      pages
        .filter((page) => !others.some(({ content_hash, path }) => path === page.path && content_hash === page.content_hash))
        .sort((one, other) => Number(other.path === "index.html") - Number(one.path === "index.html"))
    const changedBefore = changed(before, after)
    const changedAfter = changed(after, before)
    const size = [...changedBefore, ...changedAfter].reduce((total, page) => total + page.file_size, 0)
    if (size > maxCompareBytes) return { _tag: "too-large" } satisfies Comparison

    const load = (pages: ReadonlyArray<StoredPage>) =>
      Effect.forEach(
        pages,
        (page) => storage.get(page.object_key).pipe(Effect.map(Option.map((html) => ({ path: page.path, html })))),
        { concurrency: 8 }
      ).pipe(Effect.map(Option.all))
    const loaded = yield* Effect.all([load(changedBefore), load(changedAfter)], { concurrency: "unbounded" }).pipe(
      Effect.map(Option.all),
      Effect.catchTag("StorageError", (error) =>
        Effect.logError("the Pages of two Versions could not be read", error).pipe(Effect.as(Option.none())))
    )
    return yield* Option.match(loaded, {
      onNone: () => Effect.succeed<Comparison>({ _tag: "unreadable" }),
      onSome: ([from, to]) => Effect.sync(() => compareVersions(from, to))
    })
  }
)
