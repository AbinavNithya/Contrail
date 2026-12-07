import type { Engine, GenerateRequest } from "./types.ts"

/** Chrome's own on-device model (Gemini Nano) through the Prompt API: no download from us, but Chrome fetches it once. */

type Availability = "unavailable" | "downloadable" | "downloading" | "available"
type Session = {
  promptStreaming(input: string, options?: { signal?: AbortSignal }): AsyncIterable<string> & ReadableStream<string>
  clone(options?: { signal?: AbortSignal }): Promise<Session>
  destroy(): void
}
type LanguageModelStatic = {
  availability(options?: object): Promise<Availability>
  params?(): Promise<{ defaultTopK: number; maxTopK: number; defaultTemperature: number; maxTemperature: number }>
  create(options?: object): Promise<Session>
}

const languageModel = () => (globalThis as { LanguageModel?: LanguageModelStatic }).LanguageModel
const LANGUAGE_OPTIONS = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] }

export async function builtinAvailability(): Promise<Availability> {
  const api = languageModel()
  if (!api) return "unavailable"
  try {
    return await api.availability(LANGUAGE_OPTIONS)
  } catch {
    return "unavailable"
  }
}

export function createBuiltinEngine(): Engine {
  let params: { topK: number; maxTemperature: number } = { topK: 40, maxTemperature: 2 }
  /**
   * Sessions primed with the system prompt (instructions and voice, which rarely change), one per temperature step;
   * each request clones one, so the instructions are read once rather than on every pause.
   */
  const primed = new Map<string, Promise<Session>>()

  const prime = (system: string, temperature: number) => {
    const rounded = Math.min(Math.round(temperature * 10) / 10, params.maxTemperature)
    const key = `${rounded}\u0000${system}`
    const existing = primed.get(key)
    if (existing) return existing
    // Keep at most three temperatures of the current instructions; drop sessions primed with older instructions.
    for (const [oldKey, old] of primed) {
      if (oldKey.endsWith(system) && primed.size < 3) continue
      void old.then((session) => session.destroy()).catch(() => {})
      primed.delete(oldKey)
    }
    const session = languageModel()!.create({
      ...LANGUAGE_OPTIONS,
      initialPrompts: [{ role: "system", content: system }],
      temperature: rounded,
      topK: params.topK,
    })
    primed.set(key, session)
    session.catch(() => primed.delete(key))
    return session
  }

  return {
    kind: "builtin",
    label: "Gemini Nano",
    async load(onProgress) {
      const api = languageModel()
      if (!api) throw new Error("This Chrome has no built-in model. It needs Chrome 138+ on a desktop with a capable GPU or 16 GB of RAM.")
      const availability = await builtinAvailability()
      if (availability === "unavailable") throw new Error("Chrome says its built-in model cannot run on this device (see chrome://on-device-internals).")
      const defaults = await api.params?.().catch(() => undefined)
      if (defaults) params = { topK: Math.min(40, defaults.maxTopK), maxTemperature: defaults.maxTemperature }
      onProgress({ fraction: availability === "available" ? 1 : 0, text: availability === "available" ? "ready" : "Chrome is downloading Gemini Nano" })
      const session = await api.create({
        ...LANGUAGE_OPTIONS,
        monitor(monitor: EventTarget) {
          monitor.addEventListener("downloadprogress", (event) => {
            const loaded = (event as Event & { loaded: number }).loaded
            onProgress({ fraction: loaded, text: `Chrome is downloading Gemini Nano · ${Math.round(loaded * 100)}%` })
          })
        },
      })
      session.destroy()
    },
    async *stream(request: GenerateRequest, signal: AbortSignal) {
      const base = await prime(request.system, request.temperature)
      if (signal.aborted) return
      const session = await base.clone({ signal })
      try {
        let text = ""
        let chunks = 0
        let isCumulative = false
        for await (const chunk of session.promptStreaming(request.user, { signal })) {
          if (signal.aborted) break
          // Early Chrome versions streamed the whole text so far, current ones stream deltas: the second chunk tells which.
          if (++chunks === 2) isCumulative = text.length > 0 && chunk.length > text.length && chunk.startsWith(text)
          const delta = isCumulative ? chunk.slice(text.length) : chunk
          text += delta
          if (delta) yield delta
        }
      } catch (error) {
        if (signal.aborted) return
        const name = (error as { name?: string })?.name
        if (name === "QuotaExceededError") throw new Error("the prompt was too long for Gemini Nano. Try shorter voice samples or fewer pins.")
        if (name === "NotSupportedError") throw new Error("Gemini Nano does not support this language yet (it supports English, Japanese, Spanish, German and French).")
        throw error
      } finally {
        session.destroy()
      }
    },
    async unload() {
      for (const session of primed.values()) await session.then((primedSession) => primedSession.destroy()).catch(() => {})
      primed.clear()
    },
  }
}
