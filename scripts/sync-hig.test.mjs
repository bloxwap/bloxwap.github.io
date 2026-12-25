import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {bunPackage, DEFAULT_ROOT, FONT_VERSION, HIG_PACKAGE, main, parseArgs, parseBunLock, stripSvgMetadata, syncHig} from './sync-hig.mjs';

const scratch = process.env.RUNNER_TEMP || tmpdir();
const sha256 = value => createHash('sha256').update(value).digest('hex');
const FIXTURE_TOKENS = ':root{--hig-text:white;}\n';
const FIXTURE_MARK = '<svg/>';
const FIXTURE_SANS_OTHER = 'sans-other-bytes';
const FIXTURE_SANS_LATIN = 'sans-latin-bytes';
const FIXTURE_MONO_OTHER = 'mono-other-bytes';
const FIXTURE_MONO_LATIN = 'mono-latin-bytes';
const DEFAULT_OUTPUTS = {
  'assets/hig/tokens.css': sha256(FIXTURE_TOKENS),
  'icon.svg': sha256(FIXTURE_MARK),
  'assets/font/BloxwapSans-Variable.other.woff2': sha256(FIXTURE_SANS_OTHER),
  'assets/font/BloxwapSans-Variable.latin.woff2': sha256(FIXTURE_SANS_LATIN),
  'assets/font/BloxwapMono-Variable.other.woff2': sha256(FIXTURE_MONO_OTHER),
  'assets/font/BloxwapMono-Variable.latin.woff2': sha256(FIXTURE_MONO_LATIN),
};

function makeSyncFixture(overrides = {}) {
  const dir = mkdtempSync(join(scratch, 'sync-hig-'));
  const higVersion = overrides.higVersion ?? '0.2.0';
  const higIntegrity = overrides.higIntegrity ?? 'sha512-higtest==';
  const fontIntegrity = overrides.fontIntegrity ?? 'sha512-fonttest==';
  const higResolved = overrides.higResolved ?? `https://registry.npmjs.org/@bloxwap/hig/-/hig-${higVersion}.tgz`;
  const fontResolved = overrides.fontResolved ?? '';

  mkdirSync(join(dir, 'docs'), {recursive: true});
  mkdirSync(join(dir, 'node_modules/@bloxwap/hig/tokens'), {recursive: true});
  mkdirSync(join(dir, 'node_modules/@bloxwap/font/css'), {recursive: true});
  mkdirSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapSans'), {recursive: true});
  mkdirSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapMono'), {recursive: true});

  const release = {
    source: 'https://github.com/bloxwap/hig',
    commit: 'abc123',
    version: higVersion,
    resolved: overrides.releaseResolved ?? higResolved,
    integrity: higIntegrity,
  };
  const releaseFont = 'releaseFont' in overrides ? overrides.releaseFont : {integrity: fontIntegrity};
  if (releaseFont !== undefined) release.font = releaseFont;
  const releaseOutputs = 'releaseOutputs' in overrides
    ? overrides.releaseOutputs
    : overrides.patchOutputs
      ? {...DEFAULT_OUTPUTS, ...overrides.patchOutputs}
      : DEFAULT_OUTPUTS;
  if (releaseOutputs !== undefined) release.outputs = releaseOutputs;
  writeFileSync(join(dir, 'docs/hig-release.json'), JSON.stringify(release));

  writeFileSync(join(dir, 'package.json'), JSON.stringify(overrides.packageJson ?? {
    name: 'fixture',
    devDependencies: {
      '@bloxwap/hig': higVersion,
      '@bloxwap/font': FONT_VERSION,
    },
  }));

  const lockPackages = overrides.lockPackages ?? {
    '@bloxwap/hig': [`@bloxwap/hig@${higVersion}`, overrides.lockHigResolved ?? '', {}, overrides.lockHigIntegrity ?? higIntegrity],
    '@bloxwap/font': [`@bloxwap/font@${FONT_VERSION}`, fontResolved, {}, overrides.lockFontIntegrity ?? fontIntegrity],
  };
  writeFileSync(join(dir, 'bun.lock'), `// bun lockfile\n{\n  /* trailing comma */\n  "packages": ${JSON.stringify(lockPackages, null, 2)},\n}\n`);

  if (!overrides.skipInstallHig) {
    writeFileSync(join(dir, 'node_modules/@bloxwap/hig/package.json'), JSON.stringify({
      name: HIG_PACKAGE,
      version: overrides.installedHigVersion ?? higVersion,
      ...(overrides.omitHigExports ? {} : {
        exports: overrides.higExports ?? {
          './tokens/css': {types: './css.d.ts', default: './tokens/tokens.css'},
          './tokens/mark.svg': './tokens/mark.svg',
        },
      }),
    }));
    writeFileSync(join(dir, 'node_modules/@bloxwap/hig/tokens/tokens.css'), FIXTURE_TOKENS);
    writeFileSync(join(dir, 'node_modules/@bloxwap/hig/tokens/mark.svg'), FIXTURE_MARK);
  }

  if (!overrides.skipInstallFont) {
    writeFileSync(join(dir, 'node_modules/@bloxwap/font/package.json'), JSON.stringify({
      name: '@bloxwap/font',
      version: overrides.installedFontVersion ?? FONT_VERSION,
    }));
    writeFileSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapSans/BloxwapSans-Variable.other.woff2'), FIXTURE_SANS_OTHER);
    writeFileSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapSans/BloxwapSans-Variable.latin.woff2'), FIXTURE_SANS_LATIN);
    writeFileSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapMono/BloxwapMono-Variable.other.woff2'), FIXTURE_MONO_OTHER);
    writeFileSync(join(dir, 'node_modules/@bloxwap/font/fonts/BloxwapMono/BloxwapMono-Variable.latin.woff2'), FIXTURE_MONO_LATIN);
    writeFileSync(
      join(dir, 'node_modules/@bloxwap/font/css/sans-core.css'),
      overrides.sansCss ?? (
        '@font-face { font-family: "Bloxwap Sans"; src: url("../fonts/BloxwapSans/BloxwapSans-Variable.other.woff2") format("woff2"); font-style: normal; unicode-range: U+2190-21E7; }\n' +
        '@font-face { font-family: "Bloxwap Sans"; src: url("../fonts/BloxwapSans/BloxwapSans-Variable.latin.woff2") format("woff2"); font-style: normal; unicode-range: U+20-7E; }\n'
      ),
    );
    writeFileSync(
      join(dir, 'node_modules/@bloxwap/font/css/mono-core.css'),
      overrides.monoCss ?? (
        '@font-face { font-family: "Bloxwap Mono"; src: url("../fonts/BloxwapMono/BloxwapMono-Variable.other.woff2") format("woff2"); font-style: normal; unicode-range: U+2190-21E7; }\n' +
        '@font-face { font-family: "Bloxwap Mono"; src: url("../fonts/BloxwapMono/BloxwapMono-Variable.latin.woff2") format("woff2"); font-style: normal; unicode-range: U+20-7E; }\n'
      ),
    );
  }

  return dir;
}

