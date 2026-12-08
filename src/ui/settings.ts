import { builtinAvailability } from "../llm/builtin.ts"
import { gpuInfo } from "../llm/gpu.ts"
import { MODELS, modelId, shortName } from "../llm/models.ts"
import { ollamaStatus, type OllamaModel, type OllamaStatus } from "../llm/ollama.ts"
import { formatBytes, ollamaRisk, webgpuRisk, type Risk } from "../llm/risk.ts"
import { DEFAULT_SETTINGS, type Settings } from "../shared/store.ts"

type Choice = "sim" | Settings["engine"]
export type SettingsResult = { saved: boolean; settings: Settings }

/**
 * The settings dialog, in four steps: where the words come from, how much it writes and when, your voice, and the
 * tabs it reads. Picking the simulator lands; picking a real engine flies. `intent` "launch" preselects the engine
 * you last flew with, for the mode button; "edit" shows what is running now.
 */
export function openSettings(dialog: HTMLDialogElement, settings: Settings, intent: "launch" | "edit"): Promise<SettingsResult> {
  const form = dialog.querySelector("form")!
  const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as unknown as T
  const choices = [...form.querySelectorAll<HTMLInputElement>('input[name="engine"]')]
  const panels = [...form.querySelectorAll<HTMLElement>(".engine-panel")]
  const voice = field<HTMLTextAreaElement>("voice")
  const followTitle = field<HTMLInputElement>("followTitle")
  const aheadLow = field<HTMLInputElement>("aheadLow")
  const aheadHigh = field<HTMLInputElement>("aheadHigh")
  const aheadUnit = field<HTMLSelectElement>("aheadUnit")
  const delay = field<HTMLInputElement>("delay")
  const anywhere = field<HTMLInputElement>("anywhere")
  const hints = field<HTMLInputElement>("hints")
  const ollamaUrl = field<HTMLInputElement>("ollamaUrl")
  const ollamaContext = field<HTMLSelectElement>("ollamaContext")
  const webllmList = dialog.querySelector<HTMLElement>("#webllm-models")!
  const ollamaList = dialog.querySelector<HTMLElement>("#ollama-models")!
  const ollamaNote = dialog.querySelector<HTMLElement>("#ollama-note")!
  const saveButton = dialog.querySelector<HTMLButtonElement>("#save-settings")!
  const aheadHint = dialog.querySelector<HTMLElement>("#ahead-hint")!

  const chosen = (): Choice => (choices.find((radio) => radio.checked)?.value as Choice) ?? "sim"
  const picked = (list: HTMLElement) => list.querySelector<HTMLInputElement>("input:checked")?.value

  // The range follows the unit: words and sentences each keep their own.
  let ranges = { words: [settings.aheadMin, settings.aheadMax], sentences: [settings.sentencesMin, settings.sentencesMax] }
  const showRange = () => {
    const unit = aheadUnit.value as "words" | "sentences"
    const [low, high] = ranges[unit]
    aheadLow.value = String(low)
    aheadHigh.value = String(high)
    aheadLow.max = aheadHigh.max = unit === "words" ? "200" : "8"
    aheadHint.textContent =
      unit === "words"
        ? "Each suggestion stops at the first sentence end inside this range, so it never ends mid-thought."
        : "Each suggestion asks for this many sentences and stops after the higher number."
  }
  const keepRange = () => {
    const low = Math.max(1, Number(aheadLow.value) || 1)
    ranges[aheadUnit.value as "words" | "sentences"] = [low, Math.max(low, Number(aheadHigh.value) || low)]
  }
  const showDelay = () => (field<HTMLOutputElement>("delayOut").value = `${(Number(delay.value) / 1000).toFixed(2)} s`)

  /** Puts `values` into the form. Engine and model lists are filled separately, as the hardware checks come back. */
  const fill = (values: Settings) => {
    ranges = { words: [values.aheadMin, values.aheadMax], sentences: [values.sentencesMin, values.sentencesMax] }
    aheadUnit.value = values.aheadUnit
    showRange()
    delay.value = String(values.delay)
    showDelay()
    anywhere.checked = values.anywhere
    hints.checked = values.hints
    ollamaUrl.value = values.ollamaUrl
    ollamaContext.value = String(values.ollamaContext)
  }

  fill(settings)
  voice.value = settings.voice
  followTitle.value = settings.followTitle
  aheadLow.oninput = aheadHigh.oninput = keepRange
  aheadUnit.onchange = showRange
  delay.oninput = showDelay

  const start: Choice = settings.mode === "flight" || intent === "launch" ? settings.engine : "sim"
  for (const radio of choices) radio.checked = radio.value === start

  // WebLLM: one row per model, filled in with its size and risk once the GPU has been asked.
  webllmList.replaceChildren(...MODELS.map((entry) => modelRow("model", entry.base, shortName(entry.base), entry.note)))
  check(webllmList, settings.model)

  // Ollama: rows come from whatever models the person has pulled.
  let ollama: OllamaStatus | undefined
  let checking: Promise<void> | undefined
  const checkOllama = () => {
    const url = ollamaUrl.value.trim() || DEFAULT_SETTINGS.ollamaUrl
    ollamaNote.textContent = `looking for Ollama at ${url}…`
    delete ollamaNote.dataset.bad
    const run = (checking = ollamaStatus(url).then((status) => {
      if (checking !== run) return
      ollama = status
      showOllama(picked(ollamaList) || settings.ollamaModel)
    }))
    return run
  }
  const showOllama = (selected: string) => {
    if (!ollama) return
    if (!ollama.ok) {
      ollamaNote.textContent = ollama.message
      ollamaNote.dataset.bad = ""
      ollamaList.replaceChildren()
    } else if (!ollama.models.length) {
      ollamaNote.textContent = `Ollama ${ollama.version} is running but has no models yet. In a terminal, run: ollama pull qwen3.5:4b`
      ollamaNote.dataset.bad = ""
      ollamaList.replaceChildren()
    } else {
      const count = ollama.models.length
      ollamaNote.textContent = `Ollama ${ollama.version} · ${count} model${count === 1 ? "" : "s"} on this computer.`
      ollamaList.replaceChildren(...ollama.models.map((model) => modelRow("ollamaModel", model.name, model.name.replace(/:latest$/, ""), describeOllama(model))))
      showOllamaRisks()
      const fallback = ollama.models.find((model) => ollamaRisk(model.bytes, Number(ollamaContext.value)).level !== "crash") ?? ollama.models[0]
      check(ollamaList, ollama.models.some((model) => model.name === selected) ? selected : fallback.name)
    }
    syncSave()
  }
  const showOllamaRisks = () => {
    if (!ollama?.ok) return
    for (const model of ollama.models) {
      const row = ollamaList.querySelector<HTMLElement>(`[data-value="${CSS.escape(model.name)}"]`)
      if (row) showRisk(row, formatBytes(model.bytes), ollamaRisk(model.bytes, Number(ollamaContext.value)))
    }
  }
  dialog.querySelector<HTMLButtonElement>("#ollama-check")!.onclick = () => void checkOllama()
  ollamaUrl.onchange = () => void checkOllama()
  ollamaContext.onchange = showOllamaRisks
  ollamaList.onchange = syncSave

  const showPanel = () => {
    const choice = chosen()
    for (const panel of panels) panel.hidden = panel.dataset.engine !== choice
    if (choice === "ollama" && !checking) void checkOllama()
    syncSave()
  }
  for (const radio of choices) radio.onchange = showPanel

  function syncSave() {
    const choice = chosen()
    const ollamaReady = choice !== "ollama" || !ollama || (ollama.ok && Boolean(picked(ollamaList)))
    saveButton.disabled = !ollamaReady
    saveButton.title = ollamaReady ? "" : "Ollama needs to be running with at least one model"
    saveButton.textContent = choice === "sim" ? (settings.mode === "flight" ? "save · land" : "save") : settings.mode === "flight" ? "save" : "save · launch"
  }

  dialog.querySelector<HTMLButtonElement>("#reset-settings")!.onclick = () => {
    fill(DEFAULT_SETTINGS)
    check(webllmList, DEFAULT_SETTINGS.model)
  }
  dialog.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((button) => (button.onclick = () => dialog.close("cancel")))

  showPanel()
  void describeHardware(dialog, choices, webllmList).then(showPanel)
  dialog.returnValue = ""
  dialog.showModal()

  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        if (dialog.returnValue !== "save") return resolve({ saved: false, settings })
        const choice = chosen()
        resolve({
          saved: true,
          settings: {
            ...settings,
            mode: choice === "sim" ? "sim" : "flight",
            engine: choice === "sim" ? settings.engine : choice,
            model: picked(webllmList) ?? settings.model,
            ollamaModel: picked(ollamaList) ?? settings.ollamaModel,
            ollamaUrl: ollamaUrl.value.trim().replace(/\/+$/, "") || DEFAULT_SETTINGS.ollamaUrl,
            ollamaContext: Number(ollamaContext.value),
            voice: voice.value,
            followTitle: followTitle.value.trim() || "context",
            aheadUnit: aheadUnit.value as Settings["aheadUnit"],
            aheadMin: ranges.words[0],
            aheadMax: ranges.words[1],
            sentencesMin: ranges.sentences[0],
            sentencesMax: ranges.sentences[1],
            delay: Number(delay.value),
            anywhere: anywhere.checked,
            hints: hints.checked,
          },
        })
      },
      { once: true },
    )
  })
}

