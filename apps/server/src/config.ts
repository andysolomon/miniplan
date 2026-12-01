import * as Config from "effect/Config"

/**
 * Listen address. The names match the container environment set by the
 * Alchemy stack (`infra/workload.ts`).
 */
export const serverOptions = {
  host: Config.String("HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.Port("PORT").pipe(Config.withDefault(3000))
}

/** Postgres connection string, as upstream names it. */
export const databaseUrl = Config.Redacted("DATABASE_URL")

/**
 * The bucket that holds Draft HTML. The names and defaults match upstream's
 * `config.js`: the region defaults to `auto` and path-style addressing is on
 * unless `AWS_S3_FORCE_PATH_STYLE` is `false`.
 */
export const storageOptions = Config.all({
  endpoint: Config.String("AWS_ENDPOINT_URL"),
  region: Config.String("AWS_DEFAULT_REGION").pipe(Config.withDefault("auto")),
  bucket: Config.String("AWS_S3_BUCKET_NAME"),
  accessKeyId: Config.Redacted("AWS_ACCESS_KEY_ID"),
  secretAccessKey: Config.Redacted("AWS_SECRET_ACCESS_KEY"),
  forcePathStyle: Config.Boolean("AWS_S3_FORCE_PATH_STYLE").pipe(Config.withDefault(true))
})

/**
 * The Bootstrap Key, inserted at start. Optional, as upstream has it: without
 * it the server runs, and no key can authenticate until one is inserted.
 */
export const bootstrapApiKey = Config.Redacted("POSTPLAN_BOOTSTRAP_API_KEY").pipe(Config.option)

/**
 * The HTML budget per Upload, all Pages combined, and the Page limit. Names
 * and defaults match upstream's `config.js`. An Account with the
 * `large-uploads` Flag gets `largeBytes`.
 */
export const uploadLimits = Config.all({
  accountBytes: Config.Int("MAX_ACCOUNT_HTML_BYTES").pipe(Config.withDefault(4 * 1024 * 1024)),
  largeBytes: Config.Int("MAX_LARGE_HTML_BYTES").pipe(Config.withDefault(16 * 1024 * 1024)),
  maxPages: Config.Int("MAX_PAGES_PER_UPLOAD").pipe(Config.withDefault(50))
})

export type UploadLimits = Config.Success<typeof uploadLimits>

/**
 * The origin Draft URLs are built on, such as `http://127.0.0.1:4210`.
 * Optional, as upstream has it: without it a Receipt uses the address the
 * request came in on. A wildcard (`https://*.example.com`) is not supported.
 */
export const publicBaseUrl = Config.String("POSTPLAN_PUBLIC_BASE_URL").pipe(Config.option)

/**
 * `open` switches on the "Connect your CLI" page at `/cli/auth`, which mints
 * and revokes keys for the Bootstrap Account with no sign-in. Only for a
 * deployment that everyone who can reach is trusted with, such as the local
 * cluster. Anything else keeps upstream's 503.
 */
export const keyPage = Config.String("MINIPLAN_KEY_PAGE").pipe(
  Config.withDefault("off"),
  Config.map((value) => value.trim().toLowerCase() === "open")
)
