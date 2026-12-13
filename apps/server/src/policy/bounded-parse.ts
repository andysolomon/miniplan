import { type DefaultTreeAdapterMap, type DefaultTreeAdapterTypes, Parser, type ParserOptions, type Token } from "parse5"

export interface ParseWork {
  left: number
}

export class ParseTooCostly extends Error {
  constructor() {
    super("HTML takes too much work to parse.")
    this.name = "ParseTooCostly"
  }
}

const baseWork = 4_000_000
const workPerByte = 8

export const workFor = (bytes: number): ParseWork => ({ left: baseWork + workPerByte * bytes })

type TreeMap = DefaultTreeAdapterMap

class BoundedParser<T extends TreeMap> extends Parser<T> {
  work: ParseWork = { left: Infinity }

  spend(units: number): void {
    this.work.left -= 1 + units
    if (this.work.left < 0) throw new ParseTooCostly()
  }

  walk(perFormattingEntry = 1): void {
    this.spend(this.openElements.stackTop + 1 + this.activeFormattingElements.entries.length * perFormattingEntry)
  }

  override onItemPush(node: T["parentNode"], tid: number, isTop: boolean): void {
    this.walk()
    super.onItemPush(node, tid, isTop)
  }

  override onStartTag(token: Token.TagToken): void {
    this.walk(1 + token.attrs.length)
    super.onStartTag(token)
  }

  override onEndTag(token: Token.TagToken): void {
    this.walk()
    super.onEndTag(token)
  }

  override onCharacter(token: Token.CharacterToken): void {
    this.walk()
    super.onCharacter(token)
  }

  override onNullCharacter(token: Token.CharacterToken): void {
    this.walk()
    super.onNullCharacter(token)
  }

  override onWhitespaceCharacter(token: Token.CharacterToken): void {
    this.walk()
    super.onWhitespaceCharacter(token)
  }

  override onComment(token: Token.CommentToken): void {
    this.walk()
    super.onComment(token)
  }
}

interface AttrTokenizer {
  currentToken: { readonly attrs?: ReadonlyArray<unknown> } | null
  _createAttr: (this: AttrTokenizer, firstCharacter: string) => void
}

export const parseDocument = <T extends TreeMap = TreeMap>(
  html: string,
  work: ParseWork,
  options: ParserOptions<T> = {}
): DefaultTreeAdapterTypes.Document => {
  const parser = new BoundedParser<T>(options)
  parser.work = work

  const tokenizer = parser.tokenizer as unknown as AttrTokenizer
  const createAttr = tokenizer._createAttr
  if (typeof createAttr !== "function") {
    throw new Error("parse5 has no Tokenizer._createAttr: the attribute limit needs a new hook.")
  }
  tokenizer._createAttr = function(firstCharacter) {
    parser.spend(this.currentToken?.attrs?.length ?? 0)
    createAttr.call(this, firstCharacter)
  }

  parser.tokenizer.write(html, true)
  return parser.document as DefaultTreeAdapterTypes.Document
}
