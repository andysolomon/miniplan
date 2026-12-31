import fs from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"
import { CliError, NetworkError } from "./errors.ts"
import { formatBytes, formatIssue, type Issue, parseDraftRef, shellQuote, timeAgo, uniquePath } from "./format.ts"
import { requestJson } from "./http.ts"
import { findRegistered, register, registerName } from "./register.ts"
import { collectMetadata, readUploadSource, type UploadSource } from "./source.ts"
import {
  type Auth,
  defaultApiUrl,
  findDraftBinding,
  pendingUploadKey,
  readAuth,
  removeCredentials,
  saveCredentials,
  saveDraftBinding,
  sha256
} from "./state.ts"

export interface Io {
  readonly out: (line: string) => void
  readonly err: (line: string) => void
  readonly prompt: (question: string) => Promise<string>
}

const maxNoteLength = 200

export const help = `miniplan: publish static HTML drafts to a miniplan server.

Usage: miniplan <command> [options]

Commands:
  auth login              Paste a key from <server>/cli/auth and save it
  auth set <key>          Save a key
  auth logout             Remove the saved key
  whoami                  Show the Account and key in use
  check [path]            Validate a page or folder without publishing
  publish <path>          Upload a page and share it with a Group in one step; again for a new Version
  upload <path>           Upload a page, or a folder of pages with an index.html
  list                    List your Drafts
  favorite <draft>        Pin a Draft to the top of the list
  unfavorite <draft>      Unpin it
  download <draft>        Save a Draft's HTML to a new file, to edit and upload again
  delete <draft>          Delete a Draft; its URL stops serving
  disable <draft>         Stop serving a Draft but keep it
  groups                  List the Groups you are in
  share <draft>           List a Draft in a Group, or change its note there
  unshare <draft>         Take a Draft out of a Group

<draft> is a Draft id, a Draft URL, or a custom URL name.
A page is an .html file, or a Markdown .md file, which is sent as a styled HTML page.

Options:
  --api-url <url>         Server address (default: MINIPLAN_API_URL, the saved one, or ${defaultApiUrl})
  --json                  Print JSON
  --slug <name>           check, publish, upload: custom URL name
  --draft <draft>         publish, upload: update this Draft
  --new                   publish, upload: always create a new Draft
  --description <text>    publish, upload: a short description
  --reason <text>         disable: why
  --group <name>          publish, share, unshare: the Group's name, or its name in the address
  --note <text>           publish, share: one line about the Draft, at most ${maxNoteLength} characters
  -v, --version           Print the version
  -h, --help              Print this help

Keys come from MINIPLAN_API_KEY or ~/.miniplan/credentials.json.`

const draftIdPattern = /^[0-9a-z][0-9a-z-]*$/

const options = {
  "api-url": { type: "string" },
  json: { type: "boolean" },
  slug: { type: "string" },
  draft: { type: "string" },
  new: { type: "boolean" },
  description: { type: "string" },
  reason: { type: "string" },
  group: { type: "string" },
  note: { type: "string" },
  version: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" }
} as const

type Flags = {
  readonly "api-url"?: string | undefined
  readonly json?: boolean | undefined
  readonly slug?: string | undefined
  readonly draft?: string | undefined
  readonly new?: boolean | undefined
  readonly description?: string | undefined
  readonly reason?: string | undefined
  readonly group?: string | undefined
  readonly note?: string | undefined
}

const accepts: Record<string, ReadonlyArray<keyof Flags>> = {
  "auth login": ["api-url"],
  "auth set": ["api-url"],
  "auth logout": [],
  whoami: ["api-url", "json"],
  check: ["api-url", "json", "slug"],
  publish: ["api-url", "json", "slug", "draft", "new", "description", "group", "note"],
  upload: ["api-url", "json", "slug", "draft", "new", "description"],
  list: ["api-url", "json"],
  favorite: ["api-url", "json"],
  unfavorite: ["api-url", "json"],
  download: ["api-url", "json"],
  delete: ["api-url", "json"],
  disable: ["api-url", "json", "reason"],
  groups: ["api-url", "json"],
  share: ["api-url", "json", "group", "note"],
  unshare: ["api-url", "json", "group"]
}

export const run = async (argv: ReadonlyArray<string>, io: Io, version: string): Promise<number> => {
  try {
    return await dispatch(argv, io, version)
  } catch (error) {
    if (error instanceof CliError) {
      io.err(error.message)
      return 1
    }
    throw error
  }
}

