import { assert, describe, it } from "@effect/vitest"
import { formatIssue, validateHtml, validateUpload } from "../src/policy/html-policy.ts"

const page = ({ body = "", head = "" }: { readonly head?: string; readonly body?: string }) =>
  [
    "<!doctype html>",
    "<html>",
    "<head>",
    "<title>Fixture</title>",
    head,
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
    ""
  ].join("\n")

const issuesOf = (html: string) => validateHtml(html).issues

describe("HTML Policy: accepted constructs return no Issue", () => {
  const accepted: ReadonlyArray<readonly [string, string]> = [
    ["an inline <script> block", page({ body: "<script>document.body.dataset.ready = '1'</script>" })],
    ["an inline type=\"module\" script", page({ body: "<script type=\"module\">export const x = 1</script>" })],
    ["an inline event handler", page({ body: "<button onclick=\"this.textContent = 'done'\">Go</button>" })],
    ["a JSON data block", page({ body: "<script type=\"application/json\" id=\"data\">{\"rows\": [1, 2]}</script>" })],
    ["a JSON-LD data block", page({ head: "<script type=\"application/ld+json\">{\"@type\": \"Thing\"}</script>" })],
    ["an https stylesheet link", page({ head: "<link rel=\"stylesheet\" href=\"https://cdn.example.com/a.css\">" })],
    ["an https icon link", page({ head: "<link rel=\"icon\" href=\"https://cdn.example.com/favicon.png\">" })],
    ["an https preconnect link", page({ head: "<link rel=\"preconnect\" href=\"https://fonts.gstatic.com\">" })],
    ["an https image", page({ body: "<img src=\"https://images.example.com/a.png\" alt=\"\">" })],
    ["an inert on* attribute", page({ body: "<div one=\"x\">text</div>" })],
    ["a <base> element (upstream has no rule for it)", page({ head: "<base href=\"https://example.com/\">" })]
  ]

  for (const [name, html] of accepted) {
    it(name, () => {
      const result = validateHtml(html)
      assert.deepStrictEqual(result.issues, [])
      assert.strictEqual(result.ok, true)
    })
  }
})

describe("HTML Policy: rejected constructs return an Issue with code, line and column", () => {
  const rejected: ReadonlyArray<{
    readonly name: string
    readonly html: string
    readonly code: string
    readonly line: number
    readonly column: number
  }> = [
    {
      name: "<script src>",
      html: page({ body: "<script src=\"https://cdn.example.com/x.js\"></script>" }),
      code: "external-script",
      line: 8,
      column: 1
    },
    {
      name: "a javascript: URL, located at the attribute",
      html: page({ body: "<p>See <a href=\"javascript:alert(1)\">this</a></p>" }),
      code: "unsafe-url",
      line: 8,
      column: 11
    },
    {
      name: "a javascript: URL hidden by whitespace and case",
      html: page({ body: "<a href=\" JavaScript:void(0)\">x</a>" }),
      code: "unsafe-url",
      line: 8,
      column: 4
    },
    {
      name: "a form",
      html: page({ body: "  <form><input name=\"q\"></form>" }),
      code: "blocked-tag",
      line: 8,
      column: 3
    },
    {
      name: "an iframe",
      html: page({ body: "<iframe src=\"https://example.com\"></iframe>" }),
      code: "blocked-tag",
      line: 8,
      column: 1
    },
    {
      name: "an embed",
      html: page({ body: "<embed src=\"https://example.com/a.swf\">" }),
      code: "blocked-tag",
      line: 8,
      column: 1
    },
    {
      name: "an object",
      html: page({ body: "<object data=\"https://example.com/a.pdf\"></object>" }),
      code: "blocked-tag",
      line: 8,
      column: 1
    },
    {
      name: "a <base> with a javascript: URL",
      html: page({ head: "<base href=\"javascript:alert(1)\">" }),
      code: "unsafe-url",
      line: 5,
      column: 7
    },
    {
      name: "a meta refresh",
      html: page({ head: "<meta http-equiv=\"refresh\" content=\"0; url=https://example.com\">" }),
      code: "meta-refresh",
      line: 5,
      column: 1
    },
    {
      name: "an http stylesheet",
      html: page({ head: "<link rel=\"stylesheet\" href=\"http://example.com/a.css\">" }),
      code: "link-href",
      line: 5,
      column: 1
    },
    {
      name: "a link rel that is not allowed",
      html: page({ head: "<link rel=\"import\" href=\"https://example.com/a.html\">" }),
      code: "link-rel",
      line: 5,
      column: 1
    },
    {
      name: "an executable script type that is not supported",
      html: page({ body: "<script type=\"text/vbscript\">x</script>" }),
      code: "script-type",
      line: 8,
      column: 1
    },
    {
      name: "a srcdoc attribute",
      html: page({ body: "<div srcdoc=\"<p>x</p>\"></div>" }),
      code: "srcdoc",
      line: 8,
      column: 6
    },
    {
      name: "unsafe inline CSS",
      html: page({ body: "<div style=\"width: expression(alert(1))\"></div>" }),
      code: "unsafe-css",
      line: 8,
      column: 6
    }
  ]

  for (const { code, column, html, line, name } of rejected) {
    it(name, () => {
      const result = validateHtml(html)
      assert.strictEqual(result.ok, false)
      const errors = result.issues.filter((issue) => issue.level === "error")
      assert.strictEqual(errors.length, 1, JSON.stringify(result.issues))
      assert.strictEqual(errors[0]!.code, code)
      assert.strictEqual(errors[0]!.line, line)
      assert.strictEqual(errors[0]!.column, column)
      assert.isString(errors[0]!.message)
    })
  }
})

