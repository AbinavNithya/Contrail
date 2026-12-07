/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): attention shading drawn with the CSS Custom Highlight API. See NOTICE.md. */
import { termOf, WORD } from "../context/words.ts"

export type Point = { x: number; y: number }

/** What the page shows: the draft, a gap held open for the knob, the words ahead, and a span marked for rewriting. */
export type View = {
  text: string
  caret: number
  /** Where the words ahead go, when they rewrite the draft from here up to the caret. */
  rewindFrom?: number
  /** Whether that span is only being marked by a drag, not yet rewritten. */
  marking: boolean
  /** Words ahead, each with the whitespace before it. */
  ghost: string[]
  /** Leading words shown as taken while the knob is dragged over them. */
  taken: number
  slot: boolean
}

/**
 * Draws the draft into a mirror under the transparent textarea, so words that are not in the text yet can sit inline.
 * Renders incrementally: streaming appends words, dragging only toggles which are taken, and only an edit redraws all.
 */
export function createSurface(sheet: HTMLElement, mirror: HTMLElement) {
  let before = new Text("")
  let rewound: Text | undefined
  let after = new Text("")
  let slot = document.createElement("span")
  let words: HTMLSpanElement[] = []
  let view: View | undefined
  let pins: string[] = []
  let focusTerms = new Set<string>()
  const range = document.createRange()

  function render(next: View) {
    const previous = view
    view = next
    if (previous && sameFrame(previous, next)) {
      updateWords(previous, next)
      return
    }
    const anchor = next.rewindFrom ?? next.caret
    before = new Text(next.text.slice(0, anchor))
    const nodes: Node[] = [before]
    rewound = undefined
    if (next.rewindFrom !== undefined && next.rewindFrom < next.caret) {
      rewound = new Text(next.text.slice(next.rewindFrom, next.caret))
      const span = document.createElement("span")
      span.className = "rewound"
      span.append(rewound)
      nodes.push(span)
    }
    slot = document.createElement("span")
    slot.className = "slot"
    slot.toggleAttribute("data-open", next.slot)
    nodes.push(slot)
    words = next.ghost.map((token, i) => wordSpan(token, i < next.taken, false))
    nodes.push(...words)
    after = new Text(next.text.slice(next.caret))
    nodes.push(after, new Text("​"))
    mirror.replaceChildren(...nodes)
    mirror.toggleAttribute("data-rewinding", next.marking)
    paint()
  }

  function sameFrame(a: View, b: View) {
    return a.text === b.text && a.caret === b.caret && a.rewindFrom === b.rewindFrom && a.slot === b.slot && a.marking === b.marking
  }

  /** Same draft and gap: keep the words that did not change, re-set the last (it may have grown), append the rest. */
  function updateWords(previous: View, next: View) {
    let keep = 0
    const limit = Math.min(previous.ghost.length, next.ghost.length)
    while (keep < limit && previous.ghost[keep] === next.ghost[keep]) keep++
    for (const span of words.splice(keep)) span.remove()
    const anchorNode: Node = after
    for (let i = keep; i < next.ghost.length; i++) {
      const span = wordSpan(next.ghost[i], i < next.taken, i >= previous.ghost.length)
      mirror.insertBefore(span, anchorNode)
      words.push(span)
    }
    words.forEach((span, i) => span.toggleAttribute("data-taken", i < next.taken))
  }

  function wordSpan(token: string, isTaken: boolean, isNew: boolean) {
    const span = document.createElement("span")
    span.className = "ghost"
    span.textContent = token
    span.toggleAttribute("data-taken", isTaken)
    if (isNew) span.dataset.new = ""
    return span
  }

  /** Pinned phrases are shaded wherever they appear; the words that pulled the context in are underlined near the caret. */
  function paint() {
    if (!("highlights" in CSS)) return
    const pinRanges: Range[] = []
    const termRanges: Range[] = []
    for (const node of [before, rewound, after]) {
      if (!node?.length) continue
      const lower = node.data.toLowerCase()
      for (const pin of pins) {
        const needle = pin.toLowerCase().trim()
        if (needle.length < 3 || needle.length > 400) continue
        for (let at = lower.indexOf(needle), guard = 0; at >= 0 && guard < 50; at = lower.indexOf(needle, at + needle.length), guard++) {
          pinRanges.push(spanRange(node, at, at + needle.length))
        }
      }
    }
    if (focusTerms.size) {
      const start = Math.max(0, before.length - 900)
      for (const match of before.data.slice(start).matchAll(WORD)) {
        const term = termOf(match[0])
        if (term && focusTerms.has(term)) termRanges.push(spanRange(before, start + match.index!, start + match.index! + match[0].length))
      }
    }
    CSS.highlights.set("pin", new Highlight(...pinRanges))
    CSS.highlights.set("focus-term", new Highlight(...termRanges))
  }

  function spanRange(node: Text, from: number, to: number) {
    const span = new Range()
    span.setStart(node, from)
    span.setEnd(node, to)
    return span
  }

  function toLocal(x: number, y: number): Point {
    const rect = sheet.getBoundingClientRect()
    return { x: x - rect.left, y: y - rect.top }
  }

  function locate(offset: number): [Text, number] | undefined {
    if (!view) return
    const anchor = view.rewindFrom ?? view.caret
    if (offset < anchor) return [before, offset]
    if (rewound && offset < view.caret) return [rewound, offset - anchor]
    return [after, Math.max(0, offset - view.caret)]
  }

  /** The point at the start or end of the character at `offset` in the draft, mid-line. */
  function pointAt(offset: number, edge: "start" | "end"): Point | undefined {
    const located = edge === "end" ? locate(Math.max(0, offset - 1)) : locate(offset)
    if (!located) return
    const [node, at] = located
    if (at >= node.length) return
    range.setStart(node, at)
    range.setEnd(node, at + 1)
    const rects = range.getClientRects()
    const rect = edge === "start" ? rects[0] : rects[rects.length - 1]
    if (!rect) return
    return toLocal(edge === "start" ? rect.left : rect.right, rect.top + rect.height / 2)
  }

  return {
    render,
    setHighlights(nextPins: string[], nextTerms: Set<string>) {
      pins = nextPins
      focusTerms = nextTerms
      paint()
    },
    toLocal,
    lineHeight() {
      return parseFloat(getComputedStyle(mirror).lineHeight) || 22
    },
    charWidth() {
      return parseFloat(getComputedStyle(mirror).fontSize) * 0.6 || 8
    },
    /** Where the knob rests: the gap held open at the caret. */
    slotPoint(): Point {
      const rect = slot.getBoundingClientRect()
      return toLocal(rect.left + rect.width / 2, rect.top + rect.height / 2)
    },
    /** The end of each word ahead, in reading order. */
    ghostEnds(): Point[] {
      return words.map((span) => {
        const rects = span.getClientRects()
        const last = rects[rects.length - 1]
        return last ? toLocal(last.right, last.top + last.height / 2) : { x: 0, y: 0 }
      })
    },
    /** The start of each of the last `limit` words before the caret, for rewinding. */
    wordStarts(limit = 160): { offset: number; point: Point }[] {
      if (!view) return []
      const from = Math.max(0, view.caret - 4000)
      const offsets = [...view.text.slice(from, view.caret).matchAll(/\S+/g)].map((match) => from + match.index!).slice(-limit)
      return offsets.flatMap((offset) => {
        const point = pointAt(offset, "start")
        return point ? [{ offset, point }] : []
      })
    },
    pointAt,
  }
}

export type Surface = ReturnType<typeof createSurface>
