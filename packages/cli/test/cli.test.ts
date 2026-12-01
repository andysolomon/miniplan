import fs from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { help, type Io, run } from "../src/cli.ts"
import { formatBytes, formatIssue, parseDraftRef, shellQuote, timeAgo } from "../src/format.ts"
import { parseRemote, readUploadSource } from "../src/source.ts"
import { defaultApiUrl, findDraftBinding, readAuth, saveCredentials, saveDraftBinding } from "../src/state.ts"

// Every test runs in a fresh HOME and folder, with no MINIPLAN_* or POSTPLAN_*
// variables, so nothing reads or writes the real ~/.miniplan or ~/.postplan.
let home: string
let work: string
const savedEnv = { ...process.env }
// The real state folders, read before any test changes HOME.
const realState = [".miniplan", ".postplan"].map((name) => path.join(os.homedir(), name))
/** Every file under `dir` with its size and modification time, or "absent". */
const stamp = (dir: string): string => {
  if (!fs.existsSync(dir)) return "absent"
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => `${file}:${fs.statSync(file).size}:${fs.statSync(file).mtimeMs}`)
    .join("\n")
}
const realBefore = realState.map(stamp)
afterAll(() => {
  expect(realState.map(stamp), "the real ~/.miniplan or ~/.postplan changed").toEqual(realBefore)
})
const savedCwd = process.cwd()

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "miniplan-cli-home-"))
  work = fs.mkdtempSync(path.join(os.tmpdir(), "miniplan-cli-work-"))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("MINIPLAN_") || key.startsWith("POSTPLAN_")) delete process.env[key]
  }
  process.env.HOME = home
  process.chdir(work)
})

afterEach(() => {
  process.chdir(savedCwd)
  // Mutate, never replace, process.env: a plain object would cut it off from
  // the real environment that child processes and os.homedir() read.
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(work, { recursive: true, force: true })
})

/** Collects what a command prints, and answers its prompt with `typed`. */
const capture = (typed = "") => {
  const out: Array<string> = []
  const err: Array<string> = []
  const io: Io = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    prompt: async () => typed
  }
  return { io, out, err, text: () => out.join("\n"), errors: () => err.join("\n") }
}

// --- a fake server -----------------------------------------------------------

interface Seen {
  readonly method: string
  readonly url: string
  readonly auth: string | undefined
  readonly body: any
}

let server: Server
let apiUrl: string
let seen: Array<Seen> = []
const goodKey = "pp_good"

