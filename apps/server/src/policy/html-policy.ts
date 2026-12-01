import { createHash } from "node:crypto"
import { type DefaultTreeAdapterTypes, parse } from "parse5"

/**
 * The HTML Policy: which HTML may be published. A port of upstream's
 * `src/html-policy.js` (`postplan@0.0.6`), rule for rule and message for
 * message, because the CLI bundles that file as its offline validator and
 * `postplan check` must report the same Issues online and offline.
 *
 * Pure: no Effect services, no I/O. `/api/check` and `/api/uploads` both call
 * `validateUpload` with the caller's limits, so a passing Check means the
 * Upload passes too.
 */

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

export type IssueLevel = "error" | "warning"

/** One finding in a Page, located by line and column, with a fix. */
export interface Issue {
  /** Set only on a multi-page Upload. */
  readonly path?: string
  readonly level: IssueLevel
  readonly code: string
  readonly message: string
  readonly fix?: string
  readonly line?: number
  readonly column?: number
  /** Repeats of the same problem are merged into one Issue at the first location. */
  count: number
}

/** A Page as an Upload body carries it. Either field may be missing or of the wrong type. */
export interface PageInput {
  readonly path: unknown
  readonly html: unknown
}

export interface HtmlValidation {
  readonly ok: boolean
  readonly errors: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
  readonly issues: ReadonlyArray<Issue>
  readonly title: string | null
  /** The page contains code the browser would run: inline scripts or event handlers. */
  readonly hasScripts: boolean
  readonly bytes: number
  readonly stats: {
    readonly hasInlineScript: boolean
    /** Sorted, lowercased hosts of absolute `<img src>` URLs. */
    readonly externalImageHosts: ReadonlyArray<string>
  }
}

export interface ValidatedPage extends HtmlValidation {
  readonly path: string
  readonly html: unknown
}

export interface UploadValidation {
  readonly ok: boolean
  readonly errors: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
  readonly issues: ReadonlyArray<Issue>
  readonly pages: ReadonlyArray<ValidatedPage>
  readonly totalBytes: number
  readonly hasScripts: boolean
  readonly title: string | null
  /** Null unless the Upload is valid: only valid Uploads are stored. */
  readonly contentHash: string | null
}

const EMBED_FIX = "Link to the page instead of embedding it."
const BLOCKED_TAGS = new Map([
  ["form", "Forms cannot submit on Postplan. Use inputs without a <form> wrapper."],
  ["iframe", EMBED_FIX],
  ["object", EMBED_FIX],
  ["embed", EMBED_FIX],
  ["applet", EMBED_FIX]
])

const URL_ATTRS = new Set(["href", "src", "action", "formaction", "poster", "srcdoc", "xlink:href"])

const BLOCKED_PROTOCOLS = ["javascript:", "vbscript:", "file:"]

// Scripts the browser runs. Inline only: the CSP never allows a script URL.
const EXECUTABLE_SCRIPT_TYPES = new Set(["", "text/javascript", "application/javascript", "module"])
// Inert data blocks. The browser never runs these.
const DATA_SCRIPT_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "text/plain",
  "text/template",
  "text/html",
  "text/markdown",
  "text/csv"
])

// Every token of a <link rel> must be one of these. The serving CSP bounds
// what they can load (https stylesheets, fonts and icons).
const ALLOWED_LINK_RELS = new Set([
  "stylesheet",
  "alternate",
  "icon",
  "shortcut",
  "apple-touch-icon",
  "preconnect",
  "dns-prefetch"
])

// Event handler content attributes browsers run. Other on* attributes, such
// as one="x", are inert.
const EVENT_HANDLER_ATTRS = new Set(
  `abort afterprint animationcancel animationend animationiteration animationstart
  auxclick beforecopy beforecut beforeinput beforematch beforepaste beforeprint
  beforetoggle beforeunload beforexrselect begin blur cancel canplay
  canplaythrough change click close command contentvisibilityautostatechange
  contextlost contextmenu contextrestored copy cuechange cut dblclick devicemotion
  deviceorientation deviceorientationabsolute drag dragend dragenter dragexit
  dragleave dragover dragstart drop durationchange emptied encrypted end ended
  error focus focusin focusout formdata freeze fullscreenchange fullscreenerror
  gesturechange gestureend gesturestart gotpointercapture hashchange input
  invalid keydown keypress keyup languagechange load loadeddata loadedmetadata
  loadstart lostpointercapture message messageerror mousedown mouseenter
  mouseleave mousemove mouseout mouseover mouseup mousewheel offline online
  orientationchange pagehide pagereveal pageshow pageswap paste pause play
  playing pointercancel pointerdown pointerenter pointerleave pointermove
  pointerout pointerover pointerrawupdate pointerup popstate prerenderingchange
  progress ratechange readystatechange rejectionhandled repeat reset resize
  resume scroll scrollend scrollsnapchange scrollsnapchanging search
  securitypolicyviolation seeked seeking select selectionchange selectstart
  slotchange stalled storage submit suspend timeupdate toggle touchcancel
  touchend touchmove touchstart transitioncancel transitionend transitionrun
  transitionstart unhandledrejection unload visibilitychange volumechange waiting
  waitingforkey webkitanimationend webkitanimationiteration webkitanimationstart
  webkitfullscreenchange webkitfullscreenerror webkittransitionend wheel zoom`
    .split(/\s+/)
    .map((event) => `on${event}`)
)

