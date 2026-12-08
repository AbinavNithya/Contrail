import "@fontsource-variable/jetbrains-mono"
import "./styles.css"
import { createLibrary } from "./context/library.ts"
import { queryOf, type Focus, type Hit } from "./context/search.ts"
import { lastSentence, lastWords, wordCount } from "./context/words.ts"
import { createKnob } from "./editor/knob.ts"
import { createSuggest, MIN_SUMMARY_WORDS, type Job } from "./editor/suggest.ts"
import { createSurface } from "./editor/surface.ts"
import { createRail } from "./focus/rail.ts"
import { createBuiltinEngine } from "./llm/builtin.ts"
import { gpuInfo } from "./llm/gpu.ts"
import { modelId, shortName } from "./llm/models.ts"
import { createOllamaEngine, ollamaScale } from "./llm/ollama.ts"
import { buildPrompt } from "./llm/prompt.ts"
import { createSimEngine } from "./llm/simulated.ts"
import type { Engine, GenerateRequest } from "./llm/types.ts"
import { createWebLLMEngine } from "./llm/webllm.ts"
import { addPin, KEY, load, loadSettings, newId, onStored, save, type Dial, type Pin, type Settings } from "./shared/store.ts"
import { isSoundOn, setSoundOn, startSound } from "./sound/engine.ts"
import { sounds } from "./sound/sounds.ts"
import { createDials } from "./steer/dials.ts"
import { DIMENSIONS, directionsOf, NEUTRAL, samplingOf, type Dimension } from "./steer/dimensions.ts"
import { openFan } from "./steer/fan.ts"
import { createCrosshair } from "./ui/crosshair.ts"
import { createHints } from "./ui/hints.ts"
import { openSettings } from "./ui/settings.ts"
import { createTray, type ModelStatus } from "./ui/tray.ts"

const $ = <T extends Element = HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error(`missing ${selector}`)
  return element
}

const draft = $<HTMLTextAreaElement>("#draft")
const knobElement = $<HTMLButtonElement>("#knob")
const selectionBar = $("#selection-bar")
const summariseButton = $<HTMLButtonElement>('#selection-bar [data-action="summarise"]')
const fanSvg = $<SVGSVGElement>("#fan")
const modeToggle = $<HTMLButtonElement>("#mode-toggle")
const soundToggle = $<HTMLButtonElement>("#sound-toggle")
const isTabView = new URLSearchParams(location.search).get("view") === "tab"
document.documentElement.dataset.view = isTabView ? "tab" : "panel"
$("#expand-button").hidden = isTabView

let settings: Settings = await loadSettings()
let pins: Pin[] = await load<Pin[]>(KEY.pins, [])
let lastFocus: Focus = { hits: [], relevance: new Map(), terms: new Set() }
let lastError: { label: string; text: string; at: number } | undefined
let lastEmpty: { text: string; at: number } | undefined

const sim = createSimEngine()
let engine: Engine | undefined = sim
let flight: Engine | undefined
let modelStatus: ModelStatus = { state: "sim", label: "simulator" }

const tray = createTray($<HTMLOutputElement>("#status"))
const hints = createHints($("#hints"), () => {
  updateSettings({ hints: false })
  requestRender()
})
const crosshair = createCrosshair($("#cursor"))
const surface = createSurface($("#sheet"), $("#mirror"))

const library = createLibrary({
  title: settings.followTitle,
  onChange() {
    rail.renderGroups(library.groups, library.groupId, library.followTitle)
    scheduleFocus()
    requestRender()
  },
})

