import { wordCount } from "../context/words.ts"
import { createCleaner } from "../llm/cleanup.ts"
import type { Engine, GenerateRequest } from "../llm/types.ts"
import type { Settings } from "../shared/store.ts"
import { cutPoint, maxWords, type Length } from "./length.ts"

/** What the words ahead are for: carrying on from the caret, or replacing a span of the draft. */
export type Task = "continue" | "rewrite" | "summarise"

/** One request's brief: the task, how long to write, and the text being replaced, if any. */
export type Job = { task: Task; length: Length; replacing?: string }

export type SuggestState = {
  /** The words ahead, as text. */
  ghost: string
  tokens: string[]
  /** How many leading tokens are whole words that can be taken; while streaming, the last may still be growing. */
  ready: number
  taken: number
  /** The caret the words ahead continue from, or -1 when there are none. */
  anchor: number
  rewindFrom?: number
  marking: boolean
  generating: boolean
  task: Task
  /** About how many words the current job asks for at most, for the knob's buffer ring. */
  expected: number
  /** Tokens per second of the last stream. */
  rate: number
  /** When the current stream started (performance.now()), or 0 when none runs. */
  since: number
  take: { index: number; count: number }
}

type Deps = {
  draft: HTMLTextAreaElement
  /** Undefined while a model loads. */
  engine(): Engine | undefined
  request(prefix: string, suffix: string, job: Job, variation: number): GenerateRequest
  settings(): Settings
  /** The "pace" dial: how much longer or shorter than set the words ahead should run. */
  lengthScale(): number
  onChange(): void
  onError(message: string): void
  onTake(words: number): void
  /** A stream ended normally but left nothing to show; `raw` is what the model sent. */
  onEmpty(raw: string): void
}

const tokensOf = (text: string) => text.match(/\s*\S+/g) ?? []

/** A rewrite stays within this factor of the replaced span's length, either way. */
const REWRITE_SPREAD = 1.15
/** A summary is this share of the summarised words. */
const SUMMARY_SHARE = { min: 0.2, max: 0.25 }
/** Fewer words than this and a summary would not be shorter in any useful way. */
export const MIN_SUMMARY_WORDS = 12

/**
 * Keeps words written ahead of the caret. A pause starts a stream; typing that matches the words ahead eats into them,
 * any other edit drops them; taking words (by knob, Tab or Alt+→) inserts them and tops the buffer back up, so the
 * model keeps writing as long as you keep taking. Rewinding, or rewriting or summarising a selection, marks a span of
 * the draft and writes a replacement for it, sized to the span.
 */