// Tags whose src must already be hosted somewhere: Postplan only hosts HTML.
const EMBED_SRC_TAGS = new Set(["img", "video", "audio", "source", "track"])

// Browser APIs that fail inside the scripted-draft sandbox, reported as
// warnings so agents learn before a reader finds a broken page.
const SANDBOX_APIS = [
  {
    code: "sandbox-storage",
    pattern: /\b(localStorage|sessionStorage|indexedDB)\b/,
    message: "Scripts use browser storage, which throws in the Postplan sandbox.",
    fix: "Keep state in memory or in location.hash."
  },
  {
    code: "sandbox-cookie",
    pattern: /\bdocument\.cookie\b/,
    message: "Scripts use document.cookie, which throws in the Postplan sandbox.",
    fix: "Keep state in memory or in location.hash."
  },
  {
    code: "sandbox-network",
    pattern: /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/,
    message: "Scripts make network requests, which the Postplan sandbox blocks.",
    fix: "Inline the data in the page, for example in a <script type=\"application/json\"> block."
  },
  {
    code: "sandbox-dialog",
    pattern: /\b(alert|confirm|prompt)\s*\(/,
    message: "Scripts use alert/confirm/prompt, which do nothing in the Postplan sandbox.",
    fix: "Show messages in the page instead."
  },
  {
    code: "sandbox-worker",
    pattern: /\bnew\s+(Shared)?Worker\b/,
    message: "Scripts start workers, which the Postplan sandbox blocks.",
    fix: "Run the code on the main thread."
  }
] as const

// Multi-page Uploads map each Page path to a URL on the Draft. These first
// segments are taken by the /v/<n> and /raw aliases and by service routes.
// Matched case-insensitively, as Express routes are.
const PAGE_SEGMENT_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/
const RESERVED_PAGE_ROOTS = new Set(["v", "raw", "api", "healthz", "favicon.ico", "favicon.png", "favicon.svg"])
const MAX_PAGE_PATH_LENGTH = 200
const MAX_PAGE_PATH_SEGMENTS = 6

// Far above any real document, well below where a recursive serializer would
// overflow the call stack.
const MAX_DEPTH = 512

/** Validates one HTML document against the HTML Policy. */
export function validateHtml(html: unknown, options: { readonly maxBytes?: number } = {}): HtmlValidation {
  const maxBytes = options.maxBytes ?? Infinity
  const issues = createIssueList()

  if (typeof html !== "string" || html.trim() === "") {
    issues.error("empty", "HTML document is empty.")
    return result({ issues, title: null, hasScripts: false, bytes: 0, externalImageHosts: [] })
  }

  const bytes = Buffer.byteLength(html, "utf8")
  if (bytes > maxBytes) {
    issues.error("too-large", sizeMessage(bytes, maxBytes))
  }

  let document: Node
  try {
    // scriptingEnabled: false so <noscript> children parse as real elements:
    // a reader without JavaScript sees them, so the policy must see them too.
    document = parse(html, { scriptingEnabled: false, sourceCodeLocationInfo: true })
  } catch {
    issues.error("parse-failed", "HTML document could not be parsed.")
    return result({ issues, title: null, hasScripts: false, bytes, externalImageHosts: [] })
  }

  let title: string | null = null
  let hasScripts = false
  const externalImageHosts = new Set<string>()
  const scriptSources: Array<{ readonly node: Element; readonly attr?: string; readonly text: string }> = []

  function visit(node: Node) {
    if (!("tagName" in node) || !node.tagName) return
    const tagName = node.tagName.toLowerCase()
    const attributes = new Map(
      (node.attrs ?? []).map((attr) => [attr.name.toLowerCase(), String(attr.value || "").trim()])
    )

    const blockedFix = BLOCKED_TAGS.get(tagName)
    if (blockedFix !== undefined) {
      issues.error("blocked-tag", `Blocked <${tagName}> tag.`, { node, fix: blockedFix })
    }

    if (tagName === "script") {
      if (attributes.has("src")) {
        issues.error("external-script", "External script sources are not allowed.", {
          node,
          fix: "Inline the code in a <script> block."
        })
      }

      const scriptType = (attributes.get("type") || "").toLowerCase()
      if (EXECUTABLE_SCRIPT_TYPES.has(scriptType)) {
        hasScripts = true
        scriptSources.push({ node, text: collectText(node) })
      } else if (!DATA_SCRIPT_TYPES.has(scriptType)) {
        issues.error("script-type", `Unsupported script type "${scriptType}".`, {
          node,
          fix: "Use a classic or type=\"module\" inline script, or type=\"application/json\" for data."
        })
      }
    }

    if (tagName === "link") {
      const rels = (attributes.get("rel") || "").toLowerCase().split(/\s+/).filter(Boolean)
      const blockedRel = rels.find((rel) => !ALLOWED_LINK_RELS.has(rel))
      if (!rels.length || blockedRel) {
        issues.error("link-rel", `<link rel="${blockedRel || ""}"> is not allowed.`, {
          node,
          fix: "Only stylesheet, icon, and preconnect links are allowed."
        })
      } else if (!/^https:\/\//i.test(attributes.get("href") || "")) {
        issues.error("link-href", "Linked stylesheets and icons must use https URLs.", {
          node,
          fix:
            "Inline the CSS in a <style> block, or host the file (for example with file-upload) and use its https URL."
        })
      }
    }

    if (EMBED_SRC_TAGS.has(tagName)) {
      // srcset candidates are "url descriptor" pairs separated by ", ". Data
      // URLs contain a comma with no space after it, so they stay whole.
      const references: Array<readonly [string, string | undefined]> = [
        ...["src", "poster"].map((name) => [name, attributes.get(name)] as const),
        ...(attributes.get("srcset") || "")
          .split(/,\s+/)
          .map((candidate) => ["srcset", candidate.trim().split(/\s+/)[0]] as const)
      ]
      for (const [name, value] of references) {
        if (value && isLocalReference(value)) {
          issues.warning("relative-asset", `"${value}" will not load. Postplan only hosts HTML pages.`, {
            node,
            attr: name,
            fix: "Upload the file (for example with file-upload) and use its https URL, or inline it as a data: URL."
          })
        }
      }
    }

    for (const attr of node.attrs ?? []) {
      const name = attr.name.toLowerCase()
      const value = String(attr.value || "").trim()

      // Inline handlers run under the same sandbox as inline scripts.
      if (EVENT_HANDLER_ATTRS.has(name)) {
        hasScripts = true
        scriptSources.push({ node, attr: attr.name, text: value })
      }

      if (name === "srcdoc") {
        issues.error("srcdoc", "Blocked \"srcdoc\" attribute.", { node, attr: attr.name, fix: EMBED_FIX })
      }

      if (URL_ATTRS.has(name)) {
        const normalized = value.replace(/[\u0000- ]+/g, "").toLowerCase()
        if (BLOCKED_PROTOCOLS.some((protocol) => normalized.startsWith(protocol))) {
          issues.error("unsafe-url", `Blocked unsafe URL in "${name}" attribute.`, {
            node,
            attr: attr.name,
            fix: "Use an https link, or an event listener added from a <script> block."
          })
        }
      }

      if (name === "style" && /expression\s*\(|behavior\s*:|url\s*\(\s*javascript:/i.test(value)) {
        issues.error("unsafe-css", "Blocked unsafe inline CSS.", { node, attr: attr.name })
      }
    }

    if (tagName === "meta" && (attributes.get("http-equiv") || "").toLowerCase() === "refresh") {
      issues.error("meta-refresh", "Blocked meta refresh tag.", { node, fix: "Use a normal link." })
    }

    // Record which hosts a Draft pulls images from, for later review.
    if (tagName === "img") {
      const host = externalHost(attributes.get("src"))
      if (host) externalImageHosts.add(host)
    }

    if (tagName === "title" && !title) {
      title = collectText(node).trim().slice(0, 140) || null
    }
  }

  // Iterative, so a deeply nested document cannot overflow the stack. Like
  // upstream, it walks childNodes only: a <template>'s content is not visited.
  let tooDeep = false
  const stack: Array<{ readonly node: Node; readonly depth: number }> = [{ node: document, depth: 0 }]
  while (stack.length) {
    const { depth, node } = stack.pop()!
    visit(node)
    if (depth >= MAX_DEPTH) {
      tooDeep = true
      continue
    }
    const children = "childNodes" in node ? node.childNodes : []
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i]!, depth: depth + 1 })
    }
  }
  if (tooDeep) {
    issues.error("too-deep", `HTML is nested more than ${MAX_DEPTH} levels deep.`)
  }

  for (const api of SANDBOX_APIS) {
    const source = scriptSources.find(({ text }) => api.pattern.test(text))
    if (source) {
      issues.warning(api.code, api.message, { node: source.node, attr: source.attr, fix: api.fix })
    }
  }

  if (!title) {
    issues.warning("no-title", "No <title> found; Postplan will use a generic title.")
  }

  return result({ issues, title, hasScripts, bytes, externalImageHosts: [...externalImageHosts].sort() })
}