const readBody = async (request: IncomingMessage) => {
  const chunks: Array<Buffer> = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString("utf8")
  return text ? JSON.parse(text) : undefined
}

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const body = await readBody(request)
    const auth = request.headers.authorization
    seen.push({ method: request.method!, url: request.url!, auth, body })
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(value))
    }
    if (request.url === "/api/me") {
      if (auth !== `Bearer ${goodKey}`) return send(401, { ok: false, error: "Missing or invalid API key." })
      return send(200, { ok: true, accountId: "acct_bootstrap", accountName: "Bootstrap Account", apiKeyId: "key_1", apiKeyName: "CLI", flags: [] })
    }
    if (request.url === "/api/uploads") {
      if (body.draftId === "gonegonegone") return send(404, { ok: false, error: "Draft not found." })
      if (typeof body.html === "string" && body.html.includes("<form")) {
        return send(422, { ok: false, error: "HTML failed validation.", errors: ["line 1:1: Blocked <form> tag."], issues: [{ level: "error", message: "Blocked <form> tag." }] })
      }
      const existing = typeof body.draftId === "string"
      return send(existing ? 200 : 201, {
        ok: true,
        created: !existing,
        unchanged: false,
        draftId: existing ? body.draftId : "abc123def456",
        versionNumber: existing ? 2 : 1,
        publicUrl: `${apiUrl}/d/abc123def456`,
        rawUrl: `${apiUrl}/d/abc123def456/raw`,
        account: { name: "Bootstrap Account" }
      })
    }
    if (request.url === "/api/drafts/abc123def456" && request.method === "DELETE") return send(200, { ok: true })
    if (request.url === "/api/drafts/nope" && request.method === "DELETE") return send(404, { ok: false, error: "Draft not found." })
    if (request.url === "/api/drafts/abc123def456/disable") return send(200, { ok: true })
    if (request.url === "/api/check") return send(200, { ok: true, issues: [] })
    if (request.url === "/api/drafts" && request.method === "GET") {
      return send(200, { ok: true, drafts: [{ draftId: "abc123def456", slug: "demo", title: "Plan" }] })
    }
    if (request.url === "/api/drafts/abc123def456/favorite") return send(200, { ok: true, draftId: "abc123def456" })
    const source = request.url?.match(/^\/api\/drafts\/([^/]+)\/source$/)?.[1]
    if (source !== undefined) {
      const sources: Record<string, unknown> = {
        abc123def456: { ok: true, draftId: "abc123def456", title: "Plan", versionNumber: 3, owned: true, pages: [{ path: "index.html", html: "<p>three</p>" }] },
        multipage001: {
          ok: true, draftId: "multipage001", title: "Report", versionNumber: 1, owned: false,
          pages: [{ path: "index.html", html: "<p>i</p>" }, { path: "docs/index.html", html: "<p>d</p>" }]
        },
        escapepage01: { ok: true, draftId: "escapepage01", title: "Bad", versionNumber: 1, owned: true, pages: [{ path: "index.html", html: "i" }, { path: "../evil.html", html: "e" }] },
        traversal001: { ok: true, draftId: "../escaped", title: "Bad", versionNumber: 1, owned: true, pages: [{ path: "index.html", html: "e" }] },
        nopages00001: { ok: true, draftId: "nopages00001", title: "Empty", versionNumber: 1, owned: true, pages: [] }
      }
      const found = sources[source]
      return found === undefined ? send(404, { ok: false, error: "Draft not found." }) : send(200, found)
    }
    return send(404, { ok: false, error: "Not found." })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
beforeEach(() => {
  seen = []
})

// --- commands -----------------------------------------------------------------

