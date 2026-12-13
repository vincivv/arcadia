// Local server: serves the app, the /api/coach function, and the PAN pipeline (/api/whatif, /api/generate, /api/crash, /api/jobs/:id).
// Keys live in .env.local (gitignored). Run: npm start   (then open http://127.0.0.1:5199)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
// optional: put ANTHROPIC_API_KEY=... in .env.local (gitignored) instead of exporting it
try {
  for (const line of (await readFile(new URL('./.env.local', import.meta.url), 'utf8')).split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}
const { default: coach } = await import('./api/coach.js');
const { getJob } = await import('./server/jobs.mjs');
const routes = {
  '/api/whatif': async (b) => (await import('./server/whatif.mjs')).startWhatIf(b),
  '/api/generate': async (b) => (await import('./server/whatif.mjs')).startGenerate(b),
  '/api/crash': async (b) => (await import('./server/crash.mjs')).startCrash(b),
};
const publicJob = (j) => j && ({ id: j.id, kind: j.kind, status: j.status, stage: j.stage, stages: j.stages, detail: j.detail, result: j.result, error: j.error, timings: j.timings, seconds: j.seconds ?? +((Date.now() - j.started) / 1000).toFixed(1) });

const root = fileURLToPath(new URL('.', import.meta.url));
const PORT = +(process.env.PORT || 5199);
const TYPES = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/coach') {
    let body = ''; for await (const c of req) body += c;
    try { req.body = body ? JSON.parse(body) : {}; } catch { res.status(400).json({ error: 'bad json' }); return; }
    return coach(req, res);
  }
  if (routes[url.pathname] && req.method === 'POST') {
    let body = ''; for await (const c of req) body += c;
    try {
      const job = await routes[url.pathname](JSON.parse(body || '{}'));
      return res.json(publicJob(job));
    } catch (e) { return res.status(400).json({ error: e.message }); }
  }
  const jm = url.pathname.match(/^\/api\/jobs\/([\w-]+)$/);
  if (jm) { const j = getJob(jm[1]); return j ? res.json(publicJob(j)) : res.status(404).json({ error: 'no such job' }); }
  const p = normalize(join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!p.startsWith(root) || p.includes('node_modules') || /\/\./.test(p.slice(root.length - 1))) { res.statusCode = 404; res.end(); return; }
  try {
    const type = TYPES[extname(p)] || 'application/octet-stream';
    if (type === 'video/mp4') { // videos need byte ranges so the player can seek
      const { size } = await stat(p), r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const start = r && r[1] ? +r[1] : 0, end = r && r[2] ? Math.min(+r[2], size - 1) : size - 1;
      res.writeHead(r ? 206 : 200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
        ...(r ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}), 'cache-control': 'no-store' });
      return createReadStream(p, { start, end }).pipe(res);
    }
    const data = await readFile(p);
    res.setHeader('content-type', type);
    res.setHeader('cache-control', 'no-store');
    res.end(data);
  } catch { res.statusCode = 404; res.end('not found'); }
}).listen(PORT, '127.0.0.1', () => console.log(`Panacadabra dev server on http://127.0.0.1:${PORT}`));