/**
 * Validates a whole Upload: one Page, or a folder of Pages that link to each
 * other by relative path, against the caller's limits.
 */
export function validateUpload(
  pages: ReadonlyArray<PageInput> | unknown,
  { maxBytes = Infinity, maxPages = Infinity }: { readonly maxBytes?: number; readonly maxPages?: number } = {}
): UploadValidation {
  const issues: Array<Issue> = []
  const results: Array<ValidatedPage> = []

  if (!Array.isArray(pages) || pages.length === 0) {
    issues.push(uploadIssue("empty", "Upload has no HTML pages."))
    return uploadResult({ issues, pages: results, totalBytes: 0, hasScripts: false })
  }
  const multiPage = pages.length > 1

  if (pages.length > maxPages) {
    issues.push(uploadIssue("too-many-pages", `Upload has ${pages.length} pages; the limit is ${maxPages}.`))
  }

  const seen = new Set<string>()
  for (const page of pages as ReadonlyArray<PageInput | null | undefined>) {
    const path = page?.path
    const pathProblem = pagePathProblem(path)
    if (pathProblem !== null) {
      issues.push(uploadIssue("page-path", pathProblem))
      continue
    }
    const validPath = path as string
    if (seen.has(validPath)) {
      issues.push(uploadIssue("page-path", `Page path "${validPath}" appears twice.`))
      continue
    }
    seen.add(validPath)

    const validation = validateHtml(page?.html)
    results.push({ path: validPath, html: page?.html, ...validation })
    issues.push(...validation.issues.map((issue) => (multiPage ? { path: validPath, ...issue } : issue)))
  }

  if (!seen.has("index.html")) {
    issues.push(uploadIssue("missing-index", "Uploads need an index.html page."))
  }

  const totalBytes = results.reduce((sum, page) => sum + page.bytes, 0)
  if (totalBytes > maxBytes) {
    issues.push(
      uploadIssue("too-large", sizeMessage(totalBytes, maxBytes), {
        fix: "Ask for the large-uploads flag, or split the report into linked pages. Do not drop requested content."
      })
    )
  }

  const hasScripts = results.some((page) => page.hasScripts)
  return uploadResult({ issues, pages: results, totalBytes, hasScripts })
}

