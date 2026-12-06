// Planted-literal tests for scripts/check.mjs (bloxwap.github.io#27). Runs the real check against a copy of
// styles.css with one declaration appended, via CHECK_STYLES. Node built-ins only: npm run test:check
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(join(root, 'styles.css'), 'utf8');
const scratch = process.env.RUNNER_TEMP || tmpdir();

/** Runs scripts/check.mjs with `extra` appended to styles.css; returns {status, output}. */
function check(extra) {
  const dir = mkdtempSync(join(scratch, 'check-'));
  try {
    const file = join(dir, 'styles.css');
    writeFileSync(file, `${styles}\n${extra}\n`);
    const run = spawnSync(process.execPath, [join(root, 'scripts/check.mjs')], {cwd: root, encoding: 'utf8', env: {...process.env, CHECK_STYLES: file}});
    return {status: run.status, output: `${run.stdout}${run.stderr}`};
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function checkFixture(mutate = () => {}) {
  const dir = mkdtempSync(join(scratch, 'check-fixture-'));
  try {
    for (const path of ['assets', 'og', 'developers', 'privacy']) cpSync(join(root, path), join(dir, path), {recursive: true});
    for (const path of ['index.html', '404.html', 'styles.css', 'lockup.svg', 'icon.svg', 'sitemap.xml', 'llms.txt']) cpSync(join(root, path), join(dir, path), {recursive: true});
    mutate(dir);
    for (const args of [['init', '--quiet'], ['add', '.']]) {
      const git = spawnSync('git', args, {cwd: dir, encoding: 'utf8'});
      assert.equal(git.status, 0, git.stderr);
    }
    const env = {...process.env, CHECK_ROOT: dir};
    delete env.CHECK_STYLES;
    const run = spawnSync(process.execPath, [join(root, 'scripts/check.mjs')], {cwd: root, encoding: 'utf8', env});
    return {status: run.status, output: `${run.stdout}${run.stderr}`};
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

test('the committed styles.css passes', () => {
  const {status, output} = check('');
  assert.equal(status, 0, output);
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
    const {status, output} = check(planted);
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`named colour "${word}"`));
  });
}

for (const [planted, expected] of [
  ['.x{color:#fff}', /hex colour literal/],
  ['.x{color:rgb(0 0 0)}', /colour function literal/],
  ['.x{--custom-role:1}', /defines --custom-role/],
  ['.x{color:var(--hig-unknown)}', /--hig-unknown is not a role/],
]) {
  test(`fails on ${planted}`, () => {
    const {status, output} = check(planted);
    assert.equal(status, 1, output);
    assert.match(output, expected);
  });
}

for (const allowed of [
  '.x{border:1px solid var(--hig-border)}',
  '.x{box-shadow:0 0 0 1px currentcolor, 0 0 0 2px transparent}',
  '.x{list-style:url("/black.svg") inside}',
  '.x{font-family:"Gold Sans", var(--hig-font-sans)}',
  '.x{transition:background var(--hig-motion-duration-fast) var(--hig-motion-easing-standard)}',
  '.x{width:calc(tan(45deg)*1rem)}',
]) {
  test(`allows ${allowed}`, () => {
    const {status, output} = check(allowed);
    assert.equal(status, 0, output);
  });
}

test('fails on a px lockup height', () => {
  const {status, output} = check('.brand img { height: 28px; }');
  assert.equal(status, 1, output);
  assert.match(output, /height: 28px — use a --hig-\* size \(or rem\) role/);
});

function editFixture(dir, file, search, replacement) {
  const path = join(dir, file);
  const html = readFileSync(path, 'utf8');
  assert.notEqual(html.replace(search, replacement), html, `Fixture edit matched ${file}`);
  writeFileSync(path, html.replace(search, replacement));
}

test('an isolated valid fixture passes with the default stylesheet path', () => {
  const {status, output} = checkFixture();
  assert.equal(status, 0, output);
});

for (const {name, file = 'index.html', search, replacement = '', expected} of [
  {name: 'missing site stylesheet', search: /  <link rel="stylesheet" href="\/styles\.css[^"]*" \/>\n/, expected: /stylesheets must be/},
  {name: 'missing font preload', search: /  <link rel="preload"[^>]*\/>\n/, expected: /preload the Bloxwap Sans face/},
  {name: 'inline styles', search: '</head>', replacement: '<style>.x{color:red}</style>\n</head>', expected: /inline styles bypass/},
  {name: 'missing favicon', search: /  <link rel="icon"[^>]*\/>\n/, expected: /favicon must be the approved mark/},
  {name: 'unexpected brand image', search: 'src="/lockup.svg', replacement: 'src="/other.svg', expected: /unexpected brand image/},
  {name: 'missing OG metadata', search: /  <meta property="og:title"[^>]*\/>\n/, expected: /missing og:title/},
  {name: 'wrong OG image', search: 'content="https://bloxwap.github.io/og/home.png"', replacement: 'content="/og/wrong.png"', expected: /og:image must be the site card/},
  {name: 'missing Twitter card', search: /  <meta name="twitter:card"[^>]*\/>\n/, expected: /missing twitter:card/},
  {name: 'broken local link', search: '</main>', replacement: '<a href="/missing/">Missing</a>\n</main>', expected: /\/missing\/ does not exist/},
  {name: 'missing project site', search: 'href="/chart/', replacement: 'href="/disabled-chart/', expected: /no link to the \/chart\/ project site/},
  {name: 'missing public repository', search: 'href="https://github.com/bloxwap/chart"', replacement: 'href="https://github.com/bloxwap/chart-disabled"', expected: /no GitHub link to bloxwap\/chart/},
]) {
  test(`rejects ${name}`, () => {
    const {status, output} = checkFixture(dir => editFixture(dir, file, search, replacement));
    assert.equal(status, 1, output);
    assert.match(output, expected);
  });
}

test('rejects altered lockup artwork', () => {
  const {status, output} = checkFixture(dir => writeFileSync(join(dir, 'lockup.svg'), '<svg/>'));
  assert.equal(status, 1, output);
  assert.match(output, /lockup.svg differs/);
});

test('rejects an invalid OG image', () => {
  const {status, output} = checkFixture(dir => writeFileSync(join(dir, 'og/home.png'), Buffer.from('invalid')));
  assert.equal(status, 1, output);
  assert.match(output, /og\/home.png must be a 1200x630 PNG/);
});
