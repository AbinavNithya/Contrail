import { addPin, loadSettings } from "./shared/store.ts"

/** The toolbar button opens the side panel; right-click menus pin a selection or add a tab to the context group. */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "pin-selection", title: "Pin “%s” to Contrail", contexts: ["selection"] })
    chrome.contextMenus.create({ id: "add-tab", title: "Add this tab to Contrail's context group", contexts: ["page", "frame", "link"] })
  })
})

chrome.runtime.onStartup.addListener(openPanelOnClick)
chrome.runtime.onInstalled.addListener(openPanelOnClick)

function openPanelOnClick() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "pin-selection" && info.selectionText) {
    await addPin({ text: info.selectionText, kind: "quote", source: tab?.title, url: tab?.url })
  }
  if (info.menuItemId === "add-tab" && tab?.id !== undefined && tab.windowId !== undefined) {
    await addToContextGroup(tab.id, tab.windowId)
  }
})

/** Puts the tab in this window's group named after the followed title, creating the group if there is none. */
async function addToContextGroup(tabId: number, windowId: number) {
  const { followTitle } = await loadSettings()
  const title = followTitle.trim() || "context"
  const groups = await chrome.tabGroups.query({ windowId })
  const group = groups.find((candidate) => (candidate.title ?? "").trim().toLowerCase() === title.toLowerCase())
  if (group) {
    await chrome.tabs.group({ groupId: group.id, tabIds: [tabId] })
    return
  }
  const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } })
  await chrome.tabGroups.update(groupId, { title, color: "orange" })
}
