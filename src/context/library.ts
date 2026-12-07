import { extractTab, type Extracted } from "./extract.ts"
import { createIndex, type Index, type Passage } from "./search.ts"
import { passagesOf, wordCount } from "./words.ts"

export type SourceStatus = "reading" | "ready" | "asleep" | "unreadable"

/** A tab in the followed group, and what Contrail could read of it. */
export type Source = {
  tabId: number
  url: string
  title: string
  status: SourceStatus
  words: number
  kind?: Extracted["kind"]
  note?: string
}

export type GroupOption = { id: number; title: string; color: string; windowId: number; tabs: number; isCurrentWindow: boolean }

const NO_GROUP = -1
const CACHE_PREFIX = "doc:"
const CACHE_LIST = "doc-cache"
const CACHE_LIMIT = 120

/**
 * Follows one Chrome tab group: every tab in it is read, cut into passages and indexed, and re-read when it navigates.
 * The group is remembered by title, so dragging tabs into a group called "context" is all it takes.
 */
export function createLibrary(options: { title: string; onChange(): void }) {
  let followTitle = options.title
  let groupId = NO_GROUP
  let pickedByHand = false
  let groups: GroupOption[] = []
  const sources = new Map<number, Source & { text: string }>()
  /** Bumped per tab on every read, so a slow read of a page the tab has left is dropped. */
  const readTokens = new Map<number, number>()
  let index: Index = createIndex([])
  let syncTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleSync = () => {
    clearTimeout(syncTimer)
    syncTimer = setTimeout(sync, 120)
  }

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    const isMember = tab.groupId === groupId && groupId !== NO_GROUP
    if (change.groupId !== undefined || (isMember && (change.url || change.title)) || sources.has(tabId)) {
      if (isMember && change.status === "complete") void read(tab, true)
      else scheduleSync()
    }
  })
  chrome.tabs.onRemoved.addListener((tabId) => sources.has(tabId) && scheduleSync())
  chrome.tabs.onAttached.addListener(scheduleSync)
  chrome.tabs.onDetached.addListener(scheduleSync)
  chrome.tabGroups.onCreated.addListener(() => refreshGroups())
  chrome.tabGroups.onUpdated.addListener(() => refreshGroups())
  chrome.tabGroups.onRemoved.addListener(() => refreshGroups())

  async function refreshGroups() {
    const [all, current, tabs] = await Promise.all([chrome.tabGroups.query({}), chrome.windows.getCurrent(), chrome.tabs.query({})])
    const counts = new Map<number, number>()
    for (const tab of tabs) if (tab.groupId !== NO_GROUP) counts.set(tab.groupId, (counts.get(tab.groupId) ?? 0) + 1)
    groups = all
      .map((group) => ({
        id: group.id,
        title: group.title?.trim() || "",
        color: group.color,
        windowId: group.windowId,
        tabs: counts.get(group.id) ?? 0,
        isCurrentWindow: group.windowId === current.id,
      }))
      .sort((a, b) => Number(b.isCurrentWindow) - Number(a.isCurrentWindow))
    const isStillThere = groups.some((group) => group.id === groupId)
    if (!(pickedByHand && isStillThere)) {
      groupId = byTitle(followTitle)?.id ?? NO_GROUP
      pickedByHand = false
    }
    options.onChange()
    scheduleSync()
  }

  function byTitle(title: string) {
    const wanted = title.trim().toLowerCase()
    return wanted ? groups.find((group) => group.title.toLowerCase() === wanted) : undefined
  }

  async function sync() {
    const tabs = groupId === NO_GROUP ? [] : await chrome.tabs.query({ groupId })
    const ids = new Set(tabs.map((tab) => tab.id!))
    let changed = false
    for (const tabId of [...sources.keys()]) {
      if (ids.has(tabId)) continue
      sources.delete(tabId)
      readTokens.delete(tabId)
      changed = true
    }
    for (const tab of tabs) {
      const known = sources.get(tab.id!)
      if (!known || (tab.url && known.url !== tab.url) || (known.status === "asleep" && !tab.discarded && tab.status === "complete")) {
        void read(tab, false)
      }
    }
    if (changed) rebuild()
    options.onChange()
  }

  async function read(tab: chrome.tabs.Tab, fresh: boolean) {
    const tabId = tab.id!
    const token = (readTokens.get(tabId) ?? 0) + 1
    readTokens.set(tabId, token)
    const url = tab.url ?? tab.pendingUrl ?? ""
    const base = { tabId, url, title: tab.title || url, words: 0, text: "" }
    sources.set(tabId, { ...base, ...sources.get(tabId), url, status: "reading" })
    options.onChange()

    const cached = await loadCached(url)
    if (cached && (!fresh || tab.discarded)) settle(tabId, token, { ...base, status: "ready", ...fromDoc(cached), note: "saved copy" })
    if (cached && !fresh) return

    if (tab.discarded || tab.status === "unloaded") {
      if (!cached) settle(tabId, token, { ...base, status: "asleep", note: "asleep: open the tab to wake it" })
      return
    }
    if (!/^(https?|file):/.test(url)) {
      settle(tabId, token, { ...base, status: "unreadable", note: "Chrome does not let extensions read this page" })
      return
    }
    try {
      const doc = await extractTab(tab)
      if (!doc.text.trim()) throw new Error("no text on this page")
      settle(tabId, token, { ...base, status: "ready", ...fromDoc(doc) })
      void storeCached(doc)
    } catch (error) {
      if (cached) return
      const message = error instanceof Error ? error.message : String(error)
      const asleep = /frame|No tab|not loaded|cannot be scripted|Cannot access/i.test(message) && tab.status !== "complete"
      settle(tabId, token, { ...base, status: asleep ? "asleep" : "unreadable", note: humanize(message, url) })
    }
  }

  function settle(tabId: number, token: number, source: Source & { text: string }) {
    if (readTokens.get(tabId) !== token) return
    sources.set(tabId, source)
    rebuild()
    options.onChange()
  }

  function rebuild() {
    const passages: Passage[] = []
    for (const source of sources.values()) {
      if (source.status !== "ready") continue
      for (const text of passagesOf(source.text)) passages.push({ id: passages.length, sourceId: source.tabId, title: source.title, text })
    }
    index = createIndex(passages)
  }

  return {
    async start() {
      await refreshGroups()
      await sync()
    },
    get groups() {
      return groups
    },
    get groupId() {
      return groupId
    },
    get followTitle() {
      return followTitle
    },
    get index() {
      return index
    },
    sources(): Source[] {
      return [...sources.values()].map(({ text: _text, ...source }) => source)
    },
    /** Follows `id` by hand from the picker; remembers its title so it is found again next time. */
    follow(id: number) {
      groupId = id
      pickedByHand = id !== NO_GROUP
      const group = groups.find((candidate) => candidate.id === id)
      if (group?.title) followTitle = group.title
      sources.clear()
      rebuild()
      options.onChange()
      scheduleSync()
      return group
    },
    setTitle(title: string) {
      followTitle = title
      pickedByHand = false
      void refreshGroups()
    },
    async reread(tabId: number) {
      const tab = await chrome.tabs.get(tabId)
      await read(tab, true)
    },
    async reveal(tabId: number) {
      const tab = await chrome.tabs.update(tabId, { active: true })
      if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true })
    },
    totalWords() {
      let total = 0
      for (const source of sources.values()) total += source.words
      return total
    },
  }
}

