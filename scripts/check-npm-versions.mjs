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

export const DEFAULT_HTML = new URL('../index.html', import.meta.url);

export async function checkNpmVersions({htmlPath = DEFAULT_HTML, fetchImpl = globalThis.fetch, log = console.log} = {}) {
  const html = readFileSync(htmlPath, 'utf8');
  const structuredData = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (!structuredData) throw new Error('index.html has no JSON-LD project metadata');
  const {['@graph']: graph} = JSON.parse(structuredData[1]);

  return Promise.all(PACKAGES.map(async name => {
    const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      headers: {Accept: 'application/json'},
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${name}: npm returned HTTP ${response.status}`);
    const {version} = await response.json();
    const project = graph.find(entry => entry.name === name);
    if (!project) throw new Error(`${name}: missing from index.html JSON-LD`);
    if (project.softwareVersion !== version) {
      throw new Error(`${name}: index.html says ${project.softwareVersion}, npm latest is ${version}`);
    }
    if (name === '@bloxwap/smart-rpc' && html.includes('npm · v') && !html.includes(`npm · v${version}`)) {
      throw new Error(`${name}: visible npm badge does not show ${version}`);
    }
    log(`${name}: ${version}`);
    return {name, version};
  }));
}

export async function main() {
  return checkNpmVersions();
}

if (import.meta.main) await main();
