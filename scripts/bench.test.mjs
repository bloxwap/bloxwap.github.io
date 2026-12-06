import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BUDGETS, DEFAULT_ROOT, formatReport, main, measurePageWeights, measureServer, measureTooling, parseArgs, runBench, summarize} from './bench.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('summarize computes min, median, p95, and max', () => {
  assert.deepEqual(summarize([5, 1, 3, 4, 2]), {minMs: 1, medianMs: 3, p95Ms: 5, maxMs: 5});
});

test('parseArgs returns defaults and explicit flags', () => {
  assert.deepEqual(parseArgs([]), {root: DEFAULT_ROOT, runs: 9, iters: 200, json: false, check: false});
  assert.deepEqual(parseArgs(['--root', '/tmp/site', '--runs', '3', '--iters', '10', '--json', '--check']), {
    root: '/tmp/site',
    runs: 3,
    iters: 10,
    json: true,
    check: true,
  });
});

test('measurePageWeights checks all pages and reports budget failures', () => {
  const pass = measurePageWeights(root, BUDGETS);
  assert.equal(pass.pages.length, 4);
  assert.deepEqual(pass.failures, []);
  for (const page of pass.pages) {
    assert.equal(page.ok, true);
    assert.equal(page.preloadedFonts, 2);
  }

  const tinyBudgets = Object.fromEntries(Object.keys(BUDGETS).map(k => [k, {totalGzip: 1, htmlBrotli: 1, cssBrotli: 1}]));
  const fail = measurePageWeights(root, tinyBudgets);
  assert.equal(fail.failures.length, 12);
  assert.equal(fail.pages[0].ok, false);
  assert.match(formatReport({node: 'v24', pages: fail.pages, tooling: [], server: []}), /OVER BUDGET/);
});

test('measureTooling, measureServer, and runBench produce structured metrics', async () => {
  const tooling = measureTooling(root, 1);
  assert.equal(tooling.length, 5);
  const server = await measureServer(root, 5);
  assert.equal(server.length, 5);
  assert.equal(server.find(s => s.name.includes('304')).status, 304);
  assert.equal(server.find(s => s.name.includes('404')).status, 404);

  const report = await runBench({root, runs: 1, iters: 5});
  assert.equal(report.budgetFailures.length, 0);
  const text = formatReport(report);
  assert.match(text, /Page transfer weight/);
  assert.match(text, /Tooling latency/);
  assert.match(text, /Static server handler/);
});

test('main supports human-readable output, --json, and --check budget violation exit', async () => {
  const out = [];
  const errs = [];
  let exitCode = 0;

  await main(['--runs', '1', '--iters', '3', '--json'], {log: msg => out.push(msg), error: msg => errs.push(msg), exit: code => { exitCode = code; }});
  assert.equal(exitCode, 0);
  assert.equal(errs.length, 0);
  assert.equal(JSON.parse(out[0]).pages.length, 4);

  const tinyBudgets = Object.fromEntries(Object.keys(BUDGETS).map(k => [k, {totalGzip: 1, htmlBrotli: 1, cssBrotli: 1}]));
  await main(['--runs', '1', '--iters', '3', '--check'], {
    log: () => {},
    error: msg => errs.push(msg),
    exit: code => { exitCode = code; },
    budgets: tinyBudgets,
  });
  assert.equal(exitCode, 1);
  assert.match(errs[0], /budget violation/);
});

test('CLI entrypoint executes cleanly with --runs 1 --iters 3 --check', () => {
  const run = spawnSync(process.execPath, [join(root, 'scripts/bench.mjs'), '--runs', '1', '--iters', '3', '--check'], {cwd: root, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /preloads 2\/2 \[OK\]/);
});
