import { Readability } from "@mozilla/readability"

export type Extracted = { url: string; title: string; text: string; kind: "page" | "pdf" }

/** Pages longer than this are cut: a few books' worth, which still searches in milliseconds. */
const MAX_CHARS = 3_000_000

/**
 * Reads a tab's main text. Web pages are snapshotted in the tab and cleaned with Readability here;
 * PDFs (Chrome's viewer exposes no text) are fetched and read with pdf.js.
 */
export async function extractTab(tab: chrome.tabs.Tab): Promise<Extracted> {
  const url = tab.url ?? tab.pendingUrl ?? ""
  if (isPdfUrl(url)) return extractPdf(url, tab.title)
  const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: snapshot })
  const page = injection?.result as Snapshot | undefined
  if (!page) throw new Error("the page returned nothing")
  if (page.contentType === "application/pdf") return extractPdf(page.url || url, page.title || tab.title)
  const text = readable(page) ?? page.text
  return { url: page.url || url, title: page.title || tab.title || url, text: tidy(text).slice(0, MAX_CHARS), kind: "page" }
}

type Snapshot = { url: string; title: string; contentType: string; html: string; text: string }

/** Runs inside the tab, so it must not refer to anything outside itself. */
function snapshot(): Snapshot {
  return {
    url: location.href,
    title: document.title,
    contentType: document.contentType,
    html: document.documentElement.outerHTML.slice(0, 20_000_000),
    text: document.body?.innerText ?? "",
  }
}

function readable(page: Snapshot): string | undefined {
  try {
    const doc = new DOMParser().parseFromString(page.html, "text/html")
    const base = doc.createElement("base")
    base.href = page.url
    doc.head.prepend(base)
    const article = new Readability(doc, { charThreshold: 300, keepClasses: false }).parse()
    if (!article?.content) return
    const text = blockText(article.content)
    // Readability sometimes keeps only a teaser; the visible text is then the better read.
    return text.length > Math.min(1500, page.text.length * 0.3) ? text : undefined
  } catch (error) {
    console.warn("readability failed", error)
  }
}

const BLOCK = /^(P|DIV|SECTION|ARTICLE|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|TR|TABLE|FIGCAPTION|DD|DT|HEADER|FOOTER)$/

/** Text of an HTML fragment with a blank line between blocks, the way a reader sees paragraphs. */
function blockText(html: string) {
  const root = new DOMParser().parseFromString(html, "text/html").body
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.textContent ?? "")
    else if (node instanceof HTMLElement) {
      if (node.tagName === "BR") return void parts.push("\n")
      if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|MATH)$/.test(node.tagName)) return
      const isBlock = BLOCK.test(node.tagName)
      if (isBlock) parts.push("\n\n")
      if (node.tagName === "LI") parts.push("• ")
      node.childNodes.forEach(walk)
      if (isBlock) parts.push("\n\n")
    }
  }
  walk(root)
  return parts.join("")
}

function tidy(text: string) {
  return text
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function isPdfUrl(url: string) {
  try {
    const { pathname, hostname } = new URL(url)
    return /\.pdf$/i.test(pathname) || (hostname.endsWith("arxiv.org") && pathname.startsWith("/pdf/"))
  } catch {
    return false
  }
}

async function extractPdf(url: string, title?: string): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist")
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  const response = await fetch(url)
  if (!response.ok) throw new Error(`could not download the PDF (${response.status})`)
  const data = new Uint8Array(await response.arrayBuffer())
  const task = pdfjs.getDocument({ data, disableFontFace: true, useWasm: false, verbosity: pdfjs.VerbosityLevel.ERRORS })
  const pdf = await task.promise
  const pages: string[] = []
  let length = 0
  for (let number = 1; number <= pdf.numPages && length < MAX_CHARS; number++) {
    const page = await pdf.getPage(number)
    const content = await page.getTextContent()
    let line = ""
    const lines: string[] = []
    for (const item of content.items) {
      if (!("str" in item)) continue
      line += item.str
      if (item.hasEOL) {
        lines.push(line)
        line = ""
      }
    }
    if (line) lines.push(line)
    const text = joinPdfLines(lines)
    pages.push(text)
    length += text.length
    page.cleanup()
  }
  const metadata = await pdf.getMetadata().catch(() => undefined)
  const metaTitle = (metadata?.info as { Title?: string } | undefined)?.Title
  await task.destroy()
  return { url, title: metaTitle || title || url.split("/").pop() || url, text: tidy(pages.join("\n\n")).slice(0, MAX_CHARS), kind: "pdf" }
}

/** PDF lines break mid-sentence; rejoin them, keeping breaks after sentence ends and short heading-like lines. */
function joinPdfLines(lines: string[]) {
  let text = ""
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      text += "\n\n"
      continue
    }
    if (!text || text.endsWith("\n")) text += line
    else if (text.endsWith("-") && /^[a-z]/.test(line)) text = text.slice(0, -1) + line
    else if (/[.!?:]["”’)]?$/.test(text) && /^[A-Z0-9•(\[]/.test(line) && line.length < 90) text += "\n" + line
    else text += " " + line
  }
  return text
}
