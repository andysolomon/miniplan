import fs from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { help, type Io, run } from "../src/cli.ts"
import { formatBytes, formatIssue, parseDraftRef, shellQuote, timeAgo } from "../src/format.ts"
import { parseRemote, readUploadSource } from "../src/source.ts"
import { defaultApiUrl, findDraftBinding, pendingUploadKey, readAuth, saveCredentials, saveDraftBinding } from "../src/state.ts"

let home: string
let work: string
const savedEnv = { ...process.env }
const savedCwd = process.cwd()

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "miniplan-cli-home-"))
  work = fs.mkdtempSync(path.join(os.tmpdir(), "miniplan-cli-work-"))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("MINIPLAN_") || key.startsWith("POSTPLAN_")) delete process.env[key]
  }
  process.env.HOME = home
  process.chdir(work)
  sharingFails = false
})

afterEach(() => {
  process.chdir(savedCwd)
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(work, { recursive: true, force: true })
})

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

interface Seen {
  readonly method: string
  readonly url: string
  readonly auth: string | undefined
  readonly uploadKey?: string | undefined
  readonly body: any
}

let server: Server
let apiUrl: string
let seen: Array<Seen> = []
let loseReply = false
let sharingFails = false
const goodKey = "MP_good"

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
    const uploadKey = request.headers["idempotency-key"] as string | undefined
    seen.push({ method: request.method!, url: request.url!, auth, body, ...(uploadKey === undefined ? {} : { uploadKey }) })
    if (loseReply) return void request.socket.destroy()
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
        unchanged: existing && body.html === "<p>same</p>",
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
    if (request.url === "/api/groups") return send(200, { groups: auth === `Bearer ${goodKey}` ? [{ slug: "checkout-team", name: "Checkout Team" }] : [] })
    const sharing = request.url?.match(/^\/api\/groups\/([^/]+)\/drafts(?:\/([^/]+))?$/)
    if (sharing) {
      if (decodeURIComponent(sharing[1]!) !== "Checkout Team") return send(404, { ok: false, error: "Draft or Group not found." })
      if (sharingFails) return void request.socket.destroy()
      if (request.method === "DELETE") return send(200, { ok: true })
      if (body.note?.length > 200) return send(400, { ok: false, error: "A note is at most 200 characters." })
      return send(200, {
        ok: true,
        group: { slug: "checkout-team", name: "Checkout Team" },
        draft: { draftId: "abc123def456", title: "Plan" },
        groupUrl: `${apiUrl}/groups/checkout-team`
      })
    }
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
  loseReply = false
})

