// Minimal FastPAN2 client (Reactor Generations API). Server-side only: the key never goes to a browser.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const BASE = 'https://api.reactor.inc';
export const MODEL = 'reactor/fast-pan2';

// Load .env.local from the project root without printing anything.
export async function loadEnv() {
  try {
    const txt = await readFile(new URL('../.env.local', import.meta.url), 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch {}
  if (!process.env.REACTOR_API_KEY) throw new Error('REACTOR_API_KEY missing in .env.local');
}

const auth = () => ({ Authorization: `Bearer ${process.env.REACTOR_API_KEY}` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export async function upload(path) {
  const data = await readFile(path);
  const mime = MIME[extname(path).toLowerCase()] || 'image/png';
  const r = await fetch(`${BASE}/files`, {
    method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: basename(path), size: data.length, mime_type: mime }),
  });
  if (!r.ok) throw new Error(`files ${r.status}: ${await r.text()}`);
  const f = await r.json();
  const put = await fetch(f.presigned_url, { method: 'PUT', headers: { 'Content-Type': mime }, body: data });
  if (!put.ok) throw new Error(`upload PUT ${put.status}: ${await put.text()}`);
  return f.file_id;
}

// caption: an object (sent raw as one line of JSON) or a plain string (rewritten by the model).
export async function submit({ caption, seconds = 5, seed = 42, startingFrame }) {
  const raw = typeof caption !== 'string';
  const input = { prompt: raw ? JSON.stringify(caption) : caption, seconds, seed, prompt_mode: raw ? 'raw' : 'rewrite' };
  if (startingFrame) input.starting_frame = startingFrame;
  const r = await fetch(`${BASE}/generations`, {
    method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, input }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`create ${r.status}: ${text}`);
  return JSON.parse(text);
}

export async function waitFor(gen, label = '') {
  const t0 = Date.now();
  let wait = 5, last = '';
  while (gen.status === 'queued' || gen.status === 'running') {
    await sleep(wait * 1000);
    const r = await fetch(`${BASE}/generations/${gen.id}`, { headers: auth() });
    wait = Math.min(15, parseFloat(r.headers.get('retry-after')) || 5);
    if (r.status === 429 || r.status === 503) continue;
    if (!r.ok) throw new Error(`poll ${r.status}: ${await r.text()}`);
    gen = await r.json();
    if (gen.status !== last) { console.log(`[${label}] ${gen.status} at ${((Date.now() - t0) / 1000).toFixed(0)}s`); last = gen.status; }
  }
  gen._elapsed = (Date.now() - t0) / 1000;
  if (gen.status !== 'succeeded') throw new Error(`[${label}] ${gen.status}: ${JSON.stringify(gen.error)}`);
  return gen;
}

export async function download(gen, folder) {
  await mkdir(folder, { recursive: true });
  for (const f of gen.files) {
    const r = await fetch(f.url);
    if (!r.ok) throw new Error(`download ${f.name} ${r.status}`);
    await writeFile(join(folder, f.name), Buffer.from(await r.arrayBuffer()));
  }
  return folder;
}

export async function readClip(folder) {
  const result = JSON.parse(await readFile(join(folder, 'result.json'), 'utf8'));
  return result.messages.find((m) => m.type === 'clip_generated')?.data?.clip;
}

// One full run: submit, wait, download. Returns { folder, clip, elapsed }.
export async function generate(label, opts, outRoot) {
  const gen = await submit(opts);
  console.log(`[${label}] id ${gen.id}`);
  const done = await waitFor(gen, label);
  const folder = await download(done, join(outRoot, label));
  const clip = await readClip(folder);
  console.log(`[${label}] done in ${done._elapsed.toFixed(0)}s, rewrite_status=${clip?.rewrite_status}, frames=${clip?.frames}`);
  return { folder, clip, elapsed: done._elapsed };
}
