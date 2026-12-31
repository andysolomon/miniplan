import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException
} from "@aws-sdk/client-s3"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { storageOptions } from "../config.ts"
import { DraftStorage as DraftStorageService, StorageError } from "./service.ts"

export { StorageError } from "./service.ts"

export const layerS3 = Layer.effect(
  DraftStorageService,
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

    return DraftStorageService.of({ put, get, check })
  })
)

export const DraftStorage = Object.assign(DraftStorageService, { layerS3 })
export type DraftStorage = DraftStorageService