test('parseBunLock handles comments, trailing commas, trailing commas before comments, and strings containing slashes/commas', () => {
  const parsed = parseBunLock(`{
    // line comment
    "url": "https://registry.npmjs.org/@bloxwap/hig,]", /* block comment */
    "arr": [1, 2,],
  }`);
  assert.deepEqual(parsed, {url: 'https://registry.npmjs.org/@bloxwap/hig,]', arr: [1, 2]});

  assert.deepEqual(parseBunLock('{"a": 1, // comment\n}'), {a: 1});
  assert.deepEqual(parseBunLock('{"a": 1, /* comment */ }'), {a: 1});
  assert.deepEqual(parseBunLock('[1, // c\n]'), [1]);
  assert.deepEqual(parseBunLock('{"a": 1, /* c1 */ // c2\n}'), {a: 1});
  assert.throws(() => parseBunLock('{"a": 1} /* unclosed'), SyntaxError);

  const t0 = performance.now();
  assert.throws(() => parseBunLock('\\"'.repeat(20_000)), SyntaxError);
  assert.throws(() => parseBunLock('/*'.repeat(20_000)), SyntaxError);
  assert.ok(performance.now() - t0 < 2000, 'parseBunLock should stay linear on adversarial inputs');
});

test('bunPackage resolves scoped, unscoped, explicit URL, missing entry, and missing integrity', () => {
  assert.equal(bunPackage({}, '@bloxwap/hig'), undefined);
  assert.equal(bunPackage({packages: {}}, '@bloxwap/hig'), undefined);
  assert.deepEqual(
    bunPackage({packages: {'@bloxwap/hig': ['@bloxwap/hig@0.2.0', '', {}, 'sha512-abc']}}, '@bloxwap/hig'),
    {version: '0.2.0', resolved: 'https://registry.npmjs.org/@bloxwap/hig/-/hig-0.2.0.tgz', integrity: 'sha512-abc'},
  );
  assert.deepEqual(
    bunPackage({packages: {playwright: ['playwright@1.0.0', '', {}]}}, 'playwright'),
    {version: '1.0.0', resolved: 'https://registry.npmjs.org/playwright/-/playwright-1.0.0.tgz', integrity: ''},
  );
  assert.deepEqual(
    bunPackage({packages: {custom: ['custom@1.0.0', 'https://example.com/c.tgz', {}, 'sha256-xyz']}}, 'custom'),
    {version: '1.0.0', resolved: 'https://example.com/c.tgz', integrity: 'sha256-xyz'},
  );
  assert.deepEqual(
    bunPackage({packages: {sha256: ['sha256@1.0.0', '', {}]}}, 'sha256'),
    {version: '1.0.0', resolved: 'https://registry.npmjs.org/sha256/-/sha256-1.0.0.tgz', integrity: ''},
  );
  assert.deepEqual(
    bunPackage({packages: {custom: ['custom@1.0.0', 'sha512-url.example/pkg.tgz', {}]}}, 'custom'),
    {version: '1.0.0', resolved: 'sha512-url.example/pkg.tgz', integrity: ''},
  );
});

