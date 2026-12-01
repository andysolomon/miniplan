import { assert, describe, it } from "@effect/vitest"
import { createHash } from "node:crypto"
import { randomToken, sha256 } from "../src/domain/hash.ts"
import { newDraftId, newInternalId } from "../src/domain/ids.ts"

describe("ids", () => {
  it("draft ids are 12 characters of [0-9a-z]", () => {
    for (let index = 0; index < 200; index++) assert.match(newDraftId(), /^[0-9a-z]{12}$/)
  })

  it("internal ids are 20 characters of [0-9a-zA-Z]", () => {
    for (let index = 0; index < 200; index++) assert.match(newInternalId(), /^[0-9a-zA-Z]{20}$/)
  })

  it("ids do not repeat", () => {
    const seen = new Set(Array.from({ length: 1000 }, newInternalId))
    assert.strictEqual(seen.size, 1000)
  })
})

describe("hash", () => {
  it("sha256 is lowercase hex, as upstream stores key_hash", () => {
    assert.strictEqual(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    assert.strictEqual(sha256("pp_x"), createHash("sha256").update("pp_x").digest("hex"))
  })

  it("randomToken is 32 random bytes as base64url by default", () => {
    const token = randomToken()
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    assert.strictEqual(Buffer.from(token, "base64url").length, 32)
    assert.notStrictEqual(randomToken(), token)
  })
})
