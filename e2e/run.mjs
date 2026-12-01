#!/usr/bin/env node
// End-to-end steps: the real Postplan CLI (postplan@0.0.6), then our own
// `miniplan` CLI (packages/cli, built here first), against a running miniplan,
// by default the kind cluster at http://127.0.0.1:<HOST_PORT>.
//
//   pnpm e2e                    against the cluster
//   pnpm e2e http://host:port   against another address
//
// The CLIs keep state in ~/.postplan and ~/.miniplan. Every CLI call runs
// with HOME set to a fresh temporary folder, and with the API URL and key set
// here, never inherited, so the real credentials are neither read nor
// written. The run fails if ~/.postplan or ~/.miniplan changes while it runs.
//
// The Bootstrap Key comes from the repo-root .env (scripts/gen-env.mjs).
// Steps that look inside the database use kubectl against the kind cluster
// named in scripts/app.env.
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseEnv, promisify } from "node:util"

const run = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const fixtures = resolve(root, "e2e/fixtures")
const cli = "postplan@0.0.6"
// Nothing listens here, so the CLI falls back to its bundled offline validator.
const unreachableApiUrl = "http://127.0.0.1:9"

const readEnv = (file) => parseEnv(readFileSync(resolve(root, file), "utf8"))
const appEnv = readEnv("scripts/app.env")
const dotEnv = (() => {
  try {
    return readEnv(".env")
  } catch {
    return {}
  }
})()

const apiUrl = (process.argv[2] ?? `http://127.0.0.1:${appEnv.HOST_PORT}`).replace(/\/+$/, "")
const bootstrapKey = dotEnv.POSTPLAN_BOOTSTRAP_API_KEY
if (!bootstrapKey) {
  console.error("e2e: POSTPLAN_BOOTSTRAP_API_KEY is missing from .env. Run `pnpm env:gen`, then `pnpm infra:up`.")
  process.exit(1)
}

// --- the real ~/.postplan, watched but never touched ----------------------

const realStateDirs = [join(homedir(), ".postplan"), join(homedir(), ".miniplan")]

/** Every file under `dir` with its size and modification time. */
const snapshot = (dir) => {
  const files = {}
  const walk = (current) => {
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else {
        const stat = statSync(path)
        files[path] = `${stat.size}:${stat.mtimeMs}`
      }
    }
  }
  walk(dir)
  return files
}

const realState = () => Object.assign({}, ...realStateDirs.map(snapshot))
const before = realState()

// --- the CLI, in a temporary HOME ------------------------------------------

const home = mkdtempSync(join(tmpdir(), "miniplan-e2e-home-"))
// npx keeps its cache under HOME; point it at the usual cache so the CLI is
// not downloaded again on every run. That cache holds packages, not Postplan state.
const npmCache = process.env.npm_config_cache ?? join(homedir(), ".npm")

// Inherited POSTPLAN_* and MINIPLAN_* variables are dropped: a shell with a
// real key exported must not reach a CLI.
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("POSTPLAN_") && !key.startsWith("MINIPLAN_"))
)

/**
 * Runs the CLI. Resolves with its exit code and output; never throws on a
 * non-zero exit. `input`, when given, is typed into it and its input closed,
 * as a terminal would.
 */
const postplan = async (args, { apiKey = bootstrapKey, input } = {}) => {
  const env = {
    ...baseEnv,
    HOME: home,
    USERPROFILE: home,
    npm_config_cache: npmCache,
    npm_config_update_notifier: "false",
    POSTPLAN_API_URL: apiUrl,
    POSTPLAN_API_KEY: apiKey
  }
  try {
    const pending = run("npx", ["-y", cli, ...args], { env, cwd: home, timeout: 120_000 })
    if (input !== undefined) pending.child.stdin.end(input)
    const { stdout, stderr } = await pending
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (typeof error.code !== "number") throw error
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" }
  }
}

const cliPackage = resolve(root, "packages/cli")
const miniplanCli = resolve(cliPackage, "dist/main.js")

/**
 * Runs our own CLI, as built for npm, in the same temporary HOME. `apiKey`, when
 * given, is passed as MINIPLAN_API_KEY; otherwise the CLI uses the key it
 * saved. Every call names the server with --api-url.
 */
