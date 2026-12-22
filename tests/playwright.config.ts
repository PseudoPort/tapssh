import { mkdirSync } from 'node:fs'
import { defineConfig } from '@playwright/test'
import { SHORT_LIVED_WORKER, WORKER } from './support/workers'

const CI = !!process.env.CI
const LONG = 'server/lifetime.spec.ts'

mkdirSync('results', { recursive: true })

/** Starts the worker. What it prints goes into a file, `results/worker-8788.log` for example. */
function wranglerDev(url: string, options = '') {
  const { port } = new URL(url)
  const results = `../../tests/results/worker-${port}`
  return {
    command: `npx wrangler dev --ip 127.0.0.1 --port ${port} --inspector-port 0 --persist-to ${results} ${options} > ${results}.log 2>&1`,
    cwd: '../apps/worker',
    url: `${url}/api/health`,
    env: { WRANGLER_SEND_METRICS: 'false' },
    reuseExistingServer: !CI,
  }
}

export default defineConfig({
  testDir: '.',
  outputDir: 'results/tests',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'results/report', open: 'never' }],
    ...(CI ? [['github'] as const] : []),
  ],

  // Many tests spend most of their time waiting for a timeout to pass.
  fullyParallel: true,
  workers: 6,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: CI,
  retries: CI ? 1 : 0,

  use: {
    // A phone, unless a test asks for something else.
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    actionTimeout: 10_000,
    permissions: ['clipboard-read', 'clipboard-write'],
    screenshot: 'only-on-failure',
    trace: CI ? 'on-first-retry' : 'off',
  },

  projects: [
    // Mostly waiting, for minutes. That is no problem if it starts first.
    { name: 'long', testMatch: LONG },
    { name: 'other', testIgnore: LONG },
  ],

  webServer: [
    wranglerDev(WORKER),
    wranglerDev(SHORT_LIVED_WORKER, '--tsconfig ../../tests/short-lived/tsconfig.json'),
  ],
})
