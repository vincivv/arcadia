// FastPAN2 client for Reactor's Generations API (async REST).
// Docs: https://docs.reactor.inc  · Auth: REACTOR_API_KEY (server-side only, never sent to the browser).
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const API = 'https://api.reactor.inc';
export const MODEL = 'reactor/fast-pan2';
export const FPS = 24, WIDTH = 1248, HEIGHT = 704;

const key = () => {
  const k = process.env.REACTOR_API_KEY;
  if (!k) throw new Error('REACTOR_API_KEY is not set (put it in .env.local)');
  return k;
};
const auth = () => ({ Authorization: `Bearer ${key()}` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { ...auth(), ...(init.headers || {}) } });
  const text = await res.text();
  let body; try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`Reactor ${init.method || 'GET'} ${path} → ${res.status}: ${body?.error?.message || body?.message || text.slice(0, 200)}`);
    err.status = res.status; err.retryAfter = +res.headers.get('retry-after') || null; throw err;
  }
  return { body, retryAfter: +res.headers.get('retry-after') || null };
}

/** Upload image bytes and return a file_id usable as starting_frame (valid 24 h). */
export async function uploadBytes(bytes, name = 'frame.jpg', mime = 'image/jpeg') {
  const { body } = await api('/files', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, size: bytes.length, mime_type: mime }),
  });
  const put = await fetch(body.presigned_url, { method: 'PUT', headers: { 'content-type': mime }, body: bytes });
  if (!put.ok) throw new Error(`upload PUT failed: ${put.status}`);
  return body.file_id;
}
export const uploadFile = async (path) => uploadBytes(await readFile(path), path.split('/').pop(), path.endsWith('.png') ? 'image/png' : 'image/jpeg');

/** Start a generation. caption: object → raw timed caption (exact timings); string → rewrite mode. */
export async function submit({ caption, seconds = 5, seed = 42, startingFrame }) {
  const raw = typeof caption === 'object';
  const input = { prompt: raw ? JSON.stringify(caption) : caption, seconds, seed, prompt_mode: raw ? 'raw' : 'rewrite' };
  if (startingFrame) input.starting_frame = startingFrame;
  const { body } = await api('/generations', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, input }),
  });
  return body; // { id, status, ... }
}

/** Poll until the generation finishes; honors Retry-After. Never re-submits on failure (billing). */
export async function waitFor(id, { onTick, timeoutMs = 240000 } = {}) {
  const t0 = Date.now();
  let wait = 2000;
  for (;;) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`generation ${id} timed out`);
    let r;
    try { r = await api(`/generations/${id}`); }
    catch (e) { if (e.status === 429 || e.status >= 500) { await sleep(Math.min(15000, (e.retryAfter || 3) * 1000)); continue; } throw e; }
    const g = r.body;
    onTick?.(g.status, Math.round((Date.now() - t0) / 1000));
    if (g.status === 'succeeded') return g;
    if (g.status === 'failed' || g.status === 'canceled' || g.status === 'cancelled') {
      throw new Error(`generation ${g.status}: ${g.error?.message || JSON.stringify(g.error || {}).slice(0, 200)}`);
    }
    wait = Math.min(15000, (r.retryAfter || 2) * 1000);
    await sleep(wait);
  }
}

/** Download every output file (output.mp4, last_frame.png, result.json) into folder. Signed URLs expire in minutes. */
export async function download(gen, folder) {
  await mkdir(folder, { recursive: true });
  for (const f of gen.files || []) {
    const res = await fetch(f.url);
    if (!res.ok) throw new Error(`download ${f.name} → ${res.status}`);
    await writeFile(`${folder}/${f.name}`, Buffer.from(await res.arrayBuffer()));
  }
  try {
    const result = JSON.parse(await readFile(`${folder}/result.json`, 'utf8'));
    return result.messages?.find((m) => m.type === 'clip_generated')?.data?.clip || null;
  } catch { return null; }
}

/** Submit + wait + download. */
export async function generate(opts, folder, onTick) {
  const t0 = Date.now();
  const g = await submit(opts);
  const done = await waitFor(g.id, { onTick });
  const clip = await download(done, folder);
  return { id: g.id, seconds: Math.round((Date.now() - t0) / 100) / 10, rewrite: clip?.rewrite_status || null };
}
