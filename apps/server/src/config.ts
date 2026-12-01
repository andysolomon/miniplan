import * as Config from "effect/Config"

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

export const bootstrapApiKey = Config.Redacted("POSTPLAN_BOOTSTRAP_API_KEY").pipe(Config.option)

export const uploadLimits = Config.all({
  accountBytes: Config.Int("MAX_ACCOUNT_HTML_BYTES").pipe(Config.withDefault(4 * 1024 * 1024)),
  largeBytes: Config.Int("MAX_LARGE_HTML_BYTES").pipe(Config.withDefault(16 * 1024 * 1024)),
  maxPages: Config.Int("MAX_PAGES_PER_UPLOAD").pipe(Config.withDefault(50))
})

export type UploadLimits = Config.Success<typeof uploadLimits>

export const publicBaseUrl = Config.String("POSTPLAN_PUBLIC_BASE_URL").pipe(Config.option)

export const keyPage = Config.String("MINIPLAN_KEY_PAGE").pipe(
  Config.withDefault("off"),
  Config.map((value) => value.trim().toLowerCase() === "open")
)