/** One selectable model: its name, a short description, then its size and a risk badge once known. */
function modelRow(group: string, value: string, name: string, note: string) {
  const row = document.createElement("label")
  row.className = "model"
  row.dataset.value = value
  row.innerHTML = `<input type="radio" /><b></b><small class="about"></small><small class="size"></small><span class="risk" hidden></span>`
  const input = row.querySelector("input")!
  input.name = group
  input.value = value
  row.querySelector("b")!.textContent = name
  row.querySelector(".about")!.textContent = note
  return row
}

function check(list: HTMLElement, value: string) {
  for (const input of list.querySelectorAll<HTMLInputElement>("input")) input.checked = input.value === value
}

function showRisk(row: HTMLElement, size: string, risk: Risk) {
  row.querySelector(".size")!.textContent = size
  const badge = row.querySelector<HTMLElement>(".risk")!
  badge.hidden = risk.level === "ok"
  badge.dataset.level = risk.level
  badge.textContent = risk.label
  row.title = risk.detail
}

function describeOllama(model: OllamaModel) {
  return [model.parameters, model.family].filter(Boolean).join(" · ")
}

/** Fills in what this machine can run: the GPU, each model's size, risk and whether it is downloaded, and Chrome's own model. */
async function describeHardware(dialog: HTMLDialogElement, choices: HTMLInputElement[], webllmList: HTMLElement) {
  const gpuNote = dialog.querySelector<HTMLElement>("#gpu-note")!
  const builtinNote = dialog.querySelector<HTMLElement>("#builtin-note")!
  const builtinDetail = dialog.querySelector<HTMLElement>("#builtin-detail")!
  const radio = (value: Choice) => choices.find((choice) => choice.value === value)!
  const [gpu, builtin] = await Promise.all([gpuInfo(), builtinAvailability()])

  const builtinText = {
    available: ["Gemini Nano, ready on this device.", "Ready. Chrome keeps the model; Contrail downloads nothing."],
    downloadable: ["Gemini Nano, downloaded by Chrome itself.", "Chrome will download Gemini Nano (about 4 GB) the first time you launch. It needs about 22 GB free on disk."],
    downloading: ["Gemini Nano, downloading now.", "Chrome is downloading Gemini Nano. Launch when it finishes, or launch now and wait."],
    unavailable: [
      "Not available in this browser.",
      "This browser does not offer Gemini Nano. Brave, Edge and other Chromium browsers do not ship it, and Chrome needs a recent version on a supported computer. Ollama works in all of them.",
    ],
  }[builtin]
  builtinNote.textContent = builtinText[0]
  builtinDetail.textContent = builtinText[1]
  radio("builtin").disabled = builtin === "unavailable"

  if (!gpu.ok) {
    gpuNote.textContent = gpu.reason
    gpuNote.dataset.bad = ""
    radio("webllm").disabled = true
  } else {
    delete gpuNote.dataset.bad
    gpuNote.textContent = `${gpu.label} · ${gpu.f16 ? "16-bit shaders" : "32-bit shaders, so downloads are larger"}. Models download once, then load from disk. Sizes are the memory each needs.`
  }
  // A disabled engine cannot stay picked: fall back to the simulator.
  const current = choices.find((choice) => choice.checked)
  if (current?.disabled) radio("sim").checked = true
  if (!gpu.ok) return

  try {
    const webllm = await import("@mlc-ai/web-llm")
    for (const row of webllmList.querySelectorAll<HTMLElement>(".model")) {
      const id = modelId(row.dataset.value!, gpu.f16)
      const record = webllm.prebuiltAppConfig.model_list.find((entry) => entry.model_id === id)
      const cached = await webllm.hasModelInCache(id).catch(() => false)
      const megabytes = record?.vram_required_MB ?? 0
      showRisk(row, megabytes ? `${(megabytes / 1024).toFixed(1)} GB${cached ? " · downloaded" : ""}` : "?", megabytes ? webgpuRisk(megabytes) : { level: "ok", label: "", detail: "" })
    }
  } catch (error) {
    console.warn("could not read the model list", error)
  }
}
