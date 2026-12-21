import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.spec.ts", "src/**/*.test.ts"],
    // Several specs use the shared dev Postgres (post-order tasks, upload recovery); running
    // files in parallel made them see each other's rows and fail at random.
    fileParallelism: false,
  },
})
