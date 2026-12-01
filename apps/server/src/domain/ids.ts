import { randomInt } from "node:crypto"

const lower = "0123456789abcdefghijklmnopqrstuvwxyz"
const mixed = `${lower}ABCDEFGHIJKLMNOPQRSTUVWXYZ`

const randomString = (alphabet: string, length: number): string => {
  let out = ""
  for (let index = 0; index < length; index++) out += alphabet[randomInt(alphabet.length)]
  return out
}

export const newDraftId = (): string => randomString(lower, 12)

export const newInternalId = (): string => randomString(mixed, 20)
