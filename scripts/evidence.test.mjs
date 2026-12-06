import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectEvidence, parseArgs} from './evidence.mjs';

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

test('parseArgs returns defaults and explicit flags', () => {
  assert.deepEqual(parseArgs([]), {
    root: resolve('.'),
    label: 'after',
    out: resolve('evidence/hig-61'),
    port: 5261,
  });
  assert.deepEqual(parseArgs(['--root', '/tmp/site', '--label', 'before', '--out', '/tmp/out', '--port', '5300']), {
    root: '/tmp/site',
    label: 'before',
    out: '/tmp/out',
    port: 5300,
  });
});

test('collectEvidence records screenshots, origin-filtered transfer bytes, and JSON report', async () => {
  const out = mkdtempSync(join(scratch, 'evidence-unit-'));
  try {
    const screenshots = [];
    let closedServer = false;
    let closedBrowser = false;
    const logs = [];

    const report = await collectEvidence({
      root,
      label: 'after',
      out,
      port: 5556,
      serveFn: async () => ({
        address: () => ({port: 5556}),
        close: () => { closedServer = true; },
      }),
      launch: async () => ({
        version: () => '156.0.0',
        newContext: async () => ({
          newPage: async () => {
            const listeners = [];
            return {
              on(event, fn) { if (event === 'response') listeners.push(fn); },
              async goto(url) {
                const origin = new URL(url).origin;
                const mockResponses = [
                  {url: () => url, status: () => 200, headers: () => ({'content-type': 'text/html; charset=utf-8'}), body: async () => Buffer.from('<html><body>hello world hello world</body></html>')},
                  {url: () => `${origin}/styles.css`, status: () => 200, headers: () => ({'content-type': 'text/css'}), body: async () => Buffer.from('body{margin:0}')},
                  {url: () => `${origin}/assets/font/BloxwapSans-Variable.woff2`, status: () => 200, headers: () => ({'content-type': 'font/woff2'}), body: async () => Buffer.from('fontdata')},
                  {url: () => `${origin}/lockup.svg`, status: () => 200, headers: () => ({'content-type': 'image/svg+xml'}), body: async () => Buffer.from('<svg></svg>')},
                  {url: () => `${origin}/empty`, status: () => 204, headers: () => ({}), body: async () => { throw new Error('no body'); }},
                  {url: () => 'https://external.example/ignored.js', status: () => 200, headers: () => ({'content-type': 'text/javascript'}), body: async () => Buffer.from('ignored')},
                ];
                for (const r of mockResponses) for (const fn of listeners) fn(r);
              },
              async evaluate(fn) {
                return withMockDocument({
                  fonts: {ready: Promise.resolve()},
                  documentElement: {scrollHeight: 1200, scrollWidth: 1440, clientWidth: 1440},
                }, fn);
              },
              async screenshot({path}) {
                screenshots.push(path);
                writeFileSync(path, 'shot');
              },
            };
          },
          close: async () => {},
        }),
        close: async () => { closedBrowser = true; },
      }),
      log: msg => logs.push(msg),
    });

    assert.equal(closedServer, true);
    assert.equal(closedBrowser, true);
    assert.equal(screenshots.length, 4); // home & developers x desktop & 390
    assert.equal(report.browser, 'Chromium 156.0.0');
    assert.equal(Object.keys(report.pages).length, 4);
    assert.equal(report.pages['/'].requests, 5); // foreign origin filtered out
    assert.equal(report.pages['/'].overflowAt, false);
    assert.equal(report.pages['/'].documentHeight, 1200);
    assert.ok(report.pages['/'].fonts > 0);
    assert.ok(report.pages['/'].images > 0);
    assert.ok(report.pages['/'].css > 0);
    assert.ok(report.pages['/'].html > 0);
    assert.equal(logs[0], `evidence: after → ${out}`);

    const saved = JSON.parse(readFileSync(join(out, 'after-bytes.json'), 'utf8'));
    assert.equal(saved.label, 'after');
    assert.equal(saved.pages['/'].requests, 5);
  } finally {
    rmSync(out, {recursive: true, force: true});
  }
});

test('CLI entrypoint runs end-to-end offline with stubbed Playwright browser', () => {
  const dir = mkdtempSync(join(scratch, 'evidence-cli-'));
  try {
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `
      import {registerHooks} from 'node:module';
      const stubUrl = 'data:text/javascript,' + encodeURIComponent(\`
        import {writeFileSync} from 'node:fs';
        export const chromium = {
          async launch() {
            return {
              version: () => '156.0.0-stub',
              async newContext() {
                return {
                  async newPage() {
                    const listeners = [];
                    return {
                      on(ev, fn) { if (ev === 'response') listeners.push(fn); },
                      async goto(url) {
                        for (const fn of listeners) fn({
                          url: () => url,
                          status: () => 200,
                          headers: () => ({'content-type': 'text/html'}),
                          body: async () => Buffer.from('<html></html>'),
                        });
                      },
                      async evaluate(fn) {
                        globalThis.document = {
                          fonts: {ready: Promise.resolve()},
                          documentElement: {scrollHeight: 900, scrollWidth: 900, clientWidth: 900},
                        };
                        try { return await fn(); } finally { delete globalThis.document; }
                      },
                      async screenshot({path}) { writeFileSync(path, 'shot'); },
                    };
                  },
                  async close() {},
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
    const out = join(dir, 'out');
    const run = spawnSync(process.execPath, ['--import', preload, join(root, 'scripts/evidence.mjs'), '--root', root, '--label', 'test', '--out', out, '--port', '0'], {cwd: root, encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /evidence: test →/);
    const report = JSON.parse(readFileSync(join(out, 'test-bytes.json'), 'utf8'));
    assert.equal(report.browser, 'Chromium 156.0.0-stub');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