const dispatch = async (argv: ReadonlyArray<string>, io: Io, version: string): Promise<number> => {
  let parsed
  try {
    parsed = parseArgs({ args: [...argv], options, allowPositionals: true, strict: true })
  } catch (error) {
    throw new CliError(`${error instanceof Error ? error.message : String(error)}\nRun: miniplan --help`)
  }
  const { positionals, values } = parsed
  if (values.version) {
    io.out(version)
    return 0
  }
  const [first, ...rest] = positionals
  if (values.help || first === undefined || first === "help") {
    io.out(help)
    return 0
  }
  const command = first === "auth" ? `auth ${rest.shift() ?? ""}` : first
  const allowed = accepts[command]
  if (allowed === undefined) throw new CliError(`Unknown command: ${command.trim()}\nRun: miniplan --help`)
  for (const name of Object.keys(values) as Array<keyof typeof values>) {
    if (name === "version" || name === "help") continue
    if (!allowed.includes(name)) throw new CliError(`${command} does not take --${name}`)
  }
  const ctx = new Context(io, version, values)
  const one = (label: string) => {
    if (rest.length !== 1) throw new CliError(`Usage: miniplan ${command} <${label}>`)
    return rest[0]!
  }
  const none = () => {
    if (rest.length > 0) throw new CliError(`${command} takes no argument: ${rest.join(" ")}`)
  }

  switch (command) {
    case "auth login":
      none()
      return ctx.login()
    case "auth set":
      return ctx.set(one("api-key"))
    case "auth logout":
      none()
      return ctx.logout()
    case "whoami":
      none()
      return ctx.whoami()
    case "check":
      if (rest.length > 1) throw new CliError("Usage: miniplan check [path]")
      return ctx.check(rest[0])
    case "publish":
      return ctx.publish(one("path"))
    case "upload":
      return ctx.upload(one("path"))
    case "list":
      none()
      return ctx.list()
    case "favorite":
      return ctx.favorite(one("draft"), true)
    case "unfavorite":
      return ctx.favorite(one("draft"), false)
    case "download":
      return ctx.download(one("draft"))
    case "delete":
      return ctx.remove(one("draft"))
    case "disable":
      return ctx.disable(one("draft"))
    case "groups":
      none()
      return ctx.groups()
    case "share":
      return ctx.share(one("draft"))
    case "unshare":
      return ctx.unshare(one("draft"))
    default:
      throw new CliError(`Unknown command: ${command}`)
  }
}

class Context {
  private readonly io: Io
  private readonly version: string
  private readonly flags: Flags

  constructor(io: Io, version: string, flags: Flags) {
    this.io = io
    this.version = version
    this.flags = flags
  }

  private get userAgent() {
    return `miniplan/${this.version}`
  }

  private auth(requireApiKey = true) {
    return readAuth(this.flags["api-url"], { requireApiKey })
  }

  private request(url: string, init: Omit<Parameters<typeof requestJson>[1], "userAgent">) {
    return requestJson(url, { ...init, userAgent: this.userAgent })
  }

  private json(value: unknown) {
    this.io.out(JSON.stringify(value, null, 2))
  }

  private apiUrlFlag(apiUrl: string) {
    return apiUrl === defaultApiUrl ? null : `--api-url ${shellQuote(apiUrl)}`
  }

  async login() {
    const { apiUrl } = this.auth(false)
    this.io.out("Open this in your browser (any device):\n")
    this.io.out(`  ${apiUrl}/cli/auth\n`)
    this.io.out("Generate a key, then paste it below.\n")
    const apiKey = (await this.io.prompt("Paste your API key: ")).trim()
    if (!apiKey) throw new CliError("No key entered. Nothing saved.")
    const { body, ok } = await this.request(`${apiUrl}/api/me`, { apiKey })
    if (!ok) throw new CliError(body.error || "That key was rejected. Nothing saved.")
    saveCredentials(apiKey, this.flags["api-url"])
    this.io.out(`\nLogged in as ${body.accountName} (key: ${body.apiKeyName}).`)
    return 0
  }

  async set(apiKey: string) {
    saveCredentials(apiKey, this.flags["api-url"])
    this.io.out("miniplan credentials saved.")
    return 0
  }

  async logout() {
    this.io.out(removeCredentials() ? "Removed the saved key." : "No saved key.")
    return 0
  }

