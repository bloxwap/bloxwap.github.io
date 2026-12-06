// Offline performance benchmark for bloxwap.github.io (Node built-ins only).
//   npm run bench [-- --runs 9 --iters 200 --json --check]
// Measures:
//   1. Per-page transfer weight (HTML + CSS + SVG + WOFF2 fonts: raw, gzip-9, brotli-11) vs budgets
//   2. Checker & HIG sync execution latency (in-process and CLI cold-start median/p95 ms)
//   3. Static server request latency & throughput (in-memory handler timing)
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import {FONT_PRELOADS, runCheck} from './check.mjs';
import {createHandler} from './serve.mjs';
import {syncHig} from './sync-hig.mjs';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PAGES = [
  ['/', 'index.html'],
  ['/developers/', 'developers/index.html'],
  ['/privacy/', 'privacy/index.html'],
  ['/no-such-page/', '404.html'],
];
export const SHARED_ASSETS = [
  ['css', 'assets/font/bloxwap-font.css'],
  ['css', 'assets/hig/tokens.css'],
  ['css', 'styles.css'],
  ['svg', 'lockup.svg'],
  ['fonts', 'assets/font/BloxwapSans-Variable.woff2'],
  ['fonts', 'assets/font/BloxwapMono-Variable.woff2'],
];
export const BUDGETS = {
  '/': {totalGzip: 615_000, htmlBrotli: 6_500, cssBrotli: 5_000},
  '/developers/': {totalGzip: 612_000, htmlBrotli: 4_000, cssBrotli: 5_000},
  '/privacy/': {totalGzip: 610_000, htmlBrotli: 2_000, cssBrotli: 5_000},
  '/no-such-page/': {totalGzip: 608_000, htmlBrotli: 1_200, cssBrotli: 5_000},
};

const TEXT_ASSET = /\.(?:html|css|svg|txt|xml|json|js|mjs)$/;
const noop = () => {};

