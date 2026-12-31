import * as Config from "effect/Config"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"

const firstSet = <A>(current: Config.Config<A>, old: Config.Config<A>, text: (value: A) => string) =>
  Config.all({ current: Config.option(current), old: Config.option(old) }).pipe(
    Config.map(({ current, old }) => {
      const isSet = Option.filter((value: A) => text(value).trim() !== "")
      return Option.orElse(isSet(current), () => isSet(old))
    })
  )

export const serverOptions = {
  host: Config.String("HOST").pipe(Config.withDefault("0.0.0.0")),
  port: Config.Port("PORT").pipe(Config.withDefault(3000))
}

export const databaseUrl = Config.Redacted("DATABASE_URL")

export const storageOptions = Config.all({
  endpoint: Config.String("AWS_ENDPOINT_URL"),
  region: Config.String("AWS_DEFAULT_REGION").pipe(Config.withDefault("auto")),
  bucket: Config.String("AWS_S3_BUCKET_NAME"),
  accessKeyId: Config.Redacted("AWS_ACCESS_KEY_ID"),
  secretAccessKey: Config.Redacted("AWS_SECRET_ACCESS_KEY"),
  forcePathStyle: Config.Boolean("AWS_S3_FORCE_PATH_STYLE").pipe(Config.withDefault(true))
})

export const bootstrapApiKey = firstSet(
  Config.Redacted("MINIPLAN_BOOTSTRAP_API_KEY"),
  Config.Redacted("POSTPLAN_BOOTSTRAP_API_KEY"),
  Redacted.value
)

export const uploadLimits = Config.all({
  accountBytes: Config.Int("MAX_ACCOUNT_HTML_BYTES").pipe(Config.withDefault(4 * 1024 * 1024)),
  largeBytes: Config.Int("MAX_LARGE_HTML_BYTES").pipe(Config.withDefault(16 * 1024 * 1024)),
  maxPages: Config.Int("MAX_PAGES_PER_UPLOAD").pipe(Config.withDefault(50))
})

export type UploadLimits = Config.Success<typeof uploadLimits>

export const publicBaseUrl = firstSet(
  Config.String("MINIPLAN_PUBLIC_BASE_URL"),
  Config.String("POSTPLAN_PUBLIC_BASE_URL"),
  (value) => value
)

export const keyPage = Config.String("MINIPLAN_KEY_PAGE").pipe(
  Config.withDefault("off"),
  Config.map((value) => value.trim().toLowerCase() === "open")
)

export const sessionSecret = firstSet(
  Config.Redacted("MINIPLAN_SESSION_SECRET"),
  Config.Redacted("POSTPLAN_SESSION_SECRET"),
  Redacted.value
)

export const shooBaseUrl = Config.String("SHOO_BASE_URL").pipe(
  Config.withDefault("https://shoo.dev"),
  Config.map((value) => value.trim().replace(/\/+$/, "") || "https://shoo.dev")
)

export const rateLimitOptions = Config.all({
  uploadIpWindowMs: Config.Int("UPLOAD_IP_RATE_LIMIT_WINDOW_MS").pipe(Config.withDefault(60_000)),
  uploadIpMax: Config.Int("UPLOAD_IP_RATE_LIMIT_MAX").pipe(Config.withDefault(60)),
  uploadKeyWindowMs: Config.Int("UPLOAD_RATE_LIMIT_WINDOW_MS").pipe(Config.withDefault(60_000)),
  uploadKeyMax: Config.Int("UPLOAD_RATE_LIMIT_MAX").pipe(Config.withDefault(30)),
  keyMintWindowMs: Config.Int("KEY_MINT_RATE_LIMIT_WINDOW_MS").pipe(Config.withDefault(3_600_000)),
  keyMintMax: Config.Int("KEY_MINT_RATE_LIMIT_MAX").pipe(Config.withDefault(10))
})

export type RateLimitOptions = Config.Success<typeof rateLimitOptions>
