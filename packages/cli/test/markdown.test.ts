import { describe, expect, it } from "vitest"
import { renderMarkdown } from "../src/markdown.ts"

const body = (markdown: string) => /<main>\n([\s\S]*)\n<\/main>/.exec(renderMarkdown(markdown, "plan.md").html)![1]!
const flat = (markdown: string) => body(markdown).replaceAll("\n", "")

describe("renderMarkdown", () => {
  it("takes the title from the first top heading, and the file name without one", () => {
    expect(renderMarkdown("intro\n\n# The `retry` & **plan**\n", "x.md").html).toContain("<title>The retry &amp; plan</title>")
    expect(renderMarkdown("```\n# not a title\n```\n", "retry-plan.md").html).toContain("<title>retry-plan</title>")
  })

  it("leaves front matter out", () => {
    expect(body("---\nowner: maya\n---\n# Plan")).toBe('<h1 id="plan">Plan</h1>')
  })

  it("gives headings the ids that links in the document use", () => {
    expect(body("## What's next?\n\n## What's next?")).toBe('<h2 id="whats-next">What\'s next?</h2>\n<h2 id="whats-next-1">What\'s next?</h2>')
    expect(body("[jump](#whats-next)")).toBe('<p><a href="#whats-next">jump</a></p>')
  })

  it("styles words, and leaves names with underscores and code alone", () => {
    expect(body("**bold** *it* _it_ ~~old~~ **a *b* c**")).toBe(
      "<p><strong>bold</strong> <em>it</em> <em>it</em> <del>old</del> <strong>a <em>b</em> c</strong></p>"
    )
    expect(body("charge_retry_total and 2 * 3 * 4")).toBe("<p>charge_retry_total and 2 * 3 * 4</p>")
    expect(body("`**a** <b>` and ``a ` b``")).toBe("<p><code>**a** &lt;b&gt;</code> and <code>a ` b</code></p>")
    expect(body("\\*not\\* \\<b>")).toBe("<p>*not* &lt;b&gt;</p>")
  })

  it("shows HTML as text, so a document cannot add markup", () => {
    expect(body("<script>alert(1)</script> \"q\" & <b>")).toBe(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt; &quot;q&quot; &amp; &lt;b&gt;</p>"
    )
    expect(body("[x](https://a.example/\"onclick=\"y)")).toBe('<p><a href="https://a.example/&quot;onclick=&quot;y">x</a></p>')
    expect(body("[x](javascript:alert(1))")).toBe("<p>x</p>")
    expect(body("a\u00000\u0000b")).toBe("<p>a0b</p>")
  })

  it("links web addresses, and reports links to local files", () => {
    expect(body("See https://a.example/x?a=1&b=2. Or <https://b.example>")).toBe(
      '<p>See <a href="https://a.example/x?a=1&amp;b=2">https://a.example/x?a=1&amp;b=2</a>. Or <a href="https://b.example">https://b.example</a></p>'
    )
    expect(body("[**wiki**](https://a.example/x_(y))")).toBe('<p><a href="https://a.example/x_(y)"><strong>wiki</strong></a></p>')
    expect(renderMarkdown("[a](../a.md) [b](b.md) [a](../a.md)", "plan.md").warnings).toEqual([
      "Links to local files do not work on the page, so these are plain text: ../a.md, b.md"
    ])
  })

  it("shows images from the web, and refuses one that readers would not see", () => {
    expect(body("![a chart](https://a.example/c.png)")).toBe('<p><img src="https://a.example/c.png" alt="a chart"></p>')
    expect(() => body("![a chart](img/c.png)")).toThrow("plan.md shows the image img/c.png, which is not on the web")
  })

  it("nests lists by indent, with two, three or four spaces", () => {
    const nested = "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>"
    expect(flat("- a\n  - b\n    - c\n- d")).toBe(nested)
    expect(flat("- a\n    - b\n        - c\n- d")).toBe(nested)
    expect(flat("1. a\n   - b\n2. c")).toBe("<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>")
    expect(flat("- a\n- b\n1. c")).toBe("<ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>")
  })

  it("keeps wrapped lines, code and paragraphs inside their list item", () => {
    expect(flat("- a\n  more\nlazy\n- b")).toBe("<ul><li>amorelazy</li><li>b</li></ul>")
    expect(flat("1. a\n\n   ```\n   x\n     y\n   ```\n2. b")).toContain("<li>a<pre><code>x  y</code></pre></li><li>b</li>")
    expect(flat("- a\n\n- b\n\nafter")).toBe("<ul><li><p>a</p></li><li><p>b</p></li></ul><p>after</p>")
    expect(flat("3. a\n4. b")).toBe('<ol start="3"><li>a</li><li>b</li></ol>')
    expect(flat("- [ ] a\n- [x] b")).toBe("<ul><li>☐ a</li><li>☑ b</li></ul>")
  })

  it("makes tables, with pipes in code and rows of uneven length", () => {
    expect(flat("| a | b |\n| --- | :-: |\n| `x|y` | 1 \\| 2 |\n| only |\n\nafter")).toBe(
      '<div class="table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody>' +
        "<tr><td><code>x|y</code></td><td>1 | 2</td></tr><tr><td>only</td><td></td></tr></tbody></table></div><p>after</p>"
    )
  })

  it("keeps code as written, and reads an unclosed block to the end", () => {
    expect(body("```ts\nconst a = \"<b>\"\n\n- x\n```\nafter")).toBe(
      "<pre><code>const a = &quot;&lt;b&gt;&quot;\n\n- x</code></pre>\n<p>after</p>"
    )
    expect(body("~~~\n```\n")).toBe("<pre><code>```\n</code></pre>")
  })

  it("makes quotes and rules, and starts a list right after a paragraph", () => {
    expect(flat("> a\n> - b\n\n---\ntext\n- c")).toBe("<blockquote><p>a</p><ul><li>b</li></ul></blockquote><hr><p>text</p><ul><li>c</li></ul>")
    expect(flat("a\n* * *\n- - -\n___\n- b")).toBe("<p>a</p><hr><hr><hr><ul><li>b</li></ul>")
  })

  it("stays fast on text made to be slow", () => {
    const started = performance.now()
    for (const piece of ["*a ", "[a](", "`", "**", "_a ", "- ", "> ", "|", "![", "~~a", "https://"]) body(piece.repeat(4000))
    expect(performance.now() - started).toBeLessThan(4000)
  })
})
