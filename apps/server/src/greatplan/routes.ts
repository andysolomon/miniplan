import * as Layer from "effect/Layer"
import { GroupApiRoutes } from "./http/api.ts"
import { GroupRoutes } from "./http/groups.ts"

export const GreatplanRoutes = Layer.mergeAll(GroupApiRoutes, GroupRoutes)
