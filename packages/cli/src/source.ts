import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { CliError } from "./errors.ts"

export interface UploadSource {
  /** The absolute path given. */
  readonly resolved: string
  /** The folder git metadata is read from. */
  readonly dir: string
  readonly filename: string
  /** `{ html }` for a file, `{ files }` for a folder, as the server reads them. */
  readonly body: { readonly html: string } | { readonly files: ReadonlyArray<{ path: string; html: string }> }
}

/**
 * Upstream's `readUploadSource`: one HTML file, or every `.html` file under a
 * folder (skipping dotfiles and `node_modules`), keyed by relative path.
 */
export const readUploadSource = (target: string, cwd = process.cwd()): UploadSource => {
  const resolved = path.resolve(cwd, target)
  if (!fs.existsSync(resolved)) throw new CliError(`Path does not exist: ${resolved}`)
  if (!fs.statSync(resolved).isDirectory()) {
    return {
      resolved,
      dir: path.dirname(resolved),
      filename: path.basename(resolved),
      body: { html: fs.readFileSync(resolved, "utf8") }
    }
  }

  const files: Array<{ path: string; html: string }> = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.endsWith(".html")) {
        files.push({ path: path.relative(resolved, full).split(path.sep).join("/"), html: fs.readFileSync(full, "utf8") })
      }
    }
  }
  walk(resolved)
  if (files.length === 0) throw new CliError(`No .html files found in ${resolved}`)
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { resolved, dir: resolved, filename: path.basename(resolved), body: { files } }
}

const git = (args: ReadonlyArray<string>, cwd: string): string | null => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return null
  }
}

/** Upstream's `parseRemote`: host, org and name from an ssh, https or path remote. */
export const parseRemote = (remote: string | null): { host?: string; org?: string; name?: string } => {
  if (!remote) return {}
  const cleaned = remote.replace(/\.git$/, "")
  const ssh = cleaned.match(/^[^@]+@([^:]+):([^/]+)\/(.+)$/)
  if (ssh) return { host: ssh[1]!, org: ssh[2]!, name: path.basename(ssh[3]!) }
  try {
    const url = new URL(cleaned)
    const parts = url.pathname.split("/").filter(Boolean)
    if (parts.length >= 2) return { host: url.hostname, org: parts[0]!, name: parts.at(-1)! }
  } catch {
    // Not a URL; fall through to a path.
  }
  const parts = cleaned.split("/").filter(Boolean)
  return parts.length >= 2 ? { org: parts.at(-2)!, name: parts.at(-1)! } : {}
}

/**
 * Upstream's provenance: the repository and commit an Upload came from, and
 * its CI run. Stored as sent and shown in `list`; never used to authorize.
 */
export const collectMetadata = (cwd: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> => {
  const repoRoot = git(["rev-parse", "--show-toplevel"], cwd)
  const remote = parseRemote(git(["config", "--get", "remote.origin.url"], cwd))
  const status = git(["status", "--porcelain"], cwd)
  const ci = env.GITHUB_ACTIONS === "true"
    ? {
      ciProvider: "github_actions",
      ciRunUrl: env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
        ? `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : null,
      ciActor: env.GITHUB_ACTOR || null
    }
    : env.CI
    ? { ciProvider: "unknown" }
    : {}
  return {
    repoOrg: remote.org || (repoRoot ? path.basename(path.dirname(repoRoot)) : null),
    repoName: remote.name || (repoRoot ? path.basename(repoRoot) : null),
    repoHost: remote.host || null,
    gitBranch: git(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
    gitCommitSha: git(["rev-parse", "HEAD"], cwd),
    gitCommitSubject: git(["log", "-1", "--format=%s"], cwd),
    // null outside a git repository; true or false inside one.
    gitDirty: status === null ? null : status.length > 0,
    ...ci
  }
}
