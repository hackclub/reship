import { defineConfig } from "vite";
import { resolve } from "node:path";

const api = "http://127.0.0.1:8787";

export default defineConfig({
  build: {
    // WebGL2 and popovers already rule out older browsers: ship modern syntax.
    target: "es2022",
    // three.js is one lazy chunk by design.
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: { main: resolve(import.meta.dirname, "index.html"), admin: resolve(import.meta.dirname, "admin.html"), cancelled: resolve(import.meta.dirname, "cancelled.html") },
    },
  },
  server: {
    // The Bun server owns auth and the API; Vite serves the page.
    proxy: { "/auth": api, "/api": api, "/media": api },
  },
});
