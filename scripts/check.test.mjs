// Unit, planted-literal, fixture, and CLI tests for scripts/check.mjs (bloxwap.github.io#27).
// Node built-ins only: node --test scripts/check.test.mjs
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {checkAssets, checkPages, checkStyles, findPages, main, runCheck} from './check.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(join(root, 'styles.css'), 'utf8');
const tokens = readFileSync(join(root, 'assets/hig/tokens.css'), 'utf8');
const scratch = process.env.RUNNER_TEMP || tmpdir();

let sharedFixtureDir;
const fixtureOriginals = new Map();

before(() => {
  sharedFixtureDir = mkdtempSync(join(scratch, 'check-fixture-'));
  symlinkSync(join(root, 'assets'), join(sharedFixtureDir, 'assets'));
  mkdirSync(join(sharedFixtureDir, 'og'));
  cpSync(join(root, 'og/home.png'), join(sharedFixtureDir, 'og/home.png'));
  for (const path of ['developers', 'privacy']) cpSync(join(root, path), join(sharedFixtureDir, path), {recursive: true});
  for (const path of ['index.html', '404.html', 'styles.css', 'lockup.svg', 'icon.svg', 'robots.txt', 'sitemap.xml', 'llms.txt']) cpSync(join(root, path), join(sharedFixtureDir, path));
});

after(() => {
  if (sharedFixtureDir) rmSync(sharedFixtureDir, {recursive: true, force: true});
});

/** Evaluates styles.css with `extra` appended directly in-process. */
function checkCss(extra) {
  return checkStyles(`${styles}\n${extra}\n`, tokens);
}

/** Runs runCheck() against the shared site fixture, restoring only mutated files afterward. */
function checkFixture(mutate = () => {}) {
  const touched = new Set();
  const write = (file, content) => {
    const target = join(sharedFixtureDir, file);
    if (!fixtureOriginals.has(file)) fixtureOriginals.set(file, readFileSync(target));
    touched.add(file);
    writeFileSync(target, content);
  };
  try {
    mutate(sharedFixtureDir, write);
    return runCheck({root: sharedFixtureDir});
  } finally {
    for (const file of touched) writeFileSync(join(sharedFixtureDir, file), fixtureOriginals.get(file));
  }
}

function editFixture(dir, write, file, search, replacement) {
  const html = readFileSync(join(dir, file), 'utf8');
  const updated = html.replace(search, replacement);
  assert.notEqual(updated, html, `Fixture edit matched ${file}`);
  write(file, updated);
}

test('the committed styles.css and site pass', () => {
  const result = runCheck({root});
  assert.deepEqual(result.errors, []);
  assert.equal(result.pages.length, 4);
  assert.ok(result.roleCount >= 40);
});

for (const [planted, word] of [
  ['.x{border:1px solid black}', 'black'],
  ['.x{box-shadow:0 0 0 1px black}', 'black'],
  ['.x{outline:2px dashed Red}', 'Red'],
  ['.x{background:var(--hig-surface) url("a.png") no-repeat rebeccapurple}', 'rebeccapurple'],
  ['.x{text-shadow:1px 1px 0 white, 0 0 2px var(--hig-focus)}', 'white'],
  ['.x{border-block-end:thin solid canvastext}', 'canvastext'],
  ['.x{border:1px solid tan}', 'tan'],
  ['.x{box-shadow:calc(tan(45deg)*1rem) 0 tan}', 'tan'],
  ['@media (max-width: 480px) { .x { box-shadow: inset 0 0 0 1px navy; } }', 'navy'],
]) {
  test(`fails on ${planted}`, () => {
    const {errors} = checkCss(planted);
    assert.ok(errors.some(e => new RegExp(`named colour "${word}"`).test(e)), errors.join('\n'));
  });
}

for (const [planted, expected] of [
  ['.x{color:#fff}', /hex colour literal/],
  ['.x{color:rgb(0 0 0)}', /colour function literal/],
  ['.x{--custom-role:1}', /defines --custom-role/],
  ['.x{color:var(--hig-unknown)}', /--hig-unknown is not a role/],
  ['.x{background:linear-gradient(var(--hig-surface), transparent)}', /use a --hig-\* colour role/],
  ['.x{font-size:16px}', /use a --hig-\* type role/],
  ['.x{font-weight:700}', /use a --hig-\* type role/],
  ['.x{padding:12px}', /use a --hig-\* space role/],
  ['.x{margin-top:1rem}', /use a --hig-\* space role/],
  ['.x{border-radius:8px}', /use a --hig-\* radius role/],
  ['.x{transition-duration:200ms}', /use a --hig-\* motion role/],
  ['.brand img { height: 28px; }', /height: 28px — use a --hig-\* size \(or rem\) role/],
]) {
  test(`fails on ${planted}`, () => {
    const {errors} = checkCss(planted);
    assert.ok(errors.some(e => expected.test(e)), errors.join('\n'));
  });
}

