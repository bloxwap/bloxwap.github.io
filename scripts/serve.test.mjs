import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHandler, DEFAULT_ROOT, parseArgs, serve, TYPES} from './serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

async function request(handler, {method = 'GET', url = '/', headers = {host: 'localhost:3900'}} = {}) {
  let status = 0;
  let resHeaders = {};
  let body;
  await handler({method, url, headers}, {
    writeHead(code, hdrs = {}) { status = code; resHeaders = hdrs; return this; },
    end(chunk) { body = chunk; },
  });
  return {status, headers: resHeaders, body};
}

test('parseArgs uses defaults, PORT/SITE_ROOT env, and CLI flags', () => {
  assert.deepEqual(parseArgs([], {}), {root: DEFAULT_ROOT, port: 3900});
  assert.deepEqual(parseArgs([], {PORT: '4100'}), {root: DEFAULT_ROOT, port: 4100});
  assert.deepEqual(parseArgs([], {SITE_ROOT: '/tmp/env-site'}), {root: '/tmp/env-site', port: 3900});
  assert.deepEqual(parseArgs(['--root', '/tmp/site', '--port', '4200'], {PORT: '4100', SITE_ROOT: '/tmp/env-site'}), {root: '/tmp/site', port: 4200});
});

test('createHandler serves index, subdirs, exact files, unknown ext, 404, 400, HEAD, ETag/304, and cache invalidation', async () => {
  const dir = mkdtempSync(join(scratch, 'serve-'));
  try {
    mkdirSync(join(dir, 'sub'));
    mkdirSync(join(dir, 'empty'));
    writeFileSync(join(dir, 'index.html'), '<h1>Home</h1>');
    writeFileSync(join(dir, '404.html'), '<h1>Missing</h1>');
    writeFileSync(join(dir, 'sub/index.html'), '<h1>Sub</h1>');
    writeFileSync(join(dir, 'data.bin'), Buffer.from([1, 2, 3, 4]));

    const handler = createHandler({root: dir, cache: true});

    // Trailing slash directory index
    const home = await request(handler, {url: '/'});
    assert.equal(home.status, 200);
    assert.equal(home.headers['content-type'], TYPES['.html']);
    assert.equal(home.body.toString('utf8'), '<h1>Home</h1>');
    assert.ok(home.headers.etag);

    // Cache hit returns identical cached Buffer instance
    const home2 = await request(handler, {url: '/'});
    assert.equal(home2.body, home.body);

    // Conditional 304 on matching ETag
    const notModified = await request(handler, {url: '/', headers: {host: 'localhost:3900', 'if-none-match': home.headers.etag}});
    assert.equal(notModified.status, 304);
    assert.equal(notModified.body, undefined);

    // Cache invalidation when file changes on disk
    writeFileSync(join(dir, 'index.html'), '<h1>Home Updated</h1>');
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, 'index.html'), later, later);
    const updated = await request(handler, {url: '/'});
    assert.equal(updated.status, 200);
    assert.equal(updated.body.toString('utf8'), '<h1>Home Updated</h1>');

    // HEAD returns content-length and no body
    const head = await request(handler, {method: 'HEAD', url: '/'});
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], Buffer.byteLength('<h1>Home Updated</h1>'));
    assert.equal(head.body, undefined);

    // Directory without trailing slash resolves index.html
    const sub = await request(handler, {url: '/sub'});
    assert.equal(sub.status, 200);
    assert.equal(sub.body.toString('utf8'), '<h1>Sub</h1>');

    // Unknown file extension falls back to application/octet-stream
    const bin = await request(handler, {url: '/data.bin'});
    assert.equal(bin.status, 200);
    assert.equal(bin.headers['content-type'], 'application/octet-stream');
    assert.deepEqual(bin.body, Buffer.from([1, 2, 3, 4]));

    // Missing file and empty directory fall back to 404.html
    const missing = await request(handler, {url: '/does-not-exist'});
    assert.equal(missing.status, 404);
    assert.equal(missing.headers['content-type'], TYPES['.html']);
    assert.equal(missing.body.toString('utf8'), '<h1>Missing</h1>');

    const emptyDir = await request(handler, {url: '/empty/'});
    assert.equal(emptyDir.status, 404);

    // Malformed URI encoding and null bytes return 400
    const badUri = await request(handler, {url: '/%E0%A4%A'});
    assert.equal(badUri.status, 400);

    const nullByte = await request(handler, {url: '/index.html%00.txt'});
    assert.equal(nullByte.status, 400);

    // Path traversal outside root returns 400
    const traversal = await request(handler, {url: '/..%2f..%2fetc/passwd'});
    assert.equal(traversal.status, 400);

    // Uncached mode reads directly without storing in cache
    const uncached = createHandler({root: dir, cache: false});
    const r1 = await request(uncached, {url: '/data.bin'});
    const r2 = await request(uncached, {url: '/data.bin'});
    assert.notEqual(r1.body, r2.body);
    assert.deepEqual(r1.body, r2.body);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('createHandler rejects untrusted or missing Host headers to prevent DNS rebinding', async () => {
  const handler = createHandler();

  for (const host of ['localhost', 'localhost:3900', 'LOCALHOST:3900', '127.0.0.1', '127.0.0.1:5260', '[::1]', '[::1]:3900']) {
    const res = await request(handler, {url: '/robots.txt', headers: {host}});
    assert.equal(res.status, 200, `expected loopback host ${host} to be allowed`);
  }

  for (const headers of [
    {},
    {host: ''},
    {host: 'rebind.attacker.example:3900'},
    {host: 'localhost.attacker.example:3900'},
    {host: '127.0.0.1.nip.io:3900'},
    {host: 'evil.com'},
  ]) {
    const res = await request(handler, {url: '/robots.txt', headers});
    assert.equal(res.status, 403, `expected host ${JSON.stringify(headers.host)} to be rejected`);
    assert.equal(res.body, undefined);
  }
});

