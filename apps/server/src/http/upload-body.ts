import * as ByteSize from "effect/ByteSize"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import { HttpIncomingMessage, type HttpServerRequest } from "effect/http"
import { uploadBodyLimit } from "../domain/capabilities.ts"
import { BadRequest, PayloadTooLarge } from "./errors.ts"

const invalidJson = (error: unknown) =>
  new BadRequest({ error: error instanceof Error ? error.message : "Request body is not valid JSON." })

const parseStrict = (text: string): unknown => {
  const first = /^[\x20\x09\x0a\x0d]*([^\x20\x09\x0a\x0d])/.exec(text)?.[1]
  if (first !== undefined && first !== "{" && first !== "[") {
    const index = text.indexOf(first)
    const partial = text.slice(0, index) + "#".repeat(text.length - index)
    try {
      JSON.parse(partial)
    } catch (error) {
      throw new SyntaxError(
        (error as Error).message.replace(/#+/g, (placeholder) => text.slice(index, index + placeholder.length))
      )
    }
  }
  return JSON.parse(text)
}

export const readUploadJson = Effect.fn("readUploadJson")(
  function*(request: HttpServerRequest.HttpServerRequest, maxBytes: number) {
    const limit = uploadBodyLimit(maxBytes)
    if (Number(request.headers["content-length"]) > limit) {
      return yield* PayloadTooLarge.overLimit(maxBytes)
    }

    const mediaType = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase()
    if (mediaType !== "application/json") return {}

    const text = yield* request.text.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
      Effect.catch((error) =>
        error.reason._tag === "RequestParseError" && error.reason.reason === "BodyTooLarge"
          ? Effect.fail(PayloadTooLarge.overLimit(maxBytes))
          : Effect.fail(new BadRequest({ error: "Request body could not be read." }))
      )
    )
    if (text === "") return {}

    let body: unknown
    try {
      body = parseStrict(text)
    } catch (error) {
      return yield* invalidJson(error)
    }
    return (Predicate.isObject(body) ? body : {}) as Record<string, unknown>
  }
)
