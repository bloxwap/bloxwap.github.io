import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkNpmVersions, PACKAGES} from './check-npm-versions.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

function versionsFromIndex() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  const graph = JSON.parse(match[1])['@graph'];
  return Object.fromEntries(PACKAGES.map(name => [name, graph.find(e => e.name === name).softwareVersion]));
}

function mockFetch(versions, overrides = {}) {
  return async url => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1).replace(/\/latest$/, ''));
    if (overrides[name]) return overrides[name];
    return {ok: true, status: 200, async json() { return {version: versions[name]}; }};
  };
}

test('checkNpmVersions passes against real index.html when all versions match', async () => {
  const versions = versionsFromIndex();
  const logs = [];
  const res = await checkNpmVersions({fetchImpl: mockFetch(versions), log: msg => logs.push(msg)});
  assert.equal(res.length, PACKAGES.length);
  assert.equal(logs.length, PACKAGES.length);
});

test('checkNpmVersions validates missing JSON-LD, HTTP errors, missing package, version mismatch, and optional npm badge', async () => {
  const dir = mkdtempSync(join(scratch, 'npm-ver-'));
  const versions = versionsFromIndex();
  try {
    // Missing JSON-LD script
    const noLd = join(dir, 'no-ld.html');
    writeFileSync(noLd, '<html></html>');
    await assert.rejects(() => checkNpmVersions({htmlPath: noLd, fetchImpl: mockFetch(versions), log: () => {}}), /no JSON-LD project metadata/);

    // HTTP error from npm
    await assert.rejects(
      () => checkNpmVersions({fetchImpl: mockFetch(versions, {'@bloxwap/chart': {ok: false, status: 503}}), log: () => {}}),
      /@bloxwap\/chart: npm returned HTTP 503/,
    );

    // Missing project in JSON-LD @graph
    const missingPkg = join(dir, 'missing-pkg.html');
    writeFileSync(missingPkg, '<script type="application/ld+json">{"@graph":[]}</script>');
    await assert.rejects(
      () => checkNpmVersions({htmlPath: missingPkg, fetchImpl: mockFetch(versions), log: () => {}}),
      /missing from index\.html JSON-LD/,
    );

    // Version mismatch between JSON-LD and npm
    await assert.rejects(
      () => checkNpmVersions({fetchImpl: mockFetch({...versions, '@bloxwap/sfx': '9.9.9'}), log: () => {}}),
      /@bloxwap\/sfx: index\.html says .* npm latest is 9\.9\.9/,
    );

    // Visible npm badge matching passes; mismatched throws
    const withBadge = join(dir, 'with-badge.html');
    const graph = PACKAGES.map(name => ({name, softwareVersion: versions[name]}));
    writeFileSync(withBadge, `<script type="application/ld+json">${JSON.stringify({'@graph': graph})}</script><span>npm · v${versions['@bloxwap/smart-rpc']}</span>`);
    const ok = await checkNpmVersions({htmlPath: withBadge, fetchImpl: mockFetch(versions), log: () => {}});
    assert.equal(ok.length, PACKAGES.length);

    const badBadge = join(dir, 'bad-badge.html');
    writeFileSync(badBadge, `<script type="application/ld+json">${JSON.stringify({'@graph': graph})}</script><span>npm · v0.0.1</span>`);
    await assert.rejects(
      () => checkNpmVersions({htmlPath: badBadge, fetchImpl: mockFetch(versions), log: () => {}}),
      /@bloxwap\/smart-rpc: visible npm badge does not show/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI entrypoint runs end-to-end offline with stubbed global fetch', () => {
  const dir = mkdtempSync(join(scratch, 'npm-ver-cli-'));
  const versions = versionsFromIndex();
  try {
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `
      const versions = ${JSON.stringify(versions)};
      globalThis.fetch = async url => {
        const name = decodeURIComponent(new URL(url).pathname.slice(1).replace(/\\/latest$/, ''));
        return {ok: true, status: 200, async json() { return {version: versions[name]}; }};
      };
    `);
    const run = spawnSync(process.execPath, ['--import', preload, join(root, 'scripts/check-npm-versions.mjs')], {cwd: root, encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /@bloxwap\/smart-rpc:/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