describe("HTML Policy: content signals", () => {
  it("reports inline script and the external image hosts, sorted and lowercased", () => {
    const result = validateHtml(page({
      body: [
        "<img src=\"https://Images.Example.com/a.png\">",
        "<img src=\"//cdn.example.org/b.png\">",
        "<img src=\"https://images.example.com/c.png\">",
        "<img src=\"data:image/png;base64,AAAA\">",
        "<script>document.title = 'x'</script>"
      ].join("\n")
    }))
    assert.strictEqual(result.hasScripts, true)
    assert.deepStrictEqual(result.stats, {
      hasInlineScript: true,
      externalImageHosts: ["cdn.example.org", "images.example.com"]
    })
  })

  it("a page with no script and no images reports neither", () => {
    const result = validateHtml(page({ body: "<p>plain</p>" }))
    assert.deepStrictEqual(result.stats, { hasInlineScript: false, externalImageHosts: [] })
  })

  it("an event handler counts as script", () => {
    assert.strictEqual(validateHtml(page({ body: "<p onmouseover=\"x()\">x</p>" })).hasScripts, true)
  })
})

describe("HTML Policy: warnings and bookkeeping", () => {
  it("merges repeats into one Issue with a count, at the first location", () => {
    const issues = issuesOf(page({ body: "<form></form>\n<form></form>\n<form></form>" }))
    assert.deepStrictEqual(issues, [{
      level: "error",
      code: "blocked-tag",
      message: "Blocked <form> tag.",
      fix: "Forms cannot submit on miniplan. Use inputs without a <form> wrapper.",
      line: 8,
      column: 1,
      count: 3
    }])
    assert.strictEqual(
      formatIssue(issues[0]!),
      "line 8:1: Blocked <form> tag. (3 places) Fix: Forms cannot submit on miniplan. Use inputs without a <form> wrapper."
    )
  })

  it("warns about a missing title, a relative asset and a sandboxed API", () => {
    const issues = issuesOf("<p><img src=\"chart.png\"></p><script>localStorage.x = 1</script>")
    assert.deepStrictEqual(issues.map((issue) => [issue.level, issue.code]), [
      ["warning", "relative-asset"],
      ["warning", "sandbox-storage"],
      ["warning", "no-title"]
    ])
  })

  it("an empty document is an error", () => {
    assert.deepStrictEqual(issuesOf("   ").map((issue) => issue.code), ["empty"])
  })

  it("reads the title, trimmed and cut to 140 characters", () => {
    assert.strictEqual(validateHtml("<title>  Hello  </title>").title, "Hello")
    assert.strictEqual(validateHtml(`<title>${"x".repeat(200)}</title>`).title?.length, 140)
  })
})

