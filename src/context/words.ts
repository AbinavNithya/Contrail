/** Plain-text helpers shared by search, prompting and the editor. */

const STOPWORDS = new Set(
  (
    "a about above after again against all also am an and any are as at be because been before being below between both but by can " +
    "could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i " +
    "if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over " +
    "own same she should so some such than that the their theirs them themselves then there these they this those through to too under " +
    "until up very was we were what when where which while who whom why will with would you your yours yourself yourselves one two may " +
    "might must shall us also et al fig figure table use used using"
  ).split(" "),
)

const SUFFIXES: [string, string][] = [
  ["ational", "ate"],
  ["ization", "ize"],
  ["fulness", "ful"],
  ["iveness", "ive"],
  ["ations", "ate"],
  ["ation", "ate"],
  ["ments", "ment"],
  ["ingly", ""],
  ["ings", ""],
  ["ing", ""],
  ["edly", ""],
  ["ies", "y"],
  ["ied", "y"],
  ["ness", ""],
  ["ers", "er"],
  ["ed", ""],
  ["ly", ""],
  ["s", ""],
]

/** Search terms: lowercased, stopwords dropped, lightly stemmed so "writing" meets "writes". */
export function termsOf(text: string): string[] {
  const terms: string[] = []
  for (const match of text.matchAll(WORD)) {
    const term = termOf(match[0])
    if (term) terms.push(term)
  }
  return terms
}

export const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu

/** The search term for one word, or undefined for stopwords and numbers. */
export function termOf(raw: string) {
  const word = raw.toLowerCase().replace(/['’].*$/, "").replace(/-+$/, "")
  if (word.length < 2 || STOPWORDS.has(word) || /^\d+$/.test(word)) return
  return stem(word)
}

export function stem(word: string) {
  if (word.length <= 4) return word
  for (const [suffix, replacement] of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3 && !word.endsWith("ss")) return word.slice(0, -suffix.length) + replacement
  }
  return word
}

export const wordCount = (text: string) => text.match(/\S+/g)?.length ?? 0

/** The last `count` words of `text`, cut at a word boundary. */
export function lastWords(text: string, count: number) {
  const matches = [...text.matchAll(/\S+/g)]
  if (matches.length <= count) return text
  return text.slice(matches[matches.length - count].index)
}

/** The last `chars` characters of `text`, starting at a paragraph or sentence boundary where one is near. */
export function tail(text: string, chars: number) {
  if (text.length <= chars) return text
  const cut = text.slice(-chars)
  const boundary = cut.search(/\n\s*\n|(?<=[.!?…]["”’)]?)\s+/)
  return boundary > -1 && boundary < chars * 0.25 ? cut.slice(boundary).trimStart() : cut.replace(/^\S*\s/, "")
}

export function head(text: string, chars: number) {
  if (text.length <= chars) return text
  const cut = text.slice(0, chars)
  const boundary = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"))
  return (boundary > chars * 0.6 ? cut.slice(0, boundary + 1) : cut.replace(/\s\S*$/, "")) + " …"
}

/** The sentence the writer is in, or the last one finished. */
export function lastSentence(text: string) {
  const trimmed = text.trimEnd()
  const parts = trimmed.split(/(?<=[.!?…]["”’)]?)\s+|\n+/)
  const last = parts.at(-1) ?? ""
  return last.length < 40 && parts.length > 1 ? parts.slice(-2).join(" ") : last
}

/**
 * Splits a document into overlapping passages of about `size` words, cut at sentence ends where possible,
 * so a passage reads on its own when it is quoted to the model.
 */
export function passagesOf(text: string, size = 140, overlap = 30): string[] {
  const sentences = text
    .replace(/\r/g, "")
    .split(/(?<=[.!?…]["”’)]?)\s+|\n{2,}/)
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .flatMap((sentence) => splitLong(sentence, size))
  const passages: string[] = []
  let window: string[] = []
  let words = 0
  for (const sentence of sentences) {
    window.push(sentence)
    words += wordCount(sentence)
    if (words < size) continue
    passages.push(window.join(" "))
    const carried: string[] = []
    let carriedWords = 0
    for (let i = window.length - 1; i > 0 && carriedWords < overlap; i--) {
      carried.unshift(window[i])
      carriedWords += wordCount(window[i])
    }
    window = carriedWords < size ? carried : []
    words = window.length ? carriedWords : 0
  }
  if (window.length && (words > 12 || passages.length === 0)) passages.push(window.join(" "))
  return passages
}

function splitLong(sentence: string, size: number): string[] {
  const words = sentence.split(" ")
  if (words.length <= size) return [sentence]
  const parts: string[] = []
  for (let i = 0; i < words.length; i += size) parts.push(words.slice(i, i + size).join(" "))
  return parts
}
