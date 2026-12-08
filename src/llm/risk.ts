/**
 * How likely a model is to be too much for this computer. Browsers do not reveal how much graphics memory a machine
 * has, and Chrome reports system memory only up to 8 GB, so this is an estimate from the model's size and what the
 * browser does report; the labels say so.
 */
export type Risk = { level: "ok" | "slow" | "crash"; label: string; detail: string }

/** System memory in GB, as the browser reports it: at most 8 in Chrome, undefined in some browsers. */
const reportedMemory = () => (navigator as Navigator & { deviceMemory?: number }).deviceMemory

/** For models that run on the graphics card in the browser (WebLLM). `megabytes` is the memory the model needs. */
export function webgpuRisk(megabytes: number): Risk {
  const memory = reportedMemory() ?? 8
  // Most laptops share system memory with the graphics chip; a browser tab gets well under half of it.
  const comfortable = memory >= 8 ? 3000 : memory * 1024 * 0.35
  if (megabytes > comfortable * 1.5) {
    return { level: "crash", label: "high risk of crash", detail: "Needs a graphics card with about 6 GB of its own memory. On most laptops the tab will run out of memory and close." }
  }
  if (megabytes > comfortable) return { level: "slow", label: "heavy", detail: "Runs on a good graphics card; on a laptop without one it may be slow or close the tab." }
  return { level: "ok", label: "", detail: "" }
}

/** For models Ollama runs in the computer's own memory. `bytes` is the model's size on disk, close to what it needs to run. */
export function ollamaRisk(bytes: number, context: number): Risk {
  const gigabytes = bytes / 1024 ** 3 + context / 16384 // a bigger window needs more memory for the prompt
  const memory = reportedMemory()
  // Chrome reports 8 for any machine with 8 GB or more. Most of those have 16 GB, about 10 of it free with a browser
  // open, so that is the estimate; a machine that reports less gets its own figure.
  const budget = memory === undefined || memory >= 8 ? 10 : memory
  if (gigabytes > budget * 0.75) {
    return {
      level: "crash",
      label: "high risk of crash",
      detail: `Needs about ${Math.ceil(gigabytes + 2)} GB of memory. On a 16 GB computer with a browser open it will likely stall or crash; it suits 32 GB, or a graphics card with that much memory.`,
    }
  }
  if (gigabytes > budget * 0.45) return { level: "slow", label: "may be slow", detail: "Fits in 16 GB of memory, but without a graphics card each suggestion takes several seconds." }
  return { level: "ok", label: "", detail: "" }
}

export const formatBytes = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`)