const rail = createRail(
  {
    groupSelect: $<HTMLSelectElement>("#group-select"),
    groupHint: $("#group-hint"),
    contextSummary: $("#context-summary"),
    sources: $<HTMLOListElement>("#sources"),
    passages: $<HTMLOListElement>("#passages"),
    focusSummary: $("#focus-summary"),
    pins: $<HTMLOListElement>("#pins"),
    pinsSummary: $("#pins-summary"),
  },
  {
    follow(groupId) {
      const group = library.follow(groupId)
      if (group?.title) updateSettings({ followTitle: group.title })
    },
    reveal: (tabId) => void library.reveal(tabId),
    reread: (tabId) => void library.reread(tabId),
    togglePassage(hit: Hit) {
      const existing = pins.find((pin) => pin.text === hit.passage.text)
      if (existing) return void unpin(existing.id)
      sounds.boxCreate(innerWidth * 0.2)
      void addPin({ text: hit.passage.text, kind: "passage", source: hit.passage.title })
    },
    unpin: (id) => void unpin(id),
  },
)

const suggest = createSuggest({
  draft,
  engine: () => engine,
  request: buildRequest,
  settings: () => settings,
  lengthScale: () => samplingOf(dials.dials).length,
  onChange: requestRender,
  onError(message) {
    console.error("generation failed:", message)
    lastError = { label: modelStatus.label, text: humanize(message), at: Date.now() }
    requestRender()
    setTimeout(requestRender, 10_500)
  },
  onTake: () => saveDraftSoon(),
  onEmpty(raw) {
    console.info("the model answered, but nothing usable was left after cleanup. Raw output:\n", raw)
    lastEmpty = {
      text: raw.trim()
        ? `${modelStatus.label} answered, but only with text Contrail had to drop (a copy of your draft, or tags). Press Tab to try again.`
        : `${modelStatus.label} sent back nothing. Press Tab to try again.`,
      at: Date.now(),
    }
    requestRender()
    setTimeout(requestRender, 8_500)
  },
})

const knob = createKnob({
  knob: knobElement,
  surface,
  suggest,
  openFan(center) {
    const available = DIMENSIONS.filter((dimension) => !dials.dials.some((dial) => dial.name === dimension.name))
    const options = [...available.map((dimension) => ({ name: dimension.name, detail: `${dimension.left} ↔ ${dimension.right}` })), { name: "your own…", detail: "name two ends" }]
    return openFan(fanSvg, center, options, (index) => (index < available.length ? addDial(available[index]) : void openAddDial()))
  },
  onDragChange: (isLive) => crosshair.setLive(isLive),
})

const dials = createDials($<HTMLOListElement>("#dials"), (next, isSettled) => {
  $("#dials-hint").hidden = next.length > 0
  requestRender()
  if (!isSettled) return
  void save(KEY.dials, next)
  suggest.refresh()
})

/** Builds what the model is told for the words ahead of `prefix`: your voice, the passages your paragraph pulls in, pins, dials. */
/** How much context each engine gets, and how the prompt is laid out for it. */
function profile() {
  if (engine?.kind === "ollama") {
    const scale = ollamaScale(settings.ollamaContext)
    return { scale, layout: "cached" as const, focusChars: 1600 * Math.min(scale, 2), backgroundChars: 5100 * scale }
  }
  // Gemini Nano re-reads the whole prompt each time and has a small window: about half the context keeps it quick.
  if (engine?.kind === "builtin") return { scale: 0.5, layout: "compact" as const, focusChars: 1600, backgroundChars: 0 }
  return { scale: 1, layout: "compact" as const, focusChars: 3200, backgroundChars: 0 }
}