test('bunPackage safely returns undefined for null locks, prototype keys, and malformed entries', () => {
  assert.equal(bunPackage(null, '@bloxwap/hig'), undefined);
  assert.equal(bunPackage(undefined, '@bloxwap/hig'), undefined);
  assert.equal(bunPackage({packages: null}, '@bloxwap/hig'), undefined);
  assert.equal(bunPackage({packages: []}, '0'), undefined);
  assert.equal(bunPackage({packages: {}}, 'toString'), undefined);
  assert.equal(bunPackage({packages: {}}, 'constructor'), undefined);
  assert.equal(bunPackage({packages: {}}, '__proto__'), undefined);
  assert.equal(bunPackage({packages: {a: []}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: [null]}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: {0: 'a@1.0.0'}}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: ['foo']}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: ['@scope']}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: ['foo@']}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: ['@bloxwap/hig@1.0.0', 123, {}, 'sha512-x']}}, 'a'), undefined);
  assert.equal(bunPackage({packages: {a: ['@bloxwap/hig@1.0.0', null, {}, 'sha512-x']}}, 'a'), undefined);
});

test('parseArgs handles defaults, flags, and rejects missing --root value', () => {
  assert.deepEqual(parseArgs([]), {check: false, root: DEFAULT_ROOT});
  assert.deepEqual(parseArgs(['--check', '--root', '/tmp/site']), {check: true, root: '/tmp/site'});
  for (const argv of [['--root'], ['--check', '--root'], ['--root', '--check'], ['--root', '']]) {
    assert.throws(() => parseArgs(argv), /--root requires a directory path/);
  }
});