/** Computes min, median, p95, and max in milliseconds from a non-empty sample list. */
export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const round = value => Number(value.toFixed(4));
  return {
    minMs: round(sorted[0]),
    medianMs: round(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

/** Measures raw, gzip-9, and brotli-11 transfer bytes for every page and checks budgets. */
export function measurePageWeights(root = DEFAULT_ROOT, budgets = BUDGETS) {
  const compressCache = new Map();
  const measureFile = rel => {
    if (compressCache.has(rel)) return compressCache.get(rel);
    const buf = readFileSync(join(root, rel));
    const isText = TEXT_ASSET.test(rel);
    const result = {
      raw: buf.length,
      gzip: isText ? gzipSync(buf, {level: 9}).length : buf.length,
      brotli: isText ? brotliCompressSync(buf, {params: {[constants.BROTLI_PARAM_QUALITY]: 11}}).length : buf.length,
      buf,
    };
    compressCache.set(rel, result);
    return result;
  };

  const results = [];
  const failures = [];
  for (const [route, file] of PAGES) {
    const breakdown = {
      html: {raw: 0, gzip: 0, brotli: 0},
      css: {raw: 0, gzip: 0, brotli: 0},
      svg: {raw: 0, gzip: 0, brotli: 0},
      fonts: {raw: 0, gzip: 0, brotli: 0},
    };
    const total = {raw: 0, gzip: 0, brotli: 0};
    for (const [kind, rel] of [['html', file], ...SHARED_ASSETS]) {
      const stats = measureFile(rel);
      for (const metric of ['raw', 'gzip', 'brotli']) {
        breakdown[kind][metric] += stats[metric];
        total[metric] += stats[metric];
      }
    }
    const htmlText = measureFile(file).buf.toString('utf8');
    const preloadedFonts = FONT_PRELOADS.filter(([, tag]) => htmlText.includes(tag)).length;
    const budget = budgets[route];
    const pageFailures = [];
    if (total.gzip > budget.totalGzip) pageFailures.push(`${route}: total gzip ${total.gzip}B > budget ${budget.totalGzip}B`);
    if (breakdown.html.brotli > budget.htmlBrotli) pageFailures.push(`${route}: html brotli ${breakdown.html.brotli}B > budget ${budget.htmlBrotli}B`);
    if (breakdown.css.brotli > budget.cssBrotli) pageFailures.push(`${route}: css brotli ${breakdown.css.brotli}B > budget ${budget.cssBrotli}B`);
    failures.push(...pageFailures);
    results.push({route, file, breakdown, total, preloadedFonts, budget, ok: pageFailures.length === 0});
  }
  return {pages: results, failures};
}

/** Benchmarks check.mjs and sync-hig.mjs both in-process and as CLI subprocesses. */
export function measureTooling(root = DEFAULT_ROOT, runs = 9) {
  const timeSync = (name, fn) => {
    fn(); // warmup
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      fn();
      samples.push(performance.now() - start);
    }
    return {name, runs, ...summarize(samples)};
  };
  const checkScript = join(DEFAULT_ROOT, 'scripts/check.mjs');
  const syncScript = join(DEFAULT_ROOT, 'scripts/sync-hig.mjs');
  return [
    timeSync('check.mjs (in-process)', () => runCheck({root})),
    timeSync('sync-hig.mjs --check (in-process)', () => syncHig({root, check: true, log: noop})),
    timeSync('sync-hig.mjs warm build (in-process)', () => syncHig({root, check: false, log: noop})),
    timeSync('check.mjs (CLI)', () => execFileSync(process.execPath, [checkScript], {env: {...process.env, CHECK_ROOT: root}, stdio: 'ignore'})),
    timeSync('sync-hig.mjs --check (CLI)', () => execFileSync(process.execPath, [syncScript, '--check', '--root', root], {stdio: 'ignore'})),
  ];
}

/** Benchmarks serve.mjs request handler latency and throughput in-memory (sandbox-safe). */
export async function measureServer(root = DEFAULT_ROOT, iters = 200) {
  const handler = createHandler({root, cache: true});
  const invoke = async (method, url, headers = {}) => {
    let status = 0;
    let resHeaders = {};
    await handler({method, url, headers}, {
      writeHead(code, hdrs = {}) { status = code; resHeaders = hdrs; return this; },
      end() {},
    });
    return {status, headers: resHeaders};
  };

  const prime = await invoke('GET', '/');
  const etag = prime.headers.etag;
  const cases = [
    ['GET /', 'GET', '/', {}],
    ['GET /assets/font/BloxwapSans-Variable.woff2', 'GET', '/assets/font/BloxwapSans-Variable.woff2', {}],
    ['HEAD /assets/font/BloxwapSans-Variable.woff2', 'HEAD', '/assets/font/BloxwapSans-Variable.woff2', {}],
    ['GET / (304 If-None-Match)', 'GET', '/', {'if-none-match': etag}],
    ['GET /no-such-page/ (404)', 'GET', '/no-such-page/', {}],
  ];

  const results = [];
  for (const [name, method, url, headers] of cases) {
    let status = 0;
    for (let i = 0; i < 10; i++) status = (await invoke(method, url, headers)).status;
    const samples = [];
    const totalStart = performance.now();
    for (let i = 0; i < iters; i++) {
      const start = performance.now();
      await invoke(method, url, headers);
      samples.push(performance.now() - start);
    }
    const elapsedSec = (performance.now() - totalStart) / 1000;
    results.push({name, status, iters, ...summarize(samples), reqPerSec: Math.round(iters / elapsedSec)});
  }
  return results;
}

export async function runBench({root = DEFAULT_ROOT, runs = 9, iters = 200, budgets = BUDGETS} = {}) {
  const weights = measurePageWeights(root, budgets);
  const tooling = measureTooling(root, runs);
  const server = await measureServer(root, iters);
  return {
    node: process.version,
    root,
    pages: weights.pages,
    budgetFailures: weights.failures,
    tooling,
    server,
  };
}

export function formatReport(report) {
  const lines = [`bench: Node ${report.node}`, '', 'Page transfer weight (raw / gzip-9 / brotli-11):'];
  for (const page of report.pages) {
    const status = page.ok ? 'OK' : 'OVER BUDGET';
    lines.push(
      `  ${page.route.padEnd(15)} html ${page.breakdown.html.raw}/${page.breakdown.html.gzip}/${page.breakdown.html.brotli} B | ` +
      `css ${page.breakdown.css.raw}/${page.breakdown.css.gzip}/${page.breakdown.css.brotli} B | ` +
      `total ${page.total.raw}/${page.total.gzip}/${page.total.brotli} B | ` +
      `preloads ${page.preloadedFonts}/${FONT_PRELOADS.length} [${status}]`,
    );
  }
  lines.push('', 'Tooling latency (ms):');
  for (const item of report.tooling) {
    lines.push(`  ${item.name.padEnd(38)} median ${item.medianMs.toFixed(2)} ms | p95 ${item.p95Ms.toFixed(2)} ms (${item.runs} runs)`);
  }
  lines.push('', 'Static server handler (in-memory):');
  for (const item of report.server) {
    lines.push(`  ${item.name.padEnd(44)} ${item.status} | median ${item.medianMs.toFixed(4)} ms | p95 ${item.p95Ms.toFixed(4)} ms | ${item.reqPerSec.toLocaleString('en-US')} req/s`);
  }
  return lines.join('\n');
}

export function parseArgs(argv = process.argv.slice(2)) {
  const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  return {
    root: resolve(arg('--root', DEFAULT_ROOT)),
    runs: Number(arg('--runs', 9)),
    iters: Number(arg('--iters', 200)),
    json: argv.includes('--json'),
    check: argv.includes('--check'),
  };
}

export async function main(argv = process.argv.slice(2), {log = console.log, error = console.error, exit = process.exit, budgets = BUDGETS} = {}) {
  const opts = parseArgs(argv);
  const report = await runBench({root: opts.root, runs: opts.runs, iters: opts.iters, budgets});
  log(opts.json ? JSON.stringify(report, null, 2) : formatReport(report));
  if (opts.check && report.budgetFailures.length) {
    error(`bench: ${report.budgetFailures.length} budget violation(s)\n  ${report.budgetFailures.join('\n  ')}`);
    exit(1);
  }
  return report;
}

if (import.meta.main) await main();