for (const allowed of [
  '.x{border:1px solid var(--hig-border)}',
  '.x{box-shadow:0 0 0 1px currentcolor, 0 0 0 2px transparent}',
  '.x{list-style:url("/black.svg") inside}',
  '.x{font-family:"Gold Sans", var(--hig-font-sans)}',
  '.x{transition:background var(--hig-motion-duration-fast) var(--hig-motion-easing-standard)}',
  '.x{width:calc(tan(45deg)*1rem)}',
  '.x{padding:0 auto}',
  '.x{border-radius:var(--hig-radius-sm)}',
  '.x{min-height:2rem}',
]) {
  test(`allows ${allowed}`, () => {
    const {errors} = checkCss(allowed);
    assert.deepEqual(errors, []);
  });
}

test('an isolated valid fixture passes with the default stylesheet path', () => {
  const {errors} = checkFixture();
  assert.deepEqual(errors, []);
});

test('findPages ignores hidden directories and non-site directories', () => {
  const dir = mkdtempSync(join(scratch, 'check-pages-'));
  try {
    mkdirSync(join(dir, '.hidden'));
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, '.hidden/ignored.html'), '');
    writeFileSync(join(dir, 'scripts/ignored.html'), '');
    writeFileSync(join(dir, 'index.html'), '');
    writeFileSync(join(dir, 'sub/page.html'), '');
    writeFileSync(join(dir, 'README.md'), '');
    assert.deepEqual(findPages(dir), ['index.html', 'sub/page.html']);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

for (const {name, file = 'index.html', search, replacement = '', expected} of [
  {name: 'missing site stylesheet', search: /  <link rel="stylesheet" href="\/styles\.css[^"]*" \/>\n/, expected: /stylesheets must be/},
  {name: 'zero stylesheets (none fallback)', search: /  <link rel="stylesheet"[^\n]*\n  <link rel="stylesheet"[^\n]*\n  <link rel="stylesheet"[^\n]*\n/, expected: /\(found none\)/},
  {name: 'mismatched stylesheet query string across pages', file: 'developers/index.html', search: /\/styles\.css\?v=[^"]*/, replacement: '/styles.css?v=stale', expected: /stylesheet query strings differ/},
  {name: 'missing Sans font preload', search: /  <link rel="preload" href="\/assets\/font\/BloxwapSans-Variable\.latin\.woff2"[^>]*\/>\n/, expected: /preload the Bloxwap Sans face/},
  {name: 'missing Mono font preload', search: /  <link rel="preload" href="\/assets\/font\/BloxwapMono-Variable\.latin\.woff2"[^>]*\/>\n/, expected: /preload the Bloxwap Mono face/},
  {name: 'inline <style> tag', search: '</head>', replacement: '<style>.x{color:red}</style>\n</head>', expected: /inline styles bypass/},
  {name: 'inline style attribute', search: '<main id="main" tabindex="-1">', replacement: '<main id="main" tabindex="-1" style="margin:0">', expected: /inline styles bypass/},
  {name: 'missing favicon', search: /  <link rel="icon"[^>]*\/>\n/, expected: /favicon must be the approved mark/},
  {name: 'unexpected brand image', search: 'src="/lockup.svg', replacement: 'src="/other.svg', expected: /unexpected brand image/},
  {name: 'project art image on non-home page', file: 'developers/index.html', search: '</main>', replacement: '<img src="/assets/art/chart.webp" alt="" />\n</main>', expected: /unexpected brand image \/assets\/art\/chart\.webp/},
  {name: 'missing OG metadata', search: /  <meta property="og:title"[^>]*\/>\n/, expected: /missing og:title/},
  {name: 'wrong OG image', search: 'content="https://bloxwap.github.io/og/home.png"', replacement: 'content="/og/wrong.png"', expected: /og:image must be the site card/},
  {name: 'missing Twitter card', search: /  <meta name="twitter:card"[^>]*\/>\n/, expected: /missing twitter:card/},
  {name: 'broken local link', search: '</main>', replacement: '<a href="/missing/">Missing</a>\n</main>', expected: /\/missing\/ does not exist/},
  {name: 'missing project site on home', search: 'href="/chart/"', replacement: 'href="/disabled-chart/"', expected: /no link to the \/chart\/ project site/},
  {name: 'missing smart-rpc site on home', search: 'href="/smart-rpc/"', replacement: 'href="/disabled-rpc/"', expected: /no link to the \/smart-rpc\/ project site/},
  {name: 'missing SDK site on developers', file: 'developers/index.html', search: /href="\/smart-rpc\//g, replacement: 'href="/disabled-rpc/', expected: /developers\/index\.html: no link to the \/smart-rpc\/ project site/},
  {name: 'missing public repository', search: 'href="https://github.com/bloxwap/chart"', replacement: 'href="https://github.com/bloxwap/chart-disabled"', expected: /no GitHub link to bloxwap\/chart/},
]) {
  test(`rejects ${name}`, () => {
    const {errors} = checkFixture((dir, write) => editFixture(dir, write, file, search, replacement));
    assert.ok(errors.some(e => expected.test(e)), errors.join('\n'));
  });
}

test('rejects altered lockup artwork', () => {
  const {errors} = checkFixture((_dir, write) => write('lockup.svg', '<svg/>'));
  assert.ok(errors.some(e => /lockup\.svg differs/.test(e)));
});

test('rejects CSS nesting, uppercase properties, and comments inside CSS strings', () => {
  const nested = checkStyles('.parent { color: red; padding: 16px; .child { color: var(--hig-text); } }', tokens);
  assert.ok(nested.errors.some(e => /named colour "red"/.test(e)), nested.errors.join('\n'));
  assert.ok(nested.errors.some(e => /padding: 16px/.test(e)), nested.errors.join('\n'));

  const trailingNested = checkStyles('.parent { .child { color: var(--hig-text) } padding: 16px }', tokens);
  assert.ok(trailingNested.errors.some(e => /padding: 16px/.test(e)), trailingNested.errors.join('\n'));

  const validNested = checkStyles('.parent { color: var(--hig-text); &:hover { color: var(--hig-action); } }', tokens);
  assert.deepEqual(validNested.errors, []);

  const upper = checkStyles('.x { PADDING: 16px; HEIGHT: 28px; COLOR: red; }', tokens);
  assert.ok(upper.errors.some(e => /PADDING: 16px/.test(e)), upper.errors.join('\n'));
  assert.ok(upper.errors.some(e => /HEIGHT: 28px/.test(e)), upper.errors.join('\n'));
  assert.ok(upper.errors.some(e => /named colour "red"/.test(e)), upper.errors.join('\n'));

  const stringComment = checkStyles('.x { content: "/*"; color: red; /*"*/ }', tokens);
  assert.ok(stringComment.errors.some(e => /named colour "red"/.test(e)), stringComment.errors.join('\n'));

  const unclosedComment = checkStyles('.x { color: var(--hig-text); } /* #fff', tokens);
  assert.deepEqual(unclosedComment.errors, []);

  const secondUnclosedComment = checkStyles('/* ok */ .x { color: var(--hig-text); } /* #fff', tokens);
  assert.deepEqual(secondUnclosedComment.errors, []);
});

test('checkStyles and checkPages stay linear on adversarial ReDoS inputs', () => {
  const t0 = performance.now();
  checkStyles(`.x{color:${'url('.repeat(5000)}}`, tokens);
  checkStyles(`${'--'.repeat(5000)}`, tokens);
  checkStyles(`${'/*'.repeat(5000)}`, tokens);
  checkStyles(`.x{font-size:${'1'.repeat(5000)}a}`, tokens);
  checkStyles(`.x{color:${'\\"'.repeat(10000)} "ok"}`, tokens);
  const styleMs = performance.now() - t0;
  assert.ok(styleMs < 2000, `checkStyles took ${styleMs.toFixed(1)}ms on adversarial inputs`);

  const dir = mkdtempSync(join(scratch, 'check-redos-'));
  try {
    mkdirSync(join(dir, 'developers'), {recursive: true});
    writeFileSync(join(dir, 'index.html'), '');
    writeFileSync(join(dir, 'developers/index.html'), '');
    writeFileSync(join(dir, 'p.html'), '<img '.repeat(5000));
    const t1 = performance.now();
    checkPages(dir, ['p.html']);
    const pageMs = performance.now() - t1;
    assert.ok(pageMs < 2000, `checkPages took ${pageMs.toFixed(1)}ms on adversarial <img input`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('checkPages rejects root-escaping path traversal, protocol-relative links, and null bytes', () => {
  const dir = mkdtempSync(join(scratch, 'check-trav-'));
  try {
    mkdirSync(join(dir, 'developers'), {recursive: true});
    writeFileSync(join(dir, 'index.html'), '');
    writeFileSync(join(dir, 'developers/index.html'), '');
    writeFileSync(
      join(dir, 'trav.html'),
      '<a href="/../../../../../../etc/passwd">a</a><a href="//index.html">b</a><a href="/index.html\0">c</a><IMG src=\'/evil.svg\'>',
    );
    const errors = checkPages(dir, ['trav.html']);
    assert.ok(errors.some(e => e.includes('/../../../../../../etc/passwd does not exist')), errors.join('\n'));
    assert.ok(errors.some(e => e.includes('//index.html does not exist')), errors.join('\n'));
    assert.ok(errors.some(e => e.includes('unexpected brand image /evil.svg')), errors.join('\n'));

    // Long links (ENAMETOOLONG), symlink loops (ELOOP), and file-as-dir links (ENOTDIR) do not crash checkPages
    symlinkSync(join(dir, 'loop'), join(dir, 'loop'));
    writeFileSync(join(dir, 'edge.html'), `<a href="/index.html/sub">a</a><a href="/loop/x">b</a><a href="/${'a'.repeat(5000)}">c</a>`);
    const edgeErrors = checkPages(dir, ['edge.html']);
    assert.ok(edgeErrors.some(e => e.includes('/index.html/sub does not exist')));
    assert.ok(edgeErrors.some(e => e.includes('/loop/x does not exist')));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }

  const emptyDir = mkdtempSync(join(scratch, 'check-empty-'));
  try {
    const pageErrors = checkPages(emptyDir, []);
    assert.ok(pageErrors.some(e => e.includes('index.html: missing required page')));
    assert.ok(pageErrors.some(e => e.includes('developers/index.html: missing required page')));
    const assetErrors = checkAssets(emptyDir);
    assert.ok(assetErrors.some(e => /lockup\.svg differs/.test(e)));
    assert.ok(assetErrors.some(e => /1200x630 PNG/.test(e)));
  } finally {
    rmSync(emptyDir, {recursive: true, force: true});
  }
});

test('rejects an invalid OG image (short, wrong magic, spoofed header, missing IHDR, wrong width, wrong height)', () => {
  const dir = mkdtempSync(join(scratch, 'check-assets-'));
  const makePngHeader = (width, height) => {
    const buf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.write('IHDR', 12, 'latin1');
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    return buf;
  };
  try {
    mkdirSync(join(dir, 'og'));
    cpSync(join(root, 'lockup.svg'), join(dir, 'lockup.svg'));

    writeFileSync(join(dir, 'og/home.png'), Buffer.from('short'));
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    const badMagic = Buffer.alloc(24);
    writeFileSync(join(dir, 'og/home.png'), badMagic);
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    const spoofMagic = Buffer.alloc(24, 0x41);
    spoofMagic.write('PNG', 1, 'latin1');
    spoofMagic.writeUInt32BE(1200, 16);
    spoofMagic.writeUInt32BE(630, 20);
    writeFileSync(join(dir, 'og/home.png'), spoofMagic);
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    const missingIhdr = makePngHeader(1200, 630);
    missingIhdr.write('XXXX', 12, 'latin1');
    writeFileSync(join(dir, 'og/home.png'), missingIhdr);
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    writeFileSync(join(dir, 'og/home.png'), makePngHeader(800, 630));
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    writeFileSync(join(dir, 'og/home.png'), makePngHeader(1200, 600));
    assert.ok(checkAssets(dir).some(e => /1200x630 PNG/.test(e)));

    writeFileSync(join(dir, 'og/home.png'), makePngHeader(1200, 630));
    assert.deepEqual(checkAssets(dir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI entrypoint passes on the real repo and exits 1 on violations', t => {
  const stdout = [];
  const stderr = [];
  const EXIT = Symbol('exit');
  let exitCode = 0;

  t.mock.method(console, 'log', (...args) => stdout.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => stderr.push(args.join(' ')));
  t.mock.method(process, 'exit', code => { exitCode = code; throw EXIT; });

  main({});
  assert.equal(exitCode, 0, stderr.join('\n'));
  assert.match(stdout.join('\n'), /HIG roles and no literals; 4 pages/);

  const badCss = join(sharedFixtureDir, 'bad-styles.css');
  writeFileSync(badCss, `${styles}\n.x{color:#fff}\n`);
  try {
    assert.throws(() => main({CHECK_ROOT: root, CHECK_STYLES: badCss}), err => err === EXIT);
    assert.equal(exitCode, 1);
    assert.match(stderr.join('\n'), /hex colour literal/);
  } finally {
    rmSync(badCss, {force: true});
  }
});
