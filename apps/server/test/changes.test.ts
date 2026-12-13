import { assert, describe as unitDescribe, it as unitIt, layer } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { describe } from "vitest"
import { compareVersions, type Comparison } from "../src/domain/changes.ts"
import { changesView } from "../src/http/changes-page.ts"
import { hasTestDatabase } from "./helpers/database.ts"
import { memoryStorage, page, postUpload, testServer } from "./helpers/server.ts"

const oneMiB = 1024 * 1024
const uploadLimit = 4 * oneMiB

const compare = (before: string, after: string) =>
  compareVersions([{ path: "index.html", html: before }], [{ path: "index.html", html: after }])

const lines = (comparison: Comparison) =>
  comparison._tag !== "changed" ? comparison._tag : comparison.pages.flatMap(({ changes }) =>
    changes.map(({ heading, place, runs }) =>
      `${place === "below" ? heading : `(${place})`}: ${
        runs.map(({ kind, spaced, text }, at) =>
          (at > 0 && spaced ? " " : "") + (kind === "removed" ? `[-${text}-]` : kind === "added" ? `{+${text}+}` : text)
        ).join("")
      }`
    )
  )

const draft = (...blocks: ReadonlyArray<string>) =>
  page("Plan", `<h1>Plan</h1>${blocks.map((block) => (block.startsWith("<") ? block : `<p>${block}</p>`)).join("\n")}`)

const changed = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
  lines(compare(draft(...before), draft(...after)))

const queue = "Every order is written to the queue before the bank is asked, so that a crash never loses one."
const totals = "The nightly job compares the totals and sends a message to the team when they differ."
const awake = "Nobody on the team has to be awake for a retry."

const fill = (size: number, next: (at: number) => string) => {
  const parts: Array<string> = []
  let length = 0
  for (let at = 0; length < size; at++) {
    const part = next(at)
    parts.push(part)
    length += part.length
  }
  return parts.join("")
}

const within2Seconds = <A>(run: () => A): A => {
  const started = performance.now()
  const result = run()
  assert.isBelow(performance.now() - started, 2000)
  return result
}

