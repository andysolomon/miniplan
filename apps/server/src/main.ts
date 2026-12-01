import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import * as Layer from "effect/Layer"
import { HttpRouter } from "effect/http"
import { createServer } from "node:http"
import { serverOptions } from "./config.ts"
import { AppRoutes } from "./http/app.ts"

const ServerLive = HttpRouter.serve(AppRoutes).pipe(
  Layer.provide(NodeHttpServer.layerConfig(createServer, serverOptions))
)

// `runMain` interrupts the launched layer on SIGTERM and SIGINT. Closing the
// server layer stops accepting connections and lets open requests finish.
NodeRuntime.runMain(Layer.launch(ServerLive))
