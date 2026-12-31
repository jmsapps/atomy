import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: at("recorder"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: at("dist/recorder-extension"),
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: { input: { strip: at("recorder/strip.html"), panel: at("recorder/panel.html") } },
  },
});
