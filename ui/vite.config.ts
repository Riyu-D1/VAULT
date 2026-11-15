import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    proxy: { "/api": "http://localhost:7123", "/mcp": "http://localhost:7123" },
  },
  build: { outDir: "dist", sourcemap: false },
});