/** Builds what the model is told for the words ahead of `prefix`: your voice, the passages your paragraph pulls in, pins, dials. */
function buildRequest(prefix: string, suffix: string, job: Job, variation: number): GenerateRequest {
  const { scale, layout, focusChars, backgroundChars } = profile()
  const pinnedPassages = pins.filter((pin) => pin.kind === "passage")
  const pinnedChars = pinnedPassages.reduce((sum, pin) => sum + pin.text.length, 0)
  const background = backgroundChars ? backgroundFor(prefix, backgroundChars) : []
  const exclude = new Set([...pinnedPassages.map((pin) => pin.text), ...background.map((passage) => passage.text)])
  const focus = focusFor(prefix, Math.max(600, focusChars - pinnedChars), exclude)
  showFocus(focus)
  const sampling = samplingOf(dials.dials)
  return buildPrompt({
    prefix,
    suffix,
    voice: settings.voice,
    background,
    passages: [
      ...pinnedPassages.map((pin) => ({ title: pin.source ?? "pinned", text: pin.text })),
      ...focus.hits.map((hit) => ({ title: hit.passage.title, text: hit.passage.text })),
    ],
    pins: pins.filter((pin) => pin.kind !== "passage").map((pin) => (pin.kind === "quote" && pin.source ? `"${pin.text}" (${pin.source})` : pin.text)),
    directions: directionsOf(dials.dials),
    job,
    temperature: Math.min(1.4, sampling.temperature + Math.min(variation, 4) * 0.08),
    scale,
    layout,
  })
}

let backgroundCache: { key: string; passages: { title: string; text: string }[] } | undefined
/**
 * Passages for the draft as a whole, for engines with room for them. Chosen again only when the sources, the pins or
 * the draft (by a couple of hundred words) change, and kept in document order, so this part of the prompt stays the
 * same from one pause to the next and Ollama does not have to read it again.
 */
function backgroundFor(prefix: string, chars: number) {
  const index = library.index
  const key = `${index.size}:${library.totalWords()}:${pins.map((pin) => pin.id).join(",")}:${Math.floor(wordCount(prefix) / 200)}:${chars}`
  if (backgroundCache?.key === key) return backgroundCache.passages
  const query = queryOf([[lastWords(prefix, 1500), 1], ...pins.filter((pin) => pin.kind !== "passage").map((pin): [string, number] => [pin.text, 0.6])])
  const hits = query.size && index.size ? index.focus(query, { budget: chars, perSource: 6, limit: 40 }).hits : []
  const passages = hits
    .map((hit) => hit.passage)
    .sort((a, b) => a.id - b.id)
    .map((passage) => ({ title: passage.title, text: passage.text }))
  backgroundCache = { key, passages }
  return passages
}

function focusFor(prefix: string, budget: number, exclude?: Set<string>): Focus {
  const parts: [string, number][] = [
    [lastWords(prefix, 90), 1],
    [lastSentence(prefix), 1.5],
    ...pins.filter((pin) => pin.kind !== "passage").map((pin): [string, number] => [pin.text, 0.6]),
  ]
  const query = queryOf(parts)
  if (!query.size || !library.index.size) return { hits: [], relevance: new Map(), terms: new Set() }
  return library.index.focus(query, { budget, perSource: 2, limit: 4, exclude })
}

function showFocus(focus: Focus) {
  lastFocus = focus
  rail.renderSources(library.sources(), focus.relevance)
  rail.renderFocus(focus.hits, new Set(pins.filter((pin) => pin.kind === "passage").map((pin) => pin.text)))
  surface.setHighlights(
    pins.filter((pin) => pin.kind !== "passage").map((pin) => pin.text),
    focus.terms,
  )
}

let focusTimer: ReturnType<typeof setTimeout> | undefined
/** The focus monitor follows your writing: a quarter second after you stop, it shows what the paragraph pulls in. */
function scheduleFocus() {
  clearTimeout(focusTimer)
  focusTimer = setTimeout(() => {
    const state = suggest.state()
    const end = state.anchor >= 0 ? (state.rewindFrom ?? state.anchor) : draft.selectionStart
    showFocus(focusFor(draft.value.slice(0, end), 3200))
  }, 250)
}

let frame = 0
function requestRender() {
  frame ||= requestAnimationFrame(() => {
    frame = 0
    render()
  })
}

