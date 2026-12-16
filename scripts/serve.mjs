// Local preview of the static site, matching GitHub Pages: directory index.html, 404.html fallback.
//   node scripts/serve.mjs [--root <dir>] [--port <n>]   (PORT also works; default 3900)
import {createServer} from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml'};

/** Creates the HTTP request handler with HEAD stat-only responses, ETag/304, and mtime-validated caching. */
export function createHandler({root = DEFAULT_ROOT, cache = true} = {}) {
  root = resolve(root);
  const fileCache = cache ? new Map() : null;
  const statFile = async path => {
    try {
      const s = await stat(path);
      return s.isFile() ? {path, size: s.size, mtimeMs: s.mtimeMs} : null;
    } catch {
      return null;
    }
  };
  return async (req, res) => {
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.writeHead(400).end(); return; }
    const target = resolve(root, path.slice(1));
    if (target !== root && !target.startsWith(root + sep)) { res.writeHead(400).end(); return; }
    const found = path.endsWith('/') ? await statFile(join(target, 'index.html')) : (await statFile(target)) ?? await statFile(join(target, 'index.html'));
    const status = found ? 200 : 404;
    const entry = found ?? await statFile(join(root, '404.html'));
    const etag = `W/"${entry.size}-${Math.trunc(entry.mtimeMs)}"`;
    const contentType = (found ? TYPES[extname(found.path)] : TYPES['.html']) ?? 'application/octet-stream';
    if (status === 200 && req.headers?.['if-none-match'] === etag) {
      res.writeHead(304, {etag, 'cache-control': 'no-cache'}).end();
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(status, {'content-type': contentType, 'content-length': entry.size, etag, 'cache-control': 'no-cache'}).end();
      return;
    }
    const cached = fileCache?.get(entry.path);
    const body = cached && cached.mtimeMs === entry.mtimeMs && cached.size === entry.size ? cached.body : await readFile(entry.path);
    if (fileCache && (!cached || cached.body !== body)) fileCache.set(entry.path, {mtimeMs: entry.mtimeMs, size: entry.size, body});
    res.writeHead(status, {'content-type': contentType, 'content-length': body.length, etag, 'cache-control': 'no-cache'});
    res.end(body);
  };
}

export function serve({root = DEFAULT_ROOT, port = 3900, cache = true} = {}) {
  const server = createServer(createHandler({root, cache}));
  return new Promise(done => server.listen(port, '127.0.0.1', () => done(server)));
}

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  return {
    root: arg('--root') ?? DEFAULT_ROOT,
    port: Number(arg('--port') ?? env.PORT ?? 3900),
  };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const server = await serve(parseArgs(argv, env));
  const close = () => server.close();
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  console.log(`http://localhost:${server.address().port}`);
  return server;
}

if (import.meta.main) await main();
