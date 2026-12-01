import * as Effect from "effect/Effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const ok = HttpServerResponse.jsonUnsafe({ ok: true })

/**
 * Three probes, three jobs:
 *
 *   /livez    no dependencies. Kubernetes startup and liveness probes hit this,
 *             so an outage of a dependency never restarts the server.
 *   /healthz  Postplan's health route. It gains a database check with the
 *             database (issue #3).
 *   /readyz   Kubernetes readiness. It gains the database and bucket checks
 *             with them (issue #3).
 */
export const HealthRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    yield* router.add("GET", "/livez", ok)
    yield* router.add("GET", "/healthz", ok)
    yield* router.add("GET", "/readyz", ok)
  })
)