  async whoami() {
    const { apiKey, apiUrl } = this.auth()
    const { body, ok } = await this.request(`${apiUrl}/api/me`, { apiKey })
    if (!ok) throw new CliError(body.error || "Authentication failed.")
    if (this.flags.json) {
      this.json({ apiUrl, ...body })
      return 0
    }
    this.io.out(`Server: ${apiUrl}`)
    this.io.out(`Account: ${body.accountName} (${body.accountId})`)
    this.io.out(`API key: ${body.apiKeyName} (${body.apiKeyId})`)
    this.io.out(`Flags: ${body.flags?.length ? body.flags.join(", ") : "none"}`)
    return 0
  }

  async check(target: string | undefined) {
    const { apiKey, apiUrl } = this.auth(false)
    const source = target === undefined ? null : readUploadSource(target)
    let report: Record<string, any>
    try {
      const { body, ok, status } = await this.request(`${apiUrl}/api/check`, {
        apiKey,
        body: { ...source?.body, ...(this.flags.slug === undefined ? {} : { slug: this.flags.slug }) },
        timeoutMs: 60_000
      })
      report = ok ? { ...body, offline: false } : { ok: false, offline: false, status, errors: body.errors || [body.error] }
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error
      report = { ok: false, offline: true, networkError: error.message }
    }
    report = { cliVersion: this.version, apiUrl, path: source?.resolved ?? null, ...report, ...(source?.warnings.length ? { sourceWarnings: source.warnings } : {}) }
    if (this.flags.json) this.json(report)
    else this.printCheck(report)
    return report.ok ? 0 : 1
  }

  private printCheck(report: Record<string, any>) {
    this.io.out(`miniplan ${report.cliVersion} -> ${report.apiUrl}`)
    if (report.offline) {
      this.io.out(report.networkError)
      this.io.out("Nothing was checked: the HTML Policy runs on the server.")
    } else if (report.limits) {
      this.io.out(`Account: ${report.account.name} (key: ${report.account.apiKeyName})`)
      this.io.out(`Flags: ${report.flags?.length ? report.flags.join(", ") : "none"}`)
      this.io.out(`Limit: ${formatBytes(report.limits.maxBytes)} per upload, ${report.limits.maxPages} page(s)`)
    }
    if (report.path && report.pages) {
      const count = `${report.pages.length} page${report.pages.length === 1 ? "" : "s"}`
      this.io.out(`\n${report.path} (${count}, ${formatBytes(report.totalBytes)})`)
    }
    for (const issue of (report.issues ?? []) as Array<Issue>) {
      this.io.out(`${issue.level === "error" ? "Error" : "Warning"}: ${formatIssue(issue)}`)
    }
    if (!report.issues) for (const error of report.errors ?? []) this.io.out(`Error: ${error}`)
    for (const warning of report.sourceWarnings ?? []) this.io.out(`Warning: ${warning}`)
    if (report.slug) {
      const detail = report.slug.message ? ` — ${report.slug.message}` : ""
      this.io.out(`Slug ${report.slug.slug}: ${report.slug.status}${detail}`)
    }
    this.io.out(report.ok ? "\nReady." : "\nNot ready.")
  }

  private uploadKey(apiUrl: string, file: string): string | undefined {
    try {
      return pendingUploadKey(apiUrl, file)
    } catch (error) {
      this.io.err(
        `Warning: could not save a key for this upload, so sending it again may make a second Draft: ${(error as Error).message}`
      )
      return undefined
    }
  }

  private draftFlag(apiUrl: string) {
    return this.flags.draft === undefined ? undefined : parseDraftRef(this.flags.draft, apiUrl)
  }

  private uploadAuth() {
    if (this.flags.new && (this.flags.draft || this.flags.slug !== undefined)) {
      throw new CliError(
        "--new cannot be combined with --draft or --slug: those name an existing draft. Use an unused slug to create a new draft at a custom URL."
      )
    }
    return this.auth()
  }

