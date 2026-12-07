import { head, lastWords, tail } from "../context/words.ts"
import type { GenerateRequest } from "./types.ts"

export type PromptInput = {
  /** The draft up to where the words ahead go. */
  prefix: string
  /** The draft after that point. */
  suffix: string
  voice: string
  passages: { title: string; text: string }[]
  pins: string[]
  directions: string[]
  words: number
  temperature: number
  /** Shrinks every budget, for models with a small context or a slow start (Gemini Nano). Default 1. */
  scale?: number
}

/** Character budgets at scale 1: the prompt stays near 3k tokens, inside the 4k window of the browser models, with room to answer. */
const BUDGET = { draft: 4800, suffix: 600, voice: 1500, passages: 3400, pins: 900 }

const SYSTEM = `You are a ghostwriter working inside someone's draft. You write the next words of their text, as them.

How to write:
- Continue exactly where the draft stops. If it stops mid-sentence, finish that sentence first.
- Never repeat any part of the draft. Your first word is the word that comes right after its last word.
- Match the author: their voice, sentence length, vocabulary, punctuation, spelling, person and tense. If voice samples are given, sound like those.
- Sound like a person, not an assistant: concrete words, varied rhythm, no filler, no clichés, no summing up, no moralising, no rhetorical questions unless the author uses them.
- Use the source passages for facts, names, numbers and ideas when they fit what the author is saying. Paraphrase, never paste long stretches, never invent citations.
- Never use em dashes or en dashes as punctuation. Use a comma, colon, parentheses or a full stop instead.
- Output only the continuation itself: no tags, no quotation marks around it, no labels, no commentary, and no markdown unless the draft uses it.`

/**
 * The system prompt holds only what rarely changes (instructions and voice), so an engine can prime it once and reuse it;
 * everything that follows the writing (passages, pins, dials, the draft) goes in the user message.
 */
export function buildPrompt(input: PromptInput): GenerateRequest {
  const scale = input.scale ?? 1
  const budget = (key: keyof typeof BUDGET) => Math.round(BUDGET[key] * scale)

  const voice = input.voice.trim()
  const system = voice ? `${SYSTEM}\n\nVoice samples, written by the author:\n<voice>\n${head(voice, budget("voice"))}\n</voice>` : SYSTEM

  const sections: string[] = []
  if (input.passages.length) {
    let used = 0
    const quoted = input.passages
      .filter((passage) => (used += passage.text.length) <= budget("passages") || used === passage.text.length)
      .map((passage) => `<source title="${escape(passage.title)}">\n${head(passage.text, budget("passages"))}\n</source>`)
    sections.push(`Passages from the author's sources, chosen because they relate to what they are writing now:\n<sources>\n${quoted.join("\n")}\n</sources>`)
  }
  if (input.pins.length) {
    let used = 0
    const pins = input.pins.filter((pin) => (used += pin.length) <= budget("pins"))
    sections.push(`The author pinned these to keep in focus. Let the next words stay anchored to them:\n<pinned>\n${pins.map((pin) => `- ${pin}`).join("\n")}\n</pinned>`)
  }
  if (input.directions.length) {
    sections.push(`How the author is steering the next words:\n<direction>\n${input.directions.map((line) => `- ${line}`).join("\n")}\n</direction>`)
  }

  const draft = tail(input.prefix, budget("draft"))
  const suffix = input.suffix.trim() ? head(input.suffix, budget("suffix")) : ""
  if (draft.trim()) sections.push(`The draft so far:\n<draft>\n${draft}</draft>`)
  else sections.push(`The draft is empty: write its opening, drawing on the sources.`)
  if (suffix) sections.push(`The text below comes right after the gap you are filling. Lead into it; do not repeat it.\n<after>\n${suffix}\n</after>`)
  // Small models hold on to the end of a prompt best, so it ends on the exact words to continue from.
  const ending = lastWords(draft, 10).trim()
  sections.push(
    ending
      ? `Write the next ${input.words} words or so. Start with the word that follows “…${ending}” and do not repeat the draft.`
      : `Write the first ${input.words} words or so.`,
  )

  return {
    system,
    user: sections.join("\n\n"),
    temperature: input.temperature,
    maxTokens: Math.ceil(input.words * 1.7) + 16,
    words: input.words,
  }
}

const escape = (text: string) => text.replace(/"/g, "'").slice(0, 120)
