import fs from "node:fs"
import path from "node:path"
import type { UploadSource } from "./source.ts"

export const registerName = "drafts.txt"

const entryPattern = /^(.+) ([0-9a-z][0-9a-z-]*) (https?:\/\/\S+)$/

const registerPath = (source: UploadSource) => path.join(path.dirname(source.resolved), registerName)

const readLines = (source: UploadSource): ReadonlyArray<string> => {
  try {
    return fs.readFileSync(registerPath(source), "utf8").split(/\r?\n/)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}

export const findRegistered = (source: UploadSource): string | null =>
  readLines(source).map((line) => entryPattern.exec(line)).find((entry) => entry?.[1] === source.filename)?.[2] ?? null

export const register = (source: UploadSource, draftId: string, url: string) => {
  const entry = `${source.filename} ${draftId} ${url}`
  const lines = readLines(source)
  if (lines.includes(entry)) return
  const others = lines.filter((line) => entryPattern.exec(line)?.[1] !== source.filename)
  while (others.at(-1) === "") others.pop()
  fs.writeFileSync(registerPath(source), `${[...others, entry].join("\n")}\n`)
}
