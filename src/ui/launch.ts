import { builtinAvailability } from "../llm/builtin.ts"
import { gpuInfo } from "../llm/gpu.ts"
import { MODELS, modelId } from "../llm/models.ts"
import type { Settings } from "../shared/store.ts"

export type LaunchResult = { action: "launch" | "sim" | "cancel"; settings: Settings }

/** The launch dialog: pick an engine and a model, give the model your voice, set how far ahead it writes. */
export function openLaunch(dialog: HTMLDialogElement, settings: Settings): Promise<LaunchResult> {
  const form = dialog.querySelector("form")!
  const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as unknown as T
  const model = field<HTMLSelectElement>("model")
  const voice = field<HTMLTextAreaElement>("voice")
  const followTitle = field<HTMLInputElement>("followTitle")
  const aheadLow = field<HTMLInputElement>("aheadLow")
  const aheadHigh = field<HTMLInputElement>("aheadHigh")
  const aheadUnit = field<HTMLSelectElement>("aheadUnit")
  const delay = field<HTMLInputElement>("delay")
  const anywhere = field<HTMLInputElement>("anywhere")
  const engines = [...form.querySelectorAll<HTMLInputElement>('input[name="engine"]')]
  const gpuNote = dialog.querySelector<HTMLElement>("#gpu-note")!
  const builtinNote = dialog.querySelector<HTMLElement>("#builtin-note")!
  const showRanges = () => {
    field<HTMLOutputElement>("delayOut").value = `${(Number(delay.value) / 1000).toFixed(2)} s`
  }

  model.replaceChildren(
    ...MODELS.map((entry) => {
      const option = new Option(`${entry.base} · ${entry.note}`, entry.base)
      option.dataset.note = entry.note
      return option
    }),
  )
  model.value = settings.model
  voice.value = settings.voice
  followTitle.value = settings.followTitle
  // The range follows the unit: words and sentences each keep their own.
  const ranges = { words: [settings.aheadMin, settings.aheadMax], sentences: [settings.sentencesMin, settings.sentencesMax] }
  const showRange = () => {
    const [low, high] = ranges[aheadUnit.value as "words" | "sentences"]
    const isWords = aheadUnit.value === "words"
    aheadLow.value = String(low)
    aheadHigh.value = String(high)
    aheadLow.max = aheadHigh.max = isWords ? "200" : "8"
  }
  const keepRange = () => {
    const low = Math.max(1, Number(aheadLow.value) || 1)
    ranges[aheadUnit.value as "words" | "sentences"] = [low, Math.max(low, Number(aheadHigh.value) || low)]
  }
  aheadUnit.value = settings.aheadUnit
  showRange()
  aheadLow.oninput = aheadHigh.oninput = keepRange
  aheadUnit.onchange = showRange
  delay.value = String(settings.delay)
  anywhere.checked = settings.anywhere
  for (const radio of engines) radio.checked = radio.value === settings.engine
  showRanges()
  delay.oninput = showRanges
  const syncEngine = () => (model.disabled = engines.find((radio) => radio.checked)?.value !== "webllm")
  for (const radio of engines) radio.onchange = syncEngine
  syncEngine()
  void describeHardware(model, gpuNote, builtinNote, engines)

  const isFlying = settings.mode === "flight"
  dialog.querySelector<HTMLButtonElement>('button[value="sim"]')!.textContent = isFlying ? "save · land in sim" : "save · stay in sim"
  dialog.querySelector<HTMLButtonElement>('button[value="launch"]')!.textContent = isFlying ? "save · keep flying" : "launch"
  dialog.querySelector<HTMLElement>("#launch-title")!.textContent = isFlying ? "flight settings" : "launch"
  dialog.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((button) => (button.onclick = () => dialog.close("cancel")))
  dialog.returnValue = ""
  dialog.showModal()

  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        const action = (dialog.returnValue || "cancel") as LaunchResult["action"]
        const next: Settings = {
          ...settings,
          engine: (engines.find((radio) => radio.checked)?.value as Settings["engine"]) ?? settings.engine,
          model: model.value || settings.model,
          voice: voice.value,
          followTitle: followTitle.value.trim() || "context",
          aheadUnit: aheadUnit.value as Settings["aheadUnit"],
          aheadMin: ranges.words[0],
          aheadMax: ranges.words[1],
          sentencesMin: ranges.sentences[0],
          sentencesMax: ranges.sentences[1],
          delay: Number(delay.value),
          anywhere: anywhere.checked,
        }
        resolve({ action, settings: action === "cancel" ? settings : next })
      },
      { once: true },
    )
  })
}

/** Fills in what this machine can run: the GPU, each model's memory need and whether it is downloaded, and Chrome's own model. */
async function describeHardware(model: HTMLSelectElement, gpuNote: HTMLElement, builtinNote: HTMLElement, engines: HTMLInputElement[]) {
  const [gpu, builtin] = await Promise.all([gpuInfo(), builtinAvailability()])
  builtinNote.textContent =
    builtin === "available" ? "Gemini Nano · ready" : builtin === "unavailable" ? "Gemini Nano · not on this device" : `Gemini Nano · Chrome will download it (${builtin})`
  const builtinRadio = engines.find((radio) => radio.value === "builtin")!
  builtinRadio.disabled = builtin === "unavailable"
  if (!gpu.ok) {
    gpuNote.textContent = gpu.reason
    gpuNote.dataset.bad = ""
    engines.find((radio) => radio.value === "webllm")!.disabled = true
    if (!builtinRadio.disabled) builtinRadio.checked = true
    return
  }
  delete gpuNote.dataset.bad
  gpuNote.textContent = `${gpu.label} · ${gpu.f16 ? "16-bit shaders" : "32-bit shaders (larger downloads)"}. Models download once, then load from disk.`
  try {
    const webllm = await import("@mlc-ai/web-llm")
    for (const option of [...model.options]) {
      const id = modelId(option.value, gpu.f16)
      const record = webllm.prebuiltAppConfig.model_list.find((entry) => entry.model_id === id)
      const cached = await webllm.hasModelInCache(id).catch(() => false)
      const size = record?.vram_required_MB ? `${(record.vram_required_MB / 1024).toFixed(1)} GB` : "?"
      option.textContent = `${option.value} · ${option.dataset.note} · ${size}${cached ? " · downloaded" : ""}`
    }
  } catch (error) {
    console.warn("could not read the model list", error)
  }
}
