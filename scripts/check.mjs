// Static checks for the HIG adoption (bloxwap/hig#61). Node built-ins only.
//   - styles.css takes every colour, type, space, radius and motion value from a --hig-* role
//     defined in the generated @bloxwap/hig/tokens CSS, and defines no custom properties of its own.
//   - every page loads the font, token and site stylesheets in that order, preloads Bloxwap Sans
//     and Mono, uses the approved mark and lockup, has a complete OG card, and links only to files
//     that exist (or to the SDK sites).
//   - the brand lockup matches the pinned SHA-256 hash of the supplied artwork.
import {createHash} from 'node:crypto';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SDK_SITES = ['/chart/', '/hyperliquid/', '/smart-rpc/', '/agent-cli/', '/hig/', '/icons/', '/sfx/', '/haptic/', '/font/']; // separate Pages repositories on this origin
const PROJECT_SITES = [...SDK_SITES, '/screensaver/'];
const PUBLIC_REPOS = ['chart', 'hyperliquid', 'smart-rpc', 'agent-cli', 'hig', 'icons', 'font', 'sfx', 'haptic', 'screensaver'];
const ALLOWED_ART_IMAGES = new Set(PUBLIC_REPOS.map(repo => `/assets/art/${repo}.webp`));
const STYLESHEETS = ['/assets/font/bloxwap-font.css', '/assets/hig/tokens.css', '/styles.css'];
const FONT_PRELOADS = [
  ['Bloxwap Sans', '<link rel="preload" href="/assets/font/BloxwapSans-Variable.latin.woff2" as="font" type="font/woff2" crossorigin />'],
  ['Bloxwap Mono', '<link rel="preload" href="/assets/font/BloxwapMono-Variable.latin.woff2" as="font" type="font/woff2" crossorigin />'],
];
// Supplied lockup artwork from bloxwap/font apps/docs/public/logos/bloxwap-lockup.svg at
// 40f2d08998e61362ed7f5198f6d51b5f3987e572, with embedded Claude C2PA metadata stripped and
// redundant zero-length path commands optimized via SVGO (preserving viewBox and display-p3).
// HIG ships only the mark (@bloxwap/hig/tokens/mark.svg, copied to /icon.svg by sync-hig).
const LOCKUP_SHA256 = '55af89270bd2e0a78646bda3a400fb1208e1d6230ebe691b111f067043fc6f23';

const SKIP_DIRS = new Set(['node_modules', 'scripts', 'tests', 'test-results', 'playwright-report']);
const LITERAL = /(?<![\w-])-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em|ch|pt|ms|s|%)?(?![\w-])/; // a bare number or length
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isWithin = (base, candidate) => {
  const prefix = base.endsWith(sep) ? base : base + sep;
  return candidate === base || candidate.startsWith(prefix);
};
const role = value => value.replace(/var\(--hig-[\w-]+\)/g, '');
// CSS Color 4 named and system colours, plus the deprecated system colours except `background` (a property name that
// transition values list). transparent and currentcolor stay allowed.
const NAMED_COLOURS = new Set(`aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown
  burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray
  darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue
  darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite
  forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
  lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey
  lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen
  magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen
  mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered
  orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red
  rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow
  springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
  accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight
  highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext
  activeborder activecaption appworkspace buttonhighlight buttonshadow captiontext inactiveborder inactivecaption
  inactivecaptiontext infobackground infotext menu menutext scrollbar threeddarkshadow threedface threedhighlight
  threedlightshadow threedshadow window windowframe windowtext`.split(/\s+/).filter(Boolean));

/** Strips quoted strings and url(...) arguments from a CSS value in O(N) time. */
function stripStringsAndUrls(value) {
  let out = '';
  let i = 0;
  let chunkStart = 0;
  while (i < value.length) {
    const ch = value[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < value.length && value[j] !== quote) {
        j += value[j] === '\\' ? 2 : 1;
      }
      if (j < value.length) {
        out += value.slice(chunkStart, i);
        i = j + 1;
        chunkStart = i;
      } else {
        break;
      }
    } else if (
      (ch === 'u' || ch === 'U') &&
      (value[i + 1] === 'r' || value[i + 1] === 'R') &&
      (value[i + 2] === 'l' || value[i + 2] === 'L') &&
      value[i + 3] === '('
    ) {
      let j = i + 4;
      while (j < value.length && value[j] !== ')' && value[j] !== '(') j++;
      if (j < value.length && value[j] === ')') {
        out += value.slice(chunkStart, i);
        i = j + 1;
        chunkStart = i;
      } else if (j >= value.length) {
        break;
      } else {
        i = i + 4;
      }
    } else {
      i++;
    }
  }
  return chunkStart === 0 ? value : out + value.slice(chunkStart);
}