test('stripSvgMetadata removes C2PA metadata blocks and c2pa namespace without altering artwork', () => {
  const input = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" xmlns:c2pa="http://c2pa.org/manifest"><metadata><c2pa:manifest>AAA</c2pa:manifest></metadata><rect width="100" height="100" style="fill:color(display-p3 0 1 0.24)"/></svg>';
  assert.equal(
    stripSvgMetadata(Buffer.from(input)).toString('utf8'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" style="fill:color(display-p3 0 1 0.24)"/></svg>',
  );
  const withAttrs = '<svg xmlns:c2pa="http://c2pa.org/manifest"><metadata id="m1">AAA</metadata><rect/></svg>';
  assert.equal(stripSvgMetadata(withAttrs).toString('utf8'), '<svg><rect/></svg>');
  assert.equal(stripSvgMetadata('<svg><metadata>unclosed</svg>').toString('utf8'), '<svg><metadata>unclosed</svg>');

  const t0 = performance.now();
  stripSvgMetadata(' '.repeat(50_000) + 'xmlns:c2pa="unclosed');
  assert.ok(performance.now() - t0 < 2000, 'stripSvgMetadata should stay linear on adversarial whitespace');
});

test('syncHig writes, detects up-to-date warm build, verifies, prunes stale fonts, and flags stale files', () => {
  const dir = makeSyncFixture();
  try {
    const logs = [];
    const first = syncHig({root: dir, check: false, log: msg => logs.push(msg)});
    assert.deepEqual(first, {check: false, total: 8, written: 8, unchanged: 0});
    assert.match(logs[0], /wrote 8 files \(0 unchanged\)/);
    assert.equal(readFileSync(join(dir, 'icon.svg'), 'utf8'), '<svg/>');

    // Warm build skips writing unchanged files
    const warm = syncHig({root: dir, check: false, log: msg => logs.push(msg)});
    assert.deepEqual(warm, {check: false, total: 8, written: 0, unchanged: 8});
    assert.match(logs[1], /up to date \(8 files\)/);

    // Check mode passes when files match
    const checked = syncHig({root: dir, check: true, log: msg => logs.push(msg)});
    assert.deepEqual(checked, {check: true, total: 8, written: 0, unchanged: 0});
    assert.match(logs[2], /verified 8 files/);

    // Unexpected leftover file in assets/font -> check fails, build removes it
    writeFileSync(join(dir, 'assets/font/BloxwapSans-Variable.woff2'), 'old-full-font');
    assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), /BloxwapSans-Variable\.woff2 \(unexpected stale file\)/);
    syncHig({root: dir, check: false, log: () => {}});
    assert.deepEqual(syncHig({root: dir, check: true, log: () => {}}), {check: true, total: 8, written: 0, unchanged: 0});

    // Mutate one output file -> check fails, rebuild writes only that 1 file
    writeFileSync(join(dir, 'icon.svg'), '<svg id="stale"/>');
    assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), /generated files differ[\s\S]*icon\.svg/);
    const partial = syncHig({root: dir, check: false, log: () => {}});
    assert.deepEqual(partial, {check: false, total: 8, written: 1, unchanged: 7});

    // Remove output file -> check fails on missing file
    rmSync(join(dir, 'icon.svg'));
    assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), /icon\.svg/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('syncHig validates every error condition', () => {
  const cases = [
    ['unpublished @bloxwap/hig-* package', {packageJson: {dependencies: {'@bloxwap/hig-tokens': '0.1.0'}, devDependencies: {'@bloxwap/hig': '0.2.0'}}}, /unpublished HIG 0\.1 packages/],
    ['missing devDependencies', {packageJson: {name: 'fixture'}}, /must use the exact reviewed registry version/],
    ['mismatched package.json version', {packageJson: {devDependencies: {'@bloxwap/hig': '0.1.0'}}}, /must use the exact reviewed registry version/],
    ['missing @bloxwap/hig in bun.lock', {lockPackages: {}}, /bun\.lock must resolve @bloxwap\/hig/],
    ['mismatched release.resolved', {releaseResolved: 'https://example.com/other.tgz'}, /bun\.lock must resolve @bloxwap\/hig/],
    ['mismatched @bloxwap/hig URL in bun.lock', {lockHigResolved: 'https://example.com/bad.tgz'}, /bun\.lock must resolve @bloxwap\/hig/],
    ['mismatched @bloxwap/hig integrity', {lockHigIntegrity: 'sha512-wrong=='}, /integrity for @bloxwap\/hig differs/],
    ['missing @bloxwap/font in bun.lock', {lockPackages: {'@bloxwap/hig': ['@bloxwap/hig@0.2.0', '', {}, 'sha512-higtest==']}}, /must pin @bloxwap\/font/],
    ['wrong @bloxwap/font URL', {fontResolved: 'https://example.com/font.tgz'}, /must pin @bloxwap\/font/],
    ['missing @bloxwap/font integrity', {lockFontIntegrity: ''}, /must pin @bloxwap\/font/],
    ['missing @bloxwap/font release pin', {releaseFont: undefined}, /must pin @bloxwap\/font integrity/],
    ['missing @bloxwap/font integrity in release pin', {releaseFont: {}}, /must pin @bloxwap\/font integrity/],
    ['mismatched @bloxwap/font integrity against release pin', {releaseFont: {integrity: 'sha512-expected=='}}, /integrity for @bloxwap\/font differs/],
    ['missing node_modules/@bloxwap/hig', {skipInstallHig: true}, /@bloxwap\/hig is not installed/],
    ['wrong installed @bloxwap/hig version', {installedHigVersion: '0.1.9'}, /@bloxwap\/hig 0\.1\.9 is installed; expected 0\.2\.0/],
    ['missing exports field on @bloxwap/hig', {omitHigExports: true}, /does not export \.\/tokens\/css/],
    ['non-relative export target on @bloxwap/hig', {higExports: {'./tokens/css': 'tokens/css'}}, /does not export \.\/tokens\/css/],
    ['path traversal export target on @bloxwap/hig', {higExports: {'./tokens/css': './../outside.css', './tokens/mark.svg': './tokens/mark.svg'}}, /escapes package directory/],
    ['missing @font-face rule', {sansCss: '/* empty */'}, /has no normal Bloxwap Sans rule/],
    ['wrong font-family in @font-face rule', {sansCss: '@font-face { font-family: "Other"; src: url("../fonts/BloxwapSans/BloxwapSans-Variable.other.woff2"); font-style: normal; }'}, /has no normal Bloxwap Sans rule/],
    ['missing release outputs object', {releaseOutputs: undefined}, /must pin generated asset SHA-256 digests/],
    ['non-object release outputs', {releaseOutputs: []}, /must pin generated asset SHA-256 digests/],
    ['missing required output digest pin', {releaseOutputs: {'assets/hig/tokens.css': DEFAULT_OUTPUTS['assets/hig/tokens.css']}}, /missing SHA-256 digest for icon\.svg/],
    ['empty output digest pin', {patchOutputs: {'icon.svg': ''}}, /missing SHA-256 digest for icon\.svg/],
    ['tampered output digest against release pin', {patchOutputs: {'icon.svg': '0'.repeat(64)}}, /generated asset icon\.svg SHA-256 differs/],
    ['unexpected output key in release outputs', {patchOutputs: {'unknown.txt': '0'.repeat(64)}}, /generated asset unknown\.txt SHA-256 differs/],
  ];

  for (const [label, overrides, pattern] of cases) {
    const dir = makeSyncFixture(overrides);
    try {
      assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), pattern, label);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }
});

