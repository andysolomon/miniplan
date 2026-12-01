import { randomInt } from "node:crypto"

const lower = "0123456789abcdefghijklmnopqrstuvwxyz"
const mixed = `${lower}ABCDEFGHIJKLMNOPQRSTUVWXYZ`

/** `length` characters drawn uniformly from `alphabet`, as nanoid's `customAlphabet` does. */
const randomString = (alphabet: string, length: number): string => {
  let out = ""
  for (let index = 0; index < length; index++) out += alphabet[randomInt(alphabet.length)]
  return out
}

/** A Draft id: 12 characters of `[0-9a-z]`, so it fits in a hostname label. Upstream's `newDraftId`. */
export const newDraftId = (): string => randomString(lower, 12)

/** Any other row id: 20 characters of `[0-9a-zA-Z]`. Upstream's `newInternalId`. */
export const newInternalId = (): string => randomString(mixed, 20)
