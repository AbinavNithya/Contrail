/** One request to write ahead: what the model is told, and how freely it may sample. */
export type GenerateRequest = {
  system: string
  user: string
  temperature: number
  maxTokens: number
}

export type LoadProgress = { fraction: number; text: string }

/**
 * A source of words ahead. Simulated and local engines are interchangeable: each streams text deltas
 * as an async iterable and stops when `signal` aborts.
 */
export type Engine = {
  readonly kind: "sim" | "webllm" | "builtin" | "ollama"
  readonly label: string
  load(onProgress: (progress: LoadProgress) => void): Promise<void>
  stream(request: GenerateRequest, signal: AbortSignal): AsyncIterable<string>
  unload(): Promise<void>
}