describe("run", () => {
  it("prints the version and the help", async () => {
    const version = capture()
    expect(await run(["--version"], version.io, "1.2.3")).toBe(0)
    expect(version.text()).toBe("1.2.3")
    const shown = capture()
    expect(await run([], shown.io, "1.2.3")).toBe(0)
    expect(shown.text()).toBe(help)
  })

  it("the README lists every command and option the help does", () => {
    const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8")
    const commands = [...help.matchAll(/^ {2}((?:auth )?[a-z]+)\b/gm)].map((match) => match[1]!)
    const flags = [...help.matchAll(/^ {2}(?:-\w, )?(--[a-z-]+)/gm)].map((match) => match[1]!)
    expect(commands.length).toBeGreaterThan(10)
    expect(commands.filter((command) => !readme.includes(`\`${command}`))).toEqual([])
    expect(flags.filter((flag) => !["--version", "--help"].includes(flag) && !readme.includes(`\`${flag}`))).toEqual([])
  })

  it("refuses an unknown command, an unknown flag and a flag the command does not take", async () => {
    for (
      const [args, message] of [
        [["post", "x.html"], "Unknown command: post"],
        [["upload", "x.html", "--bogus", "demo"], "Unknown option '--bogus'"],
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
    const refused = capture("MP_bad")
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

  it("a first upload without a reply is sent again with the same key, edited or refused in between, until its Draft is known", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const file = path.join(work, "plan.html")
    const upload = async () => {
      const result = capture()
      const code = await run(["upload", "plan.html", "--api-url", apiUrl], result.io, "0.0.0")
      return { code, text: result.text(), errors: result.errors() }
    }

    fs.writeFileSync(file, "<p>one</p>")
    loseReply = true
    const lost = await upload()
    expect(lost.code).toBe(1)
    expect(lost.errors).toContain("Could not reach")
    loseReply = false
    fs.writeFileSync(file, "<form></form>")
    expect((await upload()).errors).toContain("Upload refused (HTTP 422)")
    fs.writeFileSync(file, "<p>two</p>")
    expect(await upload()).toMatchObject({ code: 0, errors: "" })

    expect(seen.map((request) => request.body.draftId)).toEqual([null, null, null])
    expect(seen[0]!.uploadKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(new Set(seen.map((request) => request.uploadKey)).size).toBe(1)

    expect((await upload()).code).toBe(0)
    expect(seen[3]!.body.draftId).toBe("abc123def456")
    expect(seen[3]!.uploadKey).toBeUndefined()
  })

  it("each path gets its own upload key, and --new and --draft send none", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    loseReply = true
    for (const name of ["a.html", "b.html"]) {
      fs.writeFileSync(path.join(work, name), "<p>x</p>")
      await run(["upload", name, "--api-url", apiUrl], capture().io, "0.0.0")
    }
    expect(seen[0]!.uploadKey).toBeDefined()
    expect(seen[1]!.uploadKey).toBeDefined()
    expect(seen[0]!.uploadKey).not.toBe(seen[1]!.uploadKey)

    loseReply = false
    await run(["upload", "a.html", "--api-url", apiUrl, "--new"], capture().io, "0.0.0")
    await run(["upload", "b.html", "--api-url", apiUrl, "--draft", "abc123def456"], capture().io, "0.0.0")
    expect(seen.slice(2).map((request) => request.uploadKey)).toEqual([undefined, undefined])
  })

  it("an upload key that cannot be saved is a warning, and the upload goes ahead", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "plan.html"), "<p>x</p>")
    fs.writeFileSync(path.join(home, ".miniplan"), "in the way")
    const result = capture()
    expect(await run(["upload", "plan.html", "--api-url", apiUrl], result.io, "0.0.0")).toBe(0)
    expect(result.text()).toContain("Uploaded draft")
    expect(result.errors()).toContain("Warning: could not save a key for this upload, so sending it again may make a second Draft: ")
    expect(seen[0]!.uploadKey).toBeUndefined()
  })

  it("upload with --draft reports the Draft as updated", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "plan.html"), "<p>x</p>")
    const first = capture()
    await run(["upload", "plan.html", "--api-url", apiUrl, "--draft", "abc123def456", "--json"], first.io, "0.0.0")
    expect(JSON.parse(first.text()).action).toBe("updated")
  })

  it("upload and publish take the Draft's address for --draft, because that is what people have", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    fs.writeFileSync(path.join(work, "plan.html"), "<p>x</p>")
    for (const command of ["upload", "publish"]) {
      expect(await run([command, "plan.html", "--api-url", apiUrl, "--draft", `${apiUrl}/d/ABC123def456`], capture().io, "0.0.0")).toBe(0)
      expect(seen.at(-1)!.body.draftId).toBe("abc123def456")
    }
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

  it("upload refuses --new with --draft or --slug", async () => {
    const withDraft = capture()
    expect(await run(["upload", "x.html", "--new", "--draft", "abc"], withDraft.io, "0.0.0")).toBe(1)
    expect(withDraft.errors()).toContain("--new cannot be combined with --draft or --slug")
    const withSlug = capture()
    expect(await run(["upload", "x.html", "--new", "--slug", "my-plan"], withSlug.io, "0.0.0")).toBe(1)
    expect(withSlug.errors()).toContain("--new cannot be combined with --draft or --slug")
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

  it("groups lists the Groups of the key's Account", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const listed = capture()
    expect(await run(["groups", "--api-url", apiUrl], listed.io, "0.0.0")).toBe(0)
    expect(listed.text()).toBe(`Groups (1)\n\nCheckout Team\n  ${apiUrl}/groups/checkout-team`)
    const json = capture()
    expect(await run(["groups", "--api-url", apiUrl, "--json"], json.io, "0.0.0")).toBe(0)
    expect(JSON.parse(json.text())).toEqual([{ slug: "checkout-team", name: "Checkout Team" }])
    process.env.MINIPLAN_API_KEY = "MP_other"
    const none = capture()
    expect(await run(["groups", "--api-url", apiUrl], none.io, "0.0.0")).toBe(0)
    expect(none.text()).toContain("You are not in a Group yet.")
  })

  it("share sends the Draft and the note, and leaves the note out when none is given", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const shared = capture()
    const args = ["share", `${apiUrl}/d/ABC123DEF456/`, "--group", "Checkout Team", "--api-url", apiUrl]
    expect(await run([...args, "--note", "Read this first"], shared.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)).toEqual({
      method: "POST",
      url: "/api/groups/Checkout%20Team/drafts",
      auth: `Bearer ${goodKey}`,
      body: { draft: "abc123def456", note: "Read this first" }
    })
    expect(shared.text()).toBe(`Shared "Plan" with Checkout Team.\nGroup: ${apiUrl}/groups/checkout-team`)
    const again = capture()
    expect(await run([...args, "--json"], again.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)!.body).toEqual({ draft: "abc123def456" })
    expect(JSON.parse(again.text())).toMatchObject({ ok: true, draft: { draftId: "abc123def456" }, groupUrl: `${apiUrl}/groups/checkout-team` })
    const long = capture()
    expect(await run([...args, "--note", "x".repeat(201)], long.io, "0.0.0")).toBe(1)
    expect(long.errors()).toBe("Share failed (HTTP 400): A note is at most 200 characters.")
  })

  describe("publish", () => {
    const publish = async (...args: ReadonlyArray<string>) => {
      process.env.MINIPLAN_API_KEY = goodKey
      const result = capture()
      const code = await run(["publish", ...args, "--api-url", apiUrl], result.io, "0.0.0")
      return { code, text: result.text(), errors: result.errors() }
    }
    const uploads = () => seen.filter((request) => request.url === "/api/uploads")
    const register = () => fs.readFileSync(path.join(work, "drafts.txt"), "utf8")

    it("uploads, records and shares a page, then publishes the next Version of the same Draft", async () => {
      fs.writeFileSync(path.join(work, "plan.html"), "<p>one</p>")
      expect(await publish("plan.html", "--group", "checkout team", "--note", "Read this")).toEqual({
        code: 1,
        text: `Published version 1: ${apiUrl}/d/abc123def456`,
        errors: "Not shared with checkout team: Draft or Group not found.\nRun the same command again to share it."
      })
      expect(await publish("plan.html", "--group", "Checkout Team", "--note", "Read this")).toEqual({
        code: 0,
        text: `Published version 2: ${apiUrl}/d/abc123def456\nShared with Checkout Team: ${apiUrl}/groups/checkout-team`,
        errors: ""
      })
      expect(uploads().map((request) => request.body.draftId)).toEqual([null, "abc123def456"])
      expect(seen.at(-1)!.body).toEqual({ draft: "abc123def456", note: "Read this" })
      expect(register()).toBe(`plan.html abc123def456 ${apiUrl}/d/abc123def456\n`)
    })

    it("shares an unchanged page again, because the last share may have failed", async () => {
      fs.writeFileSync(path.join(work, "plan.html"), "<p>same</p>")
      sharingFails = true
      const failed = await publish("plan.html", "--group", "Checkout Team")
      expect(failed).toMatchObject({ code: 1, text: `Published version 1: ${apiUrl}/d/abc123def456` })
      expect(failed.errors).toContain("Not shared with Checkout Team: Could not reach")
      sharingFails = false
      expect(await publish("plan.html", "--group", "Checkout Team")).toMatchObject({
        code: 0,
        text: `Unchanged, still version 2: ${apiUrl}/d/abc123def456\nShared with Checkout Team: ${apiUrl}/groups/checkout-team`
      })
    })

    it("without a Group shares nothing and writes no drafts.txt", async () => {
      fs.writeFileSync(path.join(work, "plan.html"), "<p>one</p>")
      expect(await publish("plan.html")).toEqual({ code: 0, text: `Published version 1: ${apiUrl}/d/abc123def456`, errors: "" })
      expect(seen.map((request) => request.url)).toEqual(["/api/uploads"])
      expect(fs.existsSync(path.join(work, "drafts.txt"))).toBe(false)
    })

    it("updates the Draft that drafts.txt names, so another machine makes no second one, and keeps the other lines", async () => {
      fs.writeFileSync(path.join(work, "my plan.html"), "<p>one</p>")
      fs.writeFileSync(path.join(work, "drafts.txt"), "# shared pages\nother.html zzz https://x.example/d/zzz\nmy plan.html abc123def456 https://old.example/d/abc123def456\n")
      expect((await publish("my plan.html", "--group", "Checkout Team")).code).toBe(0)
      expect(uploads()[0]!.body.draftId).toBe("abc123def456")
      expect(register()).toBe(`# shared pages\nother.html zzz https://x.example/d/zzz\nmy plan.html abc123def456 ${apiUrl}/d/abc123def456\n`)
      expect((await publish("my plan.html", "--new")).code).toBe(0)
      expect(uploads()[1]!.body.draftId).toBeNull()
    })

    it("publishes nothing when the Group, the note, the page or the saved Draft is wrong", async () => {
      fs.writeFileSync(path.join(work, "plan.html"), "<p>one</p>")
      for (
        const [args, message] of [
          [["--group", "Nope"], 'Nothing was published. You are not in a Group called "Nope". Yours: Checkout Team'],
          [["--group", "Checkout Team", "--note", "x".repeat(201)], "Nothing was published. The note has 201 characters, and the most is 200."],
          [["--note", "hi"], "--note needs --group <name>"],
          [["--new", "--draft", "abc123def456"], "--new cannot be combined with --draft or --slug"]
        ] as const
      ) {
        const refused = await publish("plan.html", ...args)
        expect(refused.code).toBe(1)
        expect(refused.errors).toContain(message)
      }
      expect(uploads()).toEqual([])
      fs.writeFileSync(path.join(work, "bad.html"), "<form></form>")
      expect((await publish("bad.html", "--group", "Checkout Team")).errors)
        .toBe("Nothing was published (HTTP 422): HTML failed validation.\n- Blocked <form> tag.")
      expect(JSON.parse((await publish("bad.html", "--json")).text)).toMatchObject({ ok: false, status: 422 })
      fs.writeFileSync(path.join(work, "drafts.txt"), "plan.html gonegonegone https://x.example/d/gonegonegone\n")
      expect((await publish("plan.html")).errors).toContain("Draft gonegonegone, saved for this path, was deleted or belongs to another Account.")
    })

    it("--json prints one receipt, also when only the share failed", async () => {
      fs.writeFileSync(path.join(work, "plan.html"), "<p>one</p>")
      sharingFails = true
      const failed = await publish("plan.html", "--group", "Checkout Team", "--json")
      expect(failed.code).toBe(1)
      expect(JSON.parse(failed.text)).toMatchObject({ ok: false, action: "created", draftId: "abc123def456", group: null })
      sharingFails = false
      expect(JSON.parse((await publish("plan.html", "--group", "Checkout Team", "--json")).text)).toEqual({
        ok: true,
        action: "updated",
        draftId: "abc123def456",
        versionNumber: 2,
        url: `${apiUrl}/d/abc123def456`,
        group: "Checkout Team",
        groupUrl: `${apiUrl}/groups/checkout-team`,
        warnings: []
      })
    })

    it("sends a Markdown file as an HTML page, and says which links stop working", async () => {
      fs.writeFileSync(path.join(work, "plan.md"), "# Plan\n\nSee [the notes](notes.md).\n")
      expect((await publish("plan.md")).errors).toBe("Warning: Links to local files do not work on the page, so these are plain text: notes.md")
      expect(uploads()[0]!.body.filename).toBe("plan.md")
      expect(uploads()[0]!.body.html).toContain("<title>Plan</title>")
      expect(uploads()[0]!.body.html).toContain("<p>See the notes.</p>")
    })
  })

  it("unshare takes a Draft out by id or custom URL name", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    const gone = capture()
    expect(await run(["unshare", "Demo", "--group", "Checkout Team", "--api-url", apiUrl], gone.io, "0.0.0")).toBe(0)
    expect(seen.at(-1)).toMatchObject({ method: "DELETE", url: "/api/groups/Checkout%20Team/drafts/demo" })
    expect(gone.text()).toBe("demo is no longer shared with Checkout Team.")
    const json = capture()
    expect(await run(["unshare", "abc123def456", "--group", "Checkout Team", "--api-url", apiUrl, "--json"], json.io, "0.0.0")).toBe(0)
    expect(JSON.parse(json.text())).toEqual({ ok: true, draft: "abc123def456", group: "Checkout Team", shared: false })
  })

  it("share and unshare need a Group, and never send a group that would change the address", async () => {
    process.env.MINIPLAN_API_KEY = goodKey
    for (const command of ["share", "unshare"]) {
      for (
        const [group, message] of [
          [[], `${command} needs --group <name>`],
          [["--group", " "], `${command} needs --group <name>`],
          [["--group", "."], "Not a Group name: ."],
          [["--group", ".."], "Not a Group name: .."]
        ] as const
      ) {
        const result = capture()
        expect(await run([command, "abc123def456", ...group, "--api-url", apiUrl], result.io, "0.0.0")).toBe(1)
        expect(result.errors()).toContain(message)
      }
      expect(seen).toEqual([])
    }
    for (const [command, label] of [["share", "Share"], ["unshare", "Unshare"]] as const) {
      const missing = capture()
      expect(await run([command, "abc123def456", "--group", "Nope", "--api-url", apiUrl], missing.io, "0.0.0")).toBe(1)
      expect(missing.errors()).toBe(`${label} failed (HTTP 404): Draft or Group not found.`)
    }
  })

  it("check reports an unreachable server instead of crashing", async () => {
    const result = capture()
    expect(await run(["check", "--api-url", "http://127.0.0.1:9", "--json"], result.io, "0.0.0")).toBe(1)
    expect(JSON.parse(result.text())).toMatchObject({ ok: false, offline: true, apiUrl: "http://127.0.0.1:9" })
  })
})

