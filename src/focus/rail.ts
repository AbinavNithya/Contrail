/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the focus monitor and its ten-step meters. See NOTICE.md. */
import type { GroupOption, Source } from "../context/library.ts"
import type { Hit } from "../context/search.ts"
import { head } from "../context/words.ts"
import type { Pin } from "../shared/store.ts"

type Elements = {
  groupSelect: HTMLSelectElement
  groupHint: HTMLElement
  contextSummary: HTMLElement
  sources: HTMLOListElement
  passages: HTMLOListElement
  focusSummary: HTMLElement
  pins: HTMLOListElement
  pinsSummary: HTMLElement
}

type Actions = {
  follow(groupId: number): void
  reveal(tabId: number): void
  reread(tabId: number): void
  togglePassage(hit: Hit): void
  unpin(id: string): void
}

const COLORS: Record<string, string> = {
  grey: "#9aa0a6",
  blue: "#8ab4f8",
  red: "#f28b82",
  yellow: "#fdd663",
  green: "#81c995",
  pink: "#ff8bcb",
  purple: "#c58af9",
  cyan: "#78d9ec",
  orange: "#fcad70",
}

/**
 * The focus monitor: which tabs the paragraph you are writing pulls on, the passages it pulls in, and what is pinned.
 * Meters light from the text outward; a segment turning on or off flashes orange, then fades to its new state.
 */