  private send({ apiKey, apiUrl }: Auth, source: UploadSource, draftId: string | null) {
    const html = "html" in source.body ? source.body.html : undefined
    return this.request(`${apiUrl}/api/uploads`, {
      apiKey,
      idempotencyKey: draftId === null && !this.flags.new && this.flags.slug === undefined
        ? this.uploadKey(apiUrl, source.resolved)
        : undefined,
      body: {
        ...source.body,
        filename: source.filename,
        draftId,
        ...(this.flags.slug === undefined ? {} : { slug: this.flags.slug }),
        description: this.flags.description,
        metadata: {
          ...collectMetadata(source.dir),
          cliName: "miniplan",
          cliVersion: this.version,
          ...(html === undefined ? {} : { fileSha256: sha256(html) })
        }
      },
      timeoutMs: 300_000
    })
  }

  private rememberDraft(apiUrl: string, source: UploadSource, body: Record<string, any>) {
    try {
      saveDraftBinding(apiUrl, source.resolved, {
        draftId: body.draftId,
        publicUrl: body.publicUrl,
        rawUrl: body.rawUrl,
        latestVersionNumber: body.versionNumber
      })
    } catch (error) {
      this.io.err(`Warning: published, but could not save the local draft mapping: ${(error as Error).message}`)
    }
  }

  private async joinedGroup({ apiKey, apiUrl }: Auth): Promise<{ readonly name: string; readonly url: string } | null> {
    if (this.flags.group === undefined) {
      if (this.flags.note !== undefined) throw new CliError("--note needs --group <name>. List yours with: miniplan groups")
      return null
    }
    const { group, url } = this.groupDraftsUrl("publish", apiUrl)
    const length = [...(this.flags.note ?? "").replace(/\s+/g, " ").trim()].length
    if (length > maxNoteLength) {
      throw new CliError(`Nothing was published. The note has ${length} characters, and the most is ${maxNoteLength}.`)
    }
    const { body, ok } = await this.request(`${apiUrl}/api/groups`, { apiKey })
    if (!ok) throw new CliError(`Nothing was published. ${body.error || "Failed to list Groups."}`)
    const groups = (body.groups ?? []) as Array<{ slug: string; name: string }>
    if (!groups.some(({ name, slug }) => [name.toLowerCase(), slug].includes(group.toLowerCase()))) {
      const names = groups.map(({ name }) => name).join(", ")
      throw new CliError(`Nothing was published. You are not in a Group called "${group}". ${names ? `Yours: ${names}` : "You are in none."}`)
    }
    return { name: group, url }
  }

  async publish(target: string) {
    const auth = this.uploadAuth()
    const source = readUploadSource(target)
    const group = await this.joinedGroup(auth)
    const registered = findRegistered(source)
    const saved = this.flags.new || this.flags.draft || this.flags.slug !== undefined
      ? null
      : registered ?? findDraftBinding(auth.apiUrl, source.resolved)?.draftId ?? null
    const { body, ok, status } = await this.send(auth, source, this.draftFlag(auth.apiUrl) ?? saved)
    if (!ok) {
      const issues = (body.issues ?? []) as Array<Issue>
      if (this.flags.json) {
        this.json({ ok: false, status, error: body.error ?? null, errors: body.errors ?? [], issues })
        return 1
      }
      const errors = issues.length > 0
        ? issues.filter((issue) => issue.level === "error").map(formatIssue)
        : (body.errors ?? []) as Array<string>
      const hint = status === 404 && saved
        ? [`Draft ${saved}, saved for this path, was deleted or belongs to another Account. Use --new to publish a new one.`]
        : []
      throw new CliError(
        [`Nothing was published (HTTP ${status}): ${body.error || "HTML failed validation."}`, ...errors.map((error) => `- ${error}`), ...hint].join("\n")
      )
    }

    this.rememberDraft(auth.apiUrl, source, body)
    const warnings = [...source.warnings, ...(body.warnings ?? []) as Array<string>]
    if (group !== null || registered !== null) {
      try {
        register(source, body.draftId, body.publicUrl)
      } catch (error) {
        warnings.push(`Published, but could not write ${registerName}: ${(error as Error).message}`)
      }
    }
    if (!this.flags.json) {
      this.io.out(`${body.unchanged ? "Unchanged, still" : "Published"} version ${body.versionNumber}: ${body.publicUrl}`)
      for (const warning of warnings) this.io.err(`Warning: ${warning}`)
    }

    const shared = group === null ? null : await this.shareWith(auth, group.url, body.draftId)
    const failure = shared === null || shared.ok ? null : shared.body.error || `HTTP ${shared.status}`
    if (this.flags.json) {
      this.json({
        ok: failure === null,
        action: body.unchanged ? "unchanged" : body.created ? "created" : "updated",
        draftId: body.draftId,
        versionNumber: body.versionNumber,
        url: body.publicUrl,
        group: failure === null ? shared?.body.group.name ?? null : null,
        groupUrl: failure === null ? shared?.body.groupUrl ?? null : null,
        warnings
      })
    }
    if (failure !== null) throw new CliError(`Not shared with ${group!.name}: ${failure}\nRun the same command again to share it.`)
    if (shared !== null && !this.flags.json) this.io.out(`Shared with ${shared.body.group.name}: ${shared.body.groupUrl}`)
    return 0
  }

