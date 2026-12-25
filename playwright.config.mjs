import {createServer} from 'node:net';
import {defineConfig, devices} from '@playwright/test';

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      server.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

const explicitPort = process.env.PORT !== undefined;
const rawPort = explicitPort
  ? process.env.PORT
  : process.env.PLAYWRIGHT_PORT || String(await findFreePort());
const portLabel = explicitPort ? 'PORT' : 'PLAYWRIGHT_PORT';
if (!/^\d+$/.test(rawPort)) throw new RangeError(`Invalid ${portLabel}: ${rawPort}`);
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError(`Invalid ${portLabel}: ${rawPort}`);
if (!explicitPort && !process.env.PLAYWRIGHT_PORT) process.env.PLAYWRIGHT_PORT = String(port);

// SITE_ROOT is read directly by scripts/serve.mjs from the inherited environment (no shell interpolation).
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  workers: process.env.CI ? 4 : undefined,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {baseURL: `http://127.0.0.1:${port}`, reducedMotion: 'reduce'},
  projects: [{name: 'chromium', use: {...devices['Desktop Chrome']}}],
  webServer: {
    command: `node scripts/serve.mjs --port ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: !process.env.CI && explicitPort,
  },
});
