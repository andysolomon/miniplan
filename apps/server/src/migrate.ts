import { NodeRuntime } from "@effect/platform-node"
import * as Effect from "effect/Effect"
import { DatabaseLive } from "./db/client.ts"
import { prepareDatabase } from "./db/startup.ts"

NodeRuntime.runMain(prepareDatabase.pipe(Effect.provide(DatabaseLive)))
