// Serves the Token Ferret development preview (assets/token-ferret/preview.html) on localhost.
// Browsers block module scripts and fetch() from file:// pages, so the preview needs a server.
// Read-only, only that folder, only on the loopback interface.
//
// Usage: npm run mascot:preview   (or: node scripts/preview-mascot.mjs [port])
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'token-ferret');
const port = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const name = decodeURIComponent(url.pathname) === '/' ? 'preview.html' : decodeURIComponent(url.pathname).slice(1);
  const file = path.resolve(dir, name);
  const type = TYPES[path.extname(file).toLowerCase()];
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (path.dirname(file) !== dir || !type || !fs.existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(file).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Token Ferret preview: http://127.0.0.1:${port}/  (Ctrl+C to stop)`);
});
