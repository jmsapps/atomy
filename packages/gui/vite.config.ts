import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Relative asset URLs so the built editor works from any install directory.
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
});
