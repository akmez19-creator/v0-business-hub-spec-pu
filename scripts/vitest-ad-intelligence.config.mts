import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
  test: {
    include: ['tests/ad-intelligence/**/*.test.ts', 'scripts/auth-middleware.test.ts'],
    environment: 'node', maxWorkers: 1, fileParallelism: false,
    testTimeout: 15_000, hookTimeout: 30_000, restoreMocks: true,
  },
})
