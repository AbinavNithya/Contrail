import { head, lastWords, tail } from "../context/words.ts"
import { describe, maxWords } from "../editor/length.ts"
import type { Job } from "../editor/suggest.ts"
import type { GenerateRequest } from "./types.ts"

type Passage = { title: string; text: string }

export type PromptInput = {
  /** The draft up to where the words ahead go (for a rewrite or summary: up to the replaced span). */
  prefix: string
  /** The draft after that point. */
  suffix: string
  voice: string
  /** Passages chosen for the paragraph being written; they change as it does. */
  passages: Passage[]
  /** Passages chosen for the draft as a whole; they change rarely. Only the "cached" layout uses them. */
  background?: Passage[]
  pins: string[]
  directions: string[]
  job: Job
  temperature: number
  /** Grows or shrinks every budget: about 0.5 for Gemini Nano, 1 for the 4k browser models, more for Ollama. */
  scale?: number
  /**
   * "compact": everything that changes goes in the user message (browser models re-read it all anyway).
   * "cached": what changes least comes first and the draft is sent from a stable start, so a server that reuses the
   * longest unchanged prefix of a prompt (Ollama) only reads what is new on each pause.
   */
  layout?: "compact" | "cached"
}

/** Character budgets at scale 1: the prompt stays near 3k tokens, inside the 4k window of the browser models, with room to answer. */
const BUDGET = { draft: 4800, suffix: 600, voice: 1500, passages: 3400, background: 0, pins: 900, replacing: 2400 }

const SYSTEM = `You are a ghostwriter working inside someone's draft. You write the next words of their text, as them.

How to write:
- Continue exactly where the draft stops. If it stops mid-sentence, finish that sentence first.
- Never repeat any part of the draft. Your first word is the word that comes right after its last word.
- Match the author: their voice, sentence length, vocabulary, punctuation, spelling, person and tense. If voice samples are given, sound like those.
- Sound like a person, not an assistant: concrete words, varied rhythm, no filler, no clichés, no summing up, no moralising, no rhetorical questions unless the author uses them.
- Use the source passages for facts, names, numbers and ideas when they fit what the author is saying. Paraphrase, never paste long stretches, never invent citations.
- Never use em dashes or en dashes as punctuation. Use a comma, colon, parentheses or a full stop instead.
- Output only the text itself: no tags, no quotation marks around it, no labels, no commentary, and no markdown unless the draft uses it.`

/**
 * The system prompt holds only what rarely changes (instructions and voice, plus background passages in the cached
 * layout), so an engine can prime it once and reuse it; what follows the writing goes in the user message.
 */
export function buildPrompt(input: PromptInput): GenerateRequest {
  const scale = input.scale ?? 1
  const isCached = input.layout === "cached"
  const budget = (key: keyof typeof BUDGET) => Math.round(BUDGET[key] * scale)
  const { job } = input

  const system = [SYSTEM]
  const voice = input.voice.trim()
  if (voice) system.push(`Voice samples, written by the author:\n<voice>\n${head(voice, budget("voice"))}\n</voice>`)
  if (isCached && input.background?.length) {
    system.push(`Passages from the author's sources that bear on the draft as a whole:\n<sources>\n${quote(input.background, Math.round(budget("passages") * 1.5))}\n</sources>`)
  }

  const user: string[] = []
  const focus = input.passages.length
    ? `Passages from the author's sources, chosen because they relate to what they are writing now:\n<sources>\n${quote(input.passages, isCached ? Math.round(budget("passages") * 0.5) : budget("passages"))}\n</sources>`
    : ""
  if (!isCached && focus) user.push(focus)
  if (input.pins.length) {
    let used = 0
    const pins = input.pins.filter((pin) => (used += pin.length) <= budget("pins"))
    user.push(`The author pinned these to keep in focus. Let the next words stay anchored to them:\n<pinned>\n${pins.map((pin) => `- ${pin}`).join("\n")}\n</pinned>`)
  }
  if (input.directions.length) {
    user.push(`How the author is steering the next words:\n<direction>\n${input.directions.map((line) => `- ${line}`).join("\n")}\n</direction>`)
  }

  const draft = isCached ? stableTail(input.prefix, budget("draft")) : tail(input.prefix, budget("draft"))
  const suffix = input.suffix.trim() ? head(input.suffix, budget("suffix")) : ""
  if (draft.trim()) user.push(`The draft so far:\n<draft>\n${draft}</draft>`)
  else user.push(`The draft is empty: write its opening, drawing on the sources.`)
  if (job.replacing) user.push(`The author wants this passage, which comes right where the draft stops, replaced:\n<replacing>\n${head(job.replacing, budget("replacing"))}\n</replacing>`)
  if (suffix) user.push(`The text below comes right after the gap you are filling. Lead into it; do not repeat it.\n<after>\n${suffix}\n</after>`)
  if (isCached && focus) user.push(focus)
  user.push(instruction(job, lastWords(draft, 10).trim()))

  return {
    system: system.join("\n\n"),
    user: user.join("\n\n"),
    temperature: input.temperature,
    maxTokens: Math.ceil(maxWords(job.length) * 1.7) + 24,
  }
}

/** Small models hold on to the end of a prompt best, so it ends on the job and the exact words to continue from. */
function instruction(job: Job, ending: string) {
  const after = ending ? ` Start with the word that follows “…${ending}”.` : ""
  const size = describe(job.length)
  if (job.task === "summarise") return `Summarise the passage in <replacing> in ${size}, in the author's voice, so the summary reads naturally in its place.${after}`
  if (job.task === "rewrite") return `Write a different version of the passage in <replacing>: ${size}. Keep its meaning unless the direction says otherwise, and make it lead into the text after it.${after}`
  return ending ? `Write the next ${size}.${after} Do not repeat the draft.` : `Write the first ${size}.`
}

function quote(passages: Passage[], chars: number) {
  let used = 0
  return passages
    .filter((passage) => (used += passage.text.length) <= chars || used === passage.text.length)
    .map((passage) => `<source title="${escape(passage.title)}">\n${head(passage.text, chars)}\n</source>`)
    .join("\n")
}

/**
 * The end of the draft, starting from a point that moves only in large steps, so the start of the excerpt (and of
 * the prompt after it) stays the same from one pause to the next while the writer adds to the end.
 */
export function stableTail(text: string, chars: number) {
  if (text.length <= chars) return text
  const step = Math.max(500, Math.round(chars / 4))
  const start = Math.ceil((text.length - chars) / step) * step
  const boundary = text.slice(start).search(/\n\s*\n|(?<=[.!?…]["”’)]?)\s+/)
  return boundary >= 0 && boundary < step ? text.slice(start + boundary).trimStart() : text.slice(start)
}

const escape = (text: string) => text.replace(/"/g, "'").slice(0, 120)
