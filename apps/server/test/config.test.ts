import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { describe, expect, it } from "vitest"
import { bootstrapApiKey, publicBaseUrl } from "../src/config.ts"

const read = (env: Record<string, string>) =>
  Effect.runSync(
    Effect.all({ key: bootstrapApiKey, url: publicBaseUrl }).pipe(
      Effect.map(({ key, url }) => ({
        key: Option.getOrUndefined(Option.map(key, Redacted.value)),
        url: Option.getOrUndefined(url)
      })),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
    )
  )

const current = { MINIPLAN_BOOTSTRAP_API_KEY: "MP_new", MINIPLAN_PUBLIC_BASE_URL: "https://new.test" }
const old = { POSTPLAN_BOOTSTRAP_API_KEY: "MP_old", POSTPLAN_PUBLIC_BASE_URL: "https://old.test" }

describe("settings renamed from POSTPLAN_ to MINIPLAN_", () => {
  it("are read under the new name", () => {
    expect(read(current)).toEqual({ key: "MP_new", url: "https://new.test" })
  })

  it("are still read under the old name, so an existing .env keeps its Bootstrap Key", () => {
    expect(read(old)).toEqual({ key: "MP_old", url: "https://old.test" })
  })

  it("take the new name when both are set, and the old one when the new one is blank", () => {
    expect(read({ ...old, ...current })).toEqual({ key: "MP_new", url: "https://new.test" })
    expect(read({ ...old, MINIPLAN_BOOTSTRAP_API_KEY: "", MINIPLAN_PUBLIC_BASE_URL: " " }))
      .toEqual({ key: "MP_old", url: "https://old.test" })
  })

  it("are unset when neither name has a value", () => {
    expect(read({ POSTPLAN_BOOTSTRAP_API_KEY: "" })).toEqual({ key: undefined, url: undefined })
  })
})
