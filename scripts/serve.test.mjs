import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHandler, DEFAULT_ROOT, parseArgs, parsePort, serve, TYPES} from './serve.mjs';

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
  assert.deepEqual(parseArgs(['--port', '0'], {}), {root: DEFAULT_ROOT, port: 0});
  assert.deepEqual(parseArgs([], {SITE_ROOT: '/tmp/env-site'}), {root: '/tmp/env-site', port: 3900});
  assert.deepEqual(parseArgs(['--root', '/tmp/site', '--port', '4200'], {PORT: '4100', SITE_ROOT: '/tmp/env-site'}), {root: '/tmp/site', port: 4200});
});

test('parseArgs and parsePort reject invalid, empty, or missing port/root arguments', () => {
  for (const bad of ['', '   ', 'abc', '-1', '65536', '3900.5', NaN, Infinity, -1, 65536, 3900.5, Symbol('bad')]) {
    assert.throws(() => parsePort(bad), RangeError, `expected parsePort(${String(bad)}) to throw`);
  }
  for (const [argv, env] of [
    [['--port', ''], {}],
    [['--port', 'abc'], {}],
    [['--port', '-1'], {}],
    [['--port', '65536'], {}],
    [['--port', '3900.5'], {}],
    [['--port'], {}],
    [['--port', '--root', '/tmp/site'], {}],
    [[], {PORT: ''}],
    [[], {PORT: 'abc'}],
    [[], {PORT: '-1'}],
    [[], {SITE_ROOT: ''}],
    [['--root'], {}],
    [['--root', ''], {}],
    [['--root', '--port', '4200'], {}],
  ]) {
    assert.throws(() => parseArgs(argv, env), RangeError, `expected parseArgs(${JSON.stringify(argv)}, ${JSON.stringify(env)}) to throw`);
  }
});

