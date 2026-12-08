/** Everything Contrail keeps lives in chrome.storage.local, shared by the side panel, a tab view and the background worker. */

export type Mode = "sim" | "flight"
export type EngineKind = "webllm" | "builtin" | "ollama"

export type Settings = {
  mode: Mode
  engine: EngineKind
  /** A WebLLM base model id, without its quantization suffix (see llm/models.ts). */
  model: string
  /** Paragraphs the writer wrote themselves; suggestions copy their voice. */
  voice: string
  /** The tab group to follow by title, when the group picked last is gone. */
  followTitle: string
  /** Whether "ahead" counts words or sentences. */
  aheadUnit: "words" | "sentences"
  /** The range of words to write ahead; a suggestion ends at the first sentence end inside it. */
  aheadMin: number
  aheadMax: number
  /** The range of whole sentences to write ahead, when counting sentences. */
  sentencesMin: number
  sentencesMax: number
  /** How long the writer pauses before the model writes ahead, in ms. */
  delay: number
  /** Suggest anywhere the caret rests, not only at the end of a paragraph. */
  anywhere: boolean
  /** Where Ollama listens, and which of its models to use. */
  ollamaUrl: string
  ollamaModel: string
  /** Ollama's context window in tokens: bigger fits more of your sources, and needs more memory. */
  ollamaContext: number
  /** Show the strip of shortcuts that fit what you are doing. */
  hints: boolean
}

export type Pin = {
  id: string
  text: string
  /** phrase: from the draft; passage: from the context rail; quote: a selection on some page. */
  kind: "phrase" | "passage" | "quote"
  source?: string
  url?: string
  at: number
}

export type Dial = { id: string; name: string; left: string; right: string; value: number }

export const KEY = { settings: "settings", draft: "draft", pins: "pins", dials: "dials" } as const

export const DEFAULT_SETTINGS: Settings = {
  mode: "sim",
  engine: "webllm",
  model: "Llama-3.2-3B-Instruct",
  voice: "",
  followTitle: "context",
  aheadUnit: "words",
  aheadMin: 16,
  aheadMax: 40,
  sentencesMin: 1,
  sentencesMax: 2,
  delay: 650,
  anywhere: false,
  ollamaUrl: "http://localhost:11434",
  ollamaModel: "",
  ollamaContext: 8192,
  hints: true,
}

export async function load<T>(key: string, fallback: T): Promise<T> {
  const stored = await chrome.storage.local.get(key)
  return (stored[key] as T | undefined) ?? fallback
}

export async function loadSettings(): Promise<Settings> {
  const stored = await load<Partial<Settings> & { lookahead?: number }>(KEY.settings, {})
  // Before 0.3 "ahead" was one number of words: it becomes the top of the range.
  if (stored.lookahead && stored.aheadMax === undefined) {
    stored.aheadMax = stored.lookahead
    stored.aheadMin = Math.max(6, Math.round(stored.lookahead / 2))
  }
  delete stored.lookahead
  return { ...DEFAULT_SETTINGS, ...stored }
}

export const save = (key: string, value: unknown) => chrome.storage.local.set({ [key]: value })

/** Calls `listener` when another view or the background worker changes `key`. */
export function onStored<T>(key: string, listener: (value: T | undefined) => void) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && key in changes) listener(changes[key].newValue as T | undefined)
  })
}

export const newId = () => crypto.randomUUID().slice(0, 8)

export async function addPin(pin: Omit<Pin, "id" | "at">) {
  const pins = await load<Pin[]>(KEY.pins, [])
  const text = pin.text.trim().replace(/\s+/g, " ")
  if (!text || pins.some((existing) => existing.text === text)) return
  await save(KEY.pins, [...pins, { ...pin, text, id: newId(), at: Date.now() }])
}
