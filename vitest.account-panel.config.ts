import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
  test: { include: ['lib/admin-account-panel/*.test.ts', 'lib/rider-home.test.ts', 'lib/rider-orders.test.ts', 'lib/contractor-home.test.ts', 'app/api/admin/account-panel/*.test.ts'] },
})
