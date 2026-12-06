import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_ROOT, parseArgs, runDrift} from './drift.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

test('parseArgs returns default and explicit --root', () => {
  assert.deepEqual(parseArgs([]), {root: DEFAULT_ROOT});
  assert.deepEqual(parseArgs(['--root', '/tmp/example']), {root: '/tmp/example'});
});

test('runDrift clones when .hig is absent, skips clone when present, and rejects commit mismatch', () => {
  const dir = mkdtempSync(join(scratch, 'drift-unit-'));
  try {
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs/hig-release.json'), JSON.stringify({commit: 'deadbeef', source: 'https://example.com/hig.git'}));

    const calls = [];
    const mockExec = (bin, args, opts) => {
      calls.push([bin, args, opts?.cwd]);
      if (args[0] === 'rev-parse') return 'deadbeef\n';
      return '';
    };
    const res = runDrift({root: dir, exec: mockExec});
    assert.equal(res.commit, 'deadbeef');
    assert.equal(calls.length, 4);
    assert.equal(calls[0][1][0], 'clone');
    assert.equal(calls[1][1][0], 'checkout');
    assert.equal(calls[2][1][0], 'rev-parse');
    assert.equal(calls[3][0], process.execPath);

    // Existing .hig/.git skips clone and checkout
    mkdirSync(join(dir, '.hig/.git'), {recursive: true});
    const calls2 = [];
    runDrift({
      root: dir,
      exec: (bin, args) => {
        calls2.push([bin, args]);
        return args[0] === 'rev-parse' ? 'deadbeef\n' : '';
      },
    });
    assert.equal(calls2.length, 2);
    assert.equal(calls2[0][1][0], 'rev-parse');

    // HEAD mismatch throws
    assert.throws(
      () => runDrift({root: dir, exec: (_bin, args) => (args[0] === 'rev-parse' ? '00000000\n' : '')}),
      /expected the published HIG commit deadbeef/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI entrypoint clones a local HIG repo offline, passes drift, and exits 1 on commit mismatch', () => {
  const dir = mkdtempSync(join(scratch, 'drift-cli-'));
  const gitEnv = {
    ...process.env,
    PATH: '/opt/homebrew/bin:/usr/bin:/bin',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  try {
    const upstream = join(dir, 'upstream-hig');
    mkdirSync(join(upstream, 'scripts'), {recursive: true});
    writeFileSync(join(upstream, 'scripts/drift.mjs'), 'console.log("mock-drift-ok");\n');
    execFileSync('git', ['init', '--quiet'], {cwd: upstream, env: gitEnv});
    execFileSync('git', ['add', '.'], {cwd: upstream, env: gitEnv});
    execFileSync('git', ['commit', '--quiet', '-m', 'init'], {cwd: upstream, env: gitEnv});
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: upstream, encoding: 'utf8', env: gitEnv}).trim();

    const site = join(dir, 'site');
    mkdirSync(join(site, 'docs'), {recursive: true});
    writeFileSync(join(site, 'docs/hig-release.json'), JSON.stringify({commit, source: upstream}));
    writeFileSync(join(site, 'hig-drift.json'), JSON.stringify({paths: [], exceptions: []}));

    const ok = spawnSync(process.execPath, [join(root, 'scripts/drift.mjs'), '--root', site], {cwd: root, encoding: 'utf8', env: gitEnv});
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /mock-drift-ok/);

    // Now point release at a different commit -> exits 1
    writeFileSync(join(site, 'docs/hig-release.json'), JSON.stringify({commit: '1111111111111111111111111111111111111111', source: upstream}));
    const fail = spawnSync(process.execPath, [join(root, 'scripts/drift.mjs'), '--root', site], {cwd: root, encoding: 'utf8', env: gitEnv});
    assert.equal(fail.status, 1);
    assert.match(fail.stderr, /drift: \.hig is at/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