function render() {
  const state = suggest.state()
  const text = draft.value
  const isActive = state.anchor >= 0 && suggest.isActive()
  surface.render({
    text,
    caret: isActive ? state.anchor : text.length,
    rewindFrom: isActive ? state.rewindFrom : undefined,
    marking: state.marking,
    ghost: isActive ? state.tokens : [],
    taken: state.taken,
    slot: isActive,
  })
  knobElement.hidden = !isActive
  if (isActive) {
    knob.rest()
    knobElement.toggleAttribute("data-generating", state.generating)
    knobElement.style.setProperty("--buffer", String(Math.min(1, state.tokens.length / Math.max(1, state.expected))))
  }
  const isErrorFresh = lastError !== undefined && Date.now() - lastError.at < 10_000
  const isEmptyFresh = lastEmpty !== undefined && Date.now() - lastEmpty.at < 8_000
  const waited = state.since ? performance.now() - state.since : 0
  const isSlowStart = state.generating && state.tokens.length === 0 && waited > 2500
  const notice = $("#notice")
  const message = isErrorFresh
    ? lastError!.text
    : isSlowStart
      ? `${modelStatus.label} is reading the prompt (${Math.round(waited / 1000)} s). The first words can take a while on this machine; lower “ahead” or use fewer sources to speed it up.`
      : isEmptyFresh
        ? lastEmpty!.text
        : ""
  notice.hidden = !message
  notice.textContent = message
  notice.dataset.kind = isErrorFresh ? "error" : "info"
  // Nothing else redraws while a model is still reading its prompt; poll so the wait shows up.
  if (state.generating && state.tokens.length === 0) setTimeout(requestRender, 500)
  tray.render({
    model: isErrorFresh ? { state: "error", label: lastError!.label, text: lastError!.text } : modelStatus,
    streaming: state.generating,
    rate: state.rate,
    ahead: state.tokens.length,
    sources: library.sources().filter((source) => source.status === "ready").length,
    words: library.totalWords(),
    pins: pins.length,
    dials: dials.dials.filter((dial) => Math.abs(dial.value) >= NEUTRAL).length,
    draftWords: wordCount(text),
    take: state.take,
    task: state.task,
  })
  modeToggle.setAttribute("aria-pressed", String(settings.mode === "flight"))
  modeToggle.querySelector("b")!.textContent = settings.mode === "flight" ? "flight" : "sim"
  const caret = draft.selectionEnd
  hints.render({
    enabled: settings.hints,
    selection: document.activeElement === draft && draft.selectionStart !== draft.selectionEnd,
    ghost: isActive && state.tokens.length > 0,
    generating: state.generating,
    task: state.task,
    takes: state.take?.count ?? 0,
    draftEmpty: !text.trim(),
    sim: settings.mode === "sim",
    midParagraph: /\S/.test(text.slice(caret, (text.indexOf("\n", caret) + 1 || text.length + 1) - 1)),
    anywhere: settings.anywhere,
    sources: library.sources().filter((source) => source.status === "ready").length,
    dials: dials.dials.length,
  })
}

/** Sim plays the word chain; flight loads the chosen local model. Nothing is suggested while a model loads. */
async function applyMode() {
  suggest.clear()
  lastError = undefined
  if (settings.mode === "sim") {
    const previous = flight
    flight = undefined
    engine = sim
    modelStatus = { state: "sim", label: "simulator" }
    requestRender()
    await previous?.unload()
    return
  }
  let next: Engine
  let label: string
  if (settings.engine === "builtin") {
    next = createBuiltinEngine()
    label = "Gemini Nano"
  } else if (settings.engine === "ollama") {
    if (!settings.ollamaModel) return failFlight("Ollama", "no model is chosen. Open settings, start Ollama and pick one of its models.")
    next = createOllamaEngine(settings.ollamaUrl, settings.ollamaModel, settings.ollamaContext)
    label = next.label
  } else {
    const gpu = await gpuInfo()
    if (!gpu.ok) return failFlight(shortName(settings.model), gpu.reason)
    label = shortName(settings.model)
    next = createWebLLMEngine(modelId(settings.model, gpu.f16), label)
  }
  const previous = flight
  flight = next
  engine = undefined
  modelStatus = { state: "loading", label, fraction: 0, text: "starting" }
  requestRender()
  await previous?.unload()
  try {
    await next.load((progress) => {
      if (flight !== next) return
      modelStatus = { state: "loading", label, fraction: progress.fraction, text: progress.text }
      requestRender()
    })
    if (flight !== next) return
    engine = next
    modelStatus = { state: "ready", label }
    sounds.pin(innerWidth / 2)
    requestRender()
    suggest.schedule()
  } catch (error) {
    if (flight !== next) return
    await next.unload()
    failFlight(label, error instanceof Error ? error.message : String(error))
  }
}

