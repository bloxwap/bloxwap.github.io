// Renders og/home.png (1200x630) from scripts/og-card.html with the site's HIG roles and fonts.
//   npm run og [-- --port 5263]
import {chromium} from '@playwright/test';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serve} from './serve.mjs';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function parseArgs(argv = process.argv.slice(2)) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    root: arg('--root') ? resolve(arg('--root')) : DEFAULT_ROOT,
    port: Number(arg('--port') ?? 5263),
  };
}

export async function renderOg({root = DEFAULT_ROOT, port = 5263, serveFn = serve, launch = () => chromium.launch(), log = console.log} = {}) {
  const server = await serveFn({root, port});
  const browser = await launch();
  const outputPath = join(root, 'og/home.png');
  try {
    const page = await browser.newPage({viewport: {width: 1200, height: 630}, deviceScaleFactor: 1});
    const boundPort = server.address().port;
    await page.goto(`http://127.0.0.1:${boundPort}/scripts/og-card.html`, {waitUntil: 'networkidle'});
    await page.evaluate(() => document.fonts.ready);
    const loaded = await page.evaluate(() => document.fonts.check('600 96px "Bloxwap Sans"') && document.fonts.check('600 24px "Bloxwap Mono"'));
    if (!loaded) throw Error('Bloxwap Sans/Mono did not load');
    await page.screenshot({path: outputPath, clip: {x: 0, y: 0, width: 1200, height: 630}});
    log('og: wrote og/home.png (1200x630)');
    return outputPath;
  } finally {
    await browser.close();
    server.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  return renderOg(parseArgs(argv));
}

if (import.meta.main) await main();
