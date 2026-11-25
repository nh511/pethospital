import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Keep native wx/Page globals and shared module transformation deterministic on Windows.
    pool: "forks",
    fileParallelism: false,
    isolate: true,
  },
});
