import { defineConfig } from "vitest/config"

// Separate processes, so each test file's HOME and cwd changes stay its own.
export default defineConfig({ test: { pool: "forks" } })