const miniplan = async (args, { apiKey, input } = {}) => {
  const env = { ...baseEnv, HOME: home, USERPROFILE: home, ...(apiKey === undefined ? {} : { MINIPLAN_API_KEY: apiKey }) }
  const withUrl = args[0] === "auth" && args[1] === "logout" ? args : [...args, "--api-url", apiUrl]
  try {
    const pending = run(process.execPath, [miniplanCli, ...withUrl], { env, cwd: home, timeout: 120_000 })
    if (input !== undefined) pending.child.stdin.end(input)
    const { stdout, stderr } = await pending
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (typeof error.code !== "number") throw error
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" }
  }
}

/** `miniplan <args> --json`, parsed. */
const miniplanJson = async (args, options) => {
  const result = await miniplan([...args, "--json"], options)
  try {
    return { result, json: JSON.parse(result.stdout) }
  } catch {
    throw new StepFailure(`miniplan ${args.join(" ")} did not print JSON\n${output(result)}`)
  }
}

/** Mints a key from the key page, as a browser on this machine would. */
const mintFromPage = async () => {
  const minted = await fetch(`${apiUrl}/cli/auth/keys`, { method: "POST", signal: AbortSignal.timeout(30_000) })
  const token = (await minted.text()).match(/<code id="key">([^<]+)<\/code>/)?.[1]
  expect(minted.status === 200 && token !== undefined, `minting answered ${minted.status} with no key`)
  return token
}

/** Revokes a key from the key page. */
const revokeFromPage = async (token) => {
  const me = await api("GET", "/api/me", { apiKey: token })
  const revoked = await fetch(`${apiUrl}/cli/auth/keys/${me.body.apiKeyId}/revoke`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(30_000)
  })
  expect(revoked.status === 302, `revoking from the page answered ${revoked.status}`)
  expect((await api("GET", "/api/me", { apiKey: token })).status === 401, "the revoked key still works")
}

/** A JSON call to the API, for the steps the CLI has no command for. */
const api = async (method, path, { apiKey = bootstrapKey, body } = {}) => {
  const headers = { Authorization: `Bearer ${apiKey}` }
  if (body !== undefined) headers["Content-Type"] = "application/json"
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000)
  })
  return { status: response.status, body: await response.json() }
}

/** A single value from the cluster's Postgres. */
const psql = async (query) => {
  const { stdout } = await run("kubectl", [
    "--context",
    appEnv.KUBE_CONTEXT,
    "-n",
    appEnv.NAMESPACE,
    "exec",
    "postgres-0",
    "--",
    "psql",
    "-U",
    "miniplan",
    "-tAc",
    query
  ], { timeout: 30_000 })
  return stdout.trim()
}

/** kubectl against the cluster's namespace; resolves with stdout. */
const kubectl = async (...args) => {
  const { stdout } = await run("kubectl", ["--context", appEnv.KUBE_CONTEXT, "-n", appEnv.NAMESPACE, ...args], {
    timeout: 240_000
  })
  return stdout.trim()
}

