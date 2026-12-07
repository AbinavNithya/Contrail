import type { WebWorkerMLCEngine } from "@mlc-ai/web-llm"
import { isThinkingModel } from "./models.ts"
import type { Engine, GenerateRequest } from "./types.ts"

/**
 * An open model compiled for WebGPU by WebLLM, running in a worker. Weights download once from Hugging Face
 * and are cached by the browser; after that it starts from disk and works offline.
 */
export function createWebLLMEngine(id: string, label: string): Engine {
  let engine: WebWorkerMLCEngine | undefined
  let worker: Worker | undefined
  /** WebLLM runs one generation at a time; each waits for the one before to wind down. */
  let queue: Promise<void> = Promise.resolve()

  return {
    kind: "webllm",
    label,
    async load(onProgress) {
      const webllm = await import("@mlc-ai/web-llm")
      worker = new Worker(new URL("./webllm-worker.ts", import.meta.url), { type: "module" })
      engine = await webllm.CreateWebWorkerMLCEngine(worker, id, {
        initProgressCallback: (report) => onProgress({ fraction: report.progress, text: report.text }),
      })
    },
    async *stream(request: GenerateRequest, signal: AbortSignal) {
      if (!engine) throw new Error("the model is not loaded")
      const previous = queue
      let release = () => {}
      queue = new Promise((resolve) => (release = resolve))
      await previous
      let finished = false
      const interrupt = () => engine?.interruptGenerate()
      try {
        if (signal.aborted) return
        signal.addEventListener("abort", interrupt, { once: true })
        const chunks = await engine.chat.completions.create({
          stream: true,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          temperature: request.temperature,
          top_p: 0.92,
          max_tokens: request.maxTokens,
          frequency_penalty: 0.35,
          presence_penalty: 0.15,
          ...(isThinkingModel(id) ? { extra_body: { enable_thinking: false } } : {}),
        })
        for await (const chunk of chunks) {
          if (signal.aborted) break
          const delta = chunk.choices[0]?.delta?.content
          if (delta) yield delta
        }
        finished = !signal.aborted
      } finally {
        signal.removeEventListener("abort", interrupt)
        if (!finished) interrupt()
        release()
      }
    },
    async unload() {
      await engine?.unload().catch(() => {})
      worker?.terminate()
      engine = undefined
      worker = undefined
    },
  }
}