  private async shareWith({ apiKey }: Auth, url: string, draft: string) {
    try {
      return await this.request(url, { apiKey, body: { draft, note: this.flags.note } })
    } catch (error) {
      if (!(error instanceof NetworkError)) throw error
      return { ok: false, status: 0, body: { error: error.message } as Record<string, any> }
    }
  }

  async upload(target: string) {
    const auth = this.uploadAuth()
    const { apiUrl } = auth
    const source = readUploadSource(target)
    const mappedDraftId = this.flags.new || this.flags.draft || this.flags.slug !== undefined
      ? null
      : findDraftBinding(apiUrl, source.resolved)?.draftId ?? null
    const draftId = this.draftFlag(apiUrl) ?? mappedDraftId
    const { body, ok, status } = await this.send(auth, source, draftId)

    if (!ok) {
      const hint = status === 404 && mappedDraftId
        ? "\nThe saved Draft for this path belongs to another Account or was deleted. Re-run with --new to publish a new Draft."
        : ""
      if (this.flags.json) {
        this.json({ ok: false, status, error: body.error ?? null, errors: body.errors ?? [], issues: body.issues ?? [] })
        return 1
      }
      const details = body.errors?.length ? `\n- ${body.errors.join("\n- ")}` : ""
      throw new CliError(`Upload refused (HTTP ${status}): ${body.error || "HTML failed validation."}${details}${hint}`)
    }

    const receipt = {
      ok: true,
      action: body.created ?? !draftId ? "created" : body.unchanged ? "unchanged" : "updated",
      draftId: body.draftId,
      slug: body.slug ?? null,
      versionNumber: body.versionNumber,
      url: body.publicUrl,
      rawUrl: body.rawUrl,
      versionUrl: body.versionUrl,
      contentHash: body.contentHash,
      totalBytes: body.totalBytes,
      account: body.account?.name ?? null,
      pages: body.pages ?? null,
      updateCommand: ["miniplan upload", shellQuote(source.resolved), `--draft ${body.draftId}`, this.apiUrlFlag(apiUrl)]
        .filter(Boolean)
        .join(" "),
      warnings: [...source.warnings, ...(body.warnings ?? []) as Array<string>]
    }

    if (this.flags.json) this.json(receipt)
    else {
      const headline = {
        created: "Uploaded draft",
        updated: "Updated draft",
        unchanged: `Unchanged: this content is already version ${receipt.versionNumber}`
      }[receipt.action]
      this.io.out(headline ?? "Uploaded draft")
      this.io.out(`URL: ${receipt.url}`)
      this.io.out(`Raw HTML: ${receipt.rawUrl}`)
      if (receipt.versionUrl) this.io.out(`Version URL: ${receipt.versionUrl}`)
      this.io.out(`Draft ID: ${receipt.draftId}`)
      this.io.out(`Version: ${receipt.versionNumber}`)
      if (receipt.pages) this.io.out(`Pages: ${receipt.pages.map((page: { path: string }) => page.path).join(", ")}`)
      this.io.out(`Account: ${receipt.account}`)
      this.io.out(`Update: ${receipt.updateCommand}`)
      for (const warning of receipt.warnings) this.io.err(`Warning: ${warning}`)
    }

    this.rememberDraft(apiUrl, source, body)
    return 0
  }

