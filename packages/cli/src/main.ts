#!/usr/bin/env node
import { once } from "node:events"
import { createRequire } from "node:module"
import readline from "node:readline/promises"
import { run } from "./cli.ts"

const { version } = createRequire(import.meta.url)("../package.json") as { version: string }

const prompt = async (question: string): Promise<string> => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await Promise.race([rl.question(question), once(rl, "close").then(() => "")])
  } finally {
    rl.close()
  }
}

process.exitCode = await run(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  prompt
}, version)
