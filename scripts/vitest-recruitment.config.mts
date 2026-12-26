import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve:{alias:{'@':fileURLToPath(new URL('../',import.meta.url))}},
  esbuild:{jsx:'automatic'},
  test:{include:['lib/recruitment/*.test.ts','components/recruitment/*.test.tsx','components/dashboard/admin-navigation-model.test.ts','lib/inbox-ai-agent/provider-recovery.test.ts','app/api/recruitment/*.test.ts','app/api/cron/recruitment/*.test.ts']},
})
