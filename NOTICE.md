# Notices

## Spaceship IDE

Contrail's visual language and interaction design (the knob, its buffer ring and hold sweep, attention shading, the
meters, the dials, the crosshair and the tray) are adapted from Spaceship IDE by Chuanqi Sun, MIT Media Lab:
https://github.com/chuanqisun/spaceship. `src/sound/engine.ts` and `src/sound/sounds.ts` are copied from it with small
changes, and parts of `src/styles.css` follow its stylesheet. Files that borrow from it say so in their first line.
Contrail was built against Spaceship at commit `e567943134da28e337ccab6662e5a11fa4869fed` (23 November 2026).

If you build on this work, the Spaceship author asks to be cited:

    Sun, Chuanqi. Spaceship IDE: Steer Your Ideas in Realtime, Space Pilot Style. GitHub, 2026.
    https://github.com/chuanqisun/spaceship

Spaceship IDE is distributed under this license:

MIT License

Copyright (c) 2026 Sun

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Bundled libraries

- WebLLM (@mlc-ai/web-llm), Apache License 2.0, https://github.com/mlc-ai/web-llm
- Readability (@mozilla/readability), Apache License 2.0, https://github.com/mozilla/readability
- PDF.js (pdfjs-dist), Apache License 2.0, https://github.com/mozilla/pdf.js
- JetBrains Mono (@fontsource-variable/jetbrains-mono), SIL Open Font License 1.1, https://github.com/JetBrains/JetBrainsMono

Model weights are not bundled. WebLLM downloads them from Hugging Face on first launch; each model has its own license
(Llama 3.x Community License, Gemma Terms of Use, Apache 2.0 for Qwen and SmolLM2), which you accept by using it.
