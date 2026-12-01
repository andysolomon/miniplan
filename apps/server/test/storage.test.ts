import { assert, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { describe } from "vitest"
import { DraftStorage } from "../src/storage/DraftStorage.ts"

const contract = (name: string, storage: Layer.Layer<DraftStorage, unknown>) =>
  layer(storage)(name, (it) => {
    const key = `test/${Date.now()}-${Math.random().toString(36).slice(2)}/index.html`

    it.effect("reads back what it stored", () =>
      Effect.gen(function*() {
        const drafts = yield* DraftStorage
        yield* drafts.put(key, "<h1>Hello</h1>")
        assert.deepStrictEqual(yield* drafts.get(key), Option.some("<h1>Hello</h1>"))
      }))

    it.effect("replaces an object on a second put", () =>
      Effect.gen(function*() {
        const drafts = yield* DraftStorage
        yield* drafts.put(key, "<h1>Again</h1>")
        assert.deepStrictEqual(yield* drafts.get(key), Option.some("<h1>Again</h1>"))
      }))

    it.effect("returns None for a missing key", () =>
      Effect.gen(function*() {
        const drafts = yield* DraftStorage
        assert.deepStrictEqual(yield* drafts.get(`${key}.missing`), Option.none())
      }))

    it.effect("passes its readiness check", () =>
      Effect.gen(function*() {
        yield* (yield* DraftStorage).check
      }))
  })

contract("DraftStorage in memory", DraftStorage.layerMemory)

describe.skipIf(process.env.AWS_ENDPOINT_URL === undefined)("S3", () => {
  contract("DraftStorage on S3", DraftStorage.layerS3)
})
