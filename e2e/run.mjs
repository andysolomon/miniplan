#!/usr/bin/env node
// End-to-end steps: the real Postplan CLI (postplan@0.0.6) against a running
// miniplan, by default the kind cluster at http://127.0.0.1:<HOST_PORT>.
//
//   pnpm e2e                    against the cluster
//   pnpm e2e http://host:port   against another address
//
// The CLI keeps state in os.homedir()/.postplan. Every CLI call runs with HOME
// set to a fresh temporary folder, and with POSTPLAN_API_URL and
// POSTPLAN_API_KEY set here, never inherited, so the real Postplan
// credentials are neither read nor written. The run fails if ~/.postplan
// changes while it runs.
//
// The Bootstrap Key comes from the repo-root .env (scripts/gen-env.mjs).
import { execFile } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseEnv, promisify } from "node:util"

const run = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const cli = "postplan@0.0.6"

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

const realPostplan = join(homedir(), ".postplan")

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

const before = snapshot(realPostplan)

// --- the CLI, in a temporary HOME ------------------------------------------

const home = mkdtempSync(join(tmpdir(), "miniplan-e2e-home-"))
// npx keeps its cache under HOME; point it at the usual cache so the CLI is
// not downloaded again on every run. That cache holds packages, not Postplan state.
const npmCache = process.env.npm_config_cache ?? join(homedir(), ".npm")

// Inherited POSTPLAN_* variables are dropped: a shell with the real key
// exported must not reach the CLI.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("POSTPLAN_")))

/** Runs the CLI. Resolves with its exit code and output; never throws on a non-zero exit. */
const postplan = async (args, { apiKey = bootstrapKey } = {}) => {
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
    const { stdout, stderr } = await run("npx", ["-y", cli, ...args], { env, cwd: home, timeout: 120_000 })
    return { code: 0, stdout, stderr }
  } catch (error) {
    if (typeof error.code !== "number") throw error
    return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" }
  }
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

const after = snapshot(realPostplan)
const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path])
if (changed.length > 0) {
  failed = true
  console.log(`FAIL  ~/.postplan changed during the run: ${changed.join(", ")}`)
} else {
  console.log("pass  ~/.postplan unchanged")
}

process.exit(failed ? 1 : 0)