describe("HTML Policy: whole Uploads", () => {
  it("a single page carries no path on its Issues and hashes its bytes", () => {
    const html = page({ body: "<p>ok</p>" })
    const result = validateUpload([{ path: "index.html", html }])
    assert.strictEqual(result.ok, true)
    assert.strictEqual(result.title, "Fixture")
    assert.match(result.contentHash ?? "", /^[0-9a-f]{64}$/)
  })

  it("a folder prefixes each Issue with its Page path and needs index.html", () => {
    const result = validateUpload([
      { path: "details.html", html: page({ body: "<iframe></iframe>" }) },
      { path: "../escape.html", html: page({}) }
    ])
    assert.strictEqual(result.ok, false)
    assert.strictEqual(result.contentHash, null)
    assert.deepStrictEqual(result.issues.map((issue) => [issue.path, issue.code]), [
      ["details.html", "blocked-tag"],
      [undefined, "page-path"],
      [undefined, "missing-index"]
    ])
  })

  it("refuses an Upload over the byte limit with upstream's message", () => {
    const html = page({ body: "x".repeat(2000) })
    const bytes = Buffer.byteLength(html)
    const result = validateUpload([{ path: "index.html", html }], { maxBytes: 1024 })
    const tooLarge = result.issues.find((issue) => issue.code === "too-large")
    assert.strictEqual(
      tooLarge?.message,
      `HTML is ${bytes} bytes (${+(bytes / 1024).toFixed(1)} KiB); the limit for this upload is 1024 bytes (1 KiB).`
    )
  })

  it("refuses more Pages than the limit, and no Pages at all", () => {
    const pages = ["index.html", "a.html", "b.html"].map((path) => ({ path, html: page({}) }))
    assert.include(validateUpload(pages, { maxPages: 2 }).issues.map((issue) => issue.code), "too-many-pages")
    assert.deepStrictEqual(validateUpload([]).issues.map((issue) => issue.code), ["empty"])
  })

  it("refuses a Page path whose first segment is v, raw, api or healthz, in any case", () => {
    for (
      const [path, root] of [
        ["v.html", "v"],
        ["v/index.html", "v"],
        ["V.html", "V"],
        ["raw.html", "raw"],
        ["raw/index.html", "raw"],
        ["RAW.html", "RAW"],
        ["api.html", "api"],
        ["api/index.html", "api"],
        ["Api.html", "Api"],
        ["healthz.html", "healthz"],
        ["healthz/index.html", "healthz"],
        ["HEALTHZ.html", "HEALTHZ"]
      ]
    ) {
      const result = validateUpload([{ path: "index.html", html: page({}) }, { path: path!, html: page({}) }])
      assert.deepStrictEqual(result.errors, [`Page path "${path}" uses the reserved name "${root}".`], path)
    }
  })

  it("allows a reserved name below the first segment", () => {
    const result = validateUpload([
      { path: "index.html", html: page({}) },
      { path: "docs/api.html", html: page({}) },
      { path: "version.html", html: page({}) }
    ])
    assert.strictEqual(result.ok, true)
  })
})

