import { defineConfig, devices } from '@playwright/test';

/**
 * The end-to-end run drives the server against a scripted cluster
 * (`dist/dev/fixture-server.js`), not a real one, so the flow it asserts is a
 * fact rather than a race with a scheduler. See e2e/replacement.spec.ts for the
 * variant that runs against a real kind cluster.
 *
 * `channel: 'chrome'` uses the Chrome already on the machine, so CI does not
 * have to download a browser to run one test.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4400',
    trace: 'retain-on-failure',
    viewport: { width: 1600, height: 1000 },
  },
  projects: [
    /* Locally: reuse the Chrome already on the machine, so nothing is downloaded. */
    {
      name: 'chrome',
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    },
    /* CI: a runner has no branded Chrome, so use Playwright's own chromium. */
    {
      name: 'chromium-ci',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'node ../server/dist/dev/fixture-server.js --port 4400',
    url: 'http://127.0.0.1:4400/api/health',
    reuseExistingServer: !process.env['CI'],
    timeout: 60_000,
  },
});
