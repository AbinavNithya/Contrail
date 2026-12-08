/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the future knobs, here dials that lean the words ahead. See NOTICE.md. */
import type { Dial } from "../shared/store.ts"
import { sounds } from "../sound/sounds.ts"
import { aboutOf, NEUTRAL } from "./dimensions.ts"

const GRADUATIONS = 8

/**
 * The dials in the steering column: drag a dial's knob along its scale (or use the arrow keys on it) to lean the words
 * ahead toward one end; double click it, or press Delete, to remove it. A drop hands the new setting to the model.
 */
export function createDials(list: HTMLOListElement, onChange: (dials: Dial[], isSettled: boolean) => void) {
  let dials: Dial[] = []

  function render(next: Dial[]) {
    dials = next
    list.replaceChildren(...dials.map(row))
  }

  function row(dial: Dial) {
    const item = document.createElement("li")
    item.className = "dial"
    item.innerHTML = `<header><span></span><a class="about" href="faq.html#dials" aria-label="what this dial does">?</a><b></b></header><div class="scale"><span class="left"></span><div class="track"><button class="knob" type="button"></button></div><span class="right"></span></div>`
    item.querySelector("header span")!.textContent = dial.name
    item.querySelector("header span")!.setAttribute("title", aboutOf(dial))
    item.querySelector<HTMLElement>("header .about")!.title = aboutOf(dial)
    item.querySelector(".left")!.textContent = dial.left
    item.querySelector(".right")!.textContent = dial.right
    const track = item.querySelector<HTMLElement>(".track")!
    const knob = item.querySelector<HTMLButtonElement>(".knob")!
    knob.setAttribute("aria-label", `${dial.name}: ${dial.left} to ${dial.right}. Arrow keys to turn, Delete to remove.`)
    show(item, dial)

    let drag: { id: number; graduation: number; bed: ReturnType<typeof sounds.bed>; lastX: number; lastAt: number } | undefined
    track.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      track.setPointerCapture(event.pointerId)
      item.dataset.dragging = ""
      sounds.knobGrab(event.pageX)
      drag = { id: event.pointerId, graduation: graduationOf(dial.value), bed: sounds.bed((dial.value + 1) / 2, Math.abs(dial.value), event.pageX), lastX: event.clientX, lastAt: performance.now() }
      move(event)
    })
    track.addEventListener("pointermove", (event) => drag?.id === event.pointerId && move(event))
    track.addEventListener("pointerup", (event) => drag?.id === event.pointerId && drop(event.pageX))
    track.addEventListener("pointercancel", (event) => drag?.id === event.pointerId && drop(event.pageX))
    knob.addEventListener("dblclick", () => remove(dial, knob))
    knob.addEventListener("keydown", (event) => {
      if (event.key === "Delete" || event.key === "Backspace") return remove(dial, knob)
      const step = event.key === "ArrowRight" ? 0.125 : event.key === "ArrowLeft" ? -0.125 : 0
      if (!step) return
      event.preventDefault()
      dial.value = snap(dial.value + step)
      show(item, dial)
      sounds.graduation((dial.value + 1) / 2, dial.value === 0, knob.getBoundingClientRect().x)
      onChange(dials, true)
    })

    function move(event: PointerEvent) {
      if (!drag) return
      const rect = track.getBoundingClientRect()
      dial.value = snap(((event.clientX - rect.left) / rect.width) * 2 - 1)
      show(item, dial)
      const graduation = graduationOf(dial.value)
      if (graduation !== drag.graduation) sounds.graduation((dial.value + 1) / 2, graduation % (GRADUATIONS / 2) === 0, event.pageX)
      drag.graduation = graduation
      const now = performance.now()
      const speed = Math.min(1, Math.abs(event.clientX - drag.lastX) / Math.max(1, now - drag.lastAt))
      drag.bed.move((dial.value + 1) / 2, Math.abs(dial.value), speed, event.pageX)
      drag.lastX = event.clientX
      drag.lastAt = now
      onChange(dials, false)
    }

    function drop(x: number) {
      drag?.bed.stop()
      drag = undefined
      delete item.dataset.dragging
      sounds.handOff(x)
      onChange(dials, true)
    }
    return item
  }

  function remove(dial: Dial, knob: HTMLElement) {
    sounds.remove(knob.getBoundingClientRect().x)
    render(dials.filter((candidate) => candidate !== dial))
    onChange(dials, true)
  }

  return {
    render,
    get dials() {
      return dials
    },
  }
}

function show(item: HTMLElement, dial: Dial) {
  const isTuned = Math.abs(dial.value) >= NEUTRAL
  item.style.setProperty("--t", String((dial.value + 1) / 2))
  item.querySelector<HTMLElement>(".knob")!.style.setProperty("--fill", String(Math.abs(dial.value)))
  item.toggleAttribute("data-tuned", isTuned)
  item.dataset.lean = isTuned ? (dial.value < 0 ? "left" : "right") : ""
  item.querySelector("header b")!.textContent = isTuned ? `${dial.value > 0 ? "+" : "−"}${Math.abs(dial.value).toFixed(2)}` : "·"
}

function snap(value: number) {
  const clamped = Math.max(-1, Math.min(1, value))
  return Math.abs(clamped) < NEUTRAL * 0.8 ? 0 : Math.round(clamped * 100) / 100
}

const graduationOf = (value: number) => Math.round(((value + 1) / 2) * GRADUATIONS)