unitDescribe("the words that changed between two Versions", () => {
  unitIt("one changed word shows as one word, under its heading", () => {
    assert.deepStrictEqual(
      changed(["<h2>Retries</h2>", queue, "<h2>Checks</h2>", totals], ["<h2>Retries</h2>", queue.replace("crash", "restart"), "<h2>Checks</h2>", totals]),
      ["Retries: … the bank is asked, so that a [-crash-] {+restart+} never loses one."]
    )
    assert.deepStrictEqual(changed(["It costs $5, or 10%."], ["It costs $6, or 12%."]), [
      "Plan: It costs [-$5-] {+$6+}, or [-10%-] {+12%+}."
    ])
    assert.deepStrictEqual(changed(["注文は毎日届きます。"], ["注文は毎週届きます。"]), ["Plan: 注文は毎[-日-]{+週+}届きます。"])
  })

  unitIt("added and removed parts, titles and headings are named", () => {
    assert.deepStrictEqual(changed(["<h2>Retries</h2>", queue], ["<h2>Retries</h2>", queue, "<h2>Not decided</h2>", totals]), [
      "(heading): {+Not decided+}",
      `Not decided: {+${totals}+}`
    ])
    assert.deepStrictEqual(changed(["<h2>Retries</h2>", queue, "<h2>Old</h2>", totals], ["<h2>Retries</h2>", queue]), [
      "(heading): [-Old-]",
      `Old: [-${totals}-]`
    ])
    const titled = (title: string, body = "<p>fine</p>") => page(title, `<h1>${title}</h1>${body}`)
    assert.deepStrictEqual(lines(compare(titled("Keep trying"), titled("Three tries"))), ["(title): [-Keep trying-] {+Three tries+}"])
    assert.deepStrictEqual(lines(compare(page("One"), page("Two"))), ["(tab): [-One-] {+Two+}"])
    assert.deepStrictEqual(lines(compare(page("One", "<p>old words</p>"), page("One", "<p>new words</p>"))), [
      "(start): [-old-] {+new+} words"
    ])
  })

  unitIt("table rows, list items and SVG text are compared with their own kind", () => {
    const table = (...rows: ReadonlyArray<string>) => `<table>${rows.map((row) => `<tr>${row}</tr>`).join("")}</table>`
    assert.deepStrictEqual(
      changed(
        [table("<td>timeout</td><td>Yes</td>", "<td>declined</td><td>No</td>")],
        [table("<td>timeout</td><td>No</td>", "<td>declined</td><td>No</td>", "<td>expired</td><td>Maybe</td>")]
      ),
      ["Plan: timeout · [-Yes-] {+No+}", "Plan: {+expired · Maybe+}"]
    )
    assert.deepStrictEqual(
      changed(["<ul><li>Buy milk</li><li>Call Jon</li></ul>"], ["<ul><li>Buy milk</li><li>Call Maya</li><li>Write notes</li></ul>"]),
      ["Plan: Call [-Jon-] {+Maya+}", "Plan: {+Write notes+}"]
    )
    const drawing = (wait: string) => `<svg><title>Drawing</title><g><text>Try 3</text><text>after ${wait}</text></g></svg>`
    assert.deepStrictEqual(changed([drawing("10 minutes")], [drawing("1 hour")]), ["Plan: after [-10 minutes-] {+1 hour+}"])
    assert.deepStrictEqual(changed(["<pre>a = 1\nb = 2\nc = 3</pre>"], ["<pre>a = 1\nb = 5\nc = 3</pre>"]), ["Plan: b = [-2-] {+5+}"])
    assert.deepStrictEqual(changed(["<div>Owner</div><div>Jon</div><div>Reviewer</div><div>Maya</div>"], [
      "<div>Owner</div><div>Maya</div><div>Reviewer</div><div>Jon</div>"
    ]), ["Plan: [-Jon-] {+Maya+}", "Plan: [-Maya-] {+Jon+}"])
  })

  unitIt("unrelated paragraphs are not mixed, and a split paragraph is not shown twice", () => {
    const office = "The team is in the office on the first day of the week."
    const cat = "A cat sat on the mat and the dog is in the garden of the house."
    assert.deepStrictEqual(changed([office], [cat]), [`Plan: [-${office}-]`, `Plan: {+${cat}+}`])
    assert.deepStrictEqual(changed([`${queue} ${totals}`], [queue.replace("crash", "restart"), totals]), [
      "Plan: … the bank is asked, so that a [-crash-] {+restart+} never loses one. The nightly job compares …"
    ])
  })

  unitIt("a change to the look, the order or a script leaves the words alone", () => {
    const same = (moved: boolean, scripts: boolean, links = false) => ({ _tag: "same", moved, scripts, links }) as const
    assert.deepStrictEqual(
      compare(
        draft("<style>p { color: red }</style>", queue, `<div>${totals}</div>`, "<p hidden>old secret</p>"),
        draft("<style>p { color: blue }</style>", `<section><b>${queue}</b></section>`, totals, "<!-- note --><p hidden>new secret</p>")
      ),
      same(false, false)
    )
    assert.deepStrictEqual(compare(draft(`${queue} ${totals}`), draft(queue, totals)), same(false, false))
    assert.deepStrictEqual(compare(draft(queue, totals, awake), draft(awake, queue, totals)), same(true, false))
    assert.deepStrictEqual(compare(draft(queue, "<script>a = 1</script>"), draft(queue, "<script>a = 2</script>")), same(false, true))
    assert.deepStrictEqual(
      compare(draft("<p onclick=\"a()\">Go</p>"), draft("<p onclick=\"b()\">Go</p>")),
      same(false, true)
    )
    for (
      const [before, after] of [
        ["<a href=\"https://a.example\">Pay</a>", "<a href=\"https://b.example\">Pay</a>"],
        ["<img src=\"https://a.example/1.png\">", "<img src=\"https://a.example/2.png\">"]
      ] as const
    ) {
      const comparison = compare(draft(before), draft(after))
      assert.deepStrictEqual(comparison, same(false, false, true))
      assert.include(
        changesView({ draftId: "abc123def456", from: 1, to: 2, comparison }),
        "The words are the same, but a link or a picture changed."
      )
    }
  })

  unitIt("Pages are compared by path, and added and removed ones are named", () => {
    const pages = (words: string, ...others: ReadonlyArray<string>) => [
      { path: "index.html", html: page("Plan") },
      { path: "notes.html", html: page("Notes", `<p>${words}</p>`) },
      ...others.map((path) => ({ path, html: page(path) }))
    ]
    const comparison = compareVersions(pages("three tries", "old.html"), pages("four tries", "new.html"))
    assert.deepStrictEqual(lines(comparison), ["(start): [-three-] {+four+} tries"])
    const text = changesView({ draftId: "abc", from: 1, to: 2, comparison })
    assert.include(text, "Page notes.html</h3>")
    assert.include(text, "Page new.html was added</h3>")
    assert.include(text, "Page old.html was removed</h3>")
    assert.notInclude(text, "First Page")
  })

  unitIt("large and deep Drafts answer within 2 seconds, with the same answer each time", { timeout: 60_000 }, () => {
    const word = (side: string, at: number) => `${side}${at % 5000}`
    const cases: Record<string, (side: string, size: number) => string> = {
      "a rewrite": (side, size) => fill(size, (at) => `<p>${Array.from({ length: 40 }, (_, n) => word(side, at * 40 + n)).join(" ")}</p>`),
      "one-word paragraphs": (side, size) => fill(size, (at) => `<p>${word(at % 7 ? "w" : side, at)}</p>`),
      "one paragraph": (side, size) => `<p>${fill(size, (at) => `${word(at % 7 ? "w" : side, at)} `)}</p>`,
      "deep nesting": (side, size) => `${side}${fill(size, () => "<div>")}`,
      "deep nesting around many paragraphs": (side, size) => `${"<div>".repeat(500)}${fill(size, (at) => `<p>${word(side, at)}</p>`)}`,
      "one long word": (side, size) => `<p>${side}${"x!".repeat(size / 2)}y</p>`
    }
    for (const [name, make] of Object.entries(cases)) {
      for (const size of [oneMiB / 4, 2 * oneMiB - 8192, uploadLimit]) {
        const before = make("old", size)
        const after = make("new", size)
        const first = within2Seconds(() => compare(before, after))
        if (size === uploadLimit) assert.strictEqual(first._tag, "too-large", name)
        assert.strictEqual(compare(before, after)._tag, first._tag, name)
      }
    }
    assert.strictEqual(compare(cases["deep nesting"]!("old", oneMiB / 4), cases["deep nesting"]!("new", oneMiB / 4))._tag, "too-large")
    assert.strictEqual(compare(cases["a rewrite"]!("old", oneMiB / 4), cases["a rewrite"]!("new", oneMiB / 4))._tag, "changed")
  })

  unitIt("a Page the parser cannot read cheaply is too large to compare, within 2 seconds", { timeout: 30_000 }, () => {
    const hostile: Record<string, (side: string) => string> = {
      "one tag with 100,000 attributes": (side) => `<div ${Array.from({ length: 100_000 }, (_, at) => `${side}${at}`).join(" ")}>`,
      "end tags that match nothing under deep nesting": (side) => `${side}${"<span>".repeat(500)}${"</q>".repeat(400_000)}`,
      "void tags under deep nesting": (side) => `${side}${"<span>".repeat(500)}${"<hr>".repeat(400_000)}`
    }
    for (const [name, make] of Object.entries(hostile)) {
      assert.strictEqual(within2Seconds(() => compare(make("old"), make("new")))._tag, "too-large", name)
    }
  })
})