/** A failed launch lands back in the simulator, with the reason on the status line. */
function failFlight(label: string, reason: string) {
  console.error("flight failed:", reason)
  flight = undefined
  engine = sim
  modelStatus = { state: "sim", label: "simulator" }
  lastError = { label, text: `${label} could not launch: ${humanize(reason)} Back in the simulator.`, at: Date.now() }
  setTimeout(requestRender, 10_500)
  updateSettings({ mode: "sim" })
  sounds.menuFailed(innerWidth / 2)
  requestRender()
}

/** Turns engine errors into something a writer can act on. */
function humanize(message: string) {
  if (/^Ollama/.test(message)) return message.endsWith(".") ? message : `${message}.`
  if (/Failed to fetch|NetworkError|ERR_/i.test(message)) return "the model could not be downloaded (offline, or Hugging Face is blocked on this network)."
  if (/out of memory|OOM|allocate|maxBufferSize|device.*lost/i.test(message)) return "the GPU ran out of memory. Pick a smaller model."
  if (/shader-f16|f16/i.test(message)) return "this GPU lacks 16-bit shaders; Contrail will use a 32-bit build next time."
  return message.endsWith(".") ? message : `${message}.`
}

function updateSettings(patch: Partial<Settings>) {
  const titleChanged = patch.followTitle !== undefined && patch.followTitle !== settings.followTitle
  settings = { ...settings, ...patch }
  void save(KEY.settings, settings)
  if (titleChanged && library.followTitle !== settings.followTitle) library.setTitle(settings.followTitle)
}

async function settingsDialog(intent: "launch" | "edit") {
  const before = settings
  const result = await openSettings($<HTMLDialogElement>("#settings"), settings, intent)
  if (!result.saved) return
  const next = result.settings
  const engineChanged =
    next.mode !== before.mode ||
    next.engine !== before.engine ||
    next.model !== before.model ||
    (next.engine === "ollama" && (next.ollamaModel !== before.ollamaModel || next.ollamaUrl !== before.ollamaUrl || next.ollamaContext !== before.ollamaContext))
  updateSettings(next)
  requestRender()
  if (engineChanged || (next.mode === "flight" && !engine)) await applyMode()
  else suggest.refresh()
}

function addDial(dimension: Dimension) {
  if (dials.dials.some((dial) => dial.name === dimension.name)) return
  const next: Dial[] = [...dials.dials, { id: newId(), ...dimension, value: 0 }]
  dials.render(next)
  $("#dials-hint").hidden = true
  sounds.spawn(innerWidth - 120)
  void save(KEY.dials, next)
}

