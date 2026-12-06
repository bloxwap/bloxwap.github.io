import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHandler, DEFAULT_ROOT, parseArgs, serve, TYPES} from './serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = process.env.RUNNER_TEMP || tmpdir();

async function request(handler, {method = 'GET', url = '/', headers = {}} = {}) {
  let status = 0;
  let resHeaders = {};
  let body;
  await handler({method, url, headers}, {
    writeHead(code, hdrs = {}) { status = code; resHeaders = hdrs; return this; },
    end(chunk) { body = chunk; },
  });
  return {status, headers: resHeaders, body};
}

test('parseArgs uses defaults, PORT env, and CLI flags', () => {
  assert.deepEqual(parseArgs([], {}), {root: DEFAULT_ROOT, port: 3900});
  assert.deepEqual(parseArgs([], {PORT: '4100'}), {root: DEFAULT_ROOT, port: 4100});
  assert.deepEqual(parseArgs(['--root', '/tmp/site', '--port', '4200'], {PORT: '4100'}), {root: '/tmp/site', port: 4200});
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
    const notModified = await request(handler, {url: '/', headers: {'if-none-match': home.headers.etag}});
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

    // Malformed URI encoding returns 400
    const badUri = await request(handler, {url: '/%E0%A4%A'});
    assert.equal(badUri.status, 400);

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
