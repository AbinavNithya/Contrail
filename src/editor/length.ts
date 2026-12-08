/**
 * How long the words ahead should be, and where to stop a stream of them.
 *
 * A length is a range, not a number: the stream stops at the first sentence end inside the range, so suggestions end
 * cleanly instead of mid-clause. A rewrite of a span that does not end a sentence stops at a word count instead.
 */
export type Length = {
  unit: "words" | "sentences"
  min: number
  max: number
  /** "sentence": stop at the first sentence end within the range. "count": stop at exactly `min` words. */
  prefer: "sentence" | "count"
  /** Words allowed past `max` while waiting for a sentence to end (a summary may finish its sentence). */
  overflow: number
}

export type Cut = { keep: number; done: boolean }

const SENTENCE_END = /[.!?…]["”’)\]]*$/
const NOT_AN_END = /^\s*(?:mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e|fig|no|[a-z])\.$/i
const CLAUSE_END = /[,;:]["”’)\]]*$/

/**
 * Where to stop `text`, the words ahead this stream has written so far. `keep` is how many characters to keep;
 * `done` says to stop the model. `isFinal` when the stream has ended on its own.
 */
export function cutPoint(text: string, length: Length, isFinal: boolean): Cut {
  const tokens = [...text.matchAll(/\s*\S+/g)]
  const ends = tokens.map((match) => match.index! + match[0].length)
  // While streaming, the last word may still be growing unless whitespace follows it.
  const complete = isFinal || /\s$/.test(text) ? tokens.length : Math.max(0, tokens.length - 1)
  const isSentenceEnd = (i: number) => SENTENCE_END.test(tokens[i][0]) && !NOT_AN_END.test(tokens[i][0])
  const all = { keep: text.length, done: isFinal }

  if (length.unit === "sentences") {
    let sentences = 0
    for (let i = 0; i < complete; i++) {
      if (!isSentenceEnd(i)) continue
      sentences++
      if (sentences >= length.max) return { keep: ends[i], done: true }
    }
    const cap = length.max * 45
    if (complete > cap) return { keep: lastSentenceEndBefore(cap) ?? ends[cap - 1], done: true }
    return all
  }

  if (length.prefer === "count") {
    if (complete >= length.min) return { keep: ends[length.min - 1], done: true }
    return all
  }

  for (let i = length.min - 1; i < Math.min(complete, length.max + length.overflow); i++) {
    if (i >= 0 && isSentenceEnd(i)) return { keep: ends[i], done: true }
  }
  const limit = length.max + length.overflow
  if (complete > limit) {
    // No sentence ended in range: end at the last sentence end that is long enough, else at a comma, else at the limit.
    const atLeast = Math.max(1, Math.floor(length.min * 0.6))
    const fallback = lastSentenceEndBefore(limit, atLeast) ?? lastClauseEndBefore(length.max, atLeast)
    return { keep: fallback ?? ends[length.max - 1], done: true }
  }
  return all

  function lastSentenceEndBefore(count: number, atLeast = 1) {
    for (let i = Math.min(count, complete) - 1; i >= atLeast - 1; i--) if (isSentenceEnd(i)) return ends[i]
    return undefined
  }

  function lastClauseEndBefore(count: number, atLeast: number) {
    for (let i = Math.min(count, complete) - 1; i >= atLeast - 1; i--) if (CLAUSE_END.test(tokens[i][0])) return ends[i] - 1
    return undefined
  }
}

/** Roughly how many words a length asks for at most, for budgets and the knob's buffer ring. */
export function maxWords(length: Length) {
  return length.unit === "sentences" ? length.max * 24 : length.max + length.overflow
}

/** The instruction that tells the model how much to write. */
export function describe(length: Length) {
  if (length.unit === "sentences") {
    const count = length.min === length.max ? `${length.max}` : `${length.min} to ${length.max}`
    return `${count} sentence${length.max === 1 ? "" : "s"}`
  }
  if (length.prefer === "count") return `about ${length.min} words (between ${Math.max(1, length.min - Math.ceil(length.min * 0.13))} and ${length.max})`
  return `between ${length.min} and ${length.max} words, ending at the end of a sentence`
}
