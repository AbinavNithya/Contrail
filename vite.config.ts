import { defineConfig } from "vite"

/**
 * Builds the unpacked extension into dist/: the panel page (side panel and tab view), the background service worker
 * at a fixed name the manifest points to, and the WebLLM and pdf.js workers. Everything is bundled; nothing loads from a CDN.
 */
export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2023",
    modulePreload: false,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      input: { panel: "panel.html", faq: "faq.html", background: "src/background.ts" },
      output: {
        entryFileNames: (chunk) => (chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js"),
      },
    },
  },
  worker: { format: "es" },
})
