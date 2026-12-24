// Copies the pinned HIG token CSS, the approved Bloxwap mark and the Bloxwap web fonts into the
// static site. CI generates and tests these ignored outputs before uploading the Pages artifact;
// this script is the only thing allowed to write them.
//
//   bun run build                      # verify inputs, then write the outputs
//   node scripts/sync-hig.mjs --check  # verify inputs, then fail if a generated output differs
//
// Inputs are verified before anything is read:
//   - bun.lock pins @bloxwap/hig and @bloxwap/font to the reviewed npm URLs and integrity hashes,
//   - the installed packages report the pinned versions (CI's bun install --frozen-lockfile checks bun.lock),
//   - package exports and font paths are realpath-confined inside their installed package directories,
//   - generated asset bytes match the expected SHA-256 digests pinned in docs/hig-release.json.
// Outputs are byte-for-byte package files, except assets/font/bloxwap-font.css, which keeps the
// package's own @font-face rules for the two faces the site uses and only rewrites their URLs.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HIG_PACKAGE = '@bloxwap/hig';
export const FONT_VERSION = '0.4.0';
const FACES = [
  ['Bloxwap Sans', 'css/sans-full.css', 'fonts/BloxwapSans/BloxwapSans-Variable.woff2'],
  ['Bloxwap Mono', 'css/mono-full.css', 'fonts/BloxwapMono/BloxwapMono-Variable.woff2'],
];

const sha = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const isWithin = (base, candidate) => candidate === base || candidate.startsWith(base + sep);

function resolveContained(pkgDir, pkgReal, relPath, label) {
  const candidate = resolve(pkgDir, relPath);
  if (!isWithin(pkgDir, candidate)) throw new Error(`${label} escapes package directory`);
  const realPath = realpathSync(candidate);
  if (!isWithin(pkgReal, realPath)) throw new Error(`${label} resolves outside package directory`);
  return realPath;
}

/** Safely parses Bun's JSONC lockfile (comments and trailing commas) without eval. */
export function parseBunLock(text) {
  const json = String(text).replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|,(?=\s*[}\]])/g, match => (
    match.startsWith('"') ? match : ''
  ));
  return JSON.parse(json);
}

/** Extracts version, resolved tarball URL, and integrity hash for one package in bun.lock. */
export function bunPackage(lock, name) {
  const entry = lock.packages?.[name];
  if (!entry) return undefined;
  const id = entry[0];
  const at = id.lastIndexOf('@');
  const version = id.slice(at + 1);
  let resolved = entry[1] || '';
  if (!resolved) {
    const pkgName = id.slice(0, at);
    const tarball = pkgName.includes('/') ? pkgName.split('/')[1] : pkgName;
    resolved = `https://registry.npmjs.org/${pkgName}/-/${tarball}-${version}.tgz`;
  }
  const integrity = [...entry].reverse().find(value => typeof value === 'string' && value.startsWith('sha')) ?? '';
  return {version, resolved, integrity};
}

