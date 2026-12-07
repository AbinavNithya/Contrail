/** The WebLLM models offered in the launch dialog: chosen for prose, ordered from light to heavy. */
export const MODELS = [
  { base: "SmolLM2-360M-Instruct", note: "tiny · runs anywhere · rough prose" },
  { base: "Qwen3-1.7B", note: "light · quick" },
  { base: "Llama-3.2-3B-Instruct", note: "balanced · the default" },
  { base: "gemma-4-E2B-it", note: "natural, human-sounding prose" },
  { base: "Qwen3.5-4B", note: "strong all-rounder" },
  { base: "Llama-3.1-8B-Instruct", note: "best writing · needs a 6 GB GPU" },
] as const

/** The prebuilt id for `base`: 16-bit shaders where the GPU has them, else the larger 32-bit build. */
export function modelId(base: string, hasF16: boolean) {
  return `${base}-${hasF16 ? "q4f16_1" : "q4f32_1"}-MLC`
}

export const shortName = (base: string) => base.replace(/-Instruct$|-it$/i, "")

/** Qwen3 models think out loud unless told not to. */
export const isThinkingModel = (id: string) => /^qwen3/i.test(id)
