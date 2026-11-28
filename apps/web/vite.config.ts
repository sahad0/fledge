import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = `http://127.0.0.1:${process.env.FLEDGE_PORT ?? "4317"}`;

// changeOrigin rewrites Host to the server's, which only accepts 127.0.0.1 and localhost on its
// own port. The browser's Origin (this dev server) is on the server's default allow list.
const proxy = { target: server, changeOrigin: true };

export default defineConfig(({ mode }) => {
  // A literal flag, so a normal build drops the mock client and its sample data entirely.
  const mock = mode === "mock" || process.env.VITE_FLEDGE_MOCK === "1";
  return {
    plugins: [react(), tailwindcss()],
    define: { __FLEDGE_MOCK__: JSON.stringify(mock) },
    server: {
      port: 5173,
      strictPort: true,
      host: "127.0.0.1",
      proxy: {
        "/api": proxy,
        "/hooks": proxy,
        "/mcp": proxy,
        "/ws": { ...proxy, ws: true },
      },
    },
  };
});
