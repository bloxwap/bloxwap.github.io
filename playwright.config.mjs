import {defineConfig, devices} from '@playwright/test';

const port = Number(process.env.PORT ?? 5260);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError(`Invalid PORT: ${process.env.PORT}`);
// SITE_ROOT is read directly by scripts/serve.mjs from the inherited environment (no shell interpolation).
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  workers: process.env.CI ? 4 : undefined,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {baseURL: `http://127.0.0.1:${port}`},
  projects: [{name: 'chromium', use: {...devices['Desktop Chrome']}}],
  webServer: {
    command: `node scripts/serve.mjs --port ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: !process.env.CI,
  },
});
