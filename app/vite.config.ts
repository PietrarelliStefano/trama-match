import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const engine = process.env.TRAMA_MATCH_ENGINE_URL ?? "http://127.0.0.1:8765";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": engine },
  },
  build: { outDir: "dist", sourcemap: true },
});
