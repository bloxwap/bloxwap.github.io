import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {checkNpmVersions, PACKAGES} from './check-npm-versions.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

function withTempHtml(html, fn) {
  const dir = mkdtempSync(join(scratch, 'npm-versions-'));
  const htmlPath = join(dir, 'index.html');
  writeFileSync(htmlPath, html);
  return Promise.resolve()
    .then(() => fn(htmlPath))
    .finally(() => rmSync(dir, {recursive: true, force: true}));
}

const makeHtml = graph => `<script type="application/ld+json">${JSON.stringify({'@graph': graph})}</script>`;

test('checkNpmVersions matches real index.html JSON-LD against mocked npm responses', async () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const start = html.indexOf('<script type="application/ld+json">') + '<script type="application/ld+json">'.length;
  const end = html.indexOf('</script>', start);
  const graph = JSON.parse(html.slice(start, end))['@graph'];
  const versions = new Map(graph.filter(e => e?.name).map(e => [e.name, e.softwareVersion]));

  const logs = [];
  const results = await checkNpmVersions({
    htmlPath: join(root, 'index.html'),
    fetchImpl: async url => {
      const pkg = decodeURIComponent(url.replace('https://registry.npmjs.org/', '').replace('/latest', ''));
      return {ok: true, json: async () => ({version: versions.get(pkg)})};
    },
    log: msg => logs.push(msg),
  });

  assert.equal(results.length, PACKAGES.length);
  assert.equal(logs.length, PACKAGES.length);
});

test('checkNpmVersions stays linear on adversarial unclosed JSON-LD tags', async () => {
  await withTempHtml('<script type="application/ld+json">'.repeat(5000), async htmlPath => {
    let fetches = 0;
    const t0 = performance.now();
    await assert.rejects(() => checkNpmVersions({
      htmlPath,
      fetchImpl: async () => { fetches++; return {ok: true, json: async () => ({version: '1.0.0'})}; },
      log: () => {},
    }), /no JSON-LD project metadata/);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 2000, `expected <2000ms, got ${elapsed.toFixed(1)}ms`);
    assert.equal(fetches, 0);
  });
});

test('checkNpmVersions rejects null/malformed JSON-LD before making network calls', async () => {
  for (const [label, content, pattern] of [
    ['null JSON-LD', '<script type="application/ld+json">null</script>', /has no @graph array/],
    ['missing @graph', '<script type="application/ld+json">{}</script>', /has no @graph array/],
    ['non-array @graph', '<script type="application/ld+json">{"@graph":"bad"}</script>', /has no @graph array/],
    ['null entry in @graph', makeHtml([null]), /missing from index\.html JSON-LD/],
    ['missing softwareVersion', makeHtml(PACKAGES.map(name => ({name}))), /invalid softwareVersion/],
    ['empty softwareVersion', makeHtml(PACKAGES.map(name => ({name, softwareVersion: ''}))), /invalid softwareVersion/],
  ]) {
    await withTempHtml(content, async htmlPath => {
      let fetches = 0;
      await assert.rejects(() => checkNpmVersions({
        htmlPath,
        fetchImpl: async () => { fetches++; return {ok: true, json: async () => ({})}; },
        log: () => {},
      }), err => !(err instanceof TypeError) && pattern.test(err.message), label);
      assert.equal(fetches, 0, `${label} should fail before network calls`);
    });
  }
});

test('checkNpmVersions rejects null/invalid npm payloads, HTTP errors, and version mismatches', async () => {
  const validHtml = makeHtml(PACKAGES.map(name => ({name, softwareVersion: '1.0.0'})));

  for (const [label, fetchImpl, pattern] of [
    ['null fetch response', async () => null, /npm returned invalid response/],
    ['HTTP 500', async () => ({ok: false, status: 500}), /npm returned HTTP 500/],
    ['null npm payload', async () => ({ok: true, json: async () => null}), /npm returned invalid version/],
    ['missing version field', async () => ({ok: true, json: async () => ({})}), /npm returned invalid version/],
    ['non-string version', async () => ({ok: true, json: async () => ({version: 123})}), /npm returned invalid version/],
    ['empty version', async () => ({ok: true, json: async () => ({version: ''})}), /npm returned invalid version/],
    ['version mismatch', async () => ({ok: true, json: async () => ({version: '2.0.0'})}), /index\.html says 1\.0\.0, npm latest is 2\.0\.0/],
  ]) {
    await withTempHtml(validHtml, async htmlPath => {
      await assert.rejects(
        () => checkNpmVersions({htmlPath, fetchImpl, log: () => {}}),
        err => !(err instanceof TypeError) && pattern.test(err.message),
        label,
      );
    });
  }
});
