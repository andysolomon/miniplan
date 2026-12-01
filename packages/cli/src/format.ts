import fs from "node:fs"
import path from "node:path"
import { CliError } from "./errors.ts"

/** Upstream's `formatBytes`. */
export const formatBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024) return `${+(bytes / (1024 * 1024)).toFixed(1)} MiB`
  if (bytes >= 1024) return `${+(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} bytes`
}

export interface Issue {
  readonly level: "error" | "warning"
  readonly message: string
  readonly path?: string
  readonly line?: number
  readonly column?: number
  readonly count?: number
  readonly fix?: string
}

/** Upstream's `formatIssue`: `path line 8:1: message (3 places) Fix: ...`. */
export const formatIssue = (issue: Issue): string => {
  const location = issue.line ? `line ${issue.line}:${issue.column}` : null
  const where = [issue.path, location].filter(Boolean).join(" ")
  const count = (issue.count ?? 1) > 1 ? ` (${issue.count} places)` : ""
  const fix = issue.fix ? ` Fix: ${issue.fix}` : ""
  return `${where ? `${where}: ` : ""}${issue.message}${count}${fix}`
}

/** Upstream's `timeAgo`: `just now`, `5 minutes ago`, `2 days ago`. */
export const timeAgo = (value: string | undefined | null, now = Date.now()): string => {
  if (!value) return "unknown"
  const then = new Date(value).getTime()
  if (Number.isNaN(then)) return "unknown"
  const seconds = Math.max(0, Math.floor((now - then) / 1000))
  const units: ReadonlyArray<readonly [string, number]> = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60]
  ]
  for (const [unit, size] of units) {
    const count = Math.floor(seconds / size)
    if (count >= 1) return `${count} ${unit}${count === 1 ? "" : "s"} ago`
  }
  return "just now"
}

/** Upstream's `shellQuote`: bare when safe, single-quoted otherwise. */
export const shellQuote = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`

/**
 * A Draft id, or a Draft URL (`<base>/d/<ref>/...`), as the Draft's ref.
 * Upstream also reads `<ref>.<host>` subdomains; miniplan serves by path only.
 */
export const parseDraftRef = (input: string): string => {
  if (!input.includes("://")) return input.toLowerCase()
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new CliError(`Not a valid URL: ${input}`)
  }
  const match = url.pathname.match(/^\/d\/([^/]+)/)
  if (match) {
    try {
      return decodeURIComponent(match[1]!).toLowerCase()
    } catch {
      throw new CliError(`Not a valid Draft URL: ${input}`)
    }
  }
  throw new CliError(`${input} is not a miniplan Draft URL.`)
}

/** `file`, or the first free `<name>-2<ext>`, `<name>-3<ext>`, ... */
export const uniquePath = (file: string): string => {
  const { dir, ext, name } = path.parse(file)
  let candidate = file
  for (let n = 2; fs.existsSync(candidate); n++) candidate = path.join(dir, `${name}-${n}${ext}`)
  return candidate
}
