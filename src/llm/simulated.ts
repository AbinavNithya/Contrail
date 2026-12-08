import type { Engine, GenerateRequest } from "./types.ts"

/**
 * The simulator: no model, just a word chain trained on the request itself (your draft, your voice samples and the
 * passages pulled from your context). It babbles plausibly in your sources' vocabulary, which is enough to fly the
 * interface, test a context group, and feel the knob before downloading gigabytes.
 */

const FALLBACK = `The page fills slowly, then all at once. A sentence leans toward the next one and the writer decides whether to follow.
Every draft keeps a few lines that were never meant to stay. Some ideas arrive as questions and leave as claims.
The sources sit open in the other tabs, waiting to be quoted, argued with, or quietly ignored.
A good paragraph turns on a single concrete detail. The rest is rhythm, and rhythm is mostly cutting.
When the thought runs ahead of the words, it helps to write the plain version first and decorate it later.`

const WORD_DELAY_MS = 28

export function createSimEngine(): Engine {
  return {
    kind: "sim",
    label: "simulator",
    async load(onProgress) {
      onProgress({ fraction: 1, text: "ready" })
    },
    async *stream(request: GenerateRequest, signal: AbortSignal) {
      const prompt = `${request.system}\n${request.user}`
      const draft = between(prompt, "<draft>", "</draft>")
      // Train on the sources and voice, not the draft: a chain that learns its own output soon goes round in circles.
      let corpus = [between(prompt, "<sources>", "</sources>"), between(prompt, "<voice>", "</voice>")].join("\n").replace(/<[^>]+>/g, " ")
      if (corpus.split(/\s+/).length < 60) corpus += `\n${draft}\n${FALLBACK}`
      const chain = trainChain(corpus)
      const words = Math.max(6, Math.round(request.maxTokens * 0.7))
      const randomness = Math.min(1, Math.max(0.05, request.temperature / 1.4))
      const recent = trigramsOf(draft.split(/\s+/).filter(Boolean).slice(-160))
      for (const word of walk(chain, draft.trimEnd().split(/\s+/).slice(-2), words, randomness, recent)) {
        await sleep(WORD_DELAY_MS + Math.random() * WORD_DELAY_MS, signal)
        if (signal.aborted) return
        yield word
      }
    },
    async unload() {},
  }
}

type Chain = { pairs: Map<string, string[]>; singles: Map<string, string[]>; starts: string[][] }

function trainChain(text: string): Chain {
  const tokens = text.split(/\s+/).filter(Boolean)
  const pairs = new Map<string, string[]>()
  const singles = new Map<string, string[]>()
  const starts: string[][] = []
  for (let i = 0; i < tokens.length - 1; i++) {
    push(singles, key(tokens[i]), tokens[i + 1])
    if (i < tokens.length - 2) push(pairs, key(tokens[i], tokens[i + 1]), tokens[i + 2])
    if (/[.!?]["”’)]?$/.test(tokens[i]) && /^[A-Z“"]/.test(tokens[i + 1]) && i < tokens.length - 2) starts.push([tokens[i + 1], tokens[i + 2]])
  }
  return { pairs, singles, starts }
}

/** Every run of three words, so the walk can steer away from repeating the draft or itself. */
function trigramsOf(words: string[]) {
  const set = new Set<string>()
  for (let i = 2; i < words.length; i++) set.add(key(words[i - 2], words[i - 1], words[i]))
  return set
}

function* walk(chain: Chain, seed: string[], count: number, randomness: number, recent: Set<string>): Generator<string> {
  let [previous, last] = seed.length === 2 ? seed : ["", seed[0] ?? ""]
  for (let i = 0; i < count; i++) {
    let options = chain.pairs.get(key(previous, last)) ?? chain.singles.get(key(last))
    const fresh = options?.filter((option) => !recent.has(key(previous, last, option)))
    // Every way on repeats something already written: at a sentence end, start a new sentence instead.
    if (options?.length && !fresh?.length && /[.!?]["”’)]?$/.test(last)) options = undefined
    else if (fresh?.length) options = fresh
    if (!options?.length) {
      const unused = chain.starts.filter((start) => !recent.has(key(last, ...start)))
      const start = pick(unused.length ? unused : chain.starts) ?? ["The", "page"]
      const opening = /[.!?]["”’)]?$/.test(last) || !last ? start : ["and", start[0].toLowerCase(), ...start.slice(1)]
      for (const word of opening) {
        yield " " + word
        ;[previous, last] = [last, word]
        i++
      }
      continue
    }
    // Low temperature keeps to the most common continuation; high wanders.
    if (Math.random() > randomness) options = mostCommon(options)
    const next = pick(options)!
    yield " " + next
    recent.add(key(previous, last, next))
    ;[previous, last] = [last, next]
    if (i > count * 0.6 && /[.!?]["”’)]?$/.test(next)) return
  }
}

const key = (...words: string[]) => words.map((word) => word.toLowerCase()).join(" ")

function push(map: Map<string, string[]>, k: string, value: string) {
  const list = map.get(k)
  if (list) list.push(value)
  else map.set(k, [value])
}

function mostCommon(options: string[]) {
  const counts = new Map<string, number>()
  for (const option of options) counts.set(option, (counts.get(option) ?? 0) + 1)
  const top = Math.max(...counts.values())
  return [...counts].filter(([, count]) => count === top).map(([option]) => option)
}

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]

function between(text: string, open: string, close: string) {
  const start = text.indexOf(open)
  if (start < 0) return ""
  const end = text.indexOf(close, start + open.length)
  return text.slice(start + open.length, end < 0 ? undefined : end)
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true })
  })
}