describe("run", () => {
  it("prints the version and the help", async () => {
    const version = capture()
    expect(await run(["--version"], version.io, "1.2.3")).toBe(0)
    expect(version.text()).toBe("1.2.3")
    const shown = capture()
    expect(await run([], shown.io, "1.2.3")).toBe(0)
    expect(shown.text()).toBe(help)
  })

  it("refuses an unknown command, an unknown flag and a flag the command does not take", async () => {
    for (
      const [args, message] of [
        [["publish", "x.html"], "Unknown command: publish"],
        [["upload", "x.html", "--slug", "demo"], "Unknown option '--slug'"],
        [["list", "--draft", "x"], "list does not take --draft"],
        [["upload"], "Usage: miniplan upload <path>"],
        [["auth"], "Unknown command: auth"]
      ] as const
    ) {
      const result = capture()
      expect(await run(args, result.io, "0.0.0"), args.join(" ")).toBe(1)
      expect(result.errors(), args.join(" ")).toContain(message)
    }
  })

  it("auth login points at /cli/auth, checks the pasted key and saves it with mode 600", async () => {
    const result = capture(` ${goodKey}\n`)
    expect(await run(["auth", "login", "--api-url", `${apiUrl}/`], result.io, "0.0.0")).toBe(0)
    expect(result.text()).toContain(`${apiUrl}/cli/auth`)
    expect(result.text()).toContain("Logged in as Bootstrap Account (key: CLI).")
    const credentials = path.join(home, ".miniplan", "credentials.json")
    expect(JSON.parse(fs.readFileSync(credentials, "utf8")).apiKey).toBe(goodKey)
    expect(fs.statSync(credentials).mode & 0o777).toBe(0o600)
    expect(readAuth(undefined)).toEqual({ apiUrl, apiKey: goodKey })
    expect(fs.existsSync(path.join(home, ".postplan"))).toBe(false)
  })

  it("auth login saves nothing when no key is typed or the key is refused", async () => {
    const empty = capture("")
    expect(await run(["auth", "login", "--api-url", apiUrl], empty.io, "0.0.0")).toBe(1)
    expect(empty.errors()).toBe("No key entered. Nothing saved.")
    const refused = capture("pp_bad")
    expect(await run(["auth", "login", "--api-url", apiUrl], refused.io, "0.0.0")).toBe(1)
    expect(refused.errors()).toBe("Missing or invalid API key.")
    expect(fs.existsSync(path.join(home, ".miniplan", "credentials.json"))).toBe(false)
  })

  it("auth logout removes the saved key, and a command without one says how to log in", async () => {
    saveCredentials(goodKey, apiUrl)
    const out = capture()
    expect(await run(["auth", "logout"], out.io, "0.0.0")).toBe(0)
    expect(out.text()).toBe("Removed the saved key.")
    const whoami = capture()
    expect(await run(["whoami"], whoami.io, "0.0.0")).toBe(1)
    expect(whoami.errors()).toBe("Missing API key. Run: miniplan auth login")
  })

  it("whoami uses MINIPLAN_API_URL and MINIPLAN_API_KEY", async () => {
    process.env.MINIPLAN_API_URL = apiUrl
    process.env.MINIPLAN_API_KEY = goodKey
    const result = capture()
    expect(await run(["whoami", "--json"], result.io, "0.0.0")).toBe(0)
    expect(JSON.parse(result.text())).toMatchObject({ apiUrl, accountId: "acct_bootstrap" })
    expect(seen[0]!.auth).toBe(`Bearer ${goodKey}`)
  })

  it("upload creates a Draft, then updates the same one for the same path", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "plan.html"), "<title>Plan</title><p>hi</p>")
    const first = capture()
    expect(await run(["upload", "plan.html", "--api-url", apiUrl, "--json"], first.io, "0.0.0")).toBe(0)
    expect(JSON.parse(first.text())).toMatchObject({ action: "created", draftId: "abc123def456", versionNumber: 1 })
    expect(seen[0]!.body).toMatchObject({ html: "<title>Plan</title><p>hi</p>", filename: "plan.html", draftId: null })
    expect(seen[0]!.body.metadata).toMatchObject({ cliName: "miniplan", cliVersion: "0.0.0" })

    const second = capture()
    expect(await run(["upload", "plan.html", "--api-url", apiUrl], second.io, "0.0.0")).toBe(0)
    expect(seen[1]!.body.draftId).toBe("abc123def456")
    expect(second.text()).toContain("Updated draft")
    expect(second.text()).toContain(`Update: miniplan upload ${path.join(fs.realpathSync(work), "plan.html")} --draft abc123def456 --api-url ${apiUrl}`)

    const fresh = capture()
    expect(await run(["upload", "plan.html", "--api-url", apiUrl, "--new"], fresh.io, "0.0.0")).toBe(0)
    expect(seen[2]!.body.draftId).toBeNull()
  })

  it("upload with --draft reports the Draft as updated", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "plan.html"), "<p>x</p>")
    const first = capture()
    await run(["upload", "plan.html", "--api-url", apiUrl, "--draft", "abc123def456", "--json"], first.io, "0.0.0")
    expect(JSON.parse(first.text()).action).toBe("updated")
  })

  it("upload failures exit 1, with JSON, the server's errors, and a hint for a stale saved Draft", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "bad.html"), "<form></form>")
    const json = capture()
    expect(await run(["upload", "bad.html", "--api-url", apiUrl, "--json"], json.io, "0.0.0")).toBe(1)
    expect(JSON.parse(json.text())).toMatchObject({ ok: false, status: 422, errors: ["line 1:1: Blocked <form> tag."] })
    const text = capture()
    expect(await run(["upload", "bad.html", "--api-url", apiUrl], text.io, "0.0.0")).toBe(1)
    expect(text.errors()).toBe("Upload refused (HTTP 422): HTML failed validation.\n- line 1:1: Blocked <form> tag.")

    fs.writeFileSync(path.join(work, "plan.html"), "<p>x</p>")
    saveDraftBinding(apiUrl, path.join(fs.realpathSync(work), "plan.html"), { draftId: "gonegonegone" })
    const stale = capture()
    expect(await run(["upload", "plan.html", "--api-url", apiUrl], stale.io, "0.0.0")).toBe(1)
    expect(stale.errors()).toContain("Re-run with --new to publish a new Draft.")
  })

  it("download writes a new file each time, never overwriting, and saves the Draft for that path", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "abc123def456-v3.html"), "mine")
    const result = capture()
    expect(await run(["download", `${apiUrl}/d/abc123def456`, "--api-url", apiUrl, "--json"], result.io, "0.0.0")).toBe(0)
    const receipt = JSON.parse(result.text())
    const real = fs.realpathSync(work)
    expect(receipt.path).toBe(path.join(real, "abc123def456-v3-2.html"))
    expect(fs.readFileSync(path.join(work, "abc123def456-v3.html"), "utf8")).toBe("mine")
    expect(fs.readFileSync(receipt.path, "utf8")).toBe("<p>three</p>")
    expect(receipt.uploadCommand).toBe(`miniplan upload abc123def456-v3-2.html --draft abc123def456 --api-url ${apiUrl}`)
    expect(findDraftBinding(apiUrl, receipt.path)?.draftId).toBe("abc123def456")
  })

  it("download writes a multi-page Draft as a folder, and someone else's copy uploads with --new", async () => {
    const result = capture()
    expect(await run(["download", "multipage001", "--api-url", apiUrl, "--json"], result.io, "0.0.0")).toBe(0)
    const receipt = JSON.parse(result.text())
    expect(fs.readFileSync(path.join(receipt.path, "docs", "index.html"), "utf8")).toBe("<p>d</p>")
    expect(receipt.uploadCommand).toContain("--new")
    expect(findDraftBinding(apiUrl, receipt.path)).toBeNull()
  })

  it("download refuses to write outside the current folder, or with no pages", async () => {
    for (
      const [ref, message] of [
        ["escapepage01", "Refusing to write a page outside"],
        ["traversal001", "invalid Draft id or Version"],
        ["nopages00001", "the server sent no pages"]
      ] as const
    ) {
      const result = capture()
      expect(await run(["download", ref, "--api-url", apiUrl], result.io, "0.0.0"), ref).toBe(1)
      expect(result.errors(), ref).toContain(message)
    }
    expect(fs.existsSync(path.join(work, "..", "escaped-v1.html"))).toBe(false)
    expect(fs.existsSync(path.join(work, "..", "evil.html"))).toBe(false)
  })

  it("favorite prints JSON, and delete finds a Draft by its custom URL name", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const favorite = capture()
    expect(await run(["favorite", "abc123def456", "--api-url", apiUrl, "--json"], favorite.io, "0.0.0")).toBe(0)
    expect(JSON.parse(favorite.text())).toEqual({ ok: true, draftId: "abc123def456", favorite: true })
    const deleted = capture()
    expect(await run(["delete", "demo", "--api-url", apiUrl], deleted.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", url: "/api/drafts/abc123def456" })
  })

  it("an undecodable Draft URL is a clean error", async () => {
    const result = capture()
    expect(await run(["download", `${apiUrl}/d/%E0/`, "--api-url", apiUrl], result.io, "0.0.0")).toBe(1)
    expect(result.errors()).toContain("Not a valid Draft URL")
  })

  it("upload refuses --new with --draft", async () => {
    const result = capture()
    expect(await run(["upload", "x.html", "--new", "--draft", "abc"], result.io, "0.0.0")).toBe(1)
    expect(result.errors()).toBe("--new cannot be combined with --draft.")
  })

  it("delete and disable call the server, and a missing Draft is an error", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const deleted = capture()
    expect(await run(["delete", `${apiUrl}/d/ABC123DEF456/`, "--api-url", apiUrl], deleted.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", url: "/api/drafts/abc123def456" })
    const disabled = capture()
    expect(await run(["disable", "abc123def456", "--reason", "old", "--api-url", apiUrl], disabled.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)).toMatchObject({ method: "POST", url: "/api/drafts/abc123def456/disable", body: { reason: "old" } })
    const missing = capture()
    expect(await run(["delete", "nope", "--api-url", apiUrl], missing.io, "0.0.0")).toBe(1)
    expect(missing.errors()).toBe("Delete failed (HTTP 404): Draft not found.")
  })

  it("check reports an unreachable server instead of crashing", async () => {
    const result = capture()
    expect(await run(["check", "--api-url", "http://127.0.0.1:9", "--json"], result.io, "0.0.0")).toBe(1)
    expect(JSON.parse(result.text())).toMatchObject({ ok: false, offline: true, apiUrl: "http://127.0.0.1:9" })
  })
})

