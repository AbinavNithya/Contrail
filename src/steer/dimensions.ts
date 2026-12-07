import type { Dial } from "../shared/store.ts"

export type Dimension = { name: string; left: string; right: string }

/** Ready-made dials; "sources", "surprise" and "pace" also move sampling and length, the rest only the instructions. */
export const DIMENSIONS: Dimension[] = [
  { name: "tone", left: "plain", right: "lyrical" },
  { name: "register", left: "casual", right: "formal" },
  { name: "pace", left: "terse", right: "expansive" },
  { name: "stance", left: "tentative", right: "assertive" },
  { name: "detail", left: "abstract", right: "concrete" },
  { name: "sources", left: "loose", right: "faithful" },
  { name: "surprise", left: "expected", right: "surprising" },
  { name: "mood", left: "somber", right: "bright" },
]

/** Below this a dial reads as neutral and says nothing. */
export const NEUTRAL = 0.12

const strength = (value: number) => (Math.abs(value) < 0.4 ? "slightly" : Math.abs(value) < 0.75 ? "clearly" : "strongly")

/** One instruction per tuned dial. */
export function directionsOf(dials: Dial[]): string[] {
  return dials
    .filter((dial) => Math.abs(dial.value) >= NEUTRAL)
    .map((dial) => {
      const [toward, away] = dial.value < 0 ? [dial.left, dial.right] : [dial.right, dial.left]
      const how = strength(dial.value)
      if (dial.name === "sources")
        return dial.value > 0
          ? `Stay ${how} close to the source passages: their facts, terms and claims, accurately.`
          : `Use the sources ${how} loosely, as background; follow the author's own line of thought.`
      if (dial.name === "surprise")
        return dial.value > 0 ? `Be ${how} more surprising: an unexpected angle, image or turn.` : `Be ${how} more predictable: the natural next step, nothing showy.`
      return `${capitalize(dial.name)}: lean ${how} toward ${toward}, away from ${away}.`
    })
}

/** Sampling temperature and a length factor for the words ahead. */
export function samplingOf(dials: Dial[]) {
  const value = (name: string) => dials.find((dial) => dial.name === name)?.value ?? 0
  return {
    temperature: clamp(0.75 + value("surprise") * 0.45 - value("sources") * 0.15, 0.2, 1.3),
    length: clamp(1 + value("pace") * 0.6, 0.5, 1.8),
  }
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
