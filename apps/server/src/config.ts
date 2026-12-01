import * as Config from "effect/Config"

/**
 * Listen address. The names match the container environment set by the
 * Alchemy stack (`infra/workload.ts`).
 */
export const serverOptions = {
  host: Config.String("HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.Port("PORT").pipe(Config.withDefault(3000))
}
