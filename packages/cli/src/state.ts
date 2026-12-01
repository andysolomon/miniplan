import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CliError } from "./errors.ts"

/**
 * Local state, ported from upstream's CLI with one change: it lives in
 * `~/.miniplan`, so it never touches the real Postplan's `~/.postplan`.
 */

/** A miniplan in the local kind cluster. */
export const defaultApiUrl = "http://127.0.0.1:4210"

/**
 * `HOME` as the environment has it now. `os.homedir()` reads the process's
 * real environment, which a program that replaces `process.env` (as a test
 * may) no longer changes; it would then write to the real home folder.
 */
const currentHome = () => process.env.HOME || os.homedir()

export const stateDir = (home = currentHome()) => path.join(home, ".miniplan")
const configPath = (home?: string) => path.join(stateDir(home), "config.json")
const credentialsPath = (home?: string) => path.join(stateDir(home), "credentials.json")
const bindingsDir = (home?: string) => path.join(stateDir(home), "drafts")

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

const trimUrl = (url: string) => url.trim().replace(/\/+$/, "")

/** Reads JSON, or `fallback` when the file is missing or unreadable. */
const readJson = <A>(file: string, fallback: A): A => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as A
  } catch {
    return fallback
  }
}

/**
 * Writes through a temporary file and a rename, so a crash or a concurrent
 * run never leaves half-written JSON behind.
 */
const writeJson = (file: string, value: unknown, mode = 0o600) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode })
  fs.chmodSync(temp, mode)
  fs.renameSync(temp, file)
}

export interface Auth {
  readonly apiUrl: string
  readonly apiKey: string | undefined
}

/**
 * The server and key to use. The URL comes from `--api-url`, then
 * `MINIPLAN_API_URL`, then the saved config, then the local cluster; the key
 * from `MINIPLAN_API_KEY`, then the saved credentials.
 */
export const readAuth = (
  apiUrlFlag: string | undefined,
  { env = process.env, home, requireApiKey = true }: {
    readonly env?: NodeJS.ProcessEnv
    readonly home?: string
    readonly requireApiKey?: boolean
  } = {}
): Auth => {
  const config = readJson<{ apiUrl?: string }>(configPath(home), {})
  const credentials = readJson<{ apiKey?: string }>(credentialsPath(home), {})
  const apiUrl = trimUrl(apiUrlFlag || env.MINIPLAN_API_URL || config.apiUrl || defaultApiUrl)
  const apiKey = env.MINIPLAN_API_KEY || credentials.apiKey || undefined
  if (requireApiKey && !apiKey) throw new CliError("Missing API key. Run: miniplan auth login")
  return { apiUrl, apiKey }
}

/** Saves the key, and the URL when one was given, so later commands need neither. */
export const saveCredentials = (apiKey: string, apiUrlFlag: string | undefined, home?: string) => {
  if (apiUrlFlag) writeJson(configPath(home), { ...readJson(configPath(home), {}), apiUrl: trimUrl(apiUrlFlag) })
  writeJson(credentialsPath(home), { apiKey, updatedAt: new Date().toISOString() }, 0o600)
}

/** Removes the saved key. True when there was one. */
export const removeCredentials = (home?: string): boolean => {
  try {
    fs.unlinkSync(credentialsPath(home))
    return true
  } catch {
    return false
  }
}

export interface DraftBinding {
  readonly draftId: string
  readonly slug?: string | null
  readonly publicUrl?: string
  readonly rawUrl?: string
  readonly latestVersionNumber?: number
}

/**
 * Each (API URL, path) binding is its own file, so concurrent uploads and
 * uploads to different servers never rewrite each other's mappings.
 */
const bindingPath = (apiUrl: string, file: string, home?: string) =>
  path.join(bindingsDir(home), `${sha256(`${apiUrl}\n${file}`)}.json`)

/** The Draft `file` was last published to on `apiUrl`, or null. */
export const findDraftBinding = (apiUrl: string, file: string, home?: string): DraftBinding | null => {
  const target = bindingPath(apiUrl, file, home)
  let text: string
  try {
    text = fs.readFileSync(target, "utf8")
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as DraftBinding
  } catch {
    // A corrupt file is moved aside, not silently reset, so it can be recovered by hand.
    const aside = `${target}.corrupt-${Date.now()}`
    fs.renameSync(target, aside)
    process.stderr.write(`Warning: ${target} was not valid JSON. Moved it to ${aside}.\n`)
    return null
  }
}

export const saveDraftBinding = (apiUrl: string, file: string, entry: DraftBinding, home?: string) =>
  writeJson(bindingPath(apiUrl, file, home), { ...entry, apiUrl, file, updatedAt: new Date().toISOString() })