// --- helpers --------------------------------------------------------------------

describe("readAuth", () => {
  it("takes the URL from the flag, then MINIPLAN_API_URL, then the saved config, then the local cluster", () => {
    expect(readAuth(undefined, { requireApiKey: false }).apiUrl).toBe(defaultApiUrl)
    saveCredentials("pp_saved", "http://saved:1/")
    expect(readAuth(undefined)).toEqual({ apiUrl: "http://saved:1", apiKey: "pp_saved" })
    expect(readAuth(undefined, { env: { MINIPLAN_API_URL: "http://env:2", MINIPLAN_API_KEY: "pp_env" } }))
      .toEqual({ apiUrl: "http://env:2", apiKey: "pp_env" })
    expect(readAuth("http://flag:3//", { env: { MINIPLAN_API_URL: "http://env:2" } }).apiUrl).toBe("http://flag:3")
  })

  it("never reads POSTPLAN_* variables", () => {
    expect(readAuth(undefined, { env: { POSTPLAN_API_KEY: "pp_real", POSTPLAN_API_URL: "https://postplan.dev" }, requireApiKey: false }))
      .toEqual({ apiUrl: defaultApiUrl, apiKey: undefined })
  })
})

describe("draft bindings", () => {
  it("are kept per server and path", () => {
    saveDraftBinding("http://a", "/x/plan.html", { draftId: "aaa" })
    expect(findDraftBinding("http://a", "/x/plan.html")?.draftId).toBe("aaa")
    expect(findDraftBinding("http://b", "/x/plan.html")).toBeNull()
    expect(findDraftBinding("http://a", "/y/plan.html")).toBeNull()
  })
})