/** The single-line form of an Issue, for human output and the `errors`/`warnings` string arrays. */
export function formatIssue(issue: Issue): string {
  const location = issue.line ? `line ${issue.line}:${issue.column}` : null
  const where = [issue.path, location].filter(Boolean).join(" ")
  const count = issue.count > 1 ? ` (${issue.count} places)` : ""
  const fix = issue.fix ? ` Fix: ${issue.fix}` : ""
  return `${where ? `${where}: ` : ""}${issue.message}${count}${fix}`
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${+(bytes / (1024 * 1024)).toFixed(1)} MiB`
  if (bytes >= 1024) return `${+(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} bytes`
}

/** Why a Page path cannot be used, or null when it is fine. */
export function pagePathProblem(path: unknown): string | null {
  if (typeof path !== "string" || !path) return "Page path is missing."
  const segments = path.split("/")
  if (path.length > MAX_PAGE_PATH_LENGTH || segments.length > MAX_PAGE_PATH_SEGMENTS) {
    return `Page path "${path}" is too long.`
  }
  if (!path.endsWith(".html") || !segments.every((segment) => PAGE_SEGMENT_PATTERN.test(segment))) {
    return `Page path "${path}" must be a relative .html path of letters, numbers, ".", "_", and "-".`
  }
  const root = segments[0]!.replace(/\.html$/, "")
  if (RESERVED_PAGE_ROOTS.has(root.toLowerCase())) {
    return `Page path "${path}" uses the reserved name "${root}".`
  }
  return null
}

function sizeMessage(bytes: number, maxBytes: number): string {
  return `HTML is ${bytes} bytes (${formatBytes(bytes)}); the limit for this upload is ${maxBytes} bytes (${
    formatBytes(maxBytes)
  }).`
}

function uploadIssue(code: string, message: string, { fix }: { readonly fix?: string } = {}): Issue {
  return { level: "error", code, message, ...(fix ? { fix } : {}), count: 1 }
}

function uploadResult({ hasScripts, issues, pages, totalBytes }: {
  readonly issues: ReadonlyArray<Issue>
  readonly pages: ReadonlyArray<ValidatedPage>
  readonly totalBytes: number
  readonly hasScripts: boolean
}): UploadValidation {
  const index = pages.find((page) => page.path === "index.html") ?? pages[0]
  const ok = !issues.some((issue) => issue.level === "error")
  return {
    ok,
    errors: issues.filter((issue) => issue.level === "error").map(formatIssue),
    warnings: issues.filter((issue) => issue.level === "warning").map(formatIssue),
    issues,
    pages,
    totalBytes,
    hasScripts,
    title: index?.title ?? null,
    contentHash: ok ? uploadContentHash(pages) : null
  }
}

// One Page hashes its bytes, so the value matches Versions stored before
// multi-page Uploads. A folder hashes its sorted path/hash manifest.
function uploadContentHash(pages: ReadonlyArray<ValidatedPage>): string {
  if (pages.length === 1) return sha256(pages[0]!.html as string)
  const manifest = pages
    .map((page) => `${page.path}\0${sha256(page.html as string)}`)
    .sort()
    .join("\n")
  return sha256(manifest)
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

interface IssueOptions {
  readonly node?: Element
  readonly attr?: string | undefined
  readonly fix?: string
}

// Merges repeats of the same problem into one Issue with a count and the
// first location, so 500 identical findings stay readable.
function createIssueList() {
  const byKey = new Map<string, Issue>()
  function add(level: IssueLevel, code: string, message: string, { attr, fix, node }: IssueOptions = {}) {
    const key = `${level}\0${code}\0${message}`
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
      return
    }
    const location = node?.sourceCodeLocation
    const start = (attr && location?.attrs?.[attr]) || location
    byKey.set(key, {
      level,
      code,
      message,
      ...(fix ? { fix } : {}),
      ...(start ? { line: start.startLine, column: start.startCol } : {}),
      count: 1
    })
  }
  return {
    error: (code: string, message: string, options?: IssueOptions) => add("error", code, message, options),
    warning: (code: string, message: string, options?: IssueOptions) => add("warning", code, message, options),
    list: () => [...byKey.values()]
  }
}

function result({ bytes, externalImageHosts, hasScripts, issues, title }: {
  readonly issues: ReturnType<typeof createIssueList>
  readonly title: string | null
  readonly hasScripts: boolean
  readonly bytes: number
  readonly externalImageHosts: ReadonlyArray<string>
}): HtmlValidation {
  const list = issues.list()
  return {
    ok: !list.some((issue) => issue.level === "error"),
    errors: list.filter((issue) => issue.level === "error").map(formatIssue),
    warnings: list.filter((issue) => issue.level === "warning").map(formatIssue),
    issues: list,
    title,
    hasScripts,
    bytes,
    stats: { hasInlineScript: hasScripts, externalImageHosts }
  }
}

// True for paths that point at the author's machine or the Draft's own host,
// where Postplan serves nothing but HTML pages.
function isLocalReference(value: string): boolean {
  const raw = String(value || "").trim().toLowerCase()
  if (!raw || raw.startsWith("#")) return false
  return !/^(https?:|data:|blob:|\/\/)/.test(raw)
}

// The lowercased host of an absolute http(s) or protocol-relative URL, or null
// for relative paths, data: URIs and anything unparseable.
function externalHost(value: string | undefined): string | null {
  const raw = String(value || "").trim()
  if (!raw) return null
  const candidate = raw.startsWith("//") ? `https:${raw}` : raw
  try {
    const url = new URL(candidate)
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.hostname.toLowerCase()
    }
  } catch {
    // relative path, data: URI and so on: not an external host
  }
  return null
}

function collectText(node: Node): string {
  let value = ""
  for (const child of "childNodes" in node ? node.childNodes : []) {
    if (child.nodeName === "#text") value += (child as DefaultTreeAdapterTypes.TextNode).value || ""
    value += collectText(child)
  }
  return value
}