describe("readAuth", () => {
  it("takes the URL from the flag, then MINIPLAN_API_URL, then the saved config, then the local cluster", () => {
    expect(readAuth(undefined, { requireApiKey: false }).apiUrl).toBe(defaultApiUrl)
    saveCredentials("MP_saved", "http://saved:1/")
    expect(readAuth(undefined)).toEqual({ apiUrl: "http://saved:1", apiKey: "MP_saved" })
    expect(readAuth(undefined, { env: { MINIPLAN_API_URL: "http://env:2", MINIPLAN_API_KEY: "MP_env" } }))
      .toEqual({ apiUrl: "http://env:2", apiKey: "MP_env" })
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

  it("a waiting upload key is not a Draft, stays the same until one is saved, and is replaced by it", () => {
    const key = pendingUploadKey("http://a", "/x/new.html")
    expect(findDraftBinding("http://a", "/x/new.html")).toBeNull()
    expect(pendingUploadKey("http://a", "/x/new.html")).toBe(key)
    expect(pendingUploadKey("http://b", "/x/new.html")).not.toBe(key)
    saveDraftBinding("http://a", "/x/new.html", { draftId: "aaa" })
    expect(findDraftBinding("http://a", "/x/new.html")).toMatchObject({ draftId: "aaa" })
    expect(findDraftBinding("http://a", "/x/new.html")).not.toHaveProperty("uploadKey")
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
