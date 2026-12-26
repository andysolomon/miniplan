import { CliError } from "./errors.ts"

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")

const webAddress = /^(?:https?:\/\/|mailto:|#)/i
const itemPattern = /^(\s*)([-*+]|\d+[.)])(\s+)(.*)$/
const rulePattern = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const fencePattern = /^ {0,3}(`{3,}|~{3,})/
const blockStart = /^(?:#{1,6}\s| {0,3}(?:`{3}|~{3})|>|\s*(?:[-*+]|\d+[.)])\s)/
const tableRule = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

const plain = (text: string): string => text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").trim()

const cells = (line: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  let cell = ""
  let code = false
  for (const part of line.trim().replace(/^\||(?<!\\)\|$/g, "").match(/\\\||[\s\S]/g) ?? []) {
    if (part === "`") code = !code
    if (part === "|" && !code) {
      found.push(cell.trim())
      cell = ""
    } else cell += part === "\\|" ? "|" : part
  }
  return [...found, cell.trim()]
}

const maxDepth = 50

const indentOf = (line: string): number => /^\s*/.exec(line)![0].length

class Renderer {
  readonly localLinks: Array<string> = []
  private readonly ids = new Map<string, number>()
  private readonly file: string
  private depth = 0

  constructor(file: string) {
    this.file = file
  }

  private headingId(text: string): string {
    const base = plain(text).toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-") || "section"
    const seen = this.ids.get(base) ?? 0
    this.ids.set(base, seen + 1)
    return seen === 0 ? base : `${base}-${seen}`
  }

  inline(raw: string): string {
    const held: Array<string> = []
    const hold = (html: string) => `\u0000${held.push(html) - 1}\u0000`
    const link = (label: string, address: string) => {
      if (webAddress.test(address)) return `${hold(`<a href="${escapeHtml(address)}">`)}${label}${hold("</a>")}`
      this.localLinks.push(address)
      return label
    }
    const text = raw
      .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code: string) => hold(`<code>${escapeHtml(code.trim())}</code>`))
      .replace(/\\([\\`*_{}[\]()#+.!|~<>-])/g, (_, character: string) => hold(escapeHtml(character)))
      .replace(/<br\s*\/?>/gi, () => hold("<br>"))
      .replace(/!\[([^\]]*)\]\(([^\s)]+)[^)]*\)/g, (_, alt: string, address: string) => {
        if (!/^(?:https:\/\/|data:image\/)/i.test(address)) {
          throw new CliError(
            `${this.file} shows the image ${address}, which is not on the web, so readers would not see it. Use its https address, or publish an HTML page.`
          )
        }
        return hold(`<img src="${escapeHtml(address)}" alt="${escapeHtml(alt)}">`)
      })
      .replace(/\[([^\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"]*")?\)/g, (_, label: string, address: string) => link(label, address))
      .replace(/<(https?:\/\/[^\s<>]+)>/g, (_, address: string) => link(hold(escapeHtml(address)), address))
      .replace(/https?:\/\/[^\s<>"\u0000]*[^\s<>"\u0000.,;:!?)*_]/g, (address) => link(hold(escapeHtml(address)), address))
    const styled = escapeHtml(text)
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/gu, "<strong>$1</strong>")
      .replace(/\*(?=[^\s*])([^*]*[^\s*])\*/g, "<em>$1</em>")
      .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]*[^\s_])_(?![\p{L}\p{N}_])/gu, "<em>$1</em>")
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    const release = (html: string): string => html.replace(/\u0000(\d+)\u0000/g, (_, index) => release(held[Number(index)]!))
    return release(styled)
  }

  private list(lines: ReadonlyArray<string>, start: number): { readonly html: string; readonly next: number } {
    const first = itemPattern.exec(lines[start]!)!
    const indent = first[1]!.length
    const kind = first[2]!.at(-1)
    const ordered = kind === "." || kind === ")"
    const items: Array<Array<string>> = []
    let content = 0
    let loose = false
    let index = start
    for (; index < lines.length; index++) {
      const line = lines[index]!
      const item = rulePattern.test(line) ? null : itemPattern.exec(line)
      if (item !== null && item[1]!.length < Math.max(content, indent + 1)) {
        if (item[1]!.length < indent || item[2]!.at(-1) !== kind) break
        content = item[1]!.length + item[2]!.length + Math.min(item[3]!.length, 4)
        items.push([item[4]!])
      } else if (line.trim() === "") {
        const after = lines.slice(index).find((next) => next.trim() !== "")
        const sibling = after === undefined ? null : itemPattern.exec(after)
        const same = sibling !== null && sibling[1]!.length >= indent && sibling[2]!.at(-1) === kind
        if (after === undefined || (!same && indentOf(after) <= indent)) break
        loose ||= same && sibling[1]!.length < content
        items.at(-1)!.push("")
      } else if (indentOf(line) > indent || (lines[index - 1]!.trim() !== "" && !blockStart.test(line) && !rulePattern.test(line))) {
        items.at(-1)!.push(line.slice(Math.min(indentOf(line), content)))
      } else break
    }
    const rendered = items.map((body) => {
      const task = /^\[([ xX])\]\s+/.exec(body[0]!)
      const mark = task === null ? "" : task[1] === " " ? "\u2610 " : "\u2611 "
      const inner = this.blocks(task === null ? body : [body[0]!.slice(task[0].length), ...body.slice(1)])
      const tight = loose ? inner : inner.replace(/^<p>([\s\S]*?)<\/p>/, "$1")
      return `<li>${mark}${tight}</li>`
    })
    const from = ordered && Number.parseInt(first[2]!, 10) !== 1 ? ` start="${Number.parseInt(first[2]!, 10)}"` : ""
    const tag = ordered ? "ol" : "ul"
    return { html: `<${tag}${from}>\n${rendered.join("\n")}\n</${tag}>`, next: index }
  }

  blocks(lines: ReadonlyArray<string>): string {
    if (this.depth === maxDepth) return `<p>${this.inline(lines.join("\n"))}</p>`
    this.depth++
    const html = this.readBlocks(lines)
    this.depth--
    return html
  }

  private readBlocks(lines: ReadonlyArray<string>): string {
    const out: Array<string> = []
    let index = 0
    while (index < lines.length) {
      const line = lines[index]!
      const fence = fencePattern.exec(line)
      const heading = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
      if (line.trim() === "") index++
      else if (fence !== null) {
        const code: Array<string> = []
        const indent = indentOf(line)
        for (index++; index < lines.length && !lines[index]!.trim().startsWith(fence[1]!); index++) {
          code.push(lines[index]!.slice(Math.min(indent, indentOf(lines[index]!))))
        }
        index++
        out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`)
      } else if (heading !== null) {
        const level = heading[1]!.length
        out.push(`<h${level} id="${escapeHtml(this.headingId(heading[2]!))}">${this.inline(heading[2]!)}</h${level}>`)
        index++
      } else if (rulePattern.test(line)) {
        out.push("<hr>")
        index++
      } else if (line.startsWith(">")) {
        const quote: Array<string> = []
        for (; index < lines.length && lines[index]!.startsWith(">"); index++) quote.push(lines[index]!.replace(/^>\s?/, ""))
        out.push(`<blockquote>\n${this.blocks(quote)}\n</blockquote>`)
      } else if (line.includes("|") && lines[index + 1]?.includes("-") && tableRule.test(lines[index + 1]!)) {
        const head = cells(line)
        const rows: Array<string> = []
        for (index += 2; index < lines.length && lines[index]!.includes("|"); index++) {
          const row = cells(lines[index]!)
          rows.push(`<tr>${head.map((_, column) => `<td>${this.inline(row[column] ?? "")}</td>`).join("")}</tr>`)
        }
        const titles = head.map((title) => `<th>${this.inline(title)}</th>`).join("")
        out.push(`<div class="table"><table>\n<thead><tr>${titles}</tr></thead>\n<tbody>\n${rows.join("\n")}\n</tbody>\n</table></div>`)
      } else if (itemPattern.test(line)) {
        const list = this.list(lines, index)
        out.push(list.html)
        index = list.next
      } else {
        const text = [line.trim()]
        for (index++; index < lines.length; index++) {
          const next = lines[index]!
          if (next.trim() === "" || blockStart.test(next) || rulePattern.test(next)) break
          text.push(next.trim())
        }
        out.push(`<p>${this.inline(text.join("\n"))}</p>`)
      }
    }
    return out.join("\n")
  }
}