export function createRail(elements: Elements, actions: Actions) {
  const lit = new Map<string, number>()
  // Clicking in the rail must not pull focus out of the draft, or the model would stop writing ahead.
  for (const list of [elements.sources, elements.passages, elements.pins]) {
    list.addEventListener("pointerdown", (event) => event.pointerType === "mouse" && event.preventDefault())
  }

  elements.groupSelect.addEventListener("change", () => actions.follow(Number(elements.groupSelect.value)))

  function meter(key: string, value: number) {
    const element = document.createElement("span")
    element.className = "meter"
    const count = Math.round(Math.max(0, Math.min(1, value)) * 10)
    const before = lit.get(key) ?? 0
    lit.set(key, count)
    for (let i = 0; i < 10; i++) {
      const segment = document.createElement("i")
      if (i < count) segment.dataset.on = ""
      if (i < count && i >= before) segment.dataset.gained = ""
      if (i >= count && i < before) segment.dataset.lost = ""
      element.append(segment)
    }
    if (count !== before) {
      requestAnimationFrame(() =>
        setTimeout(() => {
          for (const segment of element.querySelectorAll("i")) segment.removeAttribute("data-gained"), segment.removeAttribute("data-lost")
        }, 40),
      )
    }
    return element
  }

  return {
    renderGroups(groups: GroupOption[], groupId: number, followTitle: string) {
      const options = [new Option("no group", "-1")]
      for (const group of groups) {
        const name = group.title || `untitled ${group.color} group`
        const label = `${name} · ${group.tabs} tab${group.tabs === 1 ? "" : "s"}${group.isCurrentWindow ? "" : " · other window"}`
        const option = new Option(label, String(group.id))
        option.style.color = COLORS[group.color] ?? "inherit"
        options.push(option)
      }
      elements.groupSelect.replaceChildren(...options)
      elements.groupSelect.value = String(groupId)
      const group = groups.find((candidate) => candidate.id === groupId)
      elements.groupSelect.style.color = group ? (COLORS[group.color] ?? "") : ""
      elements.groupHint.hidden = groupId !== -1
      elements.groupHint.textContent = groups.length
        ? `Pick a tab group to follow, or name one “${followTitle}”. Every tab in it becomes context.`
        : `Group some tabs (right-click a tab → Add tab to new group) and name the group “${followTitle}”, or right-click any page → Add this tab to Contrail's context group.`
    },

    renderSources(sources: Source[], relevance: Map<number, number>) {
      const ready = sources.filter((source) => source.status === "ready")
      const words = ready.reduce((sum, source) => sum + source.words, 0)
      elements.contextSummary.textContent = sources.length ? `${ready.length}/${sources.length} read · ${compact(words)} words` : "no tabs"
      const top = [...relevance].sort((a, b) => b[1] - a[1])[0]
      elements.sources.replaceChildren(
        ...sources
          .slice()
          .sort((a, b) => (relevance.get(b.tabId) ?? 0) - (relevance.get(a.tabId) ?? 0))
          .map((source) => {
            const item = document.createElement("li")
            item.className = "source"
            item.dataset.status = source.status
            if (top && top[0] === source.tabId && top[1] > 0.2) item.dataset.top = ""
            const title = document.createElement("button")
            title.className = "title"
            title.type = "button"
            title.textContent = source.title
            title.title = `${source.title}\n${source.url}${source.note ? `\n${source.note}` : ""}\nclick to show the tab`
            title.addEventListener("click", () => actions.reveal(source.tabId))
            const aside = document.createElement("span")
            aside.className = "aside"
            aside.textContent = source.status === "ready" ? compact(source.words) : source.status === "reading" ? "reading" : source.status
            if (source.note) aside.title = source.note
            const reread = document.createElement("button")
            reread.className = "act"
            reread.type = "button"
            reread.textContent = "↻"
            reread.title = "read the tab again"
            reread.addEventListener("click", () => actions.reread(source.tabId))
            const tail = document.createElement("span")
            tail.append(aside, reread)
            item.append(meter(`source:${source.tabId}`, relevance.get(source.tabId) ?? 0), title, tail)
            return item
          }),
      )
    },

    renderFocus(hits: Hit[], pinnedTexts: Set<string>) {
      elements.focusSummary.textContent = hits.length ? `${hits.length} passage${hits.length === 1 ? "" : "s"}` : "·"
      elements.passages.replaceChildren(
        ...hits.map((hit, i) => {
          const item = document.createElement("li")
          item.className = "passage"
          if (pinnedTexts.has(hit.passage.text)) item.dataset.pinned = ""
          item.title = `${hit.passage.title}\n\n${head(hit.passage.text, 900)}\n\nclick to ${pinnedTexts.has(hit.passage.text) ? "unpin" : "pin"}`
          const text = document.createElement("span")
          const title = document.createElement("b")
          title.textContent = hit.passage.title
          const body = document.createElement("span")
          body.className = "text"
          body.textContent = hit.passage.text
          text.append(title, body)
          item.append(meter(`passage:${i}`, hit.score), text)
          item.addEventListener("click", () => actions.togglePassage(hit))
          return item
        }),
      )
    },

    renderPins(pins: Pin[]) {
      elements.pinsSummary.textContent = String(pins.length)
      const fresh = Date.now() - 4000
      elements.pins.replaceChildren(
        ...pins.map((pin) => {
          const item = document.createElement("li")
          item.className = "pin"
          if (pin.at > fresh) item.dataset.fresh = ""
          const mark = document.createElement("span")
          mark.className = "mark"
          const text = document.createElement("span")
          const body = document.createElement("span")
          body.className = "text"
          body.textContent = pin.text
          text.append(body)
          if (pin.source) {
            const source = document.createElement("small")
            source.textContent = pin.source
            text.append(source)
          }
          text.title = `${pin.text}${pin.source ? `\nfrom ${pin.source}` : ""}\ndouble click to unpin`
          text.addEventListener("dblclick", () => actions.unpin(pin.id))
          const remove = document.createElement("button")
          remove.className = "act"
          remove.type = "button"
          remove.textContent = "×"
          remove.title = "unpin"
          remove.addEventListener("click", () => actions.unpin(pin.id))
          item.append(mark, text, remove)
          return item
        }),
      )
    },
  }
}

function compact(count: number) {
  if (count >= 1e6) return `${(count / 1e6).toFixed(1)}M`
  if (count >= 1e4) return `${Math.round(count / 1e3)}k`
  if (count >= 1e3) return `${(count / 1e3).toFixed(1)}k`
  return String(count)
}
