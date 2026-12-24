import {readFileSync} from 'node:fs';

const PACKAGES = [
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

async function checkNpmVersions() {
  const html = readFileSync(DEFAULT_HTML, 'utf8');
  const structuredData = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (!structuredData) throw new Error('index.html has no JSON-LD project metadata');
  const {['@graph']: graph} = JSON.parse(structuredData[1]);

  await Promise.all(PACKAGES.map(async name => {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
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
    console.log(`${name}: ${version}`);
  }));
}

if (import.meta.main) await checkNpmVersions();
