// Local preview of the static site, matching GitHub Pages: directory index.html, 404.html fallback.
//   node scripts/serve.mjs [--root <dir>] [--port <n>]   (PORT / SITE_ROOT also work; default 3900)
import {createServer} from 'node:http';
import {realpathSync} from 'node:fs';
import {readFile, realpath, stat} from 'node:fs/promises';
import {dirname, extname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml'};
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const MAX_CACHE_ENTRIES = 256;

const isWithin = (base, candidate) => {
  const prefix = base.endsWith(sep) ? base : base + sep;
  return candidate === base || candidate.startsWith(prefix);
};
const hasHiddenSegment = relPath => relPath !== '' && relPath.split(sep).some(segment => segment.startsWith('.'));

/** Parses and validates a TCP port number (0..65535). */
export function parsePort(value, label = 'port') {
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value)) throw new RangeError(`Invalid ${label}: ${value}`);
    value = Number(value);
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535) {
    throw new RangeError(`Invalid ${label}: ${String(value)}`);
  }
  return value;
}

/** Creates the HTTP request handler with loopback Host validation, dotfile/symlink blocking, HEAD, ETag/304, and bounded mtime-validated caching. */
export function createHandler({root = DEFAULT_ROOT, cache = true} = {}) {
  root = resolve(root);
  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = root;
  }
  const fileCache = cache ? new Map() : null;
  const statFile = async filePath => {
    let realPath;
    try {
      realPath = await realpath(filePath);
    } catch {
      return null;
    }
    if (!isWithin(realRoot, realPath) || hasHiddenSegment(relative(realRoot, realPath))) {
      return {forbidden: true};
    }
    try {
      const s = await stat(realPath);
      return s.isFile() ? {path: realPath, size: s.size, mtimeMs: s.mtimeMs} : null;
    } catch {
      return null;
    }
  };
  return async (req, res) => {
    try {
      const host = req.headers?.host;
      if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) {
        res.writeHead(403).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {allow: 'GET, HEAD'}).end();
        return;
      }
      if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.startsWith('/\\')) {
        res.writeHead(400).end();
        return;
      }
      let path;
      try {
        const parsed = new URL(req.url, 'http://localhost');
        if (parsed.origin !== 'http://localhost') { res.writeHead(400).end(); return; }
        path = decodeURIComponent(parsed.pathname);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (path.includes('\0') || path.startsWith('//')) { res.writeHead(400).end(); return; }
      const target = resolve(root, '.' + path);
      if (!isWithin(root, target)) { res.writeHead(400).end(); return; }
      if (hasHiddenSegment(relative(root, target))) { res.writeHead(403).end(); return; }
      let found;
      if (path.endsWith('/')) {
        found = await statFile(join(target, 'index.html'));
      } else {
        found = await statFile(target);
        if (!found) found = await statFile(join(target, 'index.html'));
      }
      if (found?.forbidden) { res.writeHead(403).end(); return; }
      const status = found ? 200 : 404;
      const fallback = found ? null : await statFile(join(root, '404.html'));
      const entry = found ?? (fallback && !fallback.forbidden ? fallback : null);
      if (!entry) {
        const body = Buffer.from('Not Found');
        if (req.method === 'HEAD') {
          res.writeHead(404, {'content-type': 'text/plain; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache'}).end();
          return;
        }
        res.writeHead(404, {'content-type': 'text/plain; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-cache'});
        res.end(body);
        return;
      }
      const etag = `W/"${entry.size}-${Math.trunc(entry.mtimeMs)}"`;
      const contentType = (found ? TYPES[extname(found.path).toLowerCase()] : TYPES['.html']) ?? 'application/octet-stream';
      if (status === 200 && req.headers?.['if-none-match'] === etag) {
        res.writeHead(304, {etag, 'cache-control': 'no-cache'}).end();
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(status, {'content-type': contentType, 'content-length': entry.size, etag, 'cache-control': 'no-cache'}).end();
        return;
      }
      const cached = fileCache?.get(entry.path);
      let body;
      if (cached && cached.mtimeMs === entry.mtimeMs && cached.size === entry.size) {
        body = cached.body;
      } else {
        try {
          body = await readFile(entry.path);
        } catch (err) {
          fileCache?.delete(entry.path);
          const code = err?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            res.writeHead(404).end();
          } else if (code === 'EACCES' || code === 'EPERM') {
            res.writeHead(403).end();
          } else {
            res.writeHead(500).end();
          }
          return;
        }
      }
      if (fileCache && (!cached || cached.body !== body)) {
        if (fileCache.size >= MAX_CACHE_ENTRIES && !fileCache.has(entry.path)) {
          fileCache.delete(fileCache.keys().next().value);
        }
        fileCache.set(entry.path, {mtimeMs: entry.mtimeMs, size: entry.size, body});
      }
      res.writeHead(status, {'content-type': contentType, 'content-length': body.length, etag, 'cache-control': 'no-cache'});
      res.end(body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500).end();
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}

export function serve({root = DEFAULT_ROOT, port = 3900, cache = true} = {}) {
  let parsedPort;
  try {
    parsedPort = parsePort(port);
  } catch (err) {
    return Promise.reject(err);
  }
  const server = createServer(createHandler({root, cache}));
  return new Promise((resolveDone, rejectDone) => {
    const onError = err => rejectDone(err);
    server.once('error', onError);
    server.listen(parsedPort, '127.0.0.1', () => {
      server.off('error', onError);
      resolveDone(server);
    });
  });
}

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const arg = name => {
    const i = argv.indexOf(name);
    if (i < 0) return undefined;
    const value = argv[i + 1];
    if (typeof value !== 'string' || value.startsWith('--')) throw new RangeError(`${name} requires a value`);
    return value;
  };
  const rootArg = arg('--root');
  if (rootArg === '') throw new RangeError('--root requires a directory path');
  if (rootArg === undefined && env.SITE_ROOT === '') throw new RangeError('SITE_ROOT requires a directory path');
  const portArg = arg('--port');
  const port = portArg !== undefined
    ? parsePort(portArg, '--port')
    : env.PORT !== undefined
      ? parsePort(env.PORT, 'PORT')
      : 3900;
  return {
    root: rootArg ?? env.SITE_ROOT ?? DEFAULT_ROOT,
    port,
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const server = await serve(parseArgs(argv, env));
  const close = () => {
    server.close();
    server.closeIdleConnections?.();
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  console.log(`http://localhost:${server.address().port}`);
  return server;
}

if (import.meta.main) await main();
