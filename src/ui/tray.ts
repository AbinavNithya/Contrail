/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the Polybar-style status tray. See NOTICE.md. */
export type ModelStatus =
  | { state: "sim"; label: string }
  | { state: "loading"; label: string; fraction: number; text: string }
  | { state: "ready"; label: string }
  | { state: "error"; label: string; text: string }

export type TrayStatus = {
  model: ModelStatus
  streaming: boolean
  rate: number
  ahead: number
  sources: number
  words: number
  pins: number
  dials: number
  draftWords: number
  take: { index: number; count: number } | undefined
  /** What the words ahead are for, when they replace a span instead of continuing. */
  task: "continue" | "rewrite" | "summarise"
}

/** The status line: what the model is doing, what it reads, what steers it, and the draft. Fixed-width readings, so nothing jumps. */
export function createTray(status: HTMLOutputElement) {
  const field = (name: string, abbr: string, title: string, value: string, flags: { hot?: boolean; error?: boolean } = {}) => {
    const span = document.createElement("span")
    span.dataset.field = name
    if (flags.hot) span.dataset.hot = ""
    if (flags.error) span.dataset.error = ""
    const label = document.createElement("abbr")
    label.title = title
    label.textContent = abbr
    const reading = document.createElement("b")
    reading.textContent = value
    span.append(label, reading)
    return span
  }

  return {
    render(state: TrayStatus) {
      const model = state.model
      const modelText =
        model.state === "loading"
          ? `${model.label} ${Math.round(model.fraction * 100)}%`
          : model.state === "error"
            ? `${model.label} failed`
            : model.label
      const modelTitle = model.state === "loading" ? model.text : model.state === "error" ? model.text : `${model.label} · ${model.state}`
      status.replaceChildren(
        field("model", "◉", modelTitle, modelText, { hot: model.state === "loading", error: model.state === "error" }),
        ...(state.task !== "continue"
          ? [field("task", "job", "the grey words will replace the struck-through text: Tab takes them, Esc keeps the original", state.task === "summarise" ? "summary" : "rewrite", { hot: true })]
          : []),
        field("ahead", "ahead", "words written ahead of the caret", state.streaming ? `${state.ahead}▸` : String(state.ahead), { hot: state.streaming }),
        field("rate", "rate", "tokens per second, last stream", state.rate ? `${state.rate.toFixed(0)}/s` : "·"),
        ...(state.take && state.take.count > 1 ? [field("take", "take", "Alt+[ and Alt+] flip through takes", `${state.take.index + 1}/${state.take.count}`)] : []),
        field("context", "ctx", "tabs read in the followed group · their words", `${state.sources}·${compact(state.words)}`),
        field("pins", "pin", "pinned phrases and passages", String(state.pins)),
        field("dials", "dial", "tuned dials", String(state.dials)),
        field("draft", "draft", "words in your draft", compact(state.draftWords)),
      )
      if (model.state === "error") status.title = model.text
      else status.removeAttribute("title")
    },
  }
}

function compact(count: number) {
  if (count >= 1e6) return `${(count / 1e6).toFixed(1)}M`
  if (count >= 1e3) return `${(count / 1e3).toFixed(1)}k`
  return String(count)
}
