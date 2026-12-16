// Static checks for the HIG adoption (bloxwap/hig#61). Node built-ins only.
//   - styles.css takes every colour, type, space, radius and motion value from a --hig-* role
//     defined in the generated @bloxwap/hig/tokens CSS, and defines no custom properties of its own.
//   - every page loads the font, token and site stylesheets in that order, preloads Bloxwap Sans
//     and Mono, uses the approved mark and lockup, has a complete OG card, and links only to files
//     that exist (or to the SDK sites).
//   - the brand lockup is the supplied artwork, byte for byte.
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SDK_SITES = ['/chart/', '/hyperliquid/', '/smart-rpc/', '/agent-cli/', '/hig/', '/icons/', '/sfx/', '/haptic/', '/font/']; // separate Pages repositories on this origin
export const PROJECT_SITES = [...SDK_SITES, '/screensaver/'];
export const PUBLIC_REPOS = ['chart', 'hyperliquid', 'smart-rpc', 'agent-cli', 'hig', 'icons', 'font', 'sfx', 'haptic', 'screensaver'];
export const STYLESHEETS = ['/assets/font/bloxwap-font.css', '/assets/hig/tokens.css', '/styles.css'];
export const FONT_PRELOADS = [
  ['Bloxwap Sans', '<link rel="preload" href="/assets/font/BloxwapSans-Variable.woff2" as="font" type="font/woff2" crossorigin />'],
  ['Bloxwap Mono', '<link rel="preload" href="/assets/font/BloxwapMono-Variable.woff2" as="font" type="font/woff2" crossorigin />'],
];
// Supplied lockup artwork, verbatim from bloxwap/font apps/docs/public/logos/bloxwap-lockup.svg at
// 40f2d08998e61362ed7f5198f6d51b5f3987e572 (the Font docs source HIG copies its approved mark from).
// HIG ships only the mark (@bloxwap/hig/tokens/mark.svg, copied to /icon.svg by sync-hig).
export const LOCKUP_SHA256 = '7073de7703f5d5e02cd9903927d855733419ec5f661493e1d6f59a043c3890c3';

const SKIP_DIRS = new Set(['node_modules', 'scripts', 'tests', 'evidence', 'test-results', 'playwright-report']);
const LITERAL = /(?<![\w-])-?\d*\.?\d+(?:px|rem|em|ch|pt|ms|s|%)?(?![\w-])/; // a bare number or length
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

/** Named colour keywords in a stripped declaration value, excluding function names, strings and url(). */
const namedColours = stripped => [...stripped.replace(/"[^"]*"|'[^']*'|url\([^)]*\)/gi, '').matchAll(/(?<![\w-])[a-z]+(?![\w-]|\()/gi)]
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

/** Validates styles.css against the generated HIG roles. */
export function checkStyles(cssSource, tokensSource) {
  const errors = [];
  const roles = new Set([...tokensSource.matchAll(/(--hig-[\w-]+)\s*:/g)].map(m => m[1]));
  const css = cssSource.replace(/\/\*[\s\S]*?\*\//g, '');

  if (/#[0-9a-f]{3,8}\b/i.test(css)) errors.push('styles.css: hex colour literal');
  if (/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.test(css)) errors.push('styles.css: colour function literal');
  for (const [, name] of css.matchAll(/(--[\w-]+)\s*:/g)) errors.push(`styles.css: defines ${name}; roles come from @bloxwap/hig/tokens/css`);
  for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)/g)) if (!roles.has(name)) errors.push(`styles.css: ${name} is not a role in @bloxwap/hig/tokens/css`);

  for (const [, body] of css.matchAll(/\{([^{}]*)\}/g)) {
    for (const decl of body.split(';')) {
      const at = decl.indexOf(':');
      if (at < 0) continue;
      const property = decl.slice(0, at).trim(), value = decl.slice(at + 1).trim();
      const stripped = role(value);
      for (const word of namedColours(stripped)) errors.push(`styles.css: ${property}: ${value} — named colour "${word}"; use a --hig-* colour role`);
      for (const [pattern, ok, kind] of RULES) if (pattern.test(property) && !ok(value, stripped)) errors.push(`styles.css: ${property}: ${value} — use a --hig-* ${kind} role`);
    }
  }

  const roleCount = new Set([...css.matchAll(/var\((--hig-[\w-]+)/g)].map(m => m[1])).size;
  return {errors, roleCount};
}

/** Validates all public HTML pages for stylesheets, font preloads, marks, OG cards, and links. */
export function checkPages(root, pages) {
  const errors = [];
  const read = path => readFileSync(join(root, path), 'utf8');
  const existsCache = new Map();
  const exists = url => {
    if (existsCache.has(url)) return existsCache.get(url);
    const target = join(root, url);
    const ok = existsSync(target) && (statSync(target).isFile() || existsSync(join(target, 'index.html')));
    existsCache.set(url, ok);
    return ok;
  };

  for (const page of pages) {
    const html = read(page);
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"?#]+)/g)].map(m => m[1]);
    if (JSON.stringify(sheets) !== JSON.stringify(STYLESHEETS)) errors.push(`${page}: stylesheets must be ${STYLESHEETS.join(', ')} in that order (found ${sheets.join(', ') || 'none'})`);
    for (const [face, tag] of FONT_PRELOADS) if (!html.includes(tag)) errors.push(`${page}: preload the ${face} face`);
    if (/<style[\s>]|\sstyle="/i.test(html)) errors.push(`${page}: inline styles bypass the HIG roles`);
    if (!html.includes('<link rel="icon" href="/icon.svg" type="image/svg+xml" />')) errors.push(`${page}: favicon must be the approved mark /icon.svg`);
    for (const [, src] of html.matchAll(/<img [^>]*src="([^"]+)"/g)) if (src.split('?')[0] !== '/lockup.svg') errors.push(`${page}: unexpected brand image ${src}`);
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
    // Deep links to examples are additional to each project's main landing page.
    for (const site of required) {
      const link = page === 'index.html' ? `href="${site}"` : `href="${site}`;
      if (!html.includes(link)) errors.push(`${page}: no link to the ${site} project site`);
    }
  }
  const home = read('index.html');
  for (const repo of PUBLIC_REPOS) if (!home.includes(`href="https://github.com/bloxwap/${repo}"`)) errors.push(`index.html: no GitHub link to bloxwap/${repo}`);
  return errors;
}

/** Verifies the supplied lockup SHA-256 and OG card PNG dimensions. */
export function checkAssets(root) {
  const errors = [];
  if (createHash('sha256').update(readFileSync(join(root, 'lockup.svg'))).digest('hex') !== LOCKUP_SHA256) errors.push('lockup.svg differs from the supplied Bloxwap lockup');
  const png = readFileSync(join(root, 'og/home.png'));
  if (png.length < 24 || png.toString('latin1', 1, 4) !== 'PNG' || png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) !== 630) errors.push('og/home.png must be a 1200x630 PNG');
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
