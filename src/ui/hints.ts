/** The strip above the status bar: the few shortcuts that fit what you are doing right now. */

export type HintContext = {
  enabled: boolean
  /** Words are selected in the draft. */
  selection: boolean
  /** Grey words are showing ahead of the caret. */
  ghost: boolean
  generating: boolean
  task: "continue" | "rewrite" | "summarise"
  takes: number
  draftEmpty: boolean
  sim: boolean
  /** The caret sits before more text in its paragraph, where Contrail waits unless asked. */
  midParagraph: boolean
  anywhere: boolean
  sources: number
  dials: number
}

type Hint = [keys: string[], text: string]

function hintsFor(context: HintContext): Hint[] {
  if (context.selection) {
    return [
      [["Alt", "P"], "pin"],
      [["Alt", "R"], "rewrite, about as long"],
      [["Alt", "S"], "summarise to a quarter"],
    ]
  }
  if (context.ghost && context.task !== "continue") {
    return [
      [["Tab"], `use the ${context.task === "summarise" ? "summary" : "rewrite"}`],
      [["Alt", "]"], "another take"],
      [["Esc"], "keep the original"],
    ]
  }
  if (context.ghost) {
    return [
      [["Tab"], "take all"],
      [["Alt", "→"], "one word"],
      [[], "drag the knob to take some"],
      [["Alt", "]"], context.takes > 1 ? "next take" : "another take"],
      ...(context.takes > 1 ? [[["Alt", "["], "previous"] as Hint] : []),
      [["Esc"], "dismiss"],
    ]
  }
  if (context.generating) return [[[], "keep typing to cancel"], [["Esc"], "stop"]]
  if (context.draftEmpty) {
    return [
      [[], "start typing, then pause"],
      ...(context.sources === 0 ? [[[], "group tabs to give it sources"] as Hint] : []),
      ...(context.sim ? [[[], "press mode to launch a real model"] as Hint] : []),
    ]
  }
  if (context.midParagraph && !context.anywhere) {
    return [
      [["Alt", "\\"], "suggest here"],
      [["Alt", "←"], "rewind a word and rewrite"],
    ]
  }
  return [
    [["Tab"], "ask now"],
    [["Alt", "←"], "rewind a word and rewrite"],
    [[], "select words to pin, rewrite or summarise"],
    ...(context.dials === 0 ? [[[], "+ dial to steer"] as Hint] : []),
    ...(context.sim ? [[[], "simulator: press mode to launch a model"] as Hint] : []),
  ]
}

export function createHints(strip: HTMLElement, onHide: () => void) {
  let last = ""
  const list = document.createElement("span")
  list.className = "list"
  const help = document.createElement("a")
  help.href = "faq.html"
  help.textContent = "help"
  help.title = "how Contrail works: the knob, the dials, the engines"
  const hide = document.createElement("button")
  hide.type = "button"
  hide.textContent = "×"
  hide.title = "hide hints (turn them back on in settings)"
  hide.setAttribute("aria-label", "hide hints")
  hide.onclick = onHide
  strip.replaceChildren(list, help, hide)

  return {
    render(context: HintContext) {
      strip.hidden = !context.enabled
      if (!context.enabled) return
      const hints = hintsFor(context)
      const key = JSON.stringify(hints)
      if (key === last) return
      last = key
      list.replaceChildren(
        ...hints.map(([keys, text]) => {
          const item = document.createElement("span")
          for (const name of keys) {
            const kbd = document.createElement("kbd")
            kbd.textContent = name
            item.append(kbd)
          }
          item.append(document.createTextNode(text))
          return item
        }),
      )
    },
  }
}
