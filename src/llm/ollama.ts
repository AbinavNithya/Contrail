import type { Engine, GenerateRequest } from "./types.ts"

/**
 * Ollama runs models as a separate program on this computer, outside the browser, so it can run far bigger models
 * with far bigger context windows than WebGPU allows, and it keeps the start of a prompt it has already read: a long,
 * steady prompt costs little on the next pause. Contrail talks to it over its local HTTP API.
 */

export type OllamaModel = { name: string; bytes: number; parameters?: string; family?: string }
export type OllamaStatus =
  | { ok: true; version: string; models: OllamaModel[] }
  | { ok: false; problem: "offline" | "blocked" | "error"; message: string }

const ACCESS_RULE_ID = 1

/**
 * Ollama refuses requests whose Origin it does not know, and browser extensions are not on its list unless the user
 * sets OLLAMA_ORIGINS. Contrail's own requests to the Ollama address go out without an Origin header instead, the
 * way a command-line tool's do. The rule touches only requests to that address.
 */
export async function allowOllama(url: string) {
  const origin = new URL(url).origin
  const hosts = new Set([origin])
  // localhost and 127.0.0.1 are the same server; a request may use either.
  if (/\/\/localhost(:|$)/.test(origin)) hosts.add(origin.replace("localhost", "127.0.0.1"))
  if (/\/\/127\.0\.0\.1(:|$)/.test(origin)) hosts.add(origin.replace("127.0.0.1", "localhost"))
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [...hosts].map((_, i) => ACCESS_RULE_ID + i),
    addRules: [...hosts].map((host, i) => ({
      id: ACCESS_RULE_ID + i,
      priority: 1,
      action: {
        type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
        requestHeaders: [{ header: "origin", operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE }],
      },
      condition: {
        urlFilter: `|${host}/api/`,
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: [chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST, chrome.declarativeNetRequest.ResourceType.OTHER],
      },
    })),
  })
}

export async function ollamaStatus(url: string): Promise<OllamaStatus> {
  try {
    await allowOllama(url)
  } catch (error) {
    console.warn("could not set the Ollama access rule", error)
  }
  try {
    const version = await fetch(new URL("/api/version", url), { signal: AbortSignal.timeout(2500) })
    if (version.status === 403) return blocked()
    if (!version.ok) return { ok: false, problem: "error", message: `Ollama answered ${version.status}.` }
    const tags = await fetch(new URL("/api/tags", url), { signal: AbortSignal.timeout(4000) })
    if (tags.status === 403) return blocked()
    const list = (await tags.json()) as { models?: { name: string; size: number; details?: { parameter_size?: string; family?: string } }[] }
    return {
      ok: true,
      version: ((await version.json()) as { version?: string }).version ?? "?",
      models: (list.models ?? [])
        .map((model) => ({ name: model.name, bytes: model.size, parameters: model.details?.parameter_size, family: model.details?.family }))
        .sort((a, b) => a.bytes - b.bytes),
    }
  } catch (error) {
    if (error instanceof TypeError || (error as Error)?.name === "TimeoutError") {
      return { ok: false, problem: "offline", message: `Ollama is not running at ${url}. Install it from ollama.com, start it, then pull a model, for example: ollama pull qwen3.5:4b` }
    }
    return { ok: false, problem: "error", message: error instanceof Error ? error.message : String(error) }
  }

  function blocked(): OllamaStatus {
    return {
      ok: false,
      problem: "blocked",
      message: 'Ollama refused Contrail. Set the environment variable OLLAMA_ORIGINS to "chrome-extension://*", then restart Ollama.',
    }
  }
}

export function createOllamaEngine(url: string, model: string, context: number): Engine {
  let think: boolean | "low" | undefined
  let window = context

  async function post(path: string, body: unknown, signal?: AbortSignal) {
    const response = await fetch(new URL(path, url), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal })
    if (response.status === 403) throw new Error('Ollama refused Contrail. Set OLLAMA_ORIGINS to "chrome-extension://*" and restart Ollama.')
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      throw new Error(`Ollama: ${(JSON.parse(detail || "{}") as { error?: string }).error ?? `${response.status} ${response.statusText}`}`)
    }
    return response
  }

  return {
    kind: "ollama",
    label: model.replace(/:latest$/, ""),
    async load(onProgress) {
      onProgress({ fraction: 0.02, text: "looking for Ollama" })
      const status = await ollamaStatus(url)
      if (!status.ok) throw new OllamaError(status.message)
      if (!status.models.some((candidate) => candidate.name === model)) {
        throw new OllamaError(`Ollama has no model called ${model}. Run: ollama pull ${model.replace(/:latest$/, "")}`)
      }
      onProgress({ fraction: 0.05, text: "asking Ollama about the model" })
      const info = (await (await post("/api/show", { model })).json()) as { capabilities?: string[]; model_info?: Record<string, unknown>; details?: { family?: string } }
      // Thinking models would spend the whole budget thinking out loud: switch it off, or as low as the model allows.
      if (info.capabilities?.includes("thinking")) think = /gpt-?oss/i.test(model + (info.details?.family ?? "")) ? "low" : false
      const trained = Object.entries(info.model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1]
      if (typeof trained === "number") window = Math.min(context, trained)
      onProgress({ fraction: 0.2, text: "loading the model into memory (the first time can take a minute)" })
      await post("/api/generate", { model, prompt: "", keep_alive: "30m", options: { num_ctx: window } })
      onProgress({ fraction: 1, text: "ready" })
    },
    async *stream(request: GenerateRequest, signal: AbortSignal) {
      const response = await post(
        "/api/chat",
        {
          model,
          stream: true,
          keep_alive: "30m",
          ...(think !== undefined ? { think } : {}),
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          options: { temperature: request.temperature, top_p: 0.92, repeat_penalty: 1.08, num_predict: request.maxTokens, num_ctx: window },
        },
        signal,
      )
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      let buffered = ""
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read()
          if (done) break
          buffered += value
          const lines = buffered.split("\n")
          buffered = lines.pop() ?? ""
          for (const line of lines) {
            if (!line.trim()) continue
            const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string; done?: boolean }
            if (chunk.error) throw new Error(`Ollama: ${chunk.error}`)
            if (chunk.message?.content) yield chunk.message.content
            if (chunk.done) return
          }
        }
      } finally {
        // Closing the connection is how Ollama is told to stop generating.
        await reader.cancel().catch(() => {})
      }
    },
    async unload() {},
  }
}

/** An error whose message is already written for the person reading it. */
export class OllamaError extends Error {}

/** How many prompt characters fit Ollama's window, as a multiple of the 4k-token browser budget. */
export function ollamaScale(context: number) {
  return Math.max(1, Math.min(8, (context / 4096) * 0.85))
}