  async list() {
    const { apiKey, apiUrl } = this.auth()
    const { body, ok } = await this.request(`${apiUrl}/api/drafts`, { apiKey })
    if (!ok) throw new CliError(body.error || "Failed to list drafts.")
    const drafts = (body.drafts ?? []) as Array<Record<string, any>>
    if (this.flags.json) {
      this.json(drafts)
      return 0
    }
    if (drafts.length === 0) {
      this.io.out("No drafts yet. Publish one with: miniplan upload <file>")
      return 0
    }
    this.io.out(`Drafts (${drafts.length})\n`)
    for (const draft of drafts) {
      const repo = draft.repoOrg && draft.repoName ? `${draft.repoOrg}/${draft.repoName}` : "no repo"
      const version = draft.latestVersionNumber ? `v${draft.latestVersionNumber}` : "no versions"
      const count = `${draft.versionCount} version${draft.versionCount === 1 ? "" : "s"}`
      this.io.out(`${draft.favorite ? "★ " : ""}${draft.title || "Untitled Draft"}`)
      this.io.out(
        `  ${draft.draftId} · ${repo} · ${version} · ${count} · updated ${timeAgo(draft.updatedAt)}${draft.disabled ? " · disabled" : ""}`
      )
      this.io.out(`  ${draft.publicUrl}`)
      if (draft.description) this.io.out(`  ${draft.description}`)
      this.io.out("")
    }
    return 0
  }

  async favorite(input: string, favorite: boolean) {
    const { apiKey, apiUrl } = this.auth()
    const ref = parseDraftRef(input, apiUrl)
    const { body, ok } = await this.request(`${apiUrl}/api/drafts/${encodeURIComponent(ref)}/favorite`, {
      apiKey,
      body: { favorite }
    })
    if (!ok) throw new CliError(body.error || "Failed to update favorites.")
    if (this.flags.json) this.json({ ok: true, draftId: body.draftId ?? ref, favorite })
    else this.io.out(favorite ? `Added ${ref} to favorites.` : `Removed ${ref} from favorites.`)
    return 0
  }

  async download(input: string) {
    const { apiKey, apiUrl } = this.auth(false)
    const ref = parseDraftRef(input, apiUrl)
    const { body, ok, status } = await this.request(`${apiUrl}/api/drafts/${encodeURIComponent(ref)}/source`, {
      apiKey,
      timeoutMs: 120_000
    })
    if (!ok) throw new CliError(`Download failed (HTTP ${status}): ${body.error || "unknown error"}`)

    const pages = body.pages as Array<{ path: string; html: string }> | undefined
    if (!Array.isArray(pages) || pages.length === 0) throw new CliError("Download failed: the server sent no pages.")
    if (typeof body.draftId !== "string" || !draftIdPattern.test(body.draftId) || !Number.isInteger(body.versionNumber)) {
      throw new CliError("Download failed: the server sent an invalid Draft id or Version.")
    }
    const multiPage = pages.length > 1
    const baseName = typeof body.slug === "string" && draftIdPattern.test(body.slug) ? body.slug : body.draftId
    const target = uniquePath(path.resolve(`${baseName}-v${body.versionNumber}${multiPage ? "" : ".html"}`))
    if (path.dirname(target) !== path.resolve(".")) throw new CliError(`Refusing to write outside ${path.resolve(".")}`)
    if (multiPage) {
      fs.mkdirSync(target)
      for (const page of pages) {
        const file = path.resolve(target, page.path)
        if (!file.startsWith(target + path.sep)) throw new CliError(`Refusing to write a page outside ${target}: ${page.path}`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, page.html)
      }
    } else {
      fs.writeFileSync(target, pages[0]!.html, { flag: "wx" })
    }

    const receipt = {
      ok: true,
      draftId: body.draftId,
      slug: body.slug ?? null,
      title: body.title,
      versionNumber: body.versionNumber,
      owned: body.owned,
      path: target,
      pages: pages.map((page) => page.path),
      uploadCommand: [
        "miniplan upload",
        shellQuote(path.relative(process.cwd(), target)),
        body.owned ? `--draft ${body.draftId}` : "--new",
        this.apiUrlFlag(apiUrl)
      ].filter(Boolean).join(" ")
    }
    if (this.flags.json) this.json(receipt)
    else {
      this.io.out(`Downloaded "${receipt.title}" v${receipt.versionNumber} to ${receipt.path}`)
      if (!receipt.owned) this.io.out("This Draft is not on your Account, so uploading it publishes a new Draft.")
      this.io.out(`Upload edits: ${receipt.uploadCommand}`)
    }

    if (body.owned) {
      try {
        saveDraftBinding(apiUrl, target, { draftId: body.draftId, latestVersionNumber: body.versionNumber })
      } catch (error) {
        this.io.err(`Warning: could not save the local draft mapping: ${(error as Error).message}`)
      }
    }
    return 0
  }

