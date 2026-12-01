import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import * as Layer from "effect/Layer"
import { HttpRouter } from "effect/http"
import { createServer } from "node:http"
import { serverOptions } from "./config.ts"
import { DatabaseLive } from "./db/client.ts"
import { PrepareOnStart } from "./db/startup.ts"
import { AppRoutes } from "./http/app.ts"
import { DraftStorage } from "./storage/DraftStorage.ts"

const ServerLive = HttpRouter.serve(AppRoutes).pipe(
  Layer.merge(PrepareOnStart),
  Layer.provide(NodeHttpServer.layerConfig(createServer, serverOptions)),
  Layer.provide([DatabaseLive, DraftStorage.layerS3])
)

NodeRuntime.runMain(Layer.launch(ServerLive))
