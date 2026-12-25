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
// Outputs are byte-for-byte package files, except:
//   - icon.svg strips embedded <metadata> (C2PA manifest) blocks and unused xmlns:c2pa attributes,
//   - assets/font/bloxwap-font.css keeps the package's own upright unicode-range @font-face rules
//     for Bloxwap Sans and Mono (other + latin subsets) and rewrites their URLs.
import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HIG_PACKAGE = '@bloxwap/hig';
export const FONT_VERSION = '0.4.2';
// Keep .other before .latin within each family so .latin takes precedence in CSS reverse-order matching.
const FACES = [
  ['Bloxwap Sans', 'css/sans-core.css', 'fonts/BloxwapSans/BloxwapSans-Variable.other.woff2'],
  ['Bloxwap Sans', 'css/sans-core.css', 'fonts/BloxwapSans/BloxwapSans-Variable.latin.woff2'],
  ['Bloxwap Mono', 'css/mono-core.css', 'fonts/BloxwapMono/BloxwapMono-Variable.other.woff2'],
  ['Bloxwap Mono', 'css/mono-core.css', 'fonts/BloxwapMono/BloxwapMono-Variable.latin.woff2'],
];

const sha = (algorithm, bytes, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isWithin = (base, candidate) => {
  const prefix = base.endsWith(sep) ? base : base + sep;
  return candidate === base || candidate.startsWith(prefix);
};

/** Strips embedded `<metadata>` blocks (such as C2PA manifests) and `xmlns:c2pa` attributes from SVG bytes in O(N) time. */
export function stripSvgMetadata(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf('<metadata', pos);
    if (start < 0) {
      out += text.slice(pos);
      break;
    }
    const nextChar = text[start + 9];
    if (nextChar !== '>' && nextChar !== ' ' && nextChar !== '\t' && nextChar !== '\n' && nextChar !== '\r') {
      out += text.slice(pos, start + 9);
      pos = start + 9;
      continue;
    }
    const openEnd = text.indexOf('>', start + 9);
    const end = openEnd >= 0 ? text.indexOf('</metadata>', openEnd + 1) : -1;
    if (end < 0) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start);
    pos = end + 11;
  }
  const attr = 'xmlns:c2pa="';
  let cleaned = '';
  let scan = 0;
  while (scan < out.length) {
    const idx = out.indexOf(attr, scan);
    if (idx < 0) {
      cleaned += out.slice(scan);
      break;
    }
    const closeQuote = out.indexOf('"', idx + attr.length);
    let wsStart = idx;
    while (wsStart > scan && (out[wsStart - 1] === ' ' || out[wsStart - 1] === '\t' || out[wsStart - 1] === '\n' || out[wsStart - 1] === '\r')) {
      wsStart--;
    }
    if (closeQuote < 0 || wsStart === idx) {
      cleaned += out.slice(scan, idx + attr.length);
      scan = idx + attr.length;
      continue;
    }
    cleaned += out.slice(scan, wsStart);
    scan = closeQuote + 1;
  }
  return Buffer.from(cleaned, 'utf8');
}

function resolveContained(pkgDir, pkgReal, relPath, label) {
  const candidate = resolve(pkgDir, relPath);
  if (!isWithin(pkgDir, candidate)) throw new Error(`${label} escapes package directory`);
  const realPath = realpathSync(candidate);
  if (!isWithin(pkgReal, realPath)) throw new Error(`${label} resolves outside package directory`);
  if (!statSync(realPath).isFile()) throw new Error(`${label} must be a regular file`);
  return realPath;
}

