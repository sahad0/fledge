import { defineConfig } from "vitest/config";

// Unit tests for the desktop app's own rules. They never start Electron, so they run anywhere,
// including CI jobs that skip Electron's download.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
