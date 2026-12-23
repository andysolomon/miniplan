import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { GreatplanRoutes } from "../greatplan/routes.ts"
import { ApiRoutes } from "./api.ts"
import { HealthRoutes } from "./health.ts"
import { ServeRoutes } from "./serve.ts"
import { WebRoutes } from "./web.ts"

const NoStoreHeaders = HttpRouter.middleware(
  (httpEffect) =>
    Effect.map(
      httpEffect,
      HttpServerResponse.setHeaders({ "x-content-type-options": "nosniff", "cache-control": "no-store" })
    ),
  { global: true }
)

export const AppRoutes = Layer.mergeAll(HealthRoutes, ApiRoutes, WebRoutes, GreatplanRoutes, ServeRoutes, NoStoreHeaders)