const storage = memoryStorage()
const { bootstrapKey, layer: TestServer } = testServer(storage.layer, { MINIPLAN_KEY_PAGE: "open" })

const send = (method: "GET" | "POST", path: string, form: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const request = HttpClientRequest.make(method)(path).pipe(
      method === "GET"
        ? (self) => self
        : HttpClientRequest.bodyText(new URLSearchParams(form).toString(), "application/x-www-form-urlencoded")
    )
    const response = yield* HttpClient.execute(request)
    return { status: response.status, text: yield* response.text }
  }).pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false, redirect: "manual" }))

type Pages = string | ReadonlyArray<{ readonly path: string; readonly html: string }>

const upload = (content: Pages, draftId?: string) =>
  postUpload({
    ...(typeof content === "string" ? { html: content } : { files: content }),
    ...(draftId === undefined ? {} : { draftId })
  }, bootstrapKey).pipe(
    Effect.map(({ body, status }) => {
      assert.oneOf(status, [200, 201], JSON.stringify(body))
      return body.draftId as string
    })
  )

const shared = (slug: string, first: Pages, ...later: ReadonlyArray<Pages>) =>
  Effect.gen(function*() {
    yield* send("POST", "/groups", { name: slug, ownerName: "Sam" })
    const id = yield* upload(first)
    const { status } = yield* HttpClient.execute(
      HttpClientRequest.post(`/api/groups/${slug}/drafts`).pipe(
        HttpClientRequest.bearerToken(bootstrapKey),
        HttpClientRequest.bodyText(JSON.stringify({ draft: id }), "application/json")
      )
    )
    assert.strictEqual(status, 200)
    const path = `/groups/${slug}/d/${id}`
    if (later.length) yield* send("POST", `${path}/read`, { version: "1" })
    for (const next of later) yield* upload(next, id)
    return { id, path }
  })

