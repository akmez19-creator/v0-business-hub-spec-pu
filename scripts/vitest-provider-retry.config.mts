import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('../', import.meta.url)) } },
  test: {
    include: [
      'lib/ai/standby.test.ts',
      'lib/inbox-ai-agent/provider-retry.test.ts',
      'lib/inbox-ai-agent/provider-recovery.test.ts',
      'scripts/provider-retry-store.test.ts',
    ],
    environment: 'node',
  },
})
