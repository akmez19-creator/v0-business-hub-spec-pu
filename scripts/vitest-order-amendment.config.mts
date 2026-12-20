import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
  test: { include: ['scripts/order-amendment-route.test.ts', 'lib/round-outcome-actions.test.ts'], environment: 'node' },
})
