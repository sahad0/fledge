import { defineConfig } from "vitest/config";

// Unit tests for the UI's pure helpers. They run in Node; nothing here needs a DOM.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
