import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CliError } from "./errors.ts"

export const defaultApiUrl = "http://127.0.0.1:4210"

const currentHome = () => process.env.HOME || os.homedir()

export const stateDir = (home = currentHome()) => path.join(home, ".miniplan")
const configPath = (home?: string) => path.join(stateDir(home), "config.json")
const credentialsPath = (home?: string) => path.join(stateDir(home), "credentials.json")
const bindingsDir = (home?: string) => path.join(stateDir(home), "drafts")

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

const trimUrl = (url: string) => url.trim().replace(/\/+$/, "")

const readJson = <A>(file: string, fallback: A): A => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as A
  } catch {
    return fallback
  }
}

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

export const saveCredentials = (apiKey: string, apiUrlFlag: string | undefined, home?: string) => {
  if (apiUrlFlag) writeJson(configPath(home), { ...readJson(configPath(home), {}), apiUrl: trimUrl(apiUrlFlag) })
  writeJson(credentialsPath(home), { apiKey, updatedAt: new Date().toISOString() }, 0o600)
}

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

const bindingPath = (apiUrl: string, file: string, home?: string) =>
  path.join(bindingsDir(home), `${sha256(`${apiUrl}\n${file}`)}.json`)

const readBinding = (
  apiUrl: string,
  file: string,
  home?: string
): Partial<DraftBinding> & { readonly uploadKey?: string } | null => {
  const target = bindingPath(apiUrl, file, home)
  let text: string
  try {
    text = fs.readFileSync(target, "utf8")
  } catch {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    const aside = `${target}.corrupt-${Date.now()}`
    fs.renameSync(target, aside)
    process.stderr.write(`Warning: ${target} was not valid JSON. Moved it to ${aside}.\n`)
    return null
  }
}

const writeBinding = (apiUrl: string, file: string, entry: DraftBinding | { readonly uploadKey: string }, home?: string) =>
  writeJson(bindingPath(apiUrl, file, home), { ...entry, apiUrl, file, updatedAt: new Date().toISOString() })

export const findDraftBinding = (apiUrl: string, file: string, home?: string): DraftBinding | null => {
  const binding = readBinding(apiUrl, file, home)
  return binding?.draftId ? { ...binding, draftId: binding.draftId } : null
}

export const saveDraftBinding = (apiUrl: string, file: string, entry: DraftBinding, home?: string) =>
  writeBinding(apiUrl, file, entry, home)

export const pendingUploadKey = (apiUrl: string, file: string, home?: string): string => {
  const saved = readBinding(apiUrl, file, home)?.uploadKey
  if (saved) return saved
  const uploadKey = randomUUID()
  writeBinding(apiUrl, file, { uploadKey }, home)
  return uploadKey
}