async function openAddDial() {
  const dialog = $<HTMLDialogElement>("#add-dial")
  const form = dialog.querySelector("form")!
  const presets = $("#dial-presets")
  presets.replaceChildren(
    ...DIMENSIONS.map((dimension, i) => {
      const button = document.createElement("button")
      button.value = `preset:${i}`
      button.innerHTML = `<span></span><small></small>`
      button.querySelector("span")!.textContent = dimension.name
      button.querySelector("small")!.textContent = `${dimension.left} ↔ ${dimension.right}`
      button.title = dimension.about ?? ""
      button.disabled = dials.dials.some((dial) => dial.name === dimension.name)
      return button
    }),
  )
  form.reset()
  dialog.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((button) => (button.onclick = () => dialog.close("")))
  dialog.returnValue = ""
  dialog.showModal()
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }))
  const value = dialog.returnValue
  if (value.startsWith("preset:")) return addDial(DIMENSIONS[Number(value.slice(7))])
  if (value !== "custom") return
  const read = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim()
  const [name, left, right] = [read("name"), read("left"), read("right")]
  if (name && left && right) addDial({ name: name.toLowerCase(), left, right })
}

async function unpin(id: string) {
  const pin = pins.find((candidate) => candidate.id === id)
  sounds.remove(innerWidth * 0.2)
  pins = pins.filter((candidate) => candidate.id !== id)
  await save(KEY.pins, pins)
  if (pin) onPinsChanged()
}

function onPinsChanged() {
  rail.renderPins(pins)
  $("#pins-hint").hidden = pins.length > 0
  showFocus(lastFocus)
  suggest.refresh()
  requestRender()
}

/** The selection grown to whole words, or undefined when nothing is selected. */
function selectedWords() {
  let [start, end] = [draft.selectionStart, draft.selectionEnd]
  if (start === end) return
  const text = draft.value
  while (start > 0 && /\S/.test(text[start - 1]) && /\S/.test(text[start])) start--
  while (end < text.length && /\S/.test(text[end]) && /\S/.test(text[end - 1])) end++
  // Leave out whitespace at either edge, so the replacement sits where the words were.
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return start < end ? { start, end, text: text.slice(start, end) } : undefined
}

/** Pins the selected words, as Alt+P or the selection bar does. */
function pinSelection() {
  const selection = selectedWords()
  if (!selection) return
  sounds.boxCreate(selectionBar.getBoundingClientRect().x || innerWidth / 2)
  selectionBar.hidden = true
  void addPin({ text: selection.text, kind: "phrase", source: "your draft" })
}

/** Rewrites the selected words at about their length (Alt+R), or summarises them to a fifth to a quarter (Alt+S). */
function replaceSelection(task: "rewrite" | "summarise") {
  const selection = selectedWords()
  if (!selection) return
  if (task === "summarise" && wordCount(selection.text) < MIN_SUMMARY_WORDS) return
  sounds.handOff(selectionBar.getBoundingClientRect().x || innerWidth / 2)
  selectionBar.hidden = true
  suggest.replace(task, selection.start, selection.end)
}

function showSelectionBar() {
  const [start, end] = [draft.selectionStart, draft.selectionEnd]
  if (document.activeElement !== draft || end - start < 3 || knob.isDragging()) {
    selectionBar.hidden = true
    return
  }
  const point = surface.pointAt(end, "end")
  if (!point) return
  const isShort = wordCount(draft.value.slice(start, end)) < MIN_SUMMARY_WORDS
  summariseButton.disabled = isShort
  summariseButton.title = isShort ? `Select at least ${MIN_SUMMARY_WORDS} words to summarise` : "Replace with a summary about a fifth to a quarter as long"
  selectionBar.hidden = false
  const width = selectionBar.offsetWidth
  const sheetWidth = $("#sheet").clientWidth
  selectionBar.style.translate = `${Math.max(0, Math.min(point.x + 6, sheetWidth - width))}px ${point.y + 12}px`
}

let draftTimer: ReturnType<typeof setTimeout> | undefined
function saveDraftSoon() {
  clearTimeout(draftTimer)
  draftTimer = setTimeout(() => void save(KEY.draft, draft.value), 500)
}