/** Named colour keywords in a stripped declaration value, excluding function names, strings and url(). */
const namedColours = stripped => [...stripStringsAndUrls(stripped).matchAll(/(?<![\w-])[a-z]+(?![\w-]|\()/gi)]
  .map(m => m[0]).filter(word => NAMED_COLOURS.has(word.toLowerCase()));

const RULES = [
  // [property pattern, what must hold for (rawValue, strippedValue)]
  [/^(?:color|background|background-color|border-color|outline-color|text-decoration-color|fill|stroke)$/, (_v, s) => /^(?:\s|transparent|currentcolor|inherit|color-mix\(in srgb,|\d+%|,|\))*$/i.test(s), 'colour'],
  [/^(?:font|font-size|line-height|font-weight|font-family)$/, (v, s) => /var\(--hig-/.test(v) && !LITERAL.test(s.replace(/\//g, ' ')), 'type'],
  [/^(?:margin|padding|gap|row-gap|column-gap)(?:-[\w-]+)?$/, (_v, s) => s.split(/\s+/).every(part => ['', '0', 'auto'].includes(part)), 'space'],
  [/^border(?:-[\w-]+)?-radius$/, (_v, s) => s.trim() === '', 'radius'],
  [/^(?:transition|transition-duration|animation-duration)$/, (_v, s) => !/\d(?:ms|s)\b/.test(s), 'motion'],
  // Heights scale with root text (the lockup at 200% text, bloxwap.github.io#27): rem, a role or a viewport unit, never px.
  [/^(?:height|min-height|max-height|block-size|min-block-size|max-block-size)$/, (_v, s) => !/\dpx\b/.test(s), 'size (or rem)'],
];

/** Recursively discovers public HTML pages under `root` without spawning git. */
export function findPages(root, prefix = '') {
  const dir = prefix ? join(root, prefix) : root;
  const pages = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      pages.push(...findPages(root, rel));
    } else if (entry.name.endsWith('.html')) {
      pages.push(rel);
    }
  }
  return pages.sort();
}

/** Strips CSS comments outside single- and double-quoted strings in O(N) time. */
function stripCssComments(source) {
  let out = '';
  let i = 0;
  let chunkStart = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < source.length && source[i] !== quote) {
        i += source[i] === '\\' ? 2 : 1;
      }
      if (i < source.length) i++;
    } else if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close < 0) return out + source.slice(chunkStart, i);
      out += source.slice(chunkStart, i);
      i = close + 2;
      chunkStart = i;
    } else {
      i++;
    }
  }
  return chunkStart === 0 ? source : out + source.slice(chunkStart);
}

/** Extracts CSS declaration strings across arbitrarily nested blocks in O(N) time. */
function extractCssDeclarations(css) {
  const declarations = [];
  let depth = 0;
  let parenDepth = 0;
  let stmtStart = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < css.length && css[i] !== quote) {
        i += css[i] === '\\' ? 2 : 1;
      }
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
    } else if (ch === '{') {
      depth++;
      parenDepth = 0;
      stmtStart = i + 1;
    } else if (ch === '}') {
      if (depth > 0) {
        const segment = css.slice(stmtStart, i).trim();
        if (segment) declarations.push(segment);
        depth--;
      }
      parenDepth = 0;
      stmtStart = i + 1;
    } else if (ch === ';' && parenDepth === 0) {
      if (depth > 0) {
        const segment = css.slice(stmtStart, i).trim();
        if (segment) declarations.push(segment);
      }
      stmtStart = i + 1;
    }
  }
  return declarations;
}

