import { WebWorkerMLCEngineHandler } from "@mlc-ai/web-llm"

/** The model runs here, off the page's thread, so typing and dragging stay smooth while it computes. */
const handler = new WebWorkerMLCEngineHandler()
self.onmessage = (message: MessageEvent) => handler.onmessage(message)
