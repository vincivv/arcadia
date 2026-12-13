// Tiny in-memory job runner. Each job gets a folder under jobs/<id>/ (gitignored) that the dev server serves.
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const JOBS_DIR = fileURLToPath(new URL('../jobs/', import.meta.url));
const jobs = new Map();

/**
 * Start a job. stages: ordered list of stage names shown in the UI.
 * run(ctx): ctx.dir, ctx.stage(name, detail?), ctx.detail(text), ctx.url(file) → public URL. Returns the result object.
 */
export function startJob(kind, stages, run) {
  const id = `${kind}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const job = { id, kind, status: 'running', stages, stage: stages[0], detail: '', started: Date.now(), result: null, error: null, timings: {} };
  jobs.set(id, job);
  const dir = JOBS_DIR + id;
  let stageT = Date.now();
  const ctx = {
    id, dir,
    stage(name, detail = '') { job.timings[job.stage] = +((Date.now() - stageT) / 1000).toFixed(1); stageT = Date.now(); job.stage = name; job.detail = detail; },
    detail(text) { job.detail = text; },
    url: (file) => `/jobs/${id}/${file}`,
  };
  (async () => {
    await mkdir(dir, { recursive: true });
    try {
      job.result = await run(ctx);
      job.timings[job.stage] = +((Date.now() - stageT) / 1000).toFixed(1);
      job.status = 'done'; job.stage = 'done';
    } catch (e) {
      job.status = 'error'; job.error = e.message || String(e);
      console.error(`[job ${id}]`, e);
    }
    job.seconds = +((Date.now() - job.started) / 1000).toFixed(1);
    await writeFile(`${dir}/job.json`, JSON.stringify(job, null, 2)).catch(() => {});
  })();
  return job;
}

/** A job from this run, or a finished one saved on disk by an earlier run (so demo links survive a restart). */
export function getJob(id) {
  if (jobs.has(id)) return jobs.get(id);
  if (!/^[a-z]+-[a-z0-9]+-[a-f0-9]+$/.test(String(id))) return null;
  try {
    const job = JSON.parse(readFileSync(`${JOBS_DIR}${id}/job.json`, 'utf8'));
    return job.status === 'done' ? job : null;
  } catch { return null; }
}

/** Run a Python helper; resolves with parsed JSON from its last stdout line. */
export function runPython(script, args, { onLine } = {}) {
  const py = process.env.PYTHON || 'python3';
  return new Promise((resolve, reject) => {
    const p = spawn(py, [fileURLToPath(new URL(script, import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => {
      out += d;
      for (const line of String(d).split('\n')) if (line.startsWith('@')) onLine?.(line.slice(1).trim());
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`${script} exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
      const last = out.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      try { resolve(last ? JSON.parse(last) : {}); } catch { reject(new Error(`${script}: bad JSON output`)); }
    });
  });
}

/** Decode a data: URL (from a canvas) into bytes. */
export function dataUrlBytes(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('expected a JPEG or PNG data URL');
  return { mime: m[1], bytes: Buffer.from(m[2], 'base64') };
}
