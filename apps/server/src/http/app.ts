import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { ApiRoutes } from "./api.ts"
import { HealthRoutes } from "./health.ts"
import { ServeRoutes } from "./serve.ts"
import { WebRoutes } from "./web.ts"

/**
 * Upstream's `noStoreHeaders`, on every response: nothing is cached, and
 * browsers take the content type as sent. Draft HTML changes with each
 * Version under the same URL.
 */
const NoStoreHeaders = HttpRouter.middleware(
  (httpEffect) =>
    Effect.map(
      httpEffect,
      HttpServerResponse.setHeaders({ "x-content-type-options": "nosniff", "cache-control": "no-store" })
    ),
  { global: true }
)

/**
 * Every route the server answers. The Draft routes are a wildcard, and the
 * router prefers every static route over it.
 */
export const AppRoutes = Layer.mergeAll(HealthRoutes, ApiRoutes, WebRoutes, ServeRoutes, NoStoreHeaders)
