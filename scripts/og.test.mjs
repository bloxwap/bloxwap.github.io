import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_ROOT, parseArgs, renderOg} from './og.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

function withMockDocument(doc, fn) {
  const prev = globalThis.document;
  globalThis.document = doc;
  try { return fn(); } finally {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
}

test('parseArgs handles defaults and explicit --port/--root', () => {
  assert.deepEqual(parseArgs([]), {root: DEFAULT_ROOT, port: 5263});
  assert.deepEqual(parseArgs(['--port', '6000', '--root', '/tmp/site']), {root: '/tmp/site', port: 6000});
});

test('renderOg writes screenshot, checks fonts, and closes browser/server on success and failure', async () => {
  const dir = mkdtempSync(join(scratch, 'og-unit-'));
  try {
    mkdirSync(join(dir, 'og'));
    const events = [];
    const makeDeps = ({sans = true, mono = true} = {}) => ({
      serveFn: async () => ({
        address: () => ({port: 5555}),
        close: () => { events.push('server.close'); },
      }),
      launch: async () => ({
        newPage: async opts => {
          events.push(['newPage', opts]);
          return {
            goto: async (url, opts2) => { events.push(['goto', url, opts2]); },
            evaluate: async fn => withMockDocument({
              fonts: {
                ready: Promise.resolve(),
                check: spec => (spec.includes('Bloxwap Sans') ? sans : mono),
              },
            }, fn),
            screenshot: async opts2 => {
              events.push(['screenshot', opts2]);
              writeFileSync(opts2.path, 'png-bytes');
            },
          };
        },
        close: async () => { events.push('browser.close'); },
      }),
    });

    const logs = [];
    const out = await renderOg({root: dir, port: 5555, ...makeDeps(), log: msg => logs.push(msg)});
    assert.equal(out, join(dir, 'og/home.png'));
    assert.equal(readFileSync(out, 'utf8'), 'png-bytes');
    assert.deepEqual(logs, ['og: wrote og/home.png (1200x630)']);
    assert.ok(events.includes('browser.close'));
    assert.ok(events.includes('server.close'));

    // Sans font missing -> throws and still cleans up
    events.length = 0;
    await assert.rejects(
      () => renderOg({root: dir, port: 5555, ...makeDeps({sans: false, mono: true}), log: () => {}}),
      /Bloxwap Sans\/Mono did not load/,
    );
    assert.ok(events.includes('browser.close'));
    assert.ok(events.includes('server.close'));

    // Mono font missing -> throws and still cleans up
    await assert.rejects(
      () => renderOg({root: dir, port: 5555, ...makeDeps({sans: true, mono: false}), log: () => {}}),
      /Bloxwap Sans\/Mono did not load/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI entrypoint runs end-to-end offline with stubbed Playwright browser', () => {
  const dir = mkdtempSync(join(scratch, 'og-cli-'));
  try {
    mkdirSync(join(dir, 'og'));
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `
      import {registerHooks} from 'node:module';
      import {writeFileSync} from 'node:fs';
      const stubUrl = 'data:text/javascript,' + encodeURIComponent(\`
        import {writeFileSync} from 'node:fs';
        export const chromium = {
          async launch() {
            return {
              async newPage() {
                return {
                  async goto() {},
                  async evaluate(fn) {
                    globalThis.document = {fonts: {ready: Promise.resolve(), check: () => true}};
                    try { return await fn(); } finally { delete globalThis.document; }
                  },
                  async screenshot({path}) { writeFileSync(path, 'stub-png'); },
                };
              },
              async close() {},
            };
          },
        };
      \`);
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === '@playwright/test') return {url: stubUrl, shortCircuit: true};
          return nextResolve(specifier, context);
        },
      });
    `);
    const run = spawnSync(process.execPath, ['--import', preload, join(root, 'scripts/og.mjs'), '--root', dir, '--port', '0'], {cwd: root, encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /og: wrote og\/home\.png \(1200x630\)/);
    assert.equal(readFileSync(join(dir, 'og/home.png'), 'utf8'), 'stub-png');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