const css = `:root{color-scheme:light dark;--ink:#1c1c1a;--soft:#62625c;--line:#dcdbd5;--bg:#fbfaf7;--tint:#f1f0ea;--link:#1f5fa8}
@media(prefers-color-scheme:dark){:root{--ink:#eceae3;--soft:#a3a198;--line:#3a3933;--bg:#1a1a17;--tint:#26251f;--link:#8dbcf0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 system-ui,sans-serif}
main{max-width:44rem;margin:0 auto;padding:3rem 1.25rem 5rem;overflow-wrap:break-word}
h1{font-size:2rem;line-height:1.2;margin:0 0 1rem;text-wrap:balance}h2{font-size:1.35rem;margin:2.5rem 0 .5rem}h3{font-size:1.1rem;margin:1.75rem 0 .25rem}
p,ul,ol,pre,blockquote,.table{margin:0 0 1rem}li{margin:.25rem 0}a{color:var(--link)}
code{font:.88em ui-monospace,monospace;background:var(--tint);padding:.1em .3em;border-radius:4px}pre{background:var(--tint);padding:1rem;border-radius:8px;overflow-x:auto}pre code{background:none;padding:0}
blockquote{margin-inline:0;padding:.1rem 0 .1rem 1rem;border-left:3px solid var(--line);color:var(--soft)}
.table{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.94em}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid var(--line)}th{color:var(--soft);font-weight:600}img{max-width:100%;height:auto}hr{border:0;border-top:1px solid var(--line);margin:2rem 0}`

export interface MarkdownPage {
  readonly html: string
  readonly warnings: ReadonlyArray<string>
}

export const renderMarkdown = (markdown: string, file: string): MarkdownPage => {
  const text = markdown
    .replace(/^\uFEFF/, "")
    .replaceAll("\u0000", "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "")
  const renderer = new Renderer(file)
  const body = renderer.blocks(text.split("\n"))
  const title = /^<h1 [^>]*>([\s\S]*?)<\/h1>/m.exec(body)?.[1]?.replace(/<[^>]*>/g, "") ?? escapeHtml(file.replace(/\.\w+$/, ""))
  const links = [...new Set(renderer.localLinks)]
  return {
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${css}
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`,
    warnings: links.length === 0 ? [] : [`Links to local files do not work on the page, so these are plain text: ${links.join(", ")}`]
  }
}