test('createHandler blocks dotfiles, .git directories, and symlinks escaping root', async () => {
  const workspace = mkdtempSync(join(scratch, 'serve-sec-'));
  try {
    const siteRoot = join(workspace, 'site');
    const outsideDir = join(workspace, 'outside');
    mkdirSync(join(siteRoot, '.git'), {recursive: true});
    mkdirSync(join(siteRoot, 'sub', '.hidden'), {recursive: true});
    mkdirSync(outsideDir, {recursive: true});

    writeFileSync(join(siteRoot, 'index.html'), '<h1>OK</h1>');
    writeFileSync(join(siteRoot, '404.html'), '<h1>404</h1>');
    writeFileSync(join(siteRoot, '.env'), 'SECRET=topsecret');
    writeFileSync(join(siteRoot, '.git', 'config'), '[core]\n');
    writeFileSync(join(siteRoot, 'sub', '.hidden', 'leak.txt'), 'hidden');
    writeFileSync(join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET');
    writeFileSync(join(outsideDir, 'index.html'), '<h1>OUTSIDE_INDEX</h1>');

    symlinkSync(join(outsideDir, 'secret.txt'), join(siteRoot, 'escape.txt'));
    symlinkSync(outsideDir, join(siteRoot, 'escape-dir'));
    symlinkSync(join(siteRoot, '.env'), join(siteRoot, 'env-link.txt'));
    symlinkSync(join(siteRoot, 'index.html'), join(siteRoot, 'safe-link.html'));

    const handler = createHandler({root: siteRoot, cache: false});

    // Dotfiles and dotdirs are rejected with 403
    for (const url of ['/.env', '/.git/config', '/sub/.hidden/leak.txt', '/sub/../.git/config']) {
      const res = await request(handler, {url});
      assert.equal(res.status, 403, `expected ${url} to be blocked`);
      assert.equal(res.body, undefined);
    }

    // Real repository /.git/config is also blocked
    const repoHandler = createHandler();
    const repoGit = await request(repoHandler, {url: '/.git/config'});
    assert.equal(repoGit.status, 403);
    assert.equal(repoGit.body, undefined);

    // Symlinks resolving outside root or to a hidden file are blocked with 403
    for (const url of ['/escape.txt', '/escape-dir', '/escape-dir/', '/escape-dir/secret.txt', '/env-link.txt']) {
      const res = await request(handler, {url});
      assert.equal(res.status, 403, `expected symlink path ${url} to be blocked`);
      assert.equal(res.body, undefined);
    }

    // Symlink resolving to a normal file within root remains allowed
    const safeLink = await request(handler, {url: '/safe-link.html'});
    assert.equal(safeLink.status, 200);
    assert.equal(safeLink.body.toString('utf8'), '<h1>OK</h1>');
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});

test('createHandler handles missing 404.html gracefully for GET and HEAD', async () => {
  const dir = mkdtempSync(join(scratch, 'serve-no404-'));
  try {
    writeFileSync(join(dir, 'index.html'), '<h1>Home</h1>');
    const handler = createHandler({root: dir, cache: false});

    const getMissing = await request(handler, {url: '/missing'});
    assert.equal(getMissing.status, 404);
    assert.equal(getMissing.body.toString('utf8'), 'Not Found');

    const headMissing = await request(handler, {method: 'HEAD', url: '/missing'});
    assert.equal(headMissing.status, 404);
    assert.equal(headMissing.body, undefined);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('createHandler uses default options', async () => {
  const handler = createHandler();
  const res = await request(handler, {url: '/robots.txt'});
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], TYPES['.txt']);
});

test('serve binds on ephemeral port and closes cleanly', async () => {
  const server = await serve({root, port: 0});
  assert.ok(server.address().port > 0);
  await new Promise(done => server.close(done));
});

test('CLI entrypoint starts server, logs URL, and exits cleanly on SIGTERM', async () => {
  const child = spawn(process.execPath, [join(root, 'scripts/serve.mjs'), '--port', '0'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  let stdout = '';
  let stderr = '';
  const started = new Promise((resolveDone, rejectDone) => {
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      if (stdout.includes('http://localhost:')) resolveDone();
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', rejectDone);
  });
  await started;
  child.kill('SIGTERM');
  const code = await new Promise(resolveDone => child.on('close', resolveDone));
  assert.equal(code, 0, stderr);
  assert.match(stdout, /^http:\/\/localhost:\d+\n$/);
});
