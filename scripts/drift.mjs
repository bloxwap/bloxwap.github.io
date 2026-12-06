// Scoped HIG anti-drift check (docs/governance/new-repository.md step 3), run from a HIG checkout
// pinned to the same commit as the published release. CI checks it out into .hig; locally this
// script clones it there on first use.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function runDrift({root = DEFAULT_ROOT, exec = execFileSync} = {}) {
  const {commit, source} = JSON.parse(readFileSync(join(root, 'docs/hig-release.json'), 'utf8'));
  const hig = join(root, '.hig');
  const git = (...args) => exec('git', args, {cwd: hig, encoding: 'utf8'}).trim();
  if (!existsSync(join(hig, '.git'))) {
    exec('git', ['clone', '--quiet', '--filter=blob:none', '--no-checkout', source, hig], {stdio: 'inherit'});
    git('checkout', '--quiet', commit);
  }
  const head = git('rev-parse', 'HEAD');
  if (head !== commit) throw new Error(`.hig is at ${head}; expected the published HIG commit ${commit}`);
  exec(process.execPath, [join(hig, 'scripts/drift.mjs'), '--root', root, '--config', join(root, 'hig-drift.json')], {stdio: 'inherit'});
  return {commit, hig};
}

export function parseArgs(argv = process.argv.slice(2)) {
  const i = argv.indexOf('--root');
  return {root: i >= 0 ? resolve(argv[i + 1]) : DEFAULT_ROOT};
}

export function main(argv = process.argv.slice(2)) {
  try {
    runDrift(parseArgs(argv));
  } catch (error) {
    console.error(`drift: ${error.message}`);
    process.exit(1);
  }
}

if (import.meta.main) main();