export type Library = ReturnType<typeof createLibrary>

function fromDoc(doc: Extracted) {
  return { url: doc.url, title: doc.title, text: doc.text, words: wordCount(doc.text), kind: doc.kind }
}

function humanize(message: string, url: string) {
  if (/file:/.test(url) && /permission|Cannot access/i.test(message)) return "allow file access for Contrail in chrome://extensions"
  if (/Cannot access|cannot be scripted|extensions gallery/i.test(message)) return "Chrome does not let extensions read this page"
  return message.length > 80 ? message.slice(0, 77) + "…" : message
}

async function loadCached(url: string): Promise<Extracted | undefined> {
  if (!url) return
  const key = CACHE_PREFIX + url
  const stored = await chrome.storage.local.get(key)
  return stored[key] as Extracted | undefined
}

async function storeCached(doc: Extracted) {
  const key = CACHE_PREFIX + doc.url
  const stored = await chrome.storage.local.get(CACHE_LIST)
  const list = ((stored[CACHE_LIST] as string[] | undefined) ?? []).filter((url) => url !== doc.url)
  list.push(doc.url)
  const evicted = list.splice(0, Math.max(0, list.length - CACHE_LIMIT))
  await chrome.storage.local.set({ [key]: doc, [CACHE_LIST]: list })
  if (evicted.length) await chrome.storage.local.remove(evicted.map((url) => CACHE_PREFIX + url))
}
