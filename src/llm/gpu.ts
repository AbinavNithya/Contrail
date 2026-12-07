export type GpuInfo = { ok: true; f16: boolean; label: string; maxBufferMB: number } | { ok: false; reason: string }

let cached: Promise<GpuInfo> | undefined

/** Whether this browser can run WebLLM, and with which shader precision. */
export function gpuInfo(): Promise<GpuInfo> {
  cached ??= probe()
  return cached
}

async function probe(): Promise<GpuInfo> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(options?: object): Promise<GpuAdapter | null> } }).gpu
  if (!gpu) return { ok: false, reason: "WebGPU is not available in this browser. Use Chrome 113 or later on desktop." }
  try {
    const adapter = (await gpu.requestAdapter({ powerPreference: "high-performance" })) ?? (await gpu.requestAdapter())
    if (!adapter) return { ok: false, reason: "No GPU adapter was found. Check chrome://gpu: WebGPU may be blocked for this graphics card." }
    const info = adapter.info ?? {}
    const label = [info.vendor, info.architecture || info.description].filter(Boolean).join(" ") || "GPU"
    return { ok: true, f16: adapter.features.has("shader-f16"), label, maxBufferMB: Math.round(adapter.limits.maxBufferSize / 2 ** 20) }
  } catch (error) {
    return { ok: false, reason: `WebGPU failed: ${error instanceof Error ? error.message : error}` }
  }
}

type GpuAdapter = {
  features: Set<string>
  limits: { maxBufferSize: number }
  info?: { vendor?: string; architecture?: string; description?: string }
}
