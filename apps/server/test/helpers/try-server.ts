import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Layer from "effect/Layer"
import { HttpRouter } from "effect/http"
import { createServer } from "node:http"
import { PrepareOnStart } from "../../src/db/startup.ts"
import { AppRoutes } from "../../src/http/app.ts"
import { TestDatabaseLive } from "./database.ts"
import { memoryStorage } from "./server.ts"

const port = Number(process.env.PORT ?? 4299)

const env = {
  POSTPLAN_BOOTSTRAP_API_KEY: process.env.POSTPLAN_BOOTSTRAP_API_KEY ?? "pp_try_server",
  MINIPLAN_KEY_PAGE: "open"
}

HttpRouter.serve(AppRoutes).pipe(
  Layer.merge(PrepareOnStart),
  Layer.provide(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port })),
  Layer.provide([TestDatabaseLive, memoryStorage().layer]),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  Layer.launch,
  NodeRuntime.runMain
)