/** Safely parses Bun's JSONC lockfile (comments and trailing commas) in O(N) time without eval. */
export function parseBunLock(text) {
  const src = String(text);
  let stripped = '';
  let i = 0;
  let chunkStart = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        i += src[i] === '\\' ? 2 : 1;
      }
      if (i < src.length) i++;
    } else if (ch === '/' && src[i + 1] === '/') {
      stripped += src.slice(chunkStart, i);
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      chunkStart = i;
    } else if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      if (close < 0) throw new SyntaxError('Unterminated block comment in bun.lock');
      stripped += src.slice(chunkStart, i);
      i = close + 2;
      chunkStart = i;
    } else {
      i++;
    }
  }
  if (chunkStart === 0) stripped = src;
  else stripped += src.slice(chunkStart);

  let json = '';
  i = 0;
  chunkStart = 0;
  while (i < stripped.length) {
    const ch = stripped[i];
    if (ch === '"') {
      i++;
      while (i < stripped.length && stripped[i] !== '"') {
        i += stripped[i] === '\\' ? 2 : 1;
      }
      if (i < stripped.length) i++;
    } else if (ch === ',') {
      let j = i + 1;
      while (j < stripped.length && (stripped[j] === ' ' || stripped[j] === '\t' || stripped[j] === '\n' || stripped[j] === '\r')) j++;
      if (stripped[j] === '}' || stripped[j] === ']') {
        json += stripped.slice(chunkStart, i);
        i++;
        chunkStart = i;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  json = chunkStart === 0 ? stripped : json + stripped.slice(chunkStart);
  return JSON.parse(json);
}

/** Extracts version, resolved tarball URL, and integrity hash for one package in bun.lock. */
export function bunPackage(lock, name) {
  if (!isPlainObject(lock) || !isPlainObject(lock.packages) || typeof name !== 'string' || !Object.hasOwn(lock.packages, name)) {
    return undefined;
  }
  const entry = lock.packages[name];
  if (!Array.isArray(entry) || typeof entry[0] !== 'string') return undefined;
  const id = entry[0];
  const at = id.lastIndexOf('@');
  if (at <= 0 || at === id.length - 1) return undefined;
  if (entry[1] !== undefined && typeof entry[1] !== 'string') return undefined;
  const version = id.slice(at + 1);
  let resolved = entry[1] || '';
  if (!resolved) {
    const pkgName = id.slice(0, at);
    const tarball = pkgName.includes('/') ? pkgName.split('/')[1] : pkgName;
    resolved = `https://registry.npmjs.org/${pkgName}/-/${tarball}-${version}.tgz`;
  }
  let integrity = '';
  for (let i = entry.length - 1; i >= 2; i--) {
    if (typeof entry[i] === 'string' && entry[i].startsWith('sha')) {
      integrity = entry[i];
      break;
    }
  }
  return {version, resolved, integrity};
}

/** Verifies locked HIG/Font packages and writes (or checks) the 8 generated static assets. */
export function syncHig({root = DEFAULT_ROOT, check = false, log = console.log} = {}) {
  const read = path => readFileSync(join(root, path));

  // 1. Reviewed registry release and matching dependency/lockfile pins.
  const release = JSON.parse(read('docs/hig-release.json'));
  if (!isPlainObject(release)) throw new Error('docs/hig-release.json must be a JSON object');
  if (typeof release.version !== 'string' || !release.version) throw new Error('docs/hig-release.json must specify version');
  if (typeof release.resolved !== 'string' || !release.resolved) throw new Error('docs/hig-release.json must specify resolved URL');
  if (typeof release.integrity !== 'string' || !release.integrity) throw new Error('docs/hig-release.json must specify integrity');
  const manifestPackage = JSON.parse(read('package.json'));
  if (!isPlainObject(manifestPackage)) throw new Error('package.json must be a JSON object');
  const bunLock = parseBunLock(read('bun.lock'));
  if (!isPlainObject(bunLock)) throw new Error('bun.lock must be a JSON object');
  const deps = isPlainObject(manifestPackage.dependencies) ? Object.keys(manifestPackage.dependencies) : [];
  const devDeps = isPlainObject(manifestPackage.devDependencies) ? Object.keys(manifestPackage.devDependencies) : [];
  const splitPackages = [...deps, ...devDeps].filter(name => name.startsWith('@bloxwap/hig-'));
  if (splitPackages.length) throw new Error(`unpublished HIG 0.1 packages are still dependencies: ${splitPackages.join(', ')}`);
  const tokensLock = bunPackage(bunLock, HIG_PACKAGE);
  const devDepsObj = isPlainObject(manifestPackage.devDependencies) ? manifestPackage.devDependencies : {};
  if (devDepsObj[HIG_PACKAGE] !== release.version) throw new Error(`${HIG_PACKAGE} must use the exact reviewed registry version`);
  if (tokensLock?.version !== release.version || tokensLock.resolved !== `https://registry.npmjs.org/@bloxwap/hig/-/hig-${release.version}.tgz` || tokensLock.resolved !== release.resolved) throw new Error('bun.lock must resolve @bloxwap/hig to the reviewed npm release');
  if (tokensLock.integrity !== release.integrity) throw new Error('bun.lock integrity for @bloxwap/hig differs from the reviewed registry release');
  const fontLock = bunPackage(bunLock, '@bloxwap/font');
  if (fontLock?.version !== FONT_VERSION || fontLock.resolved !== `https://registry.npmjs.org/@bloxwap/font/-/font-${FONT_VERSION}.tgz` || !fontLock.integrity) throw new Error(`bun.lock must pin @bloxwap/font ${FONT_VERSION} from the npm registry`);
  if (!isPlainObject(release.font) || typeof release.font.integrity !== 'string' || !release.font.integrity) throw new Error('docs/hig-release.json must pin @bloxwap/font integrity');
  if (fontLock.integrity !== release.font.integrity) throw new Error('bun.lock integrity for @bloxwap/font differs from the reviewed registry release');

  // 2. Installed packages.
  const pkg = name => join(root, 'node_modules', name);
  for (const [name, version] of [[HIG_PACKAGE, release.version], ['@bloxwap/font', FONT_VERSION]]) {
    const pkgJson = join(pkg(name), 'package.json');
    if (!existsSync(pkgJson)) throw new Error(`${name} is not installed; run bun install --frozen-lockfile`);
    const installedPkg = JSON.parse(readFileSync(pkgJson));
    if (!isPlainObject(installedPkg)) throw new Error(`${name} package.json must be a JSON object`);
    const installed = installedPkg.version;
    if (installed !== version) throw new Error(`${name} ${installed} is installed; expected ${version}. Run bun install --frozen-lockfile`);
  }

  // 3. Outputs. Token CSS and the approved mark are the public @bloxwap/hig/tokens entries.
  const hig = resolve(pkg(HIG_PACKAGE)), font = resolve(pkg('@bloxwap/font'));
  const higReal = realpathSync(hig), fontReal = realpathSync(font);
  const higPkg = JSON.parse(readFileSync(join(hig, 'package.json'), 'utf8'));
  const higExports = isPlainObject(higPkg?.exports) ? higPkg.exports : {};
  const higEntry = spec => {
    const entry = Object.hasOwn(higExports, spec) ? higExports[spec] : undefined;
    const target = isPlainObject(entry) ? entry.default : entry;
    if (typeof target !== 'string' || !target.startsWith('./')) throw new Error(`${HIG_PACKAGE} does not export ${spec}`);
    return resolveContained(hig, higReal, target, `${HIG_PACKAGE} export ${spec}`);
  };
  const faceRules = FACES.map(([family, cssFile, file]) => {
    const fontCss = readFileSync(resolveContained(font, fontReal, cssFile, `@bloxwap/font ${cssFile}`), 'utf8');
    const urlRef = `url("../${file}")`;
    const rule = fontCss.match(/@font-face\s*\{[^}]*\}/g)?.find(block => block.includes(urlRef) && /font-style:\s*normal/.test(block));
    if (!rule || rule.match(/font-family:\s*"([^"]+)"/)?.[1] !== family) throw new Error(`@bloxwap/font ${FONT_VERSION} has no normal ${family} rule for ${file}`);
    return rule.replace(urlRef, `url("./${file.split('/').pop()}")`);
  });

  const outputs = new Map([
    ['assets/hig/tokens.css', readFileSync(higEntry('./tokens/css'))],
    ['icon.svg', stripSvgMetadata(readFileSync(higEntry('./tokens/mark.svg')))],
    ...FACES.map(([, , file]) => [`assets/font/${file.split('/').pop()}`, readFileSync(resolveContained(font, fontReal, file, `@bloxwap/font ${file}`))]),
    ['assets/font/bloxwap-font.css', Buffer.from(
      `/* Generated by scripts/sync-hig.mjs from @bloxwap/font ${FONT_VERSION} css/sans-core.css and css/mono-core.css (SIL Open Font License 1.1).\n` +
      ` * Only the upright Sans and Mono unicode-range subsets (other + latin) this site uses; URLs point at the copied files. Do not edit. */\n` +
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
    const existing = lstatSync(target, {throwIfNoEntry: false});
    const isRegularFile = Boolean(existing?.isFile());
    const same = isRegularFile && readFileSync(target).equals(bytes);
    if (check) {
      if (!same) stale.push(path);
      continue;
    }
    if (existing && !isRegularFile) {
      throw new Error(`generated output ${path} exists and is not a regular file`);
    }
    if (same) {
      unchanged++;
      continue;
    }
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, bytes);
    written++;
  }
  const fontDir = join(root, 'assets/font');
  if (lstatSync(fontDir, {throwIfNoEntry: false})?.isDirectory()) {
    const expectedFontFiles = new Set(['bloxwap-font.css', ...FACES.map(([, , file]) => file.split('/').pop())]);
    for (const name of readdirSync(fontDir).sort()) {
      if (expectedFontFiles.has(name)) continue;
      if (check) {
        stale.push(`assets/font/${name} (unexpected stale file)`);
      } else {
        rmSync(join(fontDir, name), {recursive: true, force: true});
      }
    }
  }
  if (stale.length) throw new Error(`generated files differ from the pinned packages (run bun run build):\n  ${stale.join('\n  ')}`);
  const summary = check ? `verified ${outputs.size} files` : written ? `wrote ${written} files (${unchanged} unchanged)` : `up to date (${unchanged} files)`;
  log(`sync-hig: ${summary} from @bloxwap/hig/tokens ${release.version} and @bloxwap/font ${FONT_VERSION}`);
  return {check, total: outputs.size, written, unchanged};
}

export function parseArgs(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--root');
  let root = DEFAULT_ROOT;
  if (i >= 0) {
    const value = argv[i + 1];
    if (typeof value !== 'string' || !value || value.startsWith('--')) {
      throw new Error('--root requires a directory path');
    }
    root = resolve(value);
  }
  return {
    check: argv.includes('--check'),
    root,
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
