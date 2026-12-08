import type { Dial } from "../shared/store.ts"

export type Dimension = { name: string; left: string; right: string; about?: string }

/** Ready-made dials; "sources", "surprise" and "pace" also move sampling and length, the rest only the instructions. */
export const DIMENSIONS: Dimension[] = [
  { name: "tone", left: "plain", right: "lyrical", about: "How much the language sings. Plain keeps to everyday words and straight sentences; lyrical reaches for imagery, rhythm and metaphor." },
  { name: "register", left: "casual", right: "formal", about: "How formal it sounds. Casual reads like talking to a friend, contractions and all; formal reads like an essay or a report." },
  { name: "pace", left: "terse", right: "expansive", about: "How long each suggestion runs and how much it unpacks. Also scales your words-ahead range, from half to about one and a half times." },
  { name: "stance", left: "tentative", right: "assertive", about: "How sure the writing sounds. Tentative hedges (perhaps, may, suggests); assertive states claims outright." },
  { name: "detail", left: "abstract", right: "concrete", about: "Ideas and generalisations, or specifics: examples, numbers, names and things you can see." },
  { name: "sources", left: "loose", right: "faithful", about: "How closely it sticks to your context tabs. Faithful keeps their facts and terms and makes the model a little less random; loose treats them as background." },
  { name: "surprise", left: "expected", right: "surprising", about: "How predictable the next words are. Besides the instruction, it raises or lowers the model's temperature (its randomness)." },
  { name: "mood", left: "somber", right: "bright", about: "The emotional colour: grave and serious, or light and upbeat." },
]

/** What a dial does, for its tooltip; your own dials just name their two ends. */
export function aboutOf(dial: Pick<Dimension, "name" | "left" | "right">) {
  const known = DIMENSIONS.find((dimension) => dimension.name === dial.name && dimension.left === dial.left && dimension.right === dial.right)
  return known?.about ?? `Leans the words ahead toward ${dial.left} or ${dial.right}.`
}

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
