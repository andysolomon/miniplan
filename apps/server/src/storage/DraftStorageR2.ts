import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import { DraftStorage, StorageError } from "./service.ts"

export interface R2ObjectLike {
  readonly text: () => Promise<string>
}

export interface R2BucketLike {
  readonly put: (
    key: string,
    value: string,
    options?: {
      readonly httpMetadata?: {
        readonly contentType?: string
        readonly cacheControl?: string
      }
    }
  ) => Promise<unknown>
  readonly get: (key: string) => Promise<R2ObjectLike | null>
  readonly list: (options?: { readonly limit?: number }) => Promise<unknown>
}

export const layerR2 = (bucket: R2BucketLike): Layer.Layer<DraftStorage> =>
  Layer.succeed(
    DraftStorage,
    DraftStorage.of({
      put: (key, html) =>
        Effect.tryPromise({
          try: () =>
            bucket.put(key, html, {
              httpMetadata: {
                contentType: "text/html; charset=utf-8",
                cacheControl: "no-store"
              }
            }),
          catch: (cause) => new StorageError({ operation: "put", key, cause })
        }).pipe(Effect.asVoid, Effect.withSpan("DraftStorage.put")),
      get: (key) =>
        Effect.tryPromise({
          try: async () => {
            const object = await bucket.get(key)
            return object === null ? Option.none() : Option.some(await object.text())
          },
          catch: (cause) => new StorageError({ operation: "get", key, cause })
        }).pipe(Effect.withSpan("DraftStorage.get")),
      check: Effect.tryPromise({
        try: () => bucket.list({ limit: 1 }),
        catch: (cause) => new StorageError({ operation: "check", cause })
      }).pipe(Effect.asVoid, Effect.withSpan("DraftStorage.check"))
    })
  )
