import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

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
  static readonly layerMemory = Layer.sync(DraftStorage, () => {
    const objects = new Map<string, string>()
    return DraftStorage.of({
      put: (key, html) => Effect.sync(() => void objects.set(key, html)),
      get: (key) => Effect.sync(() => Option.fromNullishOr(objects.get(key))),
      check: Effect.void
    })
  })
}
