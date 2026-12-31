import { describe, expect, it } from "vitest"
import {
  getDraftPublicUrl,
  getDraftRawUrl,
  getDraftRefFromHost,
  getDraftVersionUrl,
  getHomeUrl,
  getRequestBaseUrl
} from "../src/domain/public-url.ts"

const configured = { publicBaseUrl: "http://127.0.0.1:4210", requestBaseUrl: "http://10.0.0.5:3000" }
const wildcard = { publicBaseUrl: "https://*.miniplan.example", requestBaseUrl: "http://10.0.0.5:3000" }
const unset = { publicBaseUrl: undefined, requestBaseUrl: "http://10.0.0.5:3000" }

describe("public URLs", () => {
  it("builds the Draft URLs on MINIPLAN_PUBLIC_BASE_URL", () => {
    expect(getDraftPublicUrl("abcdefghijkl", configured)).toBe("http://127.0.0.1:4210/d/abcdefghijkl")
    expect(getDraftRawUrl("abcdefghijkl", configured)).toBe("http://127.0.0.1:4210/d/abcdefghijkl/raw")
    expect(getDraftVersionUrl("abcdefghijkl", 3, false, configured)).toBe("http://127.0.0.1:4210/d/abcdefghijkl/v/3")
  })

  it("builds wildcard subdomain URLs when MINIPLAN_PUBLIC_BASE_URL starts with *.", () => {
    expect(getHomeUrl(wildcard)).toBe("https://miniplan.example")
    expect(getDraftPublicUrl("abcdefghijkl", wildcard)).toBe("https://abcdefghijkl.miniplan.example")
    expect(getDraftPublicUrl("my-plan", wildcard)).toBe("https://my-plan.miniplan.example")
    expect(getDraftRawUrl("my-plan", wildcard)).toBe("https://miniplan.example/d/my-plan/raw")
    expect(getDraftVersionUrl("abcdefghijkl", 2, true, wildcard)).toBe("https://abcdefghijkl.miniplan.example/v/2/")
  })

  it("extracts draft IDs and slugs from wildcard hosts and rejects apex or reserved names", () => {
    expect(getDraftRefFromHost("https://*.miniplan.example", "abcdefghijkl.miniplan.example")).toBe("abcdefghijkl")
    expect(getDraftRefFromHost("https://*.miniplan.example", "my-plan.miniplan.example:443")).toBe("my-plan")
    expect(getDraftRefFromHost("https://*.miniplan.example", "miniplan.example")).toBeNull()
    expect(getDraftRefFromHost("https://*.miniplan.example", "www.miniplan.example")).toBeNull()
    expect(getDraftRefFromHost("https://*.miniplan.example", "a.b.miniplan.example")).toBeNull()
    expect(getDraftRefFromHost("https://miniplan.example", "abcdefghijkl.miniplan.example")).toBeNull()
  })

  it("ends a multi-page Version URL in a slash", () => {
    expect(getDraftVersionUrl("abcdefghijkl", 1, true, configured)).toBe("http://127.0.0.1:4210/d/abcdefghijkl/v/1/")
  })

  it("trims the base URL and its trailing slashes", () => {
    const base = { ...configured, publicBaseUrl: "  http://127.0.0.1:4210// " }
    expect(getDraftPublicUrl("abcdefghijkl", base)).toBe("http://127.0.0.1:4210/d/abcdefghijkl")
  })

  it("falls back to the request's address when the base URL is unset or blank", () => {
    expect(getDraftPublicUrl("abcdefghijkl", unset)).toBe("http://10.0.0.5:3000/d/abcdefghijkl")
    expect(getDraftRawUrl("my-plan", { ...unset, publicBaseUrl: " " })).toBe("http://10.0.0.5:3000/d/my-plan/raw")
  })

  it("reads the request's origin from Host and the first X-Forwarded-Proto", () => {
    expect(getRequestBaseUrl({ host: "127.0.0.1:4210" })).toBe("http://127.0.0.1:4210")
    expect(getRequestBaseUrl({ host: "example.com", "x-forwarded-proto": "https, http" })).toBe("https://example.com")
  })
})
