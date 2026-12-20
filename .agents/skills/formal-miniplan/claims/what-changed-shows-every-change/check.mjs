#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = process.env.CODE_ROOT ?? process.cwd()
const server = join(root, "apps/server")
const vitest = join(server, "node_modules/.bin/vitest")
const runs = process.env.FC_RUNS || process.argv[2] || "1000"
const seed = process.env.FC_SEED || "7"
const findings = new Set((process.env.FINDINGS ?? "").split(/\s+/).filter(Boolean))

const crash = (message) => {
  console.log(message)
  process.exit(2)
}
if (!existsSync(vitest)) crash(`${vitest} is missing: run pnpm install first`)

const dir = mkdtempSync(join(tmpdir(), "what-changed-"))
const report = join(dir, "report.jsonl")
const run = spawnSync(vitest, ["run", "test/changes-properties.test.ts"], {
  cwd: server,
  encoding: "utf8",
  env: { ...process.env, FC_RUNS: runs, FC_SEED: seed, FORMAL_REPORT: report, FC_STATS: "" },
  maxBuffer: 1 << 26
})
const results = existsSync(report)
  ? readFileSync(report, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : []
rmSync(dir, { recursive: true, force: true })
if (results.length === 0) crash(`the tests reported nothing, so they did not run:\n${`${run.stdout}${run.stderr}`.slice(-3000)}`)

const shown = (failure) =>
  [
    failure.error,
    `seed ${failure.seed}, path ${failure.path}`,
    ...["before", "after"].flatMap((side) => (failure[side] ?? []).map((page) => `--- ${side} ${page.path}\n${page.html.trim()}`))
  ].join("\n")

let compared = 0
const differ = []
const known = []
for (const result of results) {
  if (result.known !== findings.has(result.name)) {
    crash(
      `${result.name} is ${result.known ? "" : "not "}a known finding in the test's knownFindingsThatFailUntilFixed, and ${
        findings.has(result.name) ? "is" : "is not"
      } in the claim's findings: make the two agree`
    )
  }
  if (result.known) {
    known.push(result.failure ? `finding ${result.name}\n${shown(result.failure)}` : `holds ${result.name}`)
    continue
  }
  compared += result.runs
  if (result.failure) differ.push(`${result.name}, at generated case ${result.runs}: ${shown(result.failure)}`)
}
for (const name of findings) {
  if (!results.some((result) => result.name === name)) crash(`the claim lists the finding ${name}, and the tests have no such property`)
}

if (differ.length > 0) {
  console.log(`differ ${differ.length}`)
  console.log(differ[0])
  for (const line of known) console.log(line)
  process.exit(1)
}
console.log(`compared ${compared}`)
console.log(`${results.length - findings.size} properties, ${runs} generated cases each, seed ${seed}`)
for (const line of known) console.log(line)
