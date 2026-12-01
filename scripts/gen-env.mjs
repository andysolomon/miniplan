#!/usr/bin/env node
// Fills the repo-root .env with the credentials the cluster needs. A key that
// is already there is never changed, so running this again is safe: Postgres
// keeps the password it was initialised with, and Garage keeps its key pair.
//
// Values are random and printed nowhere. `pnpm infra:up` runs this first.
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const file = resolve(root, ".env")

const hex = (bytes) => randomBytes(bytes).toString("hex")

/** Garage accepts key ids of `GK` and 24 hex digits, and 64-hex-digit secrets. */
const generators = {
  POSTGRES_PASSWORD: () => hex(24),
  GARAGE_RPC_SECRET: () => hex(32),
  AWS_ACCESS_KEY_ID: () => `GK${hex(12)}`,
  AWS_SECRET_ACCESS_KEY: () => hex(32),
  // Upstream's randomToken(): 32 random bytes, base64url.
  POSTPLAN_BOOTSTRAP_API_KEY: () => randomBytes(32).toString("base64url")
}

const existing = existsSync(file) ? readFileSync(file, "utf8") : ""
const lines = existing === "" ? [] : existing.replace(/\r?\n$/, "").split(/\r?\n/)

// A key counts as set when it has a value. `KEY=` (as in .env.example) is
// filled in where it stands; a key that is absent is appended.
const keyOf = (line) => {
  const body = line.trim().replace(/^export\s+/, "")
  if (body === "" || body.startsWith("#") || !body.includes("=")) return undefined
  return { key: body.slice(0, body.indexOf("=")).trim(), value: body.slice(body.indexOf("=") + 1).trim() }
}

const added = []
const filled = new Set()
for (let index = 0; index < lines.length; index++) {
  const entry = keyOf(lines[index])
  if (entry === undefined || !(entry.key in generators)) continue
  if (entry.value === "" && !filled.has(entry.key)) {
    lines[index] = `${entry.key}=${generators[entry.key]()}`
    added.push(entry.key)
  }
  filled.add(entry.key)
}
for (const key of Object.keys(generators)) {
  if (filled.has(key)) continue
  lines.push(`${key}=${generators[key]()}`)
  added.push(key)
}

if (added.length === 0) {
  console.log("gen-env: .env already has every key")
  process.exit(0)
}

if (existing === "") lines.unshift("# Written by scripts/gen-env.mjs. Gitignored; never commit it.")
writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 })
console.log(`gen-env: set ${added.join(", ")} in .env`)
