// Renders og/home.png (1200x630) from scripts/og-card.html with the site's HIG roles and fonts.
//   bun run og [-- --port 5263] [-- --root <dir>]
import {spawnSync} from 'node:child_process';
import {existsSync, renameSync, rmSync, statSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parsePort, serve} from './serve.mjs';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Losslessly recompresses a PNG in place with zopflipng when installed; no-op if unavailable. */
export function optimizePng(filePath, {exec = spawnSync} = {}) {
  if (!existsSync(filePath)) return false;
  const tmpPath = `${filePath}.zopfli.tmp`;
  try {
    const res = exec('zopflipng', ['-y', '-m', filePath, tmpPath], {stdio: 'pipe'});
    if (res?.error?.code === 'ENOENT') return false;
    if (res?.error) throw res.error;
    if (res?.status !== 0) {
      throw new Error(`zopflipng failed (${res?.status}): ${String(res?.stderr || '').trim()}`);
    }
    const outStat = statSync(tmpPath, {throwIfNoEntry: false});
    if (!outStat?.isFile() || outStat.size === 0) {
      throw new Error('zopflipng did not produce a non-empty PNG');
    }
    renameSync(tmpPath, filePath);
    return true;
  } finally {
    rmSync(tmpPath, {force: true});
  }
}

async function defaultLaunch() {
  const {chromium} = await import('@playwright/test');
  return chromium.launch();
}

export function parseArgs(argv = process.argv.slice(2)) {
  const arg = name => {
    const i = argv.indexOf(name);
    if (i < 0) return undefined;
    const value = argv[i + 1];
    if (typeof value !== 'string' || value.startsWith('--')) throw new RangeError(`${name} requires a value`);
    return value;
  };
  const rootArg = arg('--root');
  if (rootArg === '') throw new RangeError('--root requires a directory path');
  const portArg = arg('--port');
  return {
    root: rootArg ? resolve(rootArg) : DEFAULT_ROOT,
    port: portArg === undefined ? 5263 : parsePort(portArg, '--port'),
  };
}

export async function renderOg({root = DEFAULT_ROOT, port = 5263, serveFn = serve, launch = defaultLaunch, optimizePngFn = optimizePng, log = console.log} = {}) {
  const parsedPort = parsePort(port);
  const server = await serveFn({root, port: parsedPort});
  try {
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
      const optimized = optimizePngFn(outputPath);
      log(optimized ? 'og: wrote og/home.png (1200x630, zopflipng lossless)' : 'og: wrote og/home.png (1200x630)');
      return outputPath;
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}

if (import.meta.main) await renderOg(parseArgs());
