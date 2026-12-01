import * as Layer from "effect/Layer"
import { ApiRoutes } from "./api.ts"
import { HealthRoutes } from "./health.ts"

/** Every route the server answers. Later slices merge their routes in here. */
export const AppRoutes = Layer.mergeAll(HealthRoutes, ApiRoutes)