  private async draftIdOf(ref: string, apiUrl: string, apiKey: string | undefined): Promise<string> {
    if (draftIdPattern.test(ref) && ref.length === 12) return ref
    const { body, ok } = await this.request(`${apiUrl}/api/drafts`, { apiKey })
    const match = ok ? (body.drafts ?? []).find((draft: Record<string, any>) => draft.slug === ref) : undefined
    return match?.draftId ?? ref
  }

  async remove(input: string) {
    const { apiKey, apiUrl } = this.auth()
    const ref = await this.draftIdOf(parseDraftRef(input, apiUrl), apiUrl, apiKey)
    const { body, ok, status } = await this.request(`${apiUrl}/api/drafts/${encodeURIComponent(ref)}`, {
      apiKey,
      method: "DELETE"
    })
    if (!ok) throw new CliError(`Delete failed (HTTP ${status}): ${body.error || "unknown error"}`)
    if (this.flags.json) this.json({ ok: true, draftId: ref, deleted: true })
    else this.io.out(`Deleted ${ref}. Its URL no longer serves.`)
    return 0
  }

  async disable(input: string) {
    const { apiKey, apiUrl } = this.auth()
    const ref = await this.draftIdOf(parseDraftRef(input, apiUrl), apiUrl, apiKey)
    const { body, ok, status } = await this.request(`${apiUrl}/api/drafts/${encodeURIComponent(ref)}/disable`, {
      apiKey,
      body: this.flags.reason === undefined ? {} : { reason: this.flags.reason }
    })
    if (!ok) throw new CliError(`Disable failed (HTTP ${status}): ${body.error || "unknown error"}`)
    if (this.flags.json) this.json({ ok: true, draftId: ref, disabled: true })
    else this.io.out(`Disabled ${ref}. It stays in your list but no longer serves.`)
    return 0
  }

  async groups() {
    const { apiKey, apiUrl } = this.auth()
    const { body, ok } = await this.request(`${apiUrl}/api/groups`, { apiKey })
    if (!ok) throw new CliError(body.error || "Failed to list Groups.")
    const groups = (body.groups ?? []) as Array<{ slug: string; name: string }>
    if (this.flags.json) {
      this.json(groups)
      return 0
    }
    if (groups.length === 0) {
      this.io.out(`You are not in a Group yet. Make one at ${apiUrl}/groups, or ask for an invite link.`)
      return 0
    }
    this.io.out(`Groups (${groups.length})\n`)
    for (const group of groups) {
      this.io.out(group.name)
      this.io.out(`  ${apiUrl}/groups/${group.slug}`)
    }
    return 0
  }

  private groupDraftsUrl(command: string, apiUrl: string) {
    const group = this.flags.group?.trim()
    if (!group) throw new CliError(`${command} needs --group <name>. List yours with: miniplan groups`)
    if (group === "." || group === "..") throw new CliError(`Not a Group name: ${group}`)
    return { group, url: `${apiUrl}/api/groups/${encodeURIComponent(group)}/drafts` }
  }

  async share(input: string) {
    const { apiKey, apiUrl } = this.auth()
    const { url } = this.groupDraftsUrl("share", apiUrl)
    const { body, ok, status } = await this.request(url, {
      apiKey,
      body: { draft: parseDraftRef(input, apiUrl), note: this.flags.note }
    })
    if (!ok) throw new CliError(`Share failed (HTTP ${status}): ${body.error || "unknown error"}`)
    if (this.flags.json) this.json(body)
    else {
      this.io.out(`Shared "${body.draft.title}" with ${body.group.name}.`)
      this.io.out(`Group: ${body.groupUrl}`)
    }
    return 0
  }

  async unshare(input: string) {
    const { apiKey, apiUrl } = this.auth()
    const { group, url } = this.groupDraftsUrl("unshare", apiUrl)
    const ref = parseDraftRef(input, apiUrl)
    const { body, ok, status } = await this.request(`${url}/${encodeURIComponent(ref)}`, { apiKey, method: "DELETE" })
    if (!ok) throw new CliError(`Unshare failed (HTTP ${status}): ${body.error || "unknown error"}`)
    if (this.flags.json) this.json({ ok: true, draft: ref, group, shared: false })
    else this.io.out(`${ref} is no longer shared with ${group}.`)
    return 0
  }
}