/** Verifies locked HIG/Font packages and writes (or checks) the 6 generated static assets. */
export function syncHig({root = DEFAULT_ROOT, check = false, log = console.log} = {}) {
  const read = path => readFileSync(join(root, path));

  // 1. Reviewed registry release and matching dependency/lockfile pins.
  const release = JSON.parse(read('docs/hig-release.json'));
  const manifestPackage = JSON.parse(read('package.json'));
  const bunLock = parseBunLock(read('bun.lock'));
  const splitPackages = Object.keys({...manifestPackage.dependencies, ...manifestPackage.devDependencies}).filter(name => name.startsWith('@bloxwap/hig-'));
  if (splitPackages.length) throw new Error(`unpublished HIG 0.1 packages are still dependencies: ${splitPackages.join(', ')}`);
  const tokensLock = bunPackage(bunLock, HIG_PACKAGE);
  if (manifestPackage.devDependencies?.[HIG_PACKAGE] !== release.version) throw new Error(`${HIG_PACKAGE} must use the exact reviewed registry version`);
  if (tokensLock?.version !== release.version || tokensLock.resolved !== `https://registry.npmjs.org/@bloxwap/hig/-/hig-${release.version}.tgz` || tokensLock.resolved !== release.resolved) throw new Error('bun.lock must resolve @bloxwap/hig to the reviewed npm release');
  if (tokensLock.integrity !== release.integrity) throw new Error('bun.lock integrity for @bloxwap/hig differs from the reviewed registry release');
  const fontLock = bunPackage(bunLock, '@bloxwap/font');
  if (fontLock?.version !== FONT_VERSION || fontLock.resolved !== `https://registry.npmjs.org/@bloxwap/font/-/font-${FONT_VERSION}.tgz` || !fontLock.integrity) throw new Error(`bun.lock must pin @bloxwap/font ${FONT_VERSION} from the npm registry`);
  if (!release.font?.integrity) throw new Error('docs/hig-release.json must pin @bloxwap/font integrity');
  if (fontLock.integrity !== release.font.integrity) throw new Error('bun.lock integrity for @bloxwap/font differs from the reviewed registry release');

  // 2. Installed packages.
  const pkg = name => join(root, 'node_modules', name);
  for (const [name, version] of [[HIG_PACKAGE, release.version], ['@bloxwap/font', FONT_VERSION]]) {
    const pkgJson = join(pkg(name), 'package.json');
    if (!existsSync(pkgJson)) throw new Error(`${name} is not installed; run bun install --frozen-lockfile`);
    const installed = JSON.parse(readFileSync(pkgJson)).version;
    if (installed !== version) throw new Error(`${name} ${installed} is installed; expected ${version}. Run bun install --frozen-lockfile`);
  }

  // 3. Outputs. Token CSS and the approved mark are the public @bloxwap/hig/tokens entries.
  const hig = resolve(pkg(HIG_PACKAGE)), font = resolve(pkg('@bloxwap/font'));
  const higReal = realpathSync(hig), fontReal = realpathSync(font);
  const higExports = JSON.parse(readFileSync(join(hig, 'package.json'), 'utf8')).exports ?? {};
  const higEntry = spec => {
    const entry = higExports[spec];
    const target = typeof entry === 'object' && entry !== null ? entry.default : entry;
    if (typeof target !== 'string' || !target.startsWith('./')) throw new Error(`${HIG_PACKAGE} does not export ${spec}`);
    return resolveContained(hig, higReal, target, `${HIG_PACKAGE} export ${spec}`);
  };
  const faceRules = FACES.map(([family, cssFile, file]) => {
    const fontCss = readFileSync(resolveContained(font, fontReal, cssFile, `@bloxwap/font ${cssFile}`), 'utf8');
    const urlRef = `url("../${file}")`;
    const rule = fontCss.match(/@font-face\s*\{[^}]*\}/g)?.find(block => block.includes(urlRef) && /font-style:\s*normal/.test(block));
    if (!rule || !rule.includes(`font-family: "${family}"`)) throw new Error(`@bloxwap/font ${FONT_VERSION} has no normal ${family} rule for ${file}`);
    return rule.replace(urlRef, `url("./${file.split('/').pop()}")`);
  });

  const outputs = new Map([
    ['assets/hig/tokens.css', readFileSync(higEntry('./tokens/css'))],
    ['icon.svg', readFileSync(higEntry('./tokens/mark.svg'))],
    ...FACES.map(([, , file]) => [`assets/font/${file.split('/').pop()}`, readFileSync(resolveContained(font, fontReal, file, `@bloxwap/font ${file}`))]),
    ['assets/font/bloxwap-font.css', Buffer.from(
      `/* Generated by scripts/sync-hig.mjs from @bloxwap/font ${FONT_VERSION} css/sans-full.css and css/mono-full.css (SIL Open Font License 1.1).\n` +
      ` * Only the core Sans and Mono faces this site uses; URLs point at the copied files. Do not edit. */\n` +
      `${faceRules.join('\n')}\n`)],
  ]);

  if (!release.outputs || typeof release.outputs !== 'object' || Array.isArray(release.outputs)) {
    throw new Error('docs/hig-release.json must pin generated asset SHA-256 digests in outputs');
  }
  const requiredOutputs = [
    'assets/hig/tokens.css',
    'icon.svg',
    ...FACES.map(([, , file]) => `assets/font/${file.split('/').pop()}`),
  ];
  for (const path of requiredOutputs) {
    const expectedSha = Object.hasOwn(release.outputs, path) ? release.outputs[path] : undefined;
    if (typeof expectedSha !== 'string' || !expectedSha) {
      throw new Error(`docs/hig-release.json is missing SHA-256 digest for ${path}`);
    }
  }
  for (const [path, expectedSha] of Object.entries(release.outputs)) {
    const bytes = outputs.get(path);
    if (!bytes || sha('sha256', bytes) !== expectedSha) {
      throw new Error(`generated asset ${path} SHA-256 differs from docs/hig-release.json`);
    }
  }

  const manifest = {
    generatedBy: 'scripts/sync-hig.mjs',
    hig: {package: HIG_PACKAGE, commit: release.commit, version: release.version, resolved: tokensLock.resolved, integrity: tokensLock.integrity},
    font: {package: '@bloxwap/font', version: FONT_VERSION, integrity: fontLock.integrity},
    files: Object.fromEntries([...outputs].map(([path, bytes]) => [path, {sha256: sha('sha256', bytes), bytes: bytes.length}])),
  };
  outputs.set('assets/provenance.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));

  const stale = [];
  let written = 0;
  let unchanged = 0;
  for (const [path, bytes] of outputs) {
    const target = join(root, path);
    const same = existsSync(target) && readFileSync(target).equals(bytes);
    if (check) {
      if (!same) stale.push(path);
      continue;
    }
    if (same) {
      unchanged++;
      continue;
    }
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, bytes);
    written++;
  }
  if (stale.length) throw new Error(`generated files differ from the pinned packages (run bun run build):\n  ${stale.join('\n  ')}`);
  const summary = check ? `verified ${outputs.size} files` : written ? `wrote ${written} files (${unchanged} unchanged)` : `up to date (${unchanged} files)`;
  log(`sync-hig: ${summary} from @bloxwap/hig/tokens ${release.version} and @bloxwap/font ${FONT_VERSION}`);
  return {check, total: outputs.size, written, unchanged};
}

export function parseArgs(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--root');
  return {
    check: argv.includes('--check'),
    root: i >= 0 ? resolve(argv[i + 1]) : DEFAULT_ROOT,
  };
}

export function main(argv = process.argv.slice(2)) {
  try {
    syncHig(parseArgs(argv));
  } catch (error) {
    console.error(`sync-hig: ${error.message}`);
    process.exit(1);
  }
}

if (import.meta.main) main();