export function createSuggest(deps: Deps) {
  const { draft } = deps
  let ghost = ""
  let anchor = -1
  let rewindFrom: number | undefined
  let task: Task = "continue"
  /** A span marked by dragging the knob back, shown struck through until the drag ends. */
  let marked: number | undefined
  let taken = 0
  let generating = false
  let rate = 0
  let since = 0
  let expected = 0
  let run: { id: number; controller: AbortController } | undefined
  let runs = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let isAccepting = false
  let consuming = ""
  /** Alternative takes written for the same spot, to flip through. */
  let takes = { key: "", list: [] as string[], index: 0 }

  draft.addEventListener("beforeinput", (event) => {
    consuming = ""
    if (isAccepting || !ghost) return
    const caret = draft.selectionStart
    if (event.inputType === "insertText" && event.data && rewindFrom === undefined && caret === draft.selectionEnd && caret === anchor && ghost.startsWith(event.data)) {
      consuming = event.data
    }
  })

  draft.addEventListener("input", () => {
    if (isAccepting) return
    if (consuming) {
      ghost = ghost.slice(consuming.length)
      anchor += consuming.length
      consuming = ""
      taken = 0
      if (!ghost.trim() && !generating) {
        reset()
        schedule()
      }
      deps.onChange()
      return
    }
    clear()
    schedule()
  })

  document.addEventListener("selectionchange", () => {
    if (isAccepting || document.activeElement !== draft) return
    const caret = draft.selectionStart
    const isCollapsed = caret === draft.selectionEnd
    const hasSuggestion = ghost !== "" || generating || rewindFrom !== undefined
    if (hasSuggestion && (!isCollapsed || caret !== anchor)) clear()
    if (isCollapsed && !ghost && !generating) schedule()
  })

  draft.addEventListener("keydown", (event) => {
    const hasGhost = ghost.trim() !== ""
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey
    if (event.key === "Tab" && plain && !event.shiftKey) {
      event.preventDefault()
      if (hasGhost) take(readyCount())
      else start(true)
      return
    }
    if (event.key === "Escape" && (hasGhost || generating || rewindFrom !== undefined)) {
      event.preventDefault()
      clear()
      return
    }
    if (!event.altKey || event.ctrlKey || event.metaKey) return
    const actions: Record<string, () => void> = {
      ArrowRight: () => hasGhost && take(1),
      ArrowLeft: () => rewindWord(),
      BracketRight: () => cycle(1),
      BracketLeft: () => cycle(-1),
      Backslash: () => start(true),
    }
    const action = actions[event.code]
    if (!action) return
    event.preventDefault()
    action()
  })

  function schedule(force = false) {
    clearTimeout(timer)
    if (!force && !canSuggestHere()) return
    timer = setTimeout(() => start(force), force ? 0 : deps.settings().delay)
  }

  function isParagraphEnd(caret: number) {
    const text = draft.value
    return caret === text.length || text[caret] === "\n"
  }

  function canSuggestHere() {
    if (document.activeElement !== draft || draft.selectionStart !== draft.selectionEnd) return false
    if (!draft.value.trim()) return false
    return isParagraphEnd(draft.selectionStart) || deps.settings().anywhere
  }

  /** Writes ahead from the caret (or from a rewound span). `force` ignores where the caret is. */
  function start(force = false) {
    if (!deps.engine() || draft.selectionStart !== draft.selectionEnd) return
    if (!force && !canSuggestHere()) return
    stop()
    if (anchor !== draft.selectionStart) {
      rewindFrom = undefined
      task = "continue"
    }
    anchor = draft.selectionStart
    ghost = ""
    taken = 0
    marked = undefined
    if (takes.key !== keyHere()) takes = { key: keyHere(), list: [], index: 0 }
    takes.index = takes.list.length
    generate("fresh")
  }

  /** The brief for the next stream: continuation ranges come from settings, replacements are sized to their span. */
  function jobFor(kind: "fresh" | "topup"): Job {
    const settings = deps.settings()
    const replacing = rewindFrom !== undefined && rewindFrom < anchor ? draft.value.slice(rewindFrom, anchor) : undefined
    if (task !== "continue" && replacing && kind === "fresh") {
      const words = Math.max(1, wordCount(replacing))
      if (task === "summarise") {
        const min = Math.max(3, Math.round(words * SUMMARY_SHARE.min))
        const max = Math.max(min + 1, Math.round(words * SUMMARY_SHARE.max))
        return { task, replacing, length: { unit: "words", min, max, prefer: "sentence", overflow: Math.ceil(max * 0.3) } }
      }
      const min = Math.max(1, Math.floor(words / REWRITE_SPREAD))
      const max = Math.max(min, Math.ceil(words * REWRITE_SPREAD))
      // A span that ended a sentence gets a rewrite that ends one; a fragment gets about as many words.
      const endsSentence = /[.!?…]["”’)\]]*\s*$/.test(replacing)
      return endsSentence
        ? { task, replacing, length: { unit: "words", min, max, prefer: "sentence", overflow: 0 } }
        : { task, replacing, length: { unit: "words", min: words, max, prefer: "count", overflow: 0 } }
    }
    const scale = deps.lengthScale()
    if (settings.aheadUnit === "sentences") {
      const max = Math.max(1, Math.round(settings.sentencesMax * scale))
      return { task: "continue", length: { unit: "sentences", min: Math.min(max, settings.sentencesMin), max, prefer: "sentence", overflow: 0 } }
    }
    const min = Math.max(3, Math.round(settings.aheadMin * scale))
    const max = Math.max(min, Math.round(settings.aheadMax * scale))
    return { task: "continue", length: { unit: "words", min, max, prefer: "sentence", overflow: 0 } }
  }

  function generate(kind: "fresh" | "topup") {
    const engine = deps.engine()
    if (!engine) return
    const text = draft.value
    const from = rewindFrom ?? anchor
    const prefix = text.slice(0, from) + (kind === "topup" ? ghost : "")
    const suffix = text.slice(anchor)
    const job = jobFor(kind)
    const request = deps.request(prefix, suffix, job, kind === "fresh" ? takes.index : 0)
    expected = maxWords(job.length) + (kind === "topup" ? wordCount(ghost) : 0)
    const controller = new AbortController()
    const id = ++runs
    run = { id, controller }
    generating = true
    since = performance.now()
    deps.onChange()

    void (async () => {
      const cleaner = createCleaner(prefix)
      const startedAt = performance.now()
      // What this stream wrote. Taking words eats the ghost from the front, so cuts trim its end by this stream's excess.
      let written = ""
      let deltas = 0
      let isStopped = false
      const trimTo = (keep: number) => {
        const excess = written.length - keep
        if (excess > 0) ghost = ghost.slice(0, Math.max(0, ghost.length - excess))
        written = written.slice(0, keep)
      }
      try {
        for await (const delta of engine.stream(request, controller.signal)) {
          if (run?.id !== id) return
          deltas++
          const fresh = cleaner.push(delta)
          if (fresh) {
            written += fresh
            ghost += fresh
            const cut = cutPoint(written, job.length, false)
            if (cut.done) {
              trimTo(cut.keep)
              isStopped = true
            }
            deps.onChange()
          }
          if (isStopped || cleaner.done) break
        }
        if (run?.id !== id) return
        if (!isStopped) {
          const rest = cleaner.flush()
          written += rest
          ghost += rest
          trimTo(cutPoint(written, job.length, true).keep)
        }
        // A replacement for text that ended a sentence ends one too, even when it had to be cut short.
        const closing = job.replacing?.trimEnd().match(/[.!?…]["”’)\]]*$/)?.[0]
        if (closing && /[\p{L}\p{N}]$/u.test(written)) {
          ghost += closing
          written += closing
        }
        rate = deltas / Math.max(0.05, (performance.now() - startedAt) / 1000)
        if (kind === "fresh" && !ghost.trim() && !controller.signal.aborted) deps.onEmpty(cleaner.raw)
      } catch (error) {
        if (run?.id === id && !controller.signal.aborted) deps.onError(error instanceof Error ? error.message : String(error))
      } finally {
        if (run?.id === id) {
          run = undefined
          generating = false
          since = 0
          if (kind === "fresh" && keyHere() === takes.key && ghost.trim()) takes.list[takes.index] = ghost
          deps.onChange()
        }
      }
    })()
  }

  function stop() {
    run?.controller.abort()
    run = undefined
    generating = false
    since = 0
    clearTimeout(timer)
  }

  function reset() {
    ghost = ""
    taken = 0
    rewindFrom = undefined
    marked = undefined
    anchor = -1
    task = "continue"
  }

  function clear() {
    stop()
    reset()
    deps.onChange()
  }

  function readyCount() {
    const count = tokensOf(ghost).length
    return generating && !/\s$/.test(ghost) ? Math.max(0, count - 1) : count
  }

  /** Inserts the first `count` words ahead into the draft (as one undoable edit) and keeps the rest ahead. */
  function take(count: number) {
    const tokens = tokensOf(ghost)
    const n = Math.min(count, readyCount())
    if (n <= 0) return false
    const words = tokens.slice(0, n).join("")
    const from = rewindFrom ?? anchor
    isAccepting = true
    try {
      draft.focus()
      draft.setSelectionRange(from, anchor)
      if (!document.execCommand("insertText", false, words)) draft.setRangeText(words, from, anchor, "end")
    } finally {
      isAccepting = false
    }
    ghost = ghost.slice(words.length)
    anchor = from + words.length
    draft.setSelectionRange(anchor, anchor)
    const wasReplacing = task !== "continue"
    rewindFrom = undefined
    marked = undefined
    task = "continue"
    taken = 0
    takes = { key: keyHere(), list: [], index: 0 }
    if (!ghost.trim()) ghost = generating ? ghost : ""
    // Keep writing ahead while words are taken, but only where a suggestion would start on its own, and never past a
    // rewrite or a summary: those end where the replaced text ended.
    const settings = deps.settings()
    const low = settings.aheadUnit === "sentences" ? 10 : Math.max(6, Math.round(settings.aheadMin / 2))
    const canTopUp = !wasReplacing && (isParagraphEnd(anchor) || settings.anywhere)
    if (!generating && canTopUp && wordCount(ghost) < low) generate("topup")
    deps.onTake(n)
    deps.onChange()
    return true
  }

  /** Marks the span `from`..`to` and writes a replacement for it: a rewrite of about the same length, or a summary. */
  function replace(nextTask: Exclude<Task, "continue">, from: number, to: number) {
    if (!deps.engine() || from >= to) return
    stop()
    isAccepting = true
    try {
      draft.focus()
      draft.setSelectionRange(to, to)
    } finally {
      isAccepting = false
    }
    anchor = to
    rewindFrom = from
    task = nextTask
    marked = undefined
    ghost = ""
    taken = 0
    takes = { key: keyHere(), list: [], index: 0 }
    generate("fresh")
  }

  /** Alt+←: mark one more word before the caret; after a short pause the model rewrites from there. */
  function rewindWord() {
    const caret = anchor >= 0 ? anchor : draft.selectionStart
    const from = rewindFrom ?? caret
    const match = draft.value.slice(0, from).match(/\S+\s*$/)
    if (!match) return
    stop()
    anchor = caret
    ghost = ""
    taken = 0
    rewindFrom = from - match[0].length
    marked = rewindFrom
    task = "rewrite"
    deps.onChange()
    timer = setTimeout(() => {
      marked = undefined
      takes = { key: keyHere(), list: [], index: 0 }
      generate("fresh")
    }, Math.max(350, deps.settings().delay * 0.7))
  }

  /** Alt+] writes another take (or shows the next one written already); Alt+[ goes back to the previous. */
  function cycle(direction: 1 | -1) {
    const isHere = takes.key === keyHere() && takes.list.length > 0
    if (direction < 0) {
      if (!isHere || takes.index === 0) return
      showTake(takes.index - 1)
      return
    }
    if (isHere && takes.index < takes.list.length - 1) {
      showTake(takes.index + 1)
      return
    }
    another()
  }

  function showTake(index: number) {
    stop()
    takes.index = index
    ghost = takes.list[index]
    taken = 0
    deps.onChange()
  }

  /** A fresh take from the same spot, for the same task. */
  function another() {
    if (!deps.engine()) return
    stop()
    if (anchor < 0) anchor = draft.selectionStart
    if (takes.key !== keyHere()) takes = { key: keyHere(), list: [], index: 0 }
    if (ghost.trim() && !takes.list.includes(ghost)) takes.list[takes.index] = ghost
    takes.index = takes.list.length
    ghost = ""
    taken = 0
    generate("fresh")
  }

  function keyHere() {
    const from = rewindFrom ?? (anchor >= 0 ? anchor : draft.selectionStart)
    return `${task}:${from}:${anchor}:${draft.value.slice(Math.max(0, from - 160), from)}`
  }

  return {
    state(): SuggestState {
      const tokens = tokensOf(ghost)
      return {
        ghost,
        tokens,
        ready: readyCount(),
        taken,
        anchor,
        rewindFrom: marked ?? rewindFrom,
        marking: marked !== undefined,
        generating,
        task,
        expected: expected || maxWords(jobFor("fresh").length),
        rate,
        since,
        take: { index: takes.index, count: Math.max(takes.list.length, takes.index + 1) },
      }
    },
    schedule,
    start,
    take,
    another,
    cycle,
    clear,
    /** Rewrites the selected span (about as long as it is), or summarises it (to about a fifth to a quarter). */
    replace,
    /** While dragging forward: how many words the knob is over. */
    preview(count: number) {
      const next = Math.max(0, Math.min(count, readyCount()))
      if (next === taken) return
      taken = next
      deps.onChange()
    },
    /** While dragging back: the span that would be rewritten, or undefined to unmark. */
    mark(offset: number | undefined) {
      if (offset === marked) return
      if (offset !== undefined && anchor < 0) anchor = draft.selectionStart
      marked = offset
      deps.onChange()
    },
    /** Rewrites the draft from `offset` up to the caret: the span stays struck through until words are taken to replace it. */
    rewindTo(offset: number) {
      const caret = anchor >= 0 ? anchor : draft.selectionStart
      replace("rewrite", offset, caret)
    },
    /** Something that shapes the words ahead changed (a dial, a pin): write the current take again with it. */
    refresh() {
      if (ghost.trim() || generating || rewindFrom !== undefined) another()
    },
    isActive: () => ghost !== "" || generating || rewindFrom !== undefined || marked !== undefined,
  }
}

export type Suggest = ReturnType<typeof createSuggest>