/** Validates styles.css against the generated HIG roles. */
export function checkStyles(cssSource, tokensSource) {
  const errors = [];
  const roles = new Set([...tokensSource.matchAll(/(?<![\w-])(--hig-[\w-]+)\s*:/g)].map(m => m[1]));
  const css = stripCssComments(cssSource);

  if (/#[0-9a-f]{3,8}\b/i.test(css)) errors.push('styles.css: hex colour literal');
  if (/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.test(css)) errors.push('styles.css: colour function literal');
  for (const [, name] of css.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)) errors.push(`styles.css: defines ${name}; roles come from @bloxwap/hig/tokens/css`);
  for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)/g)) if (!roles.has(name)) errors.push(`styles.css: ${name} is not a role in @bloxwap/hig/tokens/css`);

  for (const decl of extractCssDeclarations(css)) {
    const at = decl.indexOf(':');
    if (at < 0) continue;
    const property = decl.slice(0, at).trim();
    const propertyName = property.toLowerCase();
    const value = decl.slice(at + 1).trim();
    const stripped = role(value);
    for (const word of namedColours(stripped)) errors.push(`styles.css: ${property}: ${value} — named colour "${word}"; use a --hig-* colour role`);
    for (const [pattern, ok, kind] of RULES) if (pattern.test(propertyName) && !ok(value, stripped)) errors.push(`styles.css: ${property}: ${value} — use a --hig-* ${kind} role`);
  }

  const roleCount = new Set([...css.matchAll(/var\((--hig-[\w-]+)/g)].map(m => m[1])).size;
  return {errors, roleCount};
}

/** Safely stats a path, returning undefined on missing entries, symlink loops, or invalid paths. */
function safeStat(path) {
  try {
    return statSync(path, {throwIfNoEntry: false});
  } catch {
    return undefined;
  }
}

