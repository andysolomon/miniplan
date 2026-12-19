import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, expect } from "vitest"

const realHome = os.homedir()
const realState = [".miniplan", ".postplan"].map((name) => path.join(realHome, name))
const stamp = (dir: string): string => {
  if (!fs.existsSync(dir)) return "absent"
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => `${file}:${fs.statSync(file).size}:${fs.statSync(file).mtimeMs}`)
    .join("\n")
}
const realBefore = realState.map(stamp)

const sandboxHome = fs.mkdtempSync(path.join(os.tmpdir(), "miniplan-cli-test-home-"))
process.env.HOME = sandboxHome
process.env.USERPROFILE = sandboxHome
for (const key of Object.keys(process.env)) {
  if (key.startsWith("MINIPLAN_") || key.startsWith("POSTPLAN_")) delete process.env[key]
}

afterAll(() => {
  fs.rmSync(sandboxHome, { recursive: true, force: true })
  expect(realState.map(stamp), "a test changed the real ~/.miniplan or ~/.postplan").toEqual(realBefore)
})
