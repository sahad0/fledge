import { defineConfig } from "vitest/config";

// Unit tests for the UI's pure helpers, plus component tests that render screens to static HTML
// with react-dom/server. They run in Node; nothing here needs a browser DOM.
export default defineConfig({
  define: { __FLEDGE_MOCK__: "false" },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
  },
});
