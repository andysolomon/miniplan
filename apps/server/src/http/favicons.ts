import * as Effect from "effect/Effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#4f46e5"/>
  <path d="M22 13h13l10 10v25a3 3 0 0 1-3 3H22a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z" fill="#fff"/>
  <path d="M35 13l10 10h-8a2 2 0 0 1-2-2v-8z" fill="#c7d2fe"/>
  <rect x="24" y="29" width="16" height="3" rx="1.5" fill="#a5b4fc"/>
  <rect x="24" y="36" width="16" height="3" rx="1.5" fill="#a5b4fc"/>
  <rect x="24" y="43" width="10" height="3" rx="1.5" fill="#a5b4fc"/>
</svg>
`

const faviconPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAACXBIWXMAAAsTAAALEwEAmpwYAAACvElEQVR4nO2bzW7TQBSFJ29CBXtaYAeoKs3cIITHKa3gbYDCs6BiRFkhFAGhm6oVC6SIRRPYgWccASmIuouAUgbdtFUIUMexxx7/zJXOMpN7vrkeezGHkIklK3XwzjMQ9xgVGzYVHRv4vg1CZkt836a8fdTj6vWaODfZW2DJSr3GbzIQ7/SbiygqOoy6K+iFTFP1qx9OMypeazegTtsW7c6EM18VlxjwTxloWqkYiJ5F3SuB5hm4CwzET93NJgaBih/1qjf/X/MW7c4wyj/rbjKVSYCPZ/6yLysFe+YnTcLW2MFoA7+lu6n05S2Pdj/Pr7qoorx9ePBVvQvam9EktsjniA3ivu5G9E2BuEuGn466G9GnJk7A+xJPQIcw4L6qBZevefKJ48uvuwMZpRov+6kCYMB9onLBdceXcWr77a/UIRCVi0Xd+T8BoF5s9PMJIG4dA0gTAskqgLQgkCwDSAMCyTqApCGQPABIEgLJEoA37ZMBoJ43+8UG8G0vfQgkSwDClgEABoA0AMAAkAYA5ABAq3Mg154N5IOn0wl/g7/NPQCnMb35Yz1qDPIPoFX2CUiiDAAwAKQBADkB0Cr7IeiY1+BBuScgiTIAwACQBgAU5BBcCzjsCgHAaUR/3RUCQKvsE5BEGQCQUQC7vXgXJMJU78sguwDWY16RCVOPH/qKAVC+p/KSFEJIYhJwTVwb/0MZAMq/k1Jekx0BaBObilfaG9GnJgJYzUAjWsSA3yaYrtLdiC4tgXt2eF3+MApXut3fGWWFqLtSOgBULI1FZjBaprup9MQ3/8kS2rXuqbKEpjAXeUJm0JvHaFlhzaO3mrgcmB20qLhY1OAk5iIDzY9nCMWW7qbViW/iI06mK1nBaBl+LuZ31/mOVfNukLjFFvkcBozw03EYUVeYMlFo1j/arCYDfsemfDaMud8btEoZX2HtxAAAAABJRU5ErkJggg=="

const faviconPng = Uint8Array.from(Buffer.from(faviconPngBase64, "base64"))

const cacheHeaders = { "cache-control": "public, max-age=86400" }

export const FaviconRoutes = HttpRouter.use(
  Effect.fn(function*(router) {
    yield* router.add(
      "GET",
      "/favicon.svg",
      HttpServerResponse.text(faviconSvg, { contentType: "image/svg+xml", headers: cacheHeaders })
    )
    yield* router.add(
      "GET",
      "/favicon.png",
      HttpServerResponse.uint8Array(faviconPng, { contentType: "image/png", headers: cacheHeaders })
    )
    yield* router.add(
      "GET",
      "/favicon.ico",
      HttpServerResponse.uint8Array(faviconPng, { contentType: "image/png", headers: cacheHeaders })
    )
  })
)
