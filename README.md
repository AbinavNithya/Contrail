<img src="docs/logo.svg" width="96" alt="Contrail logo: an open C with an orange top and a trail of dots leaving its gap">

# Contrail

**Never lose the flow of a sentence.** Contrail is a Chrome extension. A language model running on your own
graphics card keeps writing a few sentences ahead of you, grounded in whatever tabs you drag into a tab group called
`context`. Drag a knob to take its words, drag back to rewrite yours, and turn dials to bend what comes next.

It's free to run: there are no API keys or servers, and nothing you write leaves the browser. It's named for the faint
grey trail of words it leaves ahead of your cursor, and for the space-pilot lineage it comes from.

> **Built on Spaceship IDE.** Contrail's look and its controls (the knob, attention pins, dials, the focus monitor, the
> sounds) come from [Spaceship IDE](https://github.com/chuanqisun/spaceship) by Chuanqi Sun, MIT Media Lab, a design
> concept for steering language models in real time. Try the original at https://chuanqisun.github.io/spaceship/.

![Demo: three tabs are grouped as context, the writer types, grey words appear ahead, the knob takes four of them, Tab takes the rest, two words are rewritten, a phrase is pinned and a tone dial is turned](docs/demo.gif)

*The demo runs in the built-in simulator, which needs no model. With a real model the grey words are written fresh
each time, in your voice.*

## Why Contrail

Most AI writing tools either write the whole thing for you or interrupt you with pop-ups. Contrail does neither:

- **It waits.** Nothing appears until you pause, and typing makes it vanish.
- **You stay the author.** It offers the next sentence or two; you take it word by word, rewrite a span, or ignore it.
- **It reads what you read.** Put your sources in a tab group and it pulls the passages that matter to the paragraph
  you are writing right now, and shows you which ones.
- **It sounds like you.** It continues your own sentences and copies the voice samples you give it.
- **It's private and free.** The model runs on your own computer. No account, no API key, no server.

## Install

1. Unzip `contrail-extension.zip`. You'll get a folder with `manifest.json` at the top.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**, and pick that folder.
3. Pin Contrail to the toolbar and click it, or press **Alt+Shift+K**. It opens in the side panel. The **tab** button in
   the status bar opens a full-width version.

You need desktop Chrome 138 or newer.

## First flight

1. **Build a context group.** Right-click a tab → *Add tab to new group*, name the group `context`, and drag in every
   tab you're working from: articles, papers, book chapters, PDFs, your notes. You can also right-click any page →
   *Add this tab to Contrail's context group*. The **context** rail lists each tab as it's read. To follow a different
   group, pick it from **follow**.
2. **Write.** Start typing. When you pause at the end of a paragraph, words appear ahead of the caret in grey.
   It starts in **sim** mode: a word-chain simulator built from your sources, so you can learn the controls before
   downloading anything.
3. **Launch.** Click **mode sim** in the status bar, choose a model, and paste a few paragraphs of your own writing
   into **voice** so suggestions sound like you. Then click **launch**. The model downloads once (0.4 to 5 GB, cached by
   the browser) and after that loads from disk in seconds and works offline.

## Flying it

| Do this | To |
| --- | --- |
| Drag the knob forward over the grey words | Take that many words. Release to insert them as one undoable edit |
| Drag the knob back into your own text | Mark that span; release to get a rewrite of it, shown after the struck-through text |
| Double-click the knob | Get another take from the same spot |
| Double-click and hold the knob | Open the fan; sweep toward a dial and let go to add it |
| **Tab** | Take the whole suggestion, or ask for one if there isn't any |
| **Alt+→** | Take one word |
| **Alt+←** | Rewind a word; pause and the model rewrites from there |
| **Alt+]** / **Alt+[** | Next / previous take |
| **Alt+\\** | Suggest right here, even mid-paragraph |
| **Alt+P** (or the *pin* chip) | Pin the selected words |
| **Esc** | Dismiss |
| Type the same letters as the suggestion | Type through it; it stays |

The model keeps writing as long as you keep taking: when the buffer runs low (shown by the ring on the knob), it tops up.

**The focus monitor** (left rail) shows what the model is reading for the paragraph you're in:

- a meter for how strongly your paragraph pulls on each tab
- the passages it'll quote to the model
- the words in your draft that pulled them in, underlined

Click a passage to pin it so it's always included. Pinned phrases are shaded wherever they appear in your draft.

**Dials** (right column) lean the next words toward one end or the other: tone, register, pace, stance, detail,
sources, surprise and mood, or two ends you name yourself. *Surprise* also raises the sampling temperature, *pace*
changes length and *sources* changes how closely the model sticks to your tabs.

## Models

| Model | GPU memory | Notes |
| --- | --- | --- |
| SmolLM2 360M | 0.4 GB | Runs anywhere, rough prose |
| Qwen3 1.7B | 2.0 GB | Quick |
| **Llama 3.2 3B** | 2.2 GB | The default, balanced |
| Gemma 4 E2B | 3.3 GB | Natural, human-sounding prose |
| Qwen3.5 4B | 3.8 GB | Strong all-rounder |
| Llama 3.1 8B | 4.9 GB | Best writing, needs a 6 GB GPU |

Figures are for GPUs with 16-bit shader support; others get a somewhat larger 32-bit build automatically. The launch
dialog shows the real figure for your GPU and marks models you've already downloaded. Speed depends heavily on the GPU:
a small model on a recent laptop streams tens of tokens a second, and an older integrated GPU can be several times slower.

**Chrome built-in (Gemini Nano)** is the other engine. Chrome downloads it itself, and it needs a GPU with more than
4 GB of memory, or 16 GB of RAM, plus about 22 GB of free disk space. Turn it on under *On-device AI* in
`chrome://settings/ai`.

## How it works

```
tab group "context" ──► extract (Readability / pdf.js) ──► passages ──► BM25 index
                                                                          │
your paragraph ──► query (last ~90 words, current sentence, pins) ────────┤
                                                                          ▼
voice samples + top passages + pins + dials + draft tail ──► prompt ──► local model (WebLLM or Gemini Nano)
                                                                          │ stream
                       cleaner (echo, tags, spacing, no em dashes) ◄───┘
                                          │
                     words ahead, drawn inline in a mirror under a transparent textarea
```

- `src/context/`: follows the tab group, reads pages (Readability) and PDFs (pdf.js), splits them into passages and
  searches them with BM25. Retrieval needs no model, so it works the same on a page or a whole book.
- `src/llm/`: the engines (WebLLM, Gemini Nano, simulator) share one streaming interface. `prompt.ts` writes the
  instructions; `cleanup.ts` turns the raw stream into text that fits right after the caret.
- `src/editor/`: `suggest.ts` keeps the buffer of words ahead (pause → stream, type-through, take, top-up, rewind,
  takes); `surface.ts` draws them; `knob.ts` handles the gestures.
- `src/steer/` holds the dials and the fan; `src/focus/` the rail; `src/sound/` Spaceship's synthesized sounds.

## Build from source

```sh
npm install
npm run build        # typecheck, then build the unpacked extension into dist/
npm run dev          # rebuild on change, then press reload on chrome://extensions
```

## Limits worth knowing

- **Small models write like small models.** The voice samples, your own paragraphs before the caret, and continuation-style
  prompting help most. Bigger models write noticeably better.
- **Search is lexical (BM25).** It matches words, not meaning. Pinning the right passage is the fix when it misses.
- **Some pages can't be read:** Chrome's own pages, the Web Store, and canvas-drawn editors like Google Docs. For local
  files, turn on *Allow access to file URLs* for Contrail in `chrome://extensions`.
- **Tabs Chrome has put to sleep** are read once you open them again. Pages read before are cached.
- **Each model gets about a 4k-token window.** Contrail reads every page in full, but each suggestion sees only the
  most relevant parts: with WebLLM, your last ~800 words and up to four passages; with Gemini Nano, about half that, to
  keep it quick. Pins and voice samples always go in.
- **No em dashes.** The model is told never to use them, and any that slip through become commas.

## Status

Contrail is an early version (0.2). Tested in Chrome for Testing: reading tab groups (pages and PDFs), the simulator,
the knob, takes, rewinding, pins, dials, the fan, the side panel layout, the WebLLM launch path up to the model
download, and the Gemini Nano path against a stand-in for Chrome's model. Writing with Gemini Nano has been tried on a
real machine; writing with WebLLM models has not been tested on real hardware yet.

## Roadmap

- **Source briefs:** notes on every source, written once in the background and sent with every suggestion, so the
  model never loses sight of any of your material.
- **Fill the window:** pack in as much context as each model can hold, and reuse what doesn't change.
- **Learn your voice:** use the paragraphs you write and accept as voice samples automatically.
- **Match by meaning:** choose passages by what they mean, not only the words they share.
- **Write anywhere:** suggestions inside other sites' text boxes, not only Contrail's own editor.

## Troubleshooting

- **"WebGPU is not available" / "no GPU adapter":** check `chrome://gpu`. On Linux you may need
  `--enable-unsafe-webgpu --enable-features=Vulkan`.
- **"ran out of memory":** pick a smaller model, or close other GPU-heavy tabs.
- **The model won't download:** it comes from huggingface.co. Company networks sometimes block it.
- To free disk space, clear Contrail's storage from `chrome://settings/content/all`, or remove the extension.

## Credits and citation

Contrail is a writing tool built on the interaction design of **Spaceship IDE** by Chuanqi Sun (MIT Media Lab). The
sound engine is copied from it, the visual language and the knob, pin, dial and meter designs are adapted from it, and
each borrowing file says so in its first line. Spaceship's MIT license and copyright notice are kept in
[NOTICE.md](NOTICE.md), along with the licenses of the bundled libraries.

As its author asks, if you build on this work please cite Spaceship IDE:

```bibtex
@misc{sun2026spaceship,
  author       = {Sun, Chuanqi},
  title        = {Spaceship {IDE}: Steer Your Ideas in Realtime, Space Pilot Style},
  year         = {2026},
  publisher    = {GitHub},
  howpublished = {\url{https://github.com/chuanqisun/spaceship}},
  note         = {Demo: \url{https://chuanqisun.github.io/spaceship/}}
}
```

Contrail's own citation, with Spaceship listed as a reference, is in [CITATION.cff](CITATION.cff); GitHub shows it under
"Cite this repository".

## License

MIT. See [LICENSE](LICENSE). Third-party notices are in [NOTICE.md](NOTICE.md).
