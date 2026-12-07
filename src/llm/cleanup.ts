/**
 * Turns a model's raw stream into text that can sit right after the caret: drops thinking, preambles, wrapper tags and
 * an echo of the draft (small models often copy it back first), fixes the space at the seam, and stops at the end of
 * the paragraph.
 * `push` returns only what is new and safe to show; nothing shown is ever taken back.
 */
export function createCleaner(prefix: string) {
  let raw = ""
  let shown = ""
  let start: number | undefined
  let lead = ""
  let isDone = false

  function decide(isFinal: boolean) {
    let text = raw
    let cut = 0
    const think = text.match(/^\s*<think>[\s\S]*?<\/think>\s*/)
    if (/^\s*<think>/.test(text) && !think) return isFinal ? undefined : false
    if (think) cut += think[0].length

    const opening = text
      .slice(cut)
      .match(/^\s*(?:```\w*\n|>\s|(?:sure|okay|certainly|here(?:'s| is)|continuation|continued)\b[^\n:]{0,48}:[ \t]*\n?)/i)
    if (opening) cut += opening[0].length
    let hadTag = false
    const dropTags = () => {
      for (let tag = text.slice(cut).match(TAG); tag; tag = text.slice(cut).match(TAG)) {
        cut += tag[0].length
        hadTag = true
      }
    }
    dropTags()
    // Wait for enough to judge the opening, unless the stream has ended.
    const rest = text.slice(cut)
    if (!isFinal && rest.length < 48 && !/\S[^\n]*\n/.test(rest)) return false
    const echo = draftEcho(prefix, rest, isFinal)
    if (echo === "wait") return false
    cut += echo
    dropTags()
    // Whitespace after a wrapper tag is the tag's formatting, not a paragraph break: let the seam decide the space.
    if (hadTag) cut += text.slice(cut).match(/^\s*/)![0].length
    // Nothing to place yet, or only the start of a tag: wait for the next words before fixing the seam.
    if (!isFinal && /^\s*(?:<\/?[\w-]*)?$/.test(text.slice(cut))) return false
    const ellipsis = text.slice(cut).match(/^\s*(?:\.\.\.|…)\s*/)
    if (ellipsis && !/(\.\.\.|…)\s*$/.test(prefix)) cut += ellipsis[0].length

    cut += echoLength(prefix, text.slice(cut))
    text = text.slice(cut)

    const partial = prefix.match(/[\p{L}\p{N}'’-]+$/u)?.[0]
    const first = text.match(/^[\p{L}\p{N}'’-]+/u)?.[0]
    if (partial && first && first.length > partial.length && first.toLowerCase().startsWith(partial.toLowerCase())) {
      cut += partial.length
      text = text.slice(partial.length)
      lead = ""
    } else {
      const seam = seamOf(prefix, text)
      cut += seam.drop
      lead = seam.lead
    }
    start = cut
    return true
  }

  function emit(isFinal: boolean) {
    let body = lead + raw.slice(start)
    const leading = body.match(/^\s*/)![0].length
    const stop = body.slice(leading).search(STOP)
    if (stop >= 0) {
      body = body.slice(0, leading + stop)
      isDone = true
    } else if (!isFinal) {
      // A "<" at the end may be the start of a tag still streaming in: hold it back until it is clear.
      const partialTag = body.match(/<\/?[\w-]{0,16}$/)
      if (partialTag) body = body.slice(0, partialTag.index)
    }
    // No em dashes, ever: a dash used as punctuation becomes a comma. Trailing spaces wait for the next word,
    // so a space shown before a dash arrives never has to be taken back.
    body = body.replace(/\s*\u2014\s*/g, ", ").replace(/\s+\u2013\s+/g, ", ").replace(/,\s*,/g, ",")
    if (!isFinal && !isDone) body = body.replace(/\s+$/, "")
    const fresh = body.startsWith(shown) ? body.slice(shown.length) : ""
    if (fresh) shown = body
    return fresh
  }

  return {
    get done() {
      return isDone
    },
    /** Everything the model sent, for diagnosing a stream that showed nothing. */
    get raw() {
      return raw
    },
    push(delta: string): string {
      if (isDone) return ""
      raw += delta
      if (start === undefined && !decide(false)) return ""
      return emit(false)
    },
    /** The rest, once the stream has ended. */
    flush(): string {
      if (isDone) return ""
      if (start === undefined && !decide(true)) return ""
      return emit(true)
    },
  }
}

/** Where the continuation ends: a blank line, a heading, a note to the reader, or prompt-style tags. */
const STOP = /\n\s*\n|<\/?(?:draft|after|think|voice|sources?|source|pinned|direction|continuation|output|answer|response|text)\b|<\/[a-z][\w-]*>|\n#{1,3} |\n(?:Note|Continuation):/i

/** A tag opening the output, like `<draft>` or `</continuation>`, copied from the prompt's format. */
const TAG = /^\s*<\/?[a-z][\w-]*>[ \t]*\n?/i

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim()

/**
 * When the output starts by copying out the draft, how many characters to cut so it starts after the copy ends;
 * "wait" while it still looks like a copy and the end of the draft has not come by yet.
 */
function draftEcho(prefix: string, text: string, isFinal: boolean): number | "wait" {
  const words = prefix.match(/\S+/g) ?? []
  if (words.length < 6) return 0
  const probe = squash(text).slice(0, 32)
  if (probe.length < 24 || !squash(prefix).includes(probe)) return 0
  for (let count = Math.min(8, words.length); count >= 4; count--) {
    const pattern = new RegExp(words.slice(-count).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "i")
    const match = pattern.exec(text)
    if (match) return match.index + match[0].length
  }
  return isFinal || text.length > Math.min(prefix.length, 6000) + 400 ? 0 : "wait"
}

/** How many leading characters of `text` repeat the last words of `prefix`, which models often echo before going on. */
function echoLength(prefix: string, text: string) {
  const prefixWords = prefix.match(/\S+/g)?.slice(-24) ?? []
  const words = [...text.matchAll(/\S+/g)].slice(0, 24)
  const norm = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
  for (let count = Math.min(prefixWords.length, words.length); count >= 2; count--) {
    const tailWords = prefixWords.slice(-count).map(norm)
    if (words.slice(0, count).every((match, i) => norm(match[0]) === tailWords[i])) {
      const last = words[count - 1]
      return last.index! + last[0].length
    }
  }
  return 0
}

/** The whitespace at the seam between the draft and what follows: what to drop from the stream, what to put before it. */
function seamOf(prefix: string, text: string): { drop: number; lead: string } {
  const space = text.match(/^[ \t]*/)![0].length
  const after = text.slice(space)
  const last = prefix.at(-1) ?? "\n"
  if (/\n/.test(last)) return { drop: text.match(/^\s*/)![0].length, lead: "" }
  if (/\s/.test(last)) return { drop: space, lead: "" }
  if (after.startsWith("\n")) return { drop: space, lead: "" }
  if (/^[,.;:!?)\]}”’'%]/.test(after)) return { drop: space, lead: "" }
  if (/[(\[{“"'‘\u2014/-]$/.test(prefix) && space === 0) return { drop: 0, lead: "" }
  return { drop: space, lead: " " }
}