describe("HTML Policy: an Upload that takes too much work to check", () => {
  const limit = 4 * 1024 * 1024
  const distinct = (count: number) => Array.from({ length: count }, (_, at) => `<b x=${at}>`).join("")
  const hostile: Record<string, string> = {
    "deep nesting": "<div>".repeat(60_000),
    "deeply nested list items": "<ul><li>".repeat(30_000),
    "nesting inside a template": `<template>${"<div>".repeat(60_000)}`,
    "one tag with 100,000 attributes": `<div ${Array.from({ length: 100_000 }, (_, at) => `a${at}`).join(" ")}>`,
    "formatting tags that are never closed": distinct(30_000),
    "open formatting tags repeated in every paragraph": `${distinct(500)}${"<p>x".repeat(100_000)}`,
    "void tags under deep nesting": `${"<span>".repeat(500)}${"<hr>".repeat(900_000)}`,
    "end tags that match nothing under deep nesting": `${"<span>".repeat(500)}${"</q>".repeat(900_000)}`,
    "text in a table under deep nesting": `<table>${"<span>".repeat(500)}${"a ".repeat(1_500_000)}`
  }

  for (const [name, html] of Object.entries(hostile)) {
    it(`refuses ${name} with too-complex, within 3 seconds`, { timeout: 30_000 }, () => {
      assert.isAtMost(Buffer.byteLength(html), limit)
      const started = performance.now()
      const result = validateUpload([{ path: "index.html", html }], { maxBytes: limit })
      assert.isBelow(performance.now() - started, 3000)
      assert.strictEqual(result.ok, false)
      assert.deepStrictEqual(result.issues, [{
        level: "error",
        code: "too-complex",
        message: "HTML takes too much work to check.",
        fix: "Close the tags you open, nest less deeply, and keep one tag to a few hundred attributes.",
        count: 1
      }])
    })
  }

  it("accepts a dense table, plain prose and an inline chart at the byte limit", { timeout: 60_000 }, () => {
    const fill = (around: (inner: string) => string, part: string) =>
      around(part.repeat(Math.floor((limit - 1024) / part.length)))
    const ordinary: Record<string, string> = {
      "a dense table": fill(
        (rows) => page({ body: `<main><section><div><table><tbody>${rows}</tbody></table></div></section></main>` }),
        `<tr>${"<td>12</td>".repeat(10)}</tr>`
      ),
      "plain prose": fill(
        (sections) => page({ body: `<main><article>${sections}</article></main>` }),
        "<section><h2>Heading</h2><p>Some <strong>words</strong> and a <a href=\"https://example.com/a\">link</a>.</p><ul><li>One</li><li>Two</li></ul></section>"
      ),
      "an inline chart": fill(
        (marks) => page({ body: `<figure><svg viewBox="0 0 9 9">${"<g>".repeat(12)}${marks}${"</g>".repeat(12)}</svg></figure>` }),
        "<rect x=\"1\" y=\"2\" width=\"3\" height=\"4\"/>"
      )
    }
    for (const [name, html] of Object.entries(ordinary)) {
      const result = validateUpload([{ path: "index.html", html }], { maxBytes: limit })
      assert.deepStrictEqual(result.issues.map((issue) => issue.code), [], name)
      assert.strictEqual(result.title, "Fixture", name)
    }
  })

  it("still names nesting over 512 levels too-deep when the work is small", () => {
    assert.deepStrictEqual(issuesOf(page({ body: "<div>".repeat(600) })).map((issue) => issue.code), ["too-deep"])
  })

  it("gives the Pages of one Upload one budget between them", () => {
    const deep = "<div>".repeat(1500)
    const alone = validateUpload([{ path: "index.html", html: deep }], { maxBytes: limit })
    assert.notInclude(alone.issues.map((issue) => issue.code), "too-complex")

    const pages = Array.from({ length: 41 }, (_, at) => ({ path: at ? `p${at}.html` : "index.html", html: deep }))
    const together = validateUpload(pages, { maxBytes: limit })
    assert.include(together.issues.map((issue) => issue.code), "too-complex")
    assert.notInclude(together.issues.filter((issue) => issue.path === "index.html").map((issue) => issue.code), "too-complex")
  })

  it("does not read Pages past the byte limit: they add only too-large", () => {
    const result = validateUpload([
      { path: "index.html", html: page({ body: "x".repeat(600) }) },
      { path: "late.html", html: page({ body: `<iframe></iframe>${"x".repeat(600)}` }) },
      { path: "hostile.html", html: "<div>".repeat(60_000) }
    ], { maxBytes: 1024 })
    assert.deepStrictEqual(result.issues.map((issue) => [issue.path, issue.code]), [[undefined, "too-large"]])
    assert.strictEqual(result.pages.length, 3)
    assert.strictEqual(result.totalBytes, result.pages.reduce((sum, { bytes }) => sum + bytes, 0))
  })
})
