import { defineConfig } from "vite";

const api = "http://127.0.0.1:8787";

export default defineConfig({
  server: {
    // The Bun server owns auth and the API; Vite serves the page.
    proxy: { "/auth": api, "/api": api },
  },
});
