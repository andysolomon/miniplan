import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException
} from "@aws-sdk/client-s3"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { storageOptions } from "../config.ts"

export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  operation: Schema.Literals(["put", "get", "check"]),
  key: Schema.optional(Schema.String),
  cause: Schema.Defect()
}) {
  override get message(): string {
    const reason = this.cause instanceof Error ? this.cause.message : String(this.cause)
    return `storage ${this.operation}${this.key === undefined ? "" : ` ${this.key}`} failed: ${reason}`
  }
}

export class DraftStorage extends Context.Service<DraftStorage, {
  readonly put: (key: string, html: string) => Effect.Effect<void, StorageError>
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, StorageError>
  readonly check: Effect.Effect<void, StorageError>
}>()("miniplan/storage/DraftStorage") {
  static readonly layerS3 = Layer.effect(
    DraftStorage,
    Effect.gen(function*() {
      const options = yield* storageOptions
      const client = yield* Effect.acquireRelease(
        Effect.sync(() =>
          new S3Client({
            endpoint: options.endpoint,
            region: options.region,
            forcePathStyle: options.forcePathStyle,
            credentials: {
              accessKeyId: Redacted.value(options.accessKeyId),
              secretAccessKey: Redacted.value(options.secretAccessKey)
            }
          })
        ),
        (client) => Effect.sync(() => client.destroy())
      )
      const Bucket = options.bucket

      const put = (key: string, html: string) =>
        Effect.tryPromise({
          try: (abortSignal) =>
            client.send(
              new PutObjectCommand({
                Bucket,
                Key: key,
                Body: html,
                ContentType: "text/html; charset=utf-8",
                CacheControl: "no-store"
              }),
              { abortSignal }
            ),
          catch: (cause) => new StorageError({ operation: "put", key, cause })
        }).pipe(Effect.asVoid, Effect.withSpan("DraftStorage.put"))

      const get = (key: string) =>
        Effect.tryPromise({
          try: async (abortSignal) => {
            try {
              const result = await client.send(new GetObjectCommand({ Bucket, Key: key }), { abortSignal })
              return Option.some(await result.Body!.transformToString("utf-8"))
            } catch (error) {
              if (error instanceof S3ServiceException && error.name === "NoSuchKey") return Option.none()
              throw error
            }
          },
          catch: (cause) => new StorageError({ operation: "get", key, cause })
        }).pipe(Effect.withSpan("DraftStorage.get"))

      const check = Effect.tryPromise({
        try: (abortSignal) => client.send(new HeadBucketCommand({ Bucket }), { abortSignal }),
        catch: (cause) => new StorageError({ operation: "check", cause })
      }).pipe(Effect.asVoid, Effect.withSpan("DraftStorage.check"))

      return DraftStorage.of({ put, get, check })
    })
  )

  static readonly layerMemory = Layer.sync(DraftStorage, () => {
    const objects = new Map<string, string>()
    return DraftStorage.of({
      put: (key, html) => Effect.sync(() => void objects.set(key, html)),
      get: (key) => Effect.sync(() => Option.fromNullishOr(objects.get(key))),
      check: Effect.void
    })
  })
}
