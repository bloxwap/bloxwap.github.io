import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_ROOT, optimizePng, parseArgs, renderOg} from './og.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('parseArgs handles defaults, valid flags, and rejects invalid ports or roots', () => {
  assert.deepEqual(parseArgs([]), {root: DEFAULT_ROOT, port: 5263});
  assert.deepEqual(parseArgs(['--port', '0', '--root', '/tmp/site']), {root: resolve('/tmp/site'), port: 0});
  assert.deepEqual(parseArgs(['--port', '5264']), {root: DEFAULT_ROOT, port: 5264});

  for (const argv of [
    ['--port'],
    ['--port', ''],
    ['--port', 'abc'],
    ['--port', '-1'],
    ['--port', '65536'],
    ['--port', '5263.5'],
    ['--port', '--root', '/tmp/site'],
    ['--root'],
    ['--root', ''],
    ['--root', '--port', '5264'],
  ]) {
    assert.throws(() => parseArgs(argv), RangeError, `expected parseArgs(${JSON.stringify(argv)}) to throw`);
  }
});

test('renderOg closes server when launch() or browser.close() rejects and never hangs Node', async () => {
  let serverClosed = false;
  await assert.rejects(() => renderOg({
    root,
    port: 0,
    serveFn: async () => ({address: () => ({port: 12345}), close: () => { serverClosed = true; }}),
    launch: async () => { throw new Error('chromium missing'); },
    log: () => {},
  }), /chromium missing/);
  assert.equal(serverClosed, true);

  let serverClosedAfterCloseError = false;
  await assert.rejects(() => renderOg({
    root,
    port: 0,
    serveFn: async () => ({address: () => ({port: 12345}), close: () => { serverClosedAfterCloseError = true; }}),
    launch: async () => ({
      newPage: async () => { throw new Error('newPage boom'); },
      close: async () => { throw new Error('close boom'); },
    }),
    log: () => {},
  }), /close boom/);
  assert.equal(serverClosedAfterCloseError, true);

  // Subprocess proof with real serve(): process exits cleanly rather than hanging on an open socket
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {renderOg} from ${JSON.stringify(join(root, 'scripts/og.mjs'))};
    try {
      await renderOg({root: ${JSON.stringify(root)}, port: 0, launch: async () => { throw new Error('launch failed'); }});
    } catch (e) {
      console.log('CAUGHT=' + e.message);
    }
  `], {encoding: 'utf8', timeout: 15_000});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.signal, null);
  assert.equal(result.stdout.trim(), 'CAUGHT=launch failed');
});

test('renderOg writes screenshot and closes browser and server on success and font failure', async () => {
  let browserClosed = false;
  let serverClosed = false;
  const logs = [];
  let screenshotPath = '';
  const result = await renderOg({
    root: '/tmp/og-test',
    port: 0,
    serveFn: async () => ({address: () => ({port: 4321}), close: () => { serverClosed = true; }}),
    launch: async () => ({
      newPage: async () => ({
        goto: async url => { assert.equal(url, 'http://127.0.0.1:4321/scripts/og-card.html'); },
        evaluate: async () => true,
        screenshot: async ({path}) => { screenshotPath = path; },
      }),
      close: async () => { browserClosed = true; },
    }),
    log: msg => logs.push(msg),
  });
  assert.equal(result, join('/tmp/og-test', 'og/home.png'));
  assert.equal(screenshotPath, result);
  assert.equal(browserClosed, true);
  assert.equal(serverClosed, true);
  assert.match(logs[0], /wrote og\/home\.png/);

  let failedBrowserClosed = false;
  let failedServerClosed = false;
  await assert.rejects(() => renderOg({
    root: '/tmp/og-test',
    port: 0,
    serveFn: async () => ({address: () => ({port: 4321}), close: () => { failedServerClosed = true; }}),
    launch: async () => ({
      newPage: async () => ({
        goto: async () => {},
        evaluate: async () => false,
        screenshot: async () => {},
      }),
      close: async () => { failedBrowserClosed = true; },
    }),
    log: () => {},
  }), /Bloxwap Sans\/Mono did not load/);
  assert.equal(failedBrowserClosed, true);
  assert.equal(failedServerClosed, true);
});

test('optimizePng handles missing files, unavailable zopflipng, errors, and atomic replacement', () => {
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'og-opt-'));
  try {
    const missing = join(dir, 'missing.png');
    assert.equal(optimizePng(missing), false);

    const png = join(dir, 'home.png');
    writeFileSync(png, 'orig');

    // ENOENT gracefully skips
    assert.equal(optimizePng(png, {exec: () => ({error: Object.assign(new Error('missing'), {code: 'ENOENT'})})}), false);
    assert.equal(readFileSync(png, 'utf8'), 'orig');

    // Non-zero exit throws and preserves original
    assert.throws(() => optimizePng(png, {exec: () => ({status: 2, stderr: 'bad png'})}), /zopflipng failed \(2\): bad png/);
    assert.equal(readFileSync(png, 'utf8'), 'orig');

    // Status 0 with missing or empty output throws and preserves original
    assert.throws(() => optimizePng(png, {exec: () => ({status: 0})}), /non-empty PNG/);
    assert.equal(readFileSync(png, 'utf8'), 'orig');
    assert.throws(() => optimizePng(png, {
      exec: (_cmd, args) => {
        writeFileSync(args[3], '');
        return {status: 0};
      },
    }), /non-empty PNG/);
    assert.equal(readFileSync(png, 'utf8'), 'orig');

    // Success replaces file atomically
    assert.equal(optimizePng(png, {
      exec: (_cmd, args) => {
        writeFileSync(args[3], 'optimized');
        return {status: 0};
      },
    }), true);
    assert.equal(readFileSync(png, 'utf8'), 'optimized');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