describe("readUploadSource", () => {
  it("reads a folder's .html files by relative path, sorted, skipping dotfiles and node_modules", () => {
    for (const file of ["index.html", "b/z.html", "a.html", ".hidden/x.html", "node_modules/m.html", "notes.txt"]) {
      fs.mkdirSync(path.dirname(path.join(work, "site", file)), { recursive: true })
      fs.writeFileSync(path.join(work, "site", file), file)
    }
    const source = readUploadSource("site")
    expect("files" in source.body && source.body.files.map((file) => file.path)).toEqual(["a.html", "b/z.html", "index.html"])
  })

  it("refuses a missing path and a folder with no pages", () => {
    expect(() => readUploadSource("missing.html")).toThrow("Path does not exist")
    fs.mkdirSync(path.join(work, "empty"))
    expect(() => readUploadSource("empty")).toThrow("No .html files found")
  })
})

describe("formatting", () => {
  it("formats bytes, Issues, ages and shell words as upstream does", () => {
    expect(formatBytes(512)).toBe("512 bytes")
    expect(formatBytes(4 * 1024 * 1024)).toBe("4 MiB")
    expect(formatIssue({ level: "error", message: "Blocked <form> tag.", line: 8, column: 1, count: 3, fix: "Remove it." }))
      .toBe("line 8:1: Blocked <form> tag. (3 places) Fix: Remove it.")
    expect(timeAgo(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5 minutes ago")
    expect(timeAgo(undefined)).toBe("unknown")
    expect(shellQuote("/tmp/plan.html")).toBe("/tmp/plan.html")
    expect(shellQuote("/tmp/my plan's.html")).toBe("'/tmp/my plan'\\''s.html'")
  })

  it("reads a Draft ref from an id or a /d/ URL", () => {
    expect(parseDraftRef("ABC123")).toBe("abc123")
    expect(parseDraftRef("https://box.ts.net:8477/d/Abc123/v/2/raw")).toBe("abc123")
    expect(() => parseDraftRef("https://example.com/other")).toThrow("is not a miniplan Draft URL")
  })

  it("parses ssh, https and path remotes", () => {
    expect(parseRemote("git@github.com:andysolomon/miniplan.git")).toEqual({ host: "github.com", org: "andysolomon", name: "miniplan" })
    expect(parseRemote("https://github.com/andysolomon/miniplan")).toEqual({ host: "github.com", org: "andysolomon", name: "miniplan" })
    expect(parseRemote(null)).toEqual({})
  })
})
