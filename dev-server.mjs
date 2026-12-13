// Local dev: serves the static app and the /api/coach function the same way Vercel does.
// Run: ANTHROPIC_API_KEY=... node dev-server.mjs   (then open http://127.0.0.1:5199)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
// optional: put ANTHROPIC_API_KEY=... in .env.local (gitignored) instead of exporting it
try {
  for (const line of (await readFile(new URL('./.env.local', import.meta.url), 'utf8')).split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}
const { default: coach } = await import('./api/coach.js');

const root = fileURLToPath(new URL('.', import.meta.url));
const PORT = +(process.env.PORT || 5199);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/coach') {
    let body = ''; for await (const c of req) body += c;
    try { req.body = body ? JSON.parse(body) : {}; } catch { res.status(400).json({ error: 'bad json' }); return; }
    return coach(req, res);
  }
  const p = normalize(join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!p.startsWith(root) || p.includes('node_modules')) { res.statusCode = 404; res.end(); return; }
  try {
    const data = await readFile(p);
    res.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream');
    res.setHeader('cache-control', 'no-store');
    res.end(data);
  } catch { res.statusCode = 404; res.end('not found'); }
}).listen(PORT, '127.0.0.1', () => console.log(`Panacadabra dev server on http://127.0.0.1:${PORT}`));
