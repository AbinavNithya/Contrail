/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the main knob: its buffer ring, hold sweep, drag-to-reveal and double click and hold. See NOTICE.md. */
import { sounds } from "../sound/sounds.ts"
import type { Suggest } from "./suggest.ts"
import type { Point, Surface } from "./surface.ts"

/** Double click and hold: the second press, if it starts this soon after the first and is held still, opens the fan. */
const DOUBLE_PRESS_MS = 350
const HOLD_DELAY_MS = 100
const HOLD_MS = 420
const DRAG_THRESHOLD_PX = 4

export type FanSession = { aim(x: number, y: number): void; release(): void }

/**
 * The main knob sits in the gap at the caret. Drag it forward over the words ahead to take them; drag it back into
 * your own text to have that span rewritten; double click for another take; double click and hold for the fan of dials.
 */
export function createKnob(deps: {
  knob: HTMLButtonElement
  surface: Surface
  suggest: Suggest
  openFan(center: Point): FanSession | undefined
  onDragChange(isLive: boolean): void
}) {
  const { knob, surface, suggest } = deps
  let press:
    | { id: number; x: number; y: number; moved: boolean; mode?: "take" | "rewind"; count: number; rewindAt?: number; fan?: FanSession; last?: { x: number; at: number } }
    | undefined
  let lastPressAt = 0
  let didHold = false
  let hold: { frame: number; startedAt: number; sound?: { stop(): void } } | undefined
  let readout: HTMLSpanElement | undefined

  knob.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    knob.setPointerCapture(event.pointerId)
    const now = performance.now()
    const isSecondPress = now - lastPressAt < DOUBLE_PRESS_MS
    lastPressAt = now
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, count: 0 }
    sounds.knobGrab(event.pageX)
    if (isSecondPress) startHold(event.pageX)
  })

  knob.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.id) return
    if (press.fan) return press.fan.aim(event.clientX, event.clientY)
    if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return
    if (!press.moved) {
      press.moved = true
      cancelHold()
      knob.dataset.dragging = ""
      deps.onDragChange(true)
    }
    drag(event)
  })

  knob.addEventListener("pointerup", (event) => finish(event, true))
  knob.addEventListener("pointercancel", (event) => finish(event, false))
  knob.addEventListener("dblclick", () => {
    if (didHold) {
      didHold = false
      return
    }
    suggest.another()
  })

  function drag(event: PointerEvent) {
    if (!press) return
    const point = surface.toLocal(event.clientX, event.clientY)
    const line = surface.lineHeight()
    const half = surface.charWidth() / 2
    const order = (p: Point) => Math.floor(p.y / line) * 1e6 + p.x
    const slot = surface.slotPoint()
    const speed = press.last ? Math.abs(event.clientX - press.last.x) / Math.max(1, performance.now() - press.last.at) : 0
    press.last = { x: event.clientX, at: performance.now() }

    if (order(point) >= order(slot) - half) {
      if (press.mode === "rewind") suggest.mark(undefined)
      press.mode = "take"
      const state = suggest.state()
      const ends = surface.ghostEnds().slice(0, state.ready)
      let count = 0
      ends.forEach((end, i) => {
        if (order(end) <= order(point) + half * 1.5) count = i + 1
      })
      if (count !== press.count) sounds.word(Math.sign(count - press.count), Math.abs(count - press.count), Math.min(1, speed * 2), event.pageX)
      press.count = count
      suggest.preview(count)
      if (count) place(ends[count - 1], "after")
      else place(slot)
      label(count ? `+${count}` : "")
      return
    }

    press.mode = "rewind"
    if (press.count) suggest.preview(0)
    press.count = 0
    const starts = surface.wordStarts()
    const target = starts.find((start) => order(start.point) >= order(point) - half) ?? starts.at(-1)
    if (!target) return
    if (target.offset !== press.rewindAt) {
      press.rewindAt = target.offset
      sounds.word(-1, 1, Math.min(1, speed * 2), event.pageX)
      suggest.mark(target.offset)
    }
    place(target.point, "before")
    const words = starts.length - starts.indexOf(target)
    label(`−${words} rewrite`)
  }

  function finish(event: PointerEvent, isUp: boolean) {
    if (!press || event.pointerId !== press.id) return
    const done = press
    press = undefined
    cancelHold()
    delete knob.dataset.dragging
    label("")
    deps.onDragChange(false)
    if (done.fan) return isUp ? done.fan.release() : undefined
    if (!done.moved) return
    sounds.knobRelease(event.pageX)
    if (!isUp) {
      suggest.preview(0)
      suggest.mark(undefined)
      return
    }
    if (done.mode === "take" && done.count > 0) suggest.take(done.count)
    else if (done.mode === "rewind" && done.rewindAt !== undefined) suggest.rewindTo(done.rewindAt)
    else {
      suggest.preview(0)
      suggest.mark(undefined)
    }
  }

  function startHold(pageX: number) {
    const startedAt = performance.now()
    knob.dataset.holding = ""
    const tick = () => {
      const progress = (performance.now() - startedAt - HOLD_DELAY_MS) / HOLD_MS
      if (progress > 0 && hold && !hold.sound) hold.sound = sounds.holdSweep(pageX, HOLD_MS / 1000)
      knob.style.setProperty("--fill", String(Math.max(0, Math.min(1, progress))))
      if (progress >= 1) return completeHold()
      if (hold) hold.frame = requestAnimationFrame(tick)
    }
    hold = { frame: requestAnimationFrame(tick), startedAt }
  }

  function completeHold() {
    const sound = hold?.sound
    hold = undefined
    delete knob.dataset.holding
    knob.style.setProperty("--fill", "0")
    if (!press) return sound?.stop()
    didHold = true
    const rect = knob.getBoundingClientRect()
    const fan = deps.openFan({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    if (fan) press.fan = fan
  }

  function cancelHold() {
    if (!hold) return
    cancelAnimationFrame(hold.frame)
    hold.sound?.stop()
    hold = undefined
    delete knob.dataset.holding
    knob.style.setProperty("--fill", "0")
  }

  /** Centers the knob on `point`, or sets it just after or before it so it does not cover the word it marks. */
  function place(point: Point, side: "center" | "after" | "before" = "center") {
    const size = knob.offsetWidth || 14
    const shift = side === "after" ? size / 2 + 3 : side === "before" ? -(size / 2 + 3) : 0
    knob.style.translate = `${point.x + shift - size / 2}px ${point.y - size / 2}px`
  }

  function label(text: string) {
    if (!text) {
      readout?.remove()
      readout = undefined
      return
    }
    readout ??= knob.appendChild(document.createElement("span"))
    readout.textContent = text
  }

  return {
    isDragging: () => press?.moved === true || press?.fan !== undefined,
    /** Rests the knob in the gap at the caret, unless a hand is on it. */
    rest() {
      if (press?.moved || press?.fan) return
      place(surface.slotPoint())
    },
  }
}
