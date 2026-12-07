/** Everything Contrail keeps lives in chrome.storage.local, shared by the side panel, a tab view and the background worker. */

export type Mode = "sim" | "flight"
export type EngineKind = "webllm" | "builtin"

export type Settings = {
  mode: Mode
  engine: EngineKind
  /** A WebLLM base model id, without its quantization suffix (see llm/models.ts). */
  model: string
  /** Paragraphs the writer wrote themselves; suggestions copy their voice. */
  voice: string
  /** The tab group to follow by title, when the group picked last is gone. */
  followTitle: string
  /** How many words to keep written ahead of the caret. */
  lookahead: number
  /** How long the writer pauses before the model writes ahead, in ms. */
  delay: number
  /** Suggest anywhere the caret rests, not only at the end of a paragraph. */
  anywhere: boolean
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
  lookahead: 32,
  delay: 650,
  anywhere: false,
}

export async function load<T>(key: string, fallback: T): Promise<T> {
  const stored = await chrome.storage.local.get(key)
  return (stored[key] as T | undefined) ?? fallback
}

export async function loadSettings(): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await load<Partial<Settings>>(KEY.settings, {})) }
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