/** Polls `check` once a second until it returns true, or fails after `seconds`. */
const waitFor = async (what, seconds, check) => {
  for (let n = 0; n < seconds; n++) {
    if (await check().catch(() => false)) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new StepFailure(`timed out after ${seconds}s waiting for ${what}`)
}

/** `postplan check --json`, parsed. */
const checkJson = async (args, options) => {
  const result = await postplan(["check", ...args, "--json"], options)
  let report
  try {
    report = JSON.parse(result.stdout)
  } catch {
    throw new StepFailure(`check did not print JSON\n${output(result)}`)
  }
  return { result, report }
}

/** The parts of a Check report the online and offline validators both produce. */
const markup = (report) => ({
  totalBytes: report.totalBytes,
  pages: report.pages,
  issues: report.issues,
  errors: report.errors,
  warnings: report.warnings
})

/** `postplan upload --json`, parsed. */
const uploadJson = async (args, options) => {
  const result = await postplan(["upload", ...args, "--json"], options)
  let receipt
  try {
    receipt = JSON.parse(result.stdout)
  } catch {
    throw new StepFailure(`upload did not print JSON\n${output(result)}`)
  }
  return { result, receipt }
}

/** `curl -fsS <url> | cmp - <file>`: exits 0 only when the URL serves the file's bytes. */
const sameBytes = async (url, file) => {
  try {
    await run("sh", ["-c", "curl -fsS \"$1\" | cmp - \"$2\"", "sh", url, file], { timeout: 30_000 })
    return { same: true }
  } catch (error) {
    return { same: false, detail: `${error.stdout ?? ""}${error.stderr ?? ""}`.trim() }
  }
}

class StepFailure extends Error {}

const expect = (condition, message, detail) => {
  if (!condition) throw new StepFailure(detail === undefined ? message : `${message}\n${detail}`)
}

const output = (result) => `exit ${result.code}\nstdout: ${result.stdout.trim()}\nstderr: ${result.stderr.trim()}`

// --- steps -------------------------------------------------------------------

/** State shared between steps. */
const state = {}

const steps = [
  ["whoami with the Bootstrap Key shows the Bootstrap Account", async () => {
    const result = await postplan(["whoami"])
    expect(result.code === 0, "whoami did not exit 0", output(result))
    expect(result.stdout.includes("Account: Bootstrap Account (acct_bootstrap)"), "wrong Account", output(result))
    expect(result.stdout.includes("API key: Bootstrap API Key (key_bootstrap)"), "wrong API key", output(result))
  }],
  ["whoami with an unknown key exits non-zero with the server's error", async () => {
    const result = await postplan(["whoami"], { apiKey: "pp_not-a-real-key" })
    expect(result.code !== 0, "whoami accepted an unknown key", output(result))
    expect(result.stderr.includes("Missing or invalid API key."), "unexpected error", output(result))
  }],
  ["a minted key works with whoami", async () => {
    const minted = await api("POST", "/api/api-keys", { body: { name: "miniplan e2e" } })
    expect(minted.status === 201, `mint returned ${minted.status}`, JSON.stringify(minted.body))
    state.key = minted.body
    const result = await postplan(["whoami"], { apiKey: minted.body.token })
    expect(result.code === 0, "whoami rejected the minted key", output(result))
    expect(result.stdout.includes(`API key: miniplan e2e (${minted.body.apiKey.id})`), "wrong API key", output(result))
  }],
  ["a revoked key is refused", async () => {
    const revoked = await api("POST", `/api/api-keys/${state.key.apiKey.id}/revoke`)
    expect(revoked.status === 200, `revoke returned ${revoked.status}`, JSON.stringify(revoked.body))
    const result = await postplan(["whoami"], { apiKey: state.key.token })
    expect(result.code !== 0, "whoami accepted a revoked key", output(result))
  }],
  ["auth login with no key entered exits cleanly and saves nothing", async () => {
    const result = await postplan(["auth", "login"], { input: "" })
    expect(result.stdout.includes(`${apiUrl}/cli/auth`), `login did not print ${apiUrl}/cli/auth`, output(result))
    expect(result.code === 1, "login did not exit 1", output(result))
    expect(result.stderr.trim() === "No key entered. Nothing saved.", "login did not fail cleanly", output(result))
    expect(!existsSync(join(home, ".postplan/credentials.json")), "login saved credentials in the temporary HOME")
  }],
  ["the key page at /cli/auth mints a key that auth login accepts", async () => {
    // The page postplan's auth login points at. The cluster switches it on.
    const page = await fetch(`${apiUrl}/cli/auth`, { signal: AbortSignal.timeout(30_000) })
    expect(page.status === 200, `/cli/auth answered ${page.status}`)
    expect((await page.text()).includes("Connect your CLI"), "/cli/auth is not the key page")
    const token = await mintFromPage()

    const login = await postplan(["auth", "login"], { apiKey: "", input: `${token}\n` })
    expect(login.code === 0, "login rejected the key", output(login))
    expect(login.stdout.includes("Logged in as Bootstrap Account"), "login did not name the Account", output(login))
    const whoami = await postplan(["whoami"], { apiKey: token })
    expect(whoami.code === 0 && whoami.stdout.includes("Account: Bootstrap Account"), "whoami rejected the key", output(whoami))
    // Remove the credentials login saved, so later steps use only their own key,
    // and revoke the key from the page, so runs do not pile keys up.
    rmSync(join(home, ".postplan/credentials.json"), { force: true })
    await revokeFromPage(token)
  }],
  ["a cross-site POST to the key page is refused", async () => {
    const response = await fetch(`${apiUrl}/cli/auth/keys`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      signal: AbortSignal.timeout(30_000)
    })
    expect(response.status === 403, `a cross-site mint answered ${response.status}`)
  }],
  ["check --json reports the Account, limits and capabilities", async () => {
    const { report, result } = await checkJson([])
    expect(result.code === 0, "check did not exit 0", output(result))
    expect(report.ok === true && report.offline === false, "check was not ok online", output(result))
    expect(report.account?.id === "acct_bootstrap", "wrong Account", output(result))
    expect(report.limits?.maxBytes === 4 * 1024 * 1024 && report.limits?.maxPages === 50, "wrong limits", output(result))
    expect(report.capabilities?.customUrls === false, "custom URLs should be unavailable", output(result))
  }],
  ["check passes plan.html and scripted.html", async () => {
    for (const name of ["plan.html", "scripted.html"]) {
      const { report, result } = await checkJson([join(fixtures, name)])
      expect(result.code === 0 && report.ok === true, `${name} did not pass`, output(result))
    }
  }],
  ["check bad.html exits non-zero with every Issue and publishes nothing", async () => {
    const draftsBefore = await psql("SELECT count(*) FROM drafts")
    const { report, result } = await checkJson([join(fixtures, "bad.html")])
    expect(result.code !== 0, "check passed bad.html", output(result))
    expect(report.offline === false, "check did not reach the server", output(result))
    const errors = (report.issues ?? []).filter((issue) => issue.level === "error")
    expect(errors.length >= 2, `expected at least two errors, got ${errors.length}`, output(result))
    const draftsAfter = await psql("SELECT count(*) FROM drafts")
    expect(draftsAfter === draftsBefore, `drafts went from ${draftsBefore} to ${draftsAfter}`)
    state.badSummary = `${errors.length} errors, drafts ${draftsBefore} -> ${draftsAfter}`
  }],
  ["the server's Issues equal the CLI's offline validator's for every fixture", async () => {
    for (const name of [...readdirSync(fixtures).filter((file) => file.endsWith(".html")).sort(), "report"]) {
      const path = join(fixtures, name)
      const online = await checkJson([path])
      const offline = await checkJson([path, "--api-url", unreachableApiUrl])
      expect(online.report.offline === false, `${name}: online check was offline`, output(online.result))
      expect(offline.report.offline === true, `${name}: offline check reached a server`, output(offline.result))
      const a = JSON.stringify(markup(online.report))
      const b = JSON.stringify(markup(offline.report))
      expect(a === b, `${name}: online and offline reports differ`, `online:  ${a}\noffline: ${b}`)
    }
  }],
  ["upload plan.html --new returns a Receipt for Version 1 under /d/", async () => {
    const { receipt, result } = await uploadJson([join(fixtures, "plan.html"), "--new"])
    expect(result.code === 0 && receipt.ok === true, "upload was not ok", output(result))
    expect(receipt.action === "created", `action is ${receipt.action}`, output(result))
    expect(/^[0-9a-z]{12}$/.test(receipt.draftId ?? ""), "draftId is not 12 characters of [0-9a-z]", output(result))
    expect(receipt.versionNumber === 1, `versionNumber is ${receipt.versionNumber}`, output(result))
    // The path, not the origin: the server names its configured base URL, which
    // need not be the address this run was given.
    expect(new URL(receipt.url).pathname === `/d/${receipt.draftId}`, `url is ${receipt.url}`, output(result))
    expect(/^[0-9a-f]{64}$/.test(receipt.contentHash ?? ""), "contentHash is not a SHA-256", output(result))
    state.draft = receipt
  }],
  ["the Draft URL serves plan.html byte for byte", async () => {
    const { detail, same } = await sameBytes(state.draft.url, join(fixtures, "plan.html"))
    expect(same, `curl ${state.draft.url} | cmp - plan.html failed`, detail)
  }],
  ["uploading plan.html again keeps Version 1 and adds no row", async () => {
    const { receipt, result } = await uploadJson([join(fixtures, "plan.html"), "--draft", state.draft.draftId])
    expect(result.code === 0 && receipt.ok === true, "re-upload was not ok", output(result))
    expect(receipt.action === "unchanged" && receipt.versionNumber === 1, "re-upload did not keep Version 1", output(result))
    const rows = await psql(`SELECT count(*) FROM draft_versions WHERE draft_id = '${state.draft.draftId}'`)
    expect(rows === "1", `draft_versions has ${rows} rows for the Draft`)
  }],
  ["an edited plan.html becomes Version 2, and Version 1 stays addressable", async () => {
    const edited = join(home, "plan.html")
    writeFileSync(edited, readFileSync(join(fixtures, "plan.html"), "utf8").replace("A plain plan", "An edited plan"))
    const { receipt, result } = await uploadJson([edited, "--draft", state.draft.draftId])
    expect(result.code === 0 && receipt.ok === true, "changed upload was not ok", output(result))
    expect(receipt.action === "updated" && receipt.versionNumber === 2, "changed upload is not Version 2", output(result))
    state.edited = { file: edited, versionNumber: receipt.versionNumber }
    const root = state.draft.url
    for (const [url, file] of [[`${root}/v/1/raw`, join(fixtures, "plan.html")], [`${root}/v/2/raw`, edited], [root, edited]]) {
      const { detail, same } = await sameBytes(url, file)
      expect(same, `curl ${url} | cmp - ${file} failed`, detail)
    }
  }],
  ["a scripted Draft is served with the sandbox policy, a plain one with script-src 'none'", async () => {
    const { receipt, result } = await uploadJson([join(fixtures, "scripted.html"), "--new"])
    expect(result.code === 0 && receipt.ok === true, "scripted upload was not ok", output(result))
    state.scripted = receipt
    const scripted = await fetch(receipt.url, { signal: AbortSignal.timeout(30_000) })
    const plain = await fetch(state.draft.url, { signal: AbortSignal.timeout(30_000) })
    const policy = (response) => response.headers.get("content-security-policy") ?? ""
    expect(policy(scripted).includes("sandbox allow-scripts"), "no sandbox on the scripted Draft", policy(scripted))
    expect(policy(plain).includes("script-src 'none'"), "plain Draft allows scripts", policy(plain))
    for (const response of [scripted, plain]) {
      expect(response.headers.get("cache-control") === "no-store", "Cache-Control is not no-store")
      expect(response.headers.get("x-postplan-draft-id") !== null, "no X-Postplan-Draft-Id")
    }
  }],
  ["upload bad.html exits non-zero with 422 and stores nothing", async () => {
    const draftsBefore = await psql("SELECT count(*) FROM drafts")
    const { receipt, result } = await uploadJson([join(fixtures, "bad.html"), "--new"])
    expect(result.code !== 0, "upload accepted bad.html", output(result))
    expect(receipt.status === 422 && receipt.issues?.length > 0, "expected 422 with Issues", output(result))
    const draftsAfter = await psql("SELECT count(*) FROM drafts")
    expect(draftsAfter === draftsBefore, `drafts went from ${draftsBefore} to ${draftsAfter}`)
  }],
  ["upload --slug is refused with upstream's custom URL message and stores nothing", async () => {
    const draftsBefore = await psql("SELECT count(*) FROM drafts")
    const { receipt, result } = await uploadJson([join(fixtures, "plan.html"), "--slug", "demo"])
    expect(result.code !== 0, "upload accepted --slug", output(result))
    expect(receipt.status === 403, `expected 403, got ${receipt.status}`, output(result))
    expect(
      receipt.error === "Custom URLs are not enabled for this account. Upload without --slug.",
      "wrong message",
      output(result)
    )
    const draftsAfter = await psql("SELECT count(*) FROM drafts")
    expect(draftsAfter === draftsBefore, `drafts went from ${draftsBefore} to ${draftsAfter}`)
  }],
  ["upload report/ --new makes one Version whose Receipt lists every Page", async () => {
    // The trailing slash is how the issue's Verify line spells the folder.
    const { receipt, result } = await uploadJson([`${join(fixtures, "report")}/`, "--new"])
    expect(result.code === 0 && receipt.ok === true, "folder upload was not ok", output(result))
    expect(receipt.action === "created" && receipt.versionNumber === 1, "folder upload is not a new Version 1", output(result))
    const paths = (receipt.pages ?? []).map((page) => page.path)
    const expected = ["details.html", "docs/index.html", "index.html"]
    expect(JSON.stringify(paths) === JSON.stringify(expected), `pages are ${JSON.stringify(paths)}`, output(result))
    expect(new URL(receipt.versionUrl).pathname === `/d/${receipt.draftId}/v/1/`, `versionUrl is ${receipt.versionUrl}`)
    state.report = receipt
  }],
  ["each Page is served by file name, clean URL and directory index", async () => {
    const root = state.report.url
    const report = join(fixtures, "report")
    for (
      const [url, file] of [
        [`${root}/`, "index.html"],
        [`${root}/details.html`, "details.html"],
        [`${root}/details`, "details.html"],
        [`${root}/docs/`, "docs/index.html"],
        [`${root}/v/1/details`, "details.html"]
      ]
    ) {
      const { detail, same } = await sameBytes(url, join(report, file))
      expect(same, `curl ${url} | cmp - ${file} failed`, detail)
    }
    for (const [from, to] of [[root, `${root}/`], [`${root}/docs`, `${root}/docs/`]]) {
      const response = await fetch(from, { redirect: "manual", signal: AbortSignal.timeout(30_000) })
      const location = new URL(response.headers.get("location") ?? "", from).href
      expect(response.status === 302 && location === to, `${from} answered ${response.status} to ${location}`)
    }
  }],
  ["list shows the Drafts uploaded earlier in the run", async () => {
    const result = await postplan(["list"])
    expect(result.code === 0, "list did not exit 0", output(result))
    for (const url of [state.draft.url, state.scripted.url]) {
      expect(result.stdout.includes(url), `list does not show ${url}`, output(result))
    }
  }],
  ["favorite moves a Draft to the top of the list, and unfavorite moves it back", async () => {
    // `list --json` prints the API's drafts in the order the server sorted them.
    const order = async () => {
      const result = await postplan(["list", "--json"])
      expect(result.code === 0, "list --json did not exit 0", output(result))
      return JSON.parse(result.stdout).map((draft) => draft.draftId)
    }
    const target = state.draft.draftId
    const before = await order()
    expect(before[0] !== target, `${target} is already first`, before.join(" "))

    const favorite = await postplan(["favorite", target])
    expect(favorite.code === 0, "favorite did not exit 0", output(favorite))
    const favored = await order()
    expect(favored[0] === target, `${target} is not first after favorite`, favored.join(" "))

    const unfavorite = await postplan(["unfavorite", target])
    expect(unfavorite.code === 0, "unfavorite did not exit 0", output(unfavorite))
    const after = await order()
    expect(JSON.stringify(after) === JSON.stringify(before), "unfavorite did not restore the order", after.join(" "))
  }],
  ["download twice never overwrites, and both files match the Current Version", async () => {
    const downloads = []
    for (let n = 0; n < 2; n++) {
      const result = await postplan(["download", state.draft.url, "--json"])
      expect(result.code === 0, "download did not exit 0", output(result))
      downloads.push(JSON.parse(result.stdout))
    }
    const name = `${state.draft.draftId}-v${state.edited.versionNumber}`
    expect(downloads[0].path === join(home, `${name}.html`), `first download is ${downloads[0].path}`)
    expect(downloads[1].path === join(home, `${name}-2.html`), `second download is ${downloads[1].path}`)
    for (const download of downloads) {
      const { detail, same } = await sameBytes(state.draft.url, download.path)
      expect(same, `${download.path} differs from what the Draft serves`, detail)
      expect(readFileSync(download.path, "utf8") === readFileSync(state.edited.file, "utf8"), `${download.path} differs from the upload`)
      expect(download.owned === true, "the owner's download is not owned", JSON.stringify(download))
    }
    state.download = downloads[0]
  }],
  ["an edited download uploads back to the same Draft as the next Version", async () => {
    const { path, uploadCommand } = state.download
    expect(uploadCommand.includes(`--draft ${state.draft.draftId}`), `uploadCommand is ${uploadCommand}`)
    writeFileSync(path, readFileSync(path, "utf8").replace("An edited plan", "A downloaded and edited plan"))
    const { receipt, result } = await uploadJson([path, "--draft", state.draft.draftId])
    expect(result.code === 0 && receipt.ok === true, "upload of the download was not ok", output(result))
    expect(receipt.draftId === state.draft.draftId, `draftId is ${receipt.draftId}`, output(result))
    const next = state.edited.versionNumber + 1
    expect(receipt.action === "updated" && receipt.versionNumber === next, `not Version ${next}`, output(result))
    const { detail, same } = await sameBytes(state.draft.url, path)
    expect(same, "the Draft does not serve the edited download", detail)
  }],
  ["a deleted Draft returns 404 and leaves the list", async () => {
    const id = state.scripted.draftId
    const deleted = await api("DELETE", `/api/drafts/${id}`)
    expect(deleted.status === 200, `delete returned ${deleted.status}`, JSON.stringify(deleted.body))
    const served = await fetch(state.scripted.url, { signal: AbortSignal.timeout(30_000) })
    expect(served.status === 404, `the deleted Draft answered ${served.status}`)
    const result = await postplan(["list", "--json"])
    expect(result.code === 0, "list --json did not exit 0", output(result))
    const ids = JSON.parse(result.stdout).map((draft) => draft.draftId)
    expect(!ids.includes(id), `${id} is still listed`, ids.join(" "))
  }],
  ["the miniplan CLI builds, and its bin prints the package version", async () => {
    await run(resolve(cliPackage, "node_modules/.bin/tsc"), ["-p", "tsconfig.build.json"], { cwd: cliPackage, timeout: 120_000 })
    const { version } = JSON.parse(readFileSync(resolve(cliPackage, "package.json"), "utf8"))
    const result = await miniplan(["--version"])
    expect(result.code === 0 && result.stdout.trim() === version, `--version printed ${result.stdout.trim()}`, output(result))
  }],
  ["miniplan auth login takes a key from the key page and saves it in ~/.miniplan", async () => {
    const token = await mintFromPage()
    state.mine = { token, dir: join(home, "mine") }
    const login = await miniplan(["auth", "login"], { input: `${token}\n` })
    expect(login.code === 0, "miniplan auth login failed", output(login))
    expect(login.stdout.includes(`${apiUrl}/cli/auth`), "login did not print the key page", output(login))
    expect(login.stdout.includes("Logged in as Bootstrap Account"), "login did not name the Account", output(login))
    const credentials = join(home, ".miniplan/credentials.json")
    expect((statSync(credentials).mode & 0o777) === 0o600, "credentials are not mode 600")
    // No MINIPLAN_API_KEY from here on: the saved key is used.
    const whoami = await miniplan(["whoami"])
    expect(whoami.code === 0 && whoami.stdout.includes("Account: Bootstrap Account"), "whoami failed", output(whoami))
  }],
  ["miniplan check passes plan.html and refuses bad.html with its Issues", async () => {
    const good = await miniplanJson(["check", join(fixtures, "plan.html")])
    expect(good.result.code === 0 && good.json.ok === true, "check refused plan.html", output(good.result))
    const bad = await miniplanJson(["check", join(fixtures, "bad.html")])
    expect(bad.result.code !== 0 && bad.json.ok === false, "check passed bad.html", output(bad.result))
    expect((bad.json.issues ?? []).some((issue) => issue.level === "error"), "no error Issues", output(bad.result))
  }],
  ["miniplan upload serves the file byte for byte, and the same path again is unchanged", async () => {
    mkdirSync(state.mine.dir, { recursive: true })
    const file = join(state.mine.dir, "plan.html")
    writeFileSync(file, readFileSync(join(fixtures, "plan.html"), "utf8").replace("A plain plan", "A miniplan CLI plan"))
    const first = await miniplanJson(["upload", file])
    expect(first.result.code === 0 && first.json.action === "created" && first.json.versionNumber === 1, "first upload", output(first.result))
    const { detail, same } = await sameBytes(first.json.url, file)
    expect(same, `curl ${first.json.url} | cmp - ${file} failed`, detail)
    // No --draft: the CLI finds the Draft it saved for this path.
    const again = await miniplanJson(["upload", file])
    expect(again.json.action === "unchanged" && again.json.draftId === first.json.draftId, "the same path made a new Draft", output(again.result))
    state.mine.draft = first.json
    state.mine.file = file
  }],
  ["miniplan upload of a folder lists every Page", async () => {
    const { json, result } = await miniplanJson(["upload", join(fixtures, "report"), "--new"])
    expect(result.code === 0, "folder upload failed", output(result))
    const paths = (json.pages ?? []).map((page) => page.path)
    expect(JSON.stringify(paths) === JSON.stringify(["details.html", "docs/index.html", "index.html"]), `pages are ${paths}`)
    state.mine.report = json
  }],
  ["miniplan list, favorite and unfavorite", async () => {
    const order = async () => (await miniplanJson(["list"])).json.map((draft) => draft.draftId)
    const target = state.mine.draft.draftId
    expect((await order()).includes(target), "list does not show the Draft")
    const favorite = await miniplan(["favorite", state.mine.draft.url])
    expect(favorite.code === 0, "favorite failed", output(favorite))
    expect((await order())[0] === target, "favorite did not move the Draft first")
    const unfavorite = await miniplan(["unfavorite", target])
    expect(unfavorite.code === 0, "unfavorite failed", output(unfavorite))
    const text = await miniplan(["list"])
    expect(text.code === 0 && text.stdout.includes(state.mine.draft.url), "list text does not show the URL", output(text))
  }],
  ["miniplan download, edit, and upload back updates the same Draft", async () => {
    const { json, result } = await miniplanJson(["download", state.mine.draft.url])
    expect(result.code === 0 && json.owned === true, "download failed", output(result))
    expect(readFileSync(json.path, "utf8") === readFileSync(state.mine.file, "utf8"), "download differs from the upload")
    writeFileSync(json.path, readFileSync(json.path, "utf8").replace("A miniplan CLI plan", "An edited miniplan CLI plan"))
    // No --draft: download saved the Draft for the downloaded path.
    const back = await miniplanJson(["upload", json.path])
    expect(back.json.action === "updated" && back.json.draftId === state.mine.draft.draftId && back.json.versionNumber === 2, "upload back", output(back.result))
    const { detail, same } = await sameBytes(state.mine.draft.url, json.path)
    expect(same, "the Draft does not serve the edited download", detail)
  }],
  ["miniplan disable and delete stop a Draft serving", async () => {
    const disabled = await miniplan(["disable", state.mine.report.draftId, "--reason", "e2e"])
    expect(disabled.code === 0, "disable failed", output(disabled))
    const report = await fetch(state.mine.report.url, { signal: AbortSignal.timeout(30_000) })
    expect(report.status === 404, `the disabled Draft answered ${report.status}`)
    const deleted = await miniplan(["delete", state.mine.draft.draftId])
    expect(deleted.code === 0, "delete failed", output(deleted))
    const plan = await fetch(state.mine.draft.url, { signal: AbortSignal.timeout(30_000) })
    expect(plan.status === 404, `the deleted Draft answered ${plan.status}`)
    const ids = (await miniplanJson(["list"])).json.map((draft) => draft.draftId)
    expect(!ids.includes(state.mine.draft.draftId), "the deleted Draft is still listed")
  }],
  ["miniplan auth logout removes the saved key", async () => {
    const logout = await miniplan(["auth", "logout"])
    expect(logout.code === 0 && logout.stdout.includes("Removed the saved key."), "logout failed", output(logout))
    const whoami = await miniplan(["whoami"])
    expect(whoami.code !== 0 && whoami.stderr.includes("miniplan auth login"), "whoami worked with no key", output(whoami))
    await revokeFromPage(state.mine.token)
  }],
  ["Drafts are byte-identical after the server, postgres-0 and garage-0 pods are deleted", async () => {
    const report = join(fixtures, "report")
    const served = [
      [state.draft.url, state.download.path],
      [`${state.draft.url}/v/1/raw`, join(fixtures, "plan.html")],
      [`${state.report.url}/`, join(report, "index.html")],
      [`${state.report.url}/docs/`, join(report, "docs/index.html")]
    ]
    const compare = async (when) => {
      for (const [url, file] of served) {
        const { detail, same } = await sameBytes(url, file)
        expect(same, `${when}: curl ${url} | cmp - ${file} failed`, detail)
      }
    }
    await compare("before")

    const server = `app.kubernetes.io/name=${appEnv.APP_NAME}`
    const uids = async () => (await kubectl("get", "pods", "-o", "jsonpath={.items[*].metadata.uid}")).split(" ")
    const before = new Set(await uids())
    const serverPod = await kubectl("get", "pod", "-l", server, "-o", "jsonpath={.items[0].metadata.name}")
    await kubectl("delete", "pod", serverPod, "postgres-0", "garage-0", "--wait=true")

    // The StatefulSets may not have made the new pods yet; waiting on a missing pod fails at once.
    await kubectl("wait", "--for=create", "pod/postgres-0", "pod/garage-0", "--timeout=60s")
    await kubectl("wait", "--for=condition=Ready", "pod/postgres-0", "pod/garage-0", "--timeout=180s")
    await kubectl("wait", "--for=condition=Ready", "pod", "-l", server, "--timeout=180s")
    await waitFor("/readyz", 120, async () => (await fetch(`${apiUrl}/readyz`, { signal: AbortSignal.timeout(5000) })).status === 200)
    const after = await uids()
    expect(after.length >= 3 && after.every((uid) => !before.has(uid)), "a pod survived the deletion", after.join(" "))

    await compare("after")
  }]
]

let failed = false
console.log(`e2e: ${cli} against ${apiUrl}, HOME=${home}`)
try {
  for (const [name, step] of steps) {
    const started = Date.now()
    try {
      await step()
      console.log(`pass  ${name} (${Date.now() - started}ms)`)
    } catch (error) {
      failed = true
      console.log(`FAIL  ${name}`)
      console.log(`      ${(error instanceof StepFailure ? error.message : error.stack ?? String(error)).replaceAll("\n", "\n      ")}`)
      break
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}

const after = realState()
const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path])
if (changed.length > 0) {
  failed = true
  console.log(`FAIL  ~/.postplan or ~/.miniplan changed during the run: ${changed.join(", ")}`)
} else {
  console.log("pass  ~/.postplan and ~/.miniplan unchanged")
}

process.exit(failed ? 1 : 0)
