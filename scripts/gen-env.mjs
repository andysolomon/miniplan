#!/usr/bin/env node
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const file = resolve(root, ".env")

const hex = (bytes) => randomBytes(bytes).toString("hex")

const generators = {
  POSTGRES_PASSWORD: () => hex(24),
  GARAGE_RPC_SECRET: () => hex(32),
  AWS_ACCESS_KEY_ID: () => `GK${hex(12)}`,
  AWS_SECRET_ACCESS_KEY: () => hex(32),
  MINIPLAN_BOOTSTRAP_API_KEY: () => `MP_${randomBytes(32).toString("base64url")}`
}
const oldNames = { POSTPLAN_BOOTSTRAP_API_KEY: "MINIPLAN_BOOTSTRAP_API_KEY" }

const existing = existsSync(file) ? readFileSync(file, "utf8") : ""
const lines = existing === "" ? [] : existing.replace(/\r?\n$/, "").split(/\r?\n/)

const keyOf = (line) => {
  const body = line.trim().replace(/^export\s+/, "")
  if (body === "" || body.startsWith("#") || !body.includes("=")) return undefined
  return { key: body.slice(0, body.indexOf("=")).trim(), value: body.slice(body.indexOf("=") + 1).trim() }
}

const added = []
const filled = new Set(
  lines.map(keyOf).filter((entry) => entry !== undefined && entry.key in oldNames && entry.value !== "")
    .map((entry) => oldNames[entry.key])
)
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