draft.addEventListener("input", () => {
  saveDraftSoon()
  scheduleFocus()
  requestRender()
})
draft.addEventListener("keydown", (event) => {
  if (!event.altKey || event.ctrlKey || event.metaKey) return
  const actions: Record<string, () => void> = {
    KeyP: pinSelection,
    KeyR: () => replaceSelection("rewrite"),
    KeyS: () => replaceSelection("summarise"),
  }
  const action = actions[event.code]
  if (!action || draft.selectionStart === draft.selectionEnd) return
  event.preventDefault()
  action()
})
document.addEventListener("selectionchange", () => {
  if (document.activeElement !== draft) return
  requestRender()
  showSelectionBar()
  scheduleFocus()
})
draft.addEventListener("blur", () => setTimeout(() => document.activeElement !== draft && (selectionBar.hidden = true), 150))
selectionBar.addEventListener("pointerdown", (event) => event.preventDefault())
selectionBar.addEventListener("click", (event) => {
  const action = (event.target as Element).closest<HTMLButtonElement>("button[data-action]")?.dataset.action
  if (action === "pin") pinSelection()
  if (action === "rewrite" || action === "summarise") replaceSelection(action)
})
addEventListener("resize", requestRender)

modeToggle.addEventListener("click", () => {
  if (settings.mode === "flight") {
    updateSettings({ mode: "sim" })
    void applyMode()
  } else void settingsDialog("launch")
})
$("#settings-button").addEventListener("click", () => void settingsDialog("edit"))
$("#add-dial-button").addEventListener("click", (event) => {
  event.preventDefault()
  void openAddDial()
})
// The FAQ opens in its own tab: links inside the side panel would otherwise try to open in the panel.
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="faq.html"]')
  if (!link) return
  event.preventDefault()
  void chrome.tabs.create({ url: chrome.runtime.getURL(link.getAttribute("href")!) })
})
$("#help-button").addEventListener("click", () => void chrome.tabs.create({ url: chrome.runtime.getURL("faq.html") }))
$("#expand-button").addEventListener("click", () => void chrome.tabs.create({ url: chrome.runtime.getURL("panel.html?view=tab") }))
$("#save-button").addEventListener("click", () => {
  const blob = new Blob([draft.value], { type: "text/markdown" })
  const link = document.createElement("a")
  link.href = URL.createObjectURL(blob)
  link.download = `contrail-draft-${new Date().toISOString().slice(0, 10)}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
})
startSound()
const showSound = () => {
  soundToggle.setAttribute("aria-pressed", String(isSoundOn()))
  soundToggle.querySelector("b")!.textContent = isSoundOn() ? "on" : "off"
}
showSound()
soundToggle.addEventListener("click", () => {
  setSoundOn(!isSoundOn())
  showSound()
})

onStored<Pin[]>(KEY.pins, (next) => {
  const incoming = next ?? []
  if (JSON.stringify(incoming) === JSON.stringify(pins)) return
  pins = incoming
  onPinsChanged()
})
onStored<string>(KEY.draft, (next) => {
  if (next === undefined || next === draft.value || document.hasFocus()) return
  draft.value = next
  suggest.clear()
  requestRender()
})
onStored<Dial[]>(KEY.dials, (next) => {
  if (!next || document.hasFocus() || JSON.stringify(next) === JSON.stringify(dials.dials)) return
  dials.render(next)
  requestRender()
})

draft.value = await load<string>(KEY.draft, "")
draft.setSelectionRange(draft.value.length, draft.value.length)
const storedDials = await load<Dial[]>(KEY.dials, [])
dials.render(storedDials)
$("#dials-hint").hidden = storedDials.length > 0
rail.renderPins(pins)
$("#pins-hint").hidden = pins.length > 0
// The side panel is narrow: fold the rail to its one-line summaries so the page starts near the top.
if (matchMedia("(max-width: 900px)").matches) {
  for (const id of ["#context-block", "#focus-block", "#pins-block"]) $<HTMLDetailsElement>(id).open = false
  $<HTMLDetailsElement>("#steer-block").open = storedDials.length > 0
}
render()
draft.focus()
await library.start()
if (settings.mode === "flight") void applyMode()
