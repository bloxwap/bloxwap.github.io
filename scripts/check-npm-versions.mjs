import {readFileSync} from 'node:fs';

export const PACKAGES = [
  '@bloxwap/chart',
  '@bloxwap/hyperliquid',
  '@bloxwap/smart-rpc',
  '@bloxwap/agent-cli',
  '@bloxwap/hig',
  '@bloxwap/icons',
  '@bloxwap/font',
  '@bloxwap/sfx',
  '@bloxwap/haptic',
];

const DEFAULT_HTML = new URL('../index.html', import.meta.url);
const JSON_LD_OPEN = '<script type="application/ld+json">';
const JSON_LD_CLOSE = '</script>';

export async function checkNpmVersions({htmlPath = DEFAULT_HTML, fetchImpl = globalThis.fetch, log = console.log} = {}) {
  const html = readFileSync(htmlPath, 'utf8');
  const start = html.indexOf(JSON_LD_OPEN);
  const end = start >= 0 ? html.indexOf(JSON_LD_CLOSE, start + JSON_LD_OPEN.length) : -1;
  if (start < 0 || end < 0) throw new Error('index.html has no JSON-LD project metadata');
  const parsed = JSON.parse(html.slice(start + JSON_LD_OPEN.length, end));
  const graph = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed['@graph'] : undefined;
  if (!Array.isArray(graph)) throw new Error('index.html JSON-LD has no @graph array');

  const projects = new Map();
  for (const name of PACKAGES) {
    const project = graph.find(entry => entry && typeof entry === 'object' && entry.name === name);
    if (!project) throw new Error(`${name}: missing from index.html JSON-LD`);
    if (typeof project.softwareVersion !== 'string' || !project.softwareVersion) {
      throw new Error(`${name}: index.html JSON-LD has invalid softwareVersion`);
    }
    projects.set(name, project);
  }

  return Promise.all(PACKAGES.map(async name => {
    const project = projects.get(name);
    const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      headers: {Accept: 'application/json'},
      signal: AbortSignal.timeout(30_000),
    });
    if (!response || typeof response !== 'object') {
      throw new Error(`${name}: npm returned invalid response`);
    }
    if (!response.ok) throw new Error(`${name}: npm returned HTTP ${response.status}`);
    const payload = await response.json();
    const version = payload && typeof payload === 'object' ? payload.version : undefined;
    if (typeof version !== 'string' || !version) {
      throw new Error(`${name}: npm returned invalid version`);
    }
    if (project.softwareVersion !== version) {
      throw new Error(`${name}: index.html says ${project.softwareVersion}, npm latest is ${version}`);
    }
    log(`${name}: ${version}`);
    return {name, version};
  }));
}

if (import.meta.main) await checkNpmVersions();
