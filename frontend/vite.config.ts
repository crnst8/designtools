import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      // Site scans can take a while in headless Chrome — don't cut them off.
      "/api": { target: "http://localhost:3031", changeOrigin: true, timeout: 120_000 },
    },
  },
});