/** Safely reads a regular file as UTF-8, returning undefined if missing or unreadable. */
function safeReadUtf8(path) {
  try {
    return safeStat(path)?.isFile() ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

/** Validates all public HTML pages for stylesheets, font preloads, marks, OG cards, and links. */
export function checkPages(root, pages) {
  const errors = [];
  const rootDir = resolve(root);
  const read = path => safeReadUtf8(join(rootDir, path));
  const existsCache = new Map();
  const exists = url => {
    if (existsCache.has(url)) return existsCache.get(url);
    if (url.startsWith('//') || url.includes('\0')) {
      existsCache.set(url, false);
      return false;
    }
    const target = resolve(rootDir, '.' + url);
    const st = isWithin(rootDir, target) ? safeStat(target) : undefined;
    const ok = Boolean(st && (st.isFile() || (st.isDirectory() && safeStat(join(target, 'index.html'))?.isFile())));
    existsCache.set(url, ok);
    return ok;
  };

  let referenceSheetPage;
  let referenceSheetHrefs;

  for (const page of pages) {
    const html = read(page);
    if (html === undefined) {
      errors.push(`${page}: could not read page`);
      continue;
    }
    const sheetHrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"#]+)/g)].map(m => m[1]);
    const sheets = sheetHrefs.map(href => href.split('?')[0]);
    if (JSON.stringify(sheets) !== JSON.stringify(STYLESHEETS)) {
      errors.push(`${page}: stylesheets must be ${STYLESHEETS.join(', ')} in that order (found ${sheets.join(', ') || 'none'})`);
    } else if (!referenceSheetHrefs) {
      referenceSheetPage = page;
      referenceSheetHrefs = sheetHrefs;
    } else if (JSON.stringify(sheetHrefs) !== JSON.stringify(referenceSheetHrefs)) {
      errors.push(`${page}: stylesheet query strings differ from ${referenceSheetPage} (found ${sheetHrefs.join(', ')}; expected ${referenceSheetHrefs.join(', ')})`);
    }
    for (const [face, tag] of FONT_PRELOADS) if (!html.includes(tag)) errors.push(`${page}: preload the ${face} face`);
    if (/<style[\s>]|\sstyle="/i.test(html)) errors.push(`${page}: inline styles bypass the HIG roles`);
    if (!html.includes('<link rel="icon" href="/icon.svg" type="image/svg+xml" />')) errors.push(`${page}: favicon must be the approved mark /icon.svg`);
    for (const [tag] of html.matchAll(/<img\b[^<>]*>/gi)) {
      const srcMatch = tag.match(/\bsrc=(?:"([^"]+)"|'([^']+)')/i);
      const src = srcMatch?.[1] ?? srcMatch?.[2];
      const cleanSrc = src?.split('?')[0];
      if (cleanSrc && cleanSrc !== '/lockup.svg' && !(page === 'index.html' && ALLOWED_ART_IMAGES.has(cleanSrc))) {
        errors.push(`${page}: unexpected brand image ${src}`);
      }
    }
    if (page !== '404.html') {
      for (const tag of ['og:title', 'og:description', 'og:url', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt']) if (!html.includes(`<meta property="${tag}" `)) errors.push(`${page}: missing ${tag}`);
      if (!html.includes('<meta property="og:image" content="https://bloxwap.github.io/og/home.png" />')) errors.push(`${page}: og:image must be the site card https://bloxwap.github.io/og/home.png`);
      if (!html.includes('<meta name="twitter:card" content="summary_large_image" />')) errors.push(`${page}: missing twitter:card`);
    }
    for (const [, url] of html.matchAll(/\s(?:href|src)="(\/[^"#?]*)/g)) {
      if (PROJECT_SITES.some(prefix => url.startsWith(prefix))) continue;
      if (!exists(url)) errors.push(`${page}: ${url} does not exist in this repository`);
    }
  }
  for (const [page, required] of [['index.html', PROJECT_SITES], ['developers/index.html', SDK_SITES]]) {
    const html = read(page);
    if (html === undefined) {
      errors.push(`${page}: missing required page`);
      continue;
    }
    // Deep links to examples are additional to each project's main landing page.
    for (const site of required) {
      const link = page === 'index.html' ? `href="${site}"` : `href="${site}`;
      if (!html.includes(link)) errors.push(`${page}: no link to the ${site} project site`);
    }
  }
  const home = read('index.html');
  if (home !== undefined) {
    for (const repo of PUBLIC_REPOS) if (!home.includes(`href="https://github.com/bloxwap/${repo}"`)) errors.push(`index.html: no GitHub link to bloxwap/${repo}`);
  }
  return errors;
}

/** Verifies the supplied lockup SHA-256 and OG card PNG dimensions. */
export function checkAssets(root) {
  const errors = [];
  let lockup;
  try {
    const lockupPath = join(root, 'lockup.svg');
    lockup = safeStat(lockupPath)?.isFile() ? readFileSync(lockupPath) : undefined;
  } catch {
    lockup = undefined;
  }
  if (!lockup || createHash('sha256').update(lockup).digest('hex') !== LOCKUP_SHA256) {
    errors.push('lockup.svg differs from the supplied Bloxwap lockup');
  }
  let png;
  try {
    const pngPath = join(root, 'og/home.png');
    png = safeStat(pngPath)?.isFile() ? readFileSync(pngPath) : undefined;
  } catch {
    png = undefined;
  }
  if (
    !png ||
    png.length < 24 ||
    !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
    png.toString('latin1', 12, 16) !== 'IHDR' ||
    png.readUInt32BE(16) !== 1200 ||
    png.readUInt32BE(20) !== 630
  ) {
    errors.push('og/home.png must be a 1200x630 PNG');
  }
  return errors;
}

/** Runs all static site checks and returns structured results. */
export function runCheck({root = DEFAULT_ROOT, stylesheet = join(root, 'styles.css')} = {}) {
  const tokens = readFileSync(join(root, 'assets/hig/tokens.css'), 'utf8');
  const cssSource = readFileSync(stylesheet, 'utf8');
  const {errors: styleErrors, roleCount} = checkStyles(cssSource, tokens);
  const pages = findPages(root);
  const pageErrors = checkPages(root, pages);
  const assetErrors = checkAssets(root);
  return {errors: [...styleErrors, ...pageErrors, ...assetErrors], pages, roleCount};
}

export function main(env = process.env) {
  const root = env.CHECK_ROOT ?? DEFAULT_ROOT;
  const stylesheet = env.CHECK_STYLES ?? join(root, 'styles.css');
  const {errors, pages, roleCount} = runCheck({root, stylesheet});
  if (errors.length) {
    console.error(`check: ${errors.length} problem(s)\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`check: styles.css uses ${roleCount} HIG roles and no literals; ${pages.length} pages, brand assets and OG card verified`);
}

if (import.meta.main) main();