describe.skipIf(!hasTestDatabase)("What changed in the Reader", () => {
  layer(TestServer)((it) => {
    it.effect("shows the words that changed since the Version read, and the whole Draft on request", () =>
      Effect.gen(function*() {
        const { id, path } = yield* shared(
          "words",
          draft("<h2>Retries</h2>", queue),
          draft("<h2>Retries</h2>", queue, "between"),
          draft("<h2>Retries</h2>", queue.replace("crash", "restart"))
        )
        const { status, text } = yield* send("GET", path)
        assert.strictEqual(status, 200)
        assert.include(text, "You read Version 1. This is Version 3.")
        assert.match(text, /<h3 dir="auto">Retries<\/h3><p dir="auto">[^<]+<del>crash<\/del> <ins>restart<\/ins> never loses one\.<\/p>/)
        assert.notInclude(text, "between")
        assert.notInclude(text, "<iframe")
        assert.include(text, `<a href="${path}" aria-current="page">What changed</a><a href="${path}?view=draft">Whole Draft</a>`)
        assert.include(text, "name=\"version\" value=\"3\"")

        const whole = yield* send("GET", `${path}?view=draft`)
        assert.include(whole.text, `<iframe src="/d/${id}/v/3" title="Plan" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"`)
        assert.include(whole.text, `<a href="${path}">What changed</a><a href="${path}?view=draft" aria-current="page">Whole Draft</a>`)
        assert.include(whole.text, "name=\"version\" value=\"3\"")
        assert.notInclude(whole.text, "<del>")

        yield* send("POST", `${path}/read`, { version: "3" })
        const read = yield* send("GET", path)
        assert.include(read.text, "<iframe")
        assert.notInclude(read.text, "What changed")
      }))

    it.effect("a Draft never read is framed, with nothing to switch", () =>
      Effect.gen(function*() {
        const { id, path } = yield* shared("fresh", draft(queue))
        yield* upload(draft(totals), id)
        for (const url of [path, `${path}?view=draft`]) {
          const { text } = yield* send("GET", url)
          assert.include(text, `<iframe src="/d/${id}/v/2"`)
          assert.notInclude(text, "What changed")
          assert.notInclude(text, "view=draft")
        }
      }))

    it.effect("a change that leaves the words alone says so and lists nothing", () =>
      Effect.gen(function*() {
        const { path } = yield* shared("look", draft(queue), draft(`<div style="color: red">${queue}</div>`))
        const { text } = yield* send("GET", path)
        assert.include(text, "<h2>Only the look changed. The words are the same.</h2>")
        for (const part of ["<section>", "<del>", "<ins>", "<h3"]) assert.notInclude(text, part)
      }))

    it.effect("text from a Draft is always escaped", () =>
      Effect.gen(function*() {
        const script = "&lt;script&gt;alert(\"hi\")&lt;/script&gt;"
        const { path } = yield* shared(
          "escaped",
          page("Plan", `<h1>Plan</h1><h2>${script}</h2><p>one &lt;img src=x onerror=alert(1)&gt;</p><script>"a"</script>`),
          page(`Plan ${script}`, `<h1>Plan ${script}</h1><h2>${script}</h2><p>two &lt;img src=x onerror=alert(2)&gt; &amp;lt;</p><script>"b"</script>`)
        )
        const { text } = yield* send("GET", path)
        const escaped = "&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt;"
        assert.include(text, `<h3 dir="auto">${escaped}</h3>`)
        assert.include(text, `<ins>${escaped}</ins>`)
        assert.include(text, "&amp;lt;")
        assert.notInclude(text, "<script>alert")
        assert.notInclude(text, "<img")
        assert.strictEqual(text.split("<script>").length, 2)
      }))

    it.effect("two Versions at the upload limit are too large, link to both and answer within 2 seconds", () =>
      Effect.gen(function*() {
        const large = (side: string) => {
          const [head, tail] = page("Large", "SPLIT").split("SPLIT") as [string, string]
          const words = `<p>${fill(uploadLimit, (at) => `${side}${at} `)}`
          return head + words.slice(0, uploadLimit - head.length - tail.length - 4) + "</p>" + tail
        }
        assert.strictEqual(Buffer.byteLength(large("a")), uploadLimit)
        const { id, path } = yield* shared("large", large("a"), large("b"))
        const started = performance.now()
        const { status, text } = yield* send("GET", path)
        assert.isBelow(performance.now() - started, 2000)
        assert.strictEqual(status, 200)
        assert.include(text, "These two Versions are too large to compare.")
        assert.include(text, `href="/d/${id}/v/1"`)
        assert.include(text, `href="/d/${id}/v/2"`)
      }))

    it.effect("only the Pages that changed count, and the size of the others does not matter", () =>
      Effect.gen(function*() {
        const big = { path: "data.html", html: page("Data", `<p>${"word ".repeat(700_000)}</p>`) }
        const { path } = yield* shared(
          "pages",
          [{ path: "index.html", html: draft("three tries") }, big],
          [{ path: "index.html", html: draft("four tries") }, big]
        )
        const { text } = yield* send("GET", path)
        assert.include(text, "<del>three</del> <ins>four</ins> tries")
        assert.notInclude(text, "data.html")
      }))

    it.effect("a Version that cannot be read says so, and the whole Draft still opens", () =>
      Effect.gen(function*() {
        const { id, path } = yield* shared("lost", draft(queue), draft(totals))
        const [first] = [...storage.objects.keys()].filter((key) => key.includes(id))
        storage.objects.delete(first!)
        const { status, text } = yield* send("GET", path)
        assert.strictEqual(status, 200)
        assert.include(text, "cannot be compared")
        assert.include((yield* send("GET", `${path}?view=draft`)).text, `<iframe src="/d/${id}/v/2"`)
      }))
  })
})
