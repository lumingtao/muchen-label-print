import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.mjs',
  use: { browserName: 'chromium' },
})
