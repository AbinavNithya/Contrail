/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the fan of options opened by double click and hold. See NOTICE.md. */
import type { FanSession } from "../editor/knob.ts"
import type { Point } from "../editor/surface.ts"
import { sounds } from "../sound/sounds.ts"

export type FanOption = { name: string; detail: string }

const SVG = "http://www.w3.org/2000/svg"
const OFFSET = 48
const ROW = 20
const DEAD_ZONE = 18
const LABEL_WIDTH = 190

/**
 * The fan opened by double click and hold on the knob: spokes run from the knob to a column of dials on the roomier
 * side; keep holding, sweep toward one and let go. Releasing inside the dead zone picks nothing.
 * The column fits a narrow side panel, where an arc of labels would run off the edge.
 */
export function openFan(svg: SVGSVGElement, center: Point, options: FanOption[], onPick: (index: number) => void): FanSession {
  const towardRight = innerWidth - center.x >= center.x
  const room = towardRight ? innerWidth - center.x : center.x
  const offset = Math.max(28, Math.min(OFFSET, room - LABEL_WIDTH))
  const x = center.x + (towardRight ? offset : -offset)
  const top = Math.max(12, Math.min(center.y - ((options.length - 1) * ROW) / 2, innerHeight - 40 - (options.length - 1) * ROW))
  const anchors = options.map((_, i) => ({ x, y: top + i * ROW }))
  const angles = anchors.map((anchor) => Math.atan2(anchor.y - center.y, anchor.x - center.x))
  let selected = -1

  const make = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent: Element = svg) => {
    const element = document.createElementNS(SVG, tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
    parent.append(element)
    return element
  }

  svg.replaceChildren()
  const left = towardRight ? center.x - 24 : x - LABEL_WIDTH - 8
  make("rect", { class: "backdrop", x: left, y: top - ROW, width: LABEL_WIDTH + offset + 32, height: (options.length + 1) * ROW })
  make("circle", { class: "ring", cx: center.x, cy: center.y, r: DEAD_ZONE })
  const items = options.map((option, i) => {
    const group = make("g", {})
    const angle = angles[i]
    const anchor = anchors[i]
    make(
      "line",
      { class: "spoke", x1: center.x + Math.cos(angle) * DEAD_ZONE, y1: center.y + Math.sin(angle) * DEAD_ZONE, x2: anchor.x - (towardRight ? 6 : -6), y2: anchor.y },
      group,
    )
    const text = make("text", { x: anchor.x, y: anchor.y, "dominant-baseline": "middle", "text-anchor": towardRight ? "start" : "end" }, group)
    text.textContent = option.name
    const detail = make("tspan", { class: "poles", dx: 8 }, text)
    detail.textContent = option.detail
    return group
  })
  svg.removeAttribute("hidden")

  function select(index: number, pageX: number) {
    if (index === selected) return
    items[selected]?.removeAttribute("data-selected")
    selected = index
    items[selected]?.setAttribute("data-selected", "")
    if (selected >= 0) sounds.candidate(selected, pageX)
  }

  function close() {
    svg.setAttribute("hidden", "")
    svg.replaceChildren()
  }

  return {
    aim(pointerX, pointerY) {
      const dx = pointerX - center.x
      const dy = pointerY - center.y
      if (Math.hypot(dx, dy) < DEAD_ZONE || (towardRight ? dx < 0 : dx > 0)) return select(-1, pointerX)
      // Out by the labels, the row under the pointer; nearer the knob, the spoke whose angle is closest.
      if (Math.abs(dx) >= offset - 6) {
        const row = Math.round((pointerY - top) / ROW)
        return select(row >= 0 && row < options.length ? row : -1, pointerX)
      }
      const angle = Math.atan2(dy, dx)
      let best = -1
      let bestGap = Infinity
      angles.forEach((candidate, i) => {
        const gap = Math.abs(Math.atan2(Math.sin(angle - candidate), Math.cos(angle - candidate)))
        if (gap < bestGap) [best, bestGap] = [i, gap]
      })
      select(best, pointerX)
    },
    release() {
      const picked = selected
      close()
      if (picked >= 0) {
        sounds.take(center.x)
        onPick(picked)
      } else sounds.remove(center.x)
    },
  }
}
