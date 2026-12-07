/* Interaction design adapted from Spaceship IDE by Chuanqi Sun (MIT License): the hairline crosshair. See NOTICE.md. */
/** Spaceship's hairlines: they follow the hand edge to edge, turn orange while it changes something, and fade while you type. */
export function createCrosshair(element: HTMLElement) {
  let idle: ReturnType<typeof setTimeout> | undefined
  addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch") return
      element.style.setProperty("--x", `${event.clientX}px`)
      element.style.setProperty("--y", `${event.clientY}px`)
      element.dataset.on = ""
      clearTimeout(idle)
      idle = setTimeout(() => delete element.dataset.on, 2500)
    },
    { passive: true },
  )
  addEventListener("keydown", () => delete element.dataset.on, { capture: true })
  document.documentElement.addEventListener("pointerleave", () => delete element.dataset.on)
  return {
    setLive(isLive: boolean) {
      element.toggleAttribute("data-live", isLive)
    },
  }
}