test('createHandler serves index, subdirs, exact files, unknown ext, 404, 400, HEAD, ETag/304, and cache invalidation', async () => {
  const dir = mkdtempSync(join(scratch, 'serve-'));
  try {
    mkdirSync(join(dir, 'sub'));
    mkdirSync(join(dir, 'empty'));
    writeFileSync(join(dir, 'index.html'), '<h1>Home</h1>');
    writeFileSync(join(dir, '404.html'), '<h1>Missing</h1>');
    writeFileSync(join(dir, 'sub/index.html'), '<h1>Sub</h1>');
    writeFileSync(join(dir, 'UPPER.HTML'), '<h1>Upper</h1>');
    writeFileSync(join(dir, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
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
    const indexPath = join(dir, 'index.html');
    const prevMtimeMs = statSync(indexPath).mtimeMs;
    writeFileSync(indexPath, '<h1>Home Updated</h1>');
    const later = new Date(prevMtimeMs + 5000);
    utimesSync(indexPath, later, later);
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

    // Uppercase extensions and JPEG MIME types are resolved cleanly
    const upper = await request(handler, {url: '/UPPER.HTML'});
    assert.equal(upper.status, 200);
    assert.equal(upper.headers['content-type'], TYPES['.html']);

    const jpg = await request(handler, {url: '/photo.jpg'});
    assert.equal(jpg.status, 200);
    assert.equal(jpg.headers['content-type'], TYPES['.jpg']);

    // Non-GET/HEAD methods are rejected with 405
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const rejected = await request(handler, {method, url: '/'});
      assert.equal(rejected.status, 405, `expected 405 for ${method}`);
      assert.equal(rejected.headers.allow, 'GET, HEAD');
      assert.equal(rejected.body, undefined);
    }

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
  try {
    assert.ok(server.address().port > 0);
  } finally {
    await new Promise(done => server.close(done));
  }
});

test('serve rejects cleanly on EADDRINUSE and invalid ports instead of crashing', async () => {
  await assert.rejects(() => serve({root, port: -1}), RangeError);
  await assert.rejects(() => serve({root, port: 'abc'}), RangeError);

  const first = await serve({root, port: 0});
  try {
    const occupiedPort = first.address().port;
    await assert.rejects(() => serve({root, port: occupiedPort}), {code: 'EADDRINUSE'});
  } finally {
    await new Promise(done => first.close(done));
  }
});

test('createHandler rejects protocol-relative and encoded-absolute URLs and supports root="/"', async () => {
  const server = await serve({root, port: 0, cache: false});
  try {
    const port = server.address().port;
    const sendRaw = raw => new Promise((resolveDone, rejectDone) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write(raw));
      let out = '';
      socket.on('data', chunk => { out += chunk.toString('utf8'); });
      socket.on('end', () => resolveDone(out));
      socket.on('error', rejectDone);
    });

    for (const target of [
      '//evil.com/robots.txt',
      '//nonexistent-segment',
      '/\\evil.com/robots.txt',
      `/%2f${root.replace(/^\/+/, '')}/robots.txt`,
    ]) {
      const resp = await sendRaw(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      assert.match(resp.split('\r\n')[0], /^HTTP\/1\.1 400 /, `expected 400 for ${target}`);
    }

    const rootHandler = createHandler({root: '/', cache: false});
    const missing = await request(rootHandler, {url: '/definitely-nonexistent-bloxwap-path-12345'});
    assert.equal(missing.status, 404);
  } finally {
    await new Promise(done => server.close(done));
  }
});

test('live HTTP server survives unreadable files (EACCES) and unexpected handler errors without crashing', async () => {
  const dir = mkdtempSync(join(scratch, 'serve-eacces-'));
  const unreadable = join(dir, 'unreadable.txt');
  const bad404 = join(dir, '404.html');
  let server;
  try {
    writeFileSync(join(dir, 'index.html'), '<h1>Alive</h1>');
    writeFileSync(unreadable, 'secret');
    writeFileSync(bad404, '<h1>404</h1>');
    chmodSync(unreadable, 0o000);
    chmodSync(bad404, 0o000);

    server = await serve({root: dir, port: 0, cache: false});
    const port = server.address().port;
    const get = path => new Promise((resolveDone, rejectDone) => {
      http.get({host: '127.0.0.1', port, path, agent: false, headers: {host: `127.0.0.1:${port}`}}, res => {
        let body = '';
        res.on('data', chunk => { body += chunk.toString('utf8'); });
        res.on('end', () => resolveDone({status: res.statusCode, body}));
      }).on('error', rejectDone);
    });

    if (process.getuid?.() !== 0) {
      const denied = await get('/unreadable.txt');
      assert.equal(denied.status, 403);

      const denied404 = await get('/missing-file');
      assert.equal(denied404.status, 403);
    }

    const ok = await get('/index.html');
    assert.equal(ok.status, 200);
    assert.equal(ok.body, '<h1>Alive</h1>');

    // Outer catch responds 500 instead of throwing an unhandled rejection
    const handler = createHandler({root: dir, cache: false});
    let status = 0;
    let ended = false;
    await handler({
      method: 'GET',
      get headers() { throw new Error('boom'); },
    }, {
      headersSent: false,
      writableEnded: false,
      writeHead(code) { status = code; return this; },
      end() { ended = true; },
    });
    assert.equal(status, 500);
    assert.equal(ended, true);
  } finally {
    if (server) await new Promise(done => server.close(done));
    try { chmodSync(unreadable, 0o644); } catch {}
    try { chmodSync(bad404, 0o644); } catch {}
    rmSync(dir, {recursive: true, force: true});
  }
});

test('CLI entrypoint starts server, logs URL, and exits cleanly on SIGTERM', async t => {
  const child = spawn(process.execPath, [join(root, 'scripts/serve.mjs'), '--port', '0'], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  let stdout = '';
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  const closed = new Promise((resolveDone, rejectDone) => {
    child.once('error', rejectDone);
    child.once('close', (code, signal) => resolveDone({code, signal}));
  });

  const started = new Promise((resolveDone, rejectDone) => {
    const timeout = setTimeout(() => {
      rejectDone(new Error(`serve.mjs did not log listening URL within 10s (stdout=${JSON.stringify(stdout)}, stderr=${JSON.stringify(stderr)})`));
    }, 10_000);
    timeout.unref();

    const cleanup = () => {
      clearTimeout(timeout);
      child.stdout.off('data', onStdout);
    };

    const onStdout = chunk => {
      stdout += chunk.toString('utf8');
      if (/^http:\/\/localhost:\d+\r?\n/.test(stdout)) {
        cleanup();
        resolveDone();
      }
    };

    child.stdout.on('data', onStdout);
    closed.then(
      ({code, signal}) => {
        cleanup();
        rejectDone(new Error(`serve.mjs exited before logging URL (code=${code}, signal=${signal}, stdout=${JSON.stringify(stdout)}, stderr=${JSON.stringify(stderr)})`));
      },
      err => {
        cleanup();
        rejectDone(err);
      },
    );
  });

  await started;
  child.kill('SIGTERM');
  const shutdownTimeout = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 10_000);
  shutdownTimeout.unref();
  let exit;
  try {
    exit = await closed;
  } finally {
    clearTimeout(shutdownTimeout);
  }
  assert.equal(exit.code, 0, stderr);
  assert.equal(exit.signal, null, stderr);
  assert.match(stdout, /^http:\/\/localhost:\d+\r?\n$/);
});