test('syncHig rejects null JSON manifests and directory export targets without TypeError/EISDIR', () => {
  for (const [file, pattern] of [
    ['docs/hig-release.json', /docs\/hig-release\.json must be a JSON object/],
    ['package.json', /package\.json must be a JSON object/],
    ['bun.lock', /bun\.lock must be a JSON object/],
    ['node_modules/@bloxwap/hig/package.json', /@bloxwap\/hig package\.json must be a JSON object/],
  ]) {
    const dir = makeSyncFixture();
    try {
      writeFileSync(join(dir, file), 'null');
      assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), pattern, file);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }

  const dirExport = makeSyncFixture({
    higExports: {'./tokens/css': './tokens', './tokens/mark.svg': './tokens/mark.svg'},
  });
  try {
    assert.throws(() => syncHig({root: dirExport, check: true, log: () => {}}), /must be a regular file/);
  } finally {
    rmSync(dirExport, {recursive: true, force: true});
  }

  const dirTarget = makeSyncFixture();
  try {
    mkdirSync(join(dirTarget, 'icon.svg'));
    assert.throws(() => syncHig({root: dirTarget, check: true, log: () => {}}), /generated files differ[\s\S]*icon\.svg/);
    assert.throws(() => syncHig({root: dirTarget, check: false, log: () => {}}), /exists and is not a regular file/);
  } finally {
    rmSync(dirTarget, {recursive: true, force: true});
  }
});

test('syncHig rejects symlink exports resolving outside the package directory', () => {
  const dir = makeSyncFixture();
  const outside = mkdtempSync(join(scratch, 'sync-hig-outside-'));
  try {
    writeFileSync(join(outside, 'evil.css'), ':root{--hig-text:red;}\n');
    rmSync(join(dir, 'node_modules/@bloxwap/hig/tokens/tokens.css'));
    symlinkSync(join(outside, 'evil.css'), join(dir, 'node_modules/@bloxwap/hig/tokens/tokens.css'));
    assert.throws(() => syncHig({root: dir, check: true, log: () => {}}), /resolves outside package directory/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(outside, {recursive: true, force: true});
  }
});

test('CLI entrypoint passes --check on repo and exits 1 on error', t => {
  const stdout = [];
  const stderr = [];
  let exitCode = 0;

  t.mock.method(console, 'log', (...args) => stdout.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => stderr.push(args.join(' ')));
  t.mock.method(process, 'exit', code => { exitCode = code; });

  main(['--check']);
  assert.equal(exitCode, 0, stderr.join('\n'));
  assert.match(stdout.join('\n'), /verified 8 files/);

  const badDir = makeSyncFixture({lockHigIntegrity: 'sha512-wrong=='});
  try {
    main(['--check', '--root', badDir]);
    assert.equal(exitCode, 1);
    assert.match(stderr.join('\n'), /sync-hig: bun\.lock integrity/);
  } finally {
    rmSync(badDir, {recursive: true, force: true});
  }
});
