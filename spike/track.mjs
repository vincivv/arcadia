// Run Panacadabra's own detector (core.js) on a PAN clip and measure the timing.
// Usage: node spike/track.mjs throw-earth | throw-moon | crash
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { detectBlobs, fitBallistic, posAt } from '../core.js';

const OUT = fileURLToPath(new URL('./out', import.meta.url));
const W = 624, H = 352, FPS = 24;

const COLORS = {
  green: { hMin: 55, hMax: 160, sMin: 0.35, vMin: 0.3, minArea: 4, maxArea: 4000 },
  red: { hMin: 350, hMax: 12, sMin: 0.7, vMin: 0.5, minArea: 30, maxArea: 20000 },
  blue: { hMin: 190, hMax: 235, sMin: 0.5, vMin: 0.4, minArea: 40, maxArea: 40000 },
};

// Decode the clip to raw RGBA frames at the processing size.
function frames(file) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    const chunks = [];
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('error', reject);
    ff.on('close', () => {
      const buf = Buffer.concat(chunks), size = W * H * 4, out = [];
      for (let o = 0; o + size <= buf.length; o += size) out.push(buf.subarray(o, o + size));
      resolve(out);
    });
  });
}

function trackColor(fr, p) {
  const mask = new Uint8Array(W * H), stack = new Int32Array(W * H);
  return fr.map((data, i) => {
    const b = detectBlobs(data, W, H, p, null, mask, stack)[0];
    return b ? { i, t: i / FPS, x: b.x, y: b.y, area: b.area, bw: b.bw } : null;
  });
}

const r2 = (v) => Math.round(v * 100) / 100;
const lin = (pts) => { // least-squares slope of x over t (px/s)
  const n = pts.length; if (n < 3) return null;
  const mt = pts.reduce((s, p) => s + p.t, 0) / n, mx = pts.reduce((s, p) => s + p.x, 0) / n;
  let a = 0, b = 0; for (const p of pts) { a += (p.t - mt) * (p.x - mx); b += (p.t - mt) ** 2; }
  return a / b;
};

function analyseThrow(fr, spec) {
  const raw = trackColor(fr, COLORS.green);
  const pts = raw.filter(Boolean);
  const seen = pts.length;
  // per-frame speed (px/s)
  const sp = pts.map((p, k) => (k ? Math.hypot(p.x - pts[k - 1].x, p.y - pts[k - 1].y) / (p.t - pts[k - 1].t) : 0));
  // rough start of motion, refined below once the landing is known
  let rel = pts.findIndex((p, k) => k > 0 && [0, 1, 2, 3].every((d) => pts[k + d] && sp[k + d] > 60 && pts[k + d].x > pts[k + d - 1].x));
  if (rel < 0) return { seen, error: 'no release found' };
  const rough = rel;
  // floor contact: after release, first frame where vertical motion turns from down to up (bounce) or stops
  const floorY = Math.max(...pts.slice(rel).map((p) => p.y));
  let land = -1;
  for (let k = rel + 3; k < pts.length; k++) if (pts[k].y >= floorY - 4) { land = k; break; }
  if (land < 0) land = pts.length - 1;
  // free flight = earliest start whose whole path to the floor fits one parabola within 3 px
  for (let k = rel; k < land - 6; k++) {
    const f = fitBallistic(pts.slice(k, land));
    if (f && f.ay > 0 && f.rms <= 3 && f.maxRes <= 7) { rel = k; break; }
  }
  const flight = pts.slice(rel, land);
  const apex = flight.reduce((a, p) => (p.y < a.y ? p : a), flight[0]);
  const fit = fitBallistic(flight);
  const tApexFit = fit ? fit.t0 - fit.vy / fit.ay : null;
  const top = pts.slice(rough, land).reduce((a, p) => (p.y < a.y ? p : a), pts[rough]);
  const ballisticShare = r2((pts[land].t - pts[rel].t) / (pts[land].t - 0.85));
  return {
    frames: fr.length, seen,
    asked: spec.timing,
    measured: { topOfArc: r2(top.t), land: r2(pts[land].t), cleanParabolaFrom: r2(pts[rel].t) },
    error_s: { topOfArc: r2(top.t - spec.timing.apex), land: r2(pts[land].t - spec.timing.land) },
    risePx: r2(pts[rel].y - apex.y), dropPx: r2(pts[land].y - apex.y), rangePx: r2(pts[land].x - pts[rel].x),
    parabola: fit && { ay_px_s2: r2(fit.ay), vx_px_s: r2(fit.vx), rmsPx: r2(fit.rms), maxResPx: r2(fit.maxRes) },
    path: pts.map((p) => [r2(p.t), Math.round(p.x), Math.round(p.y)]),
  };
}

function analyseCrash(fr, spec) {
  const car = trackColor(fr, COLORS.red), blk = trackColor(fr, COLORS.blue);
  const c = car.filter(Boolean), b = blk.filter(Boolean);
  const b0 = b.slice(0, 12).reduce((s, p) => s + p.x, 0) / Math.min(12, b.length);
  // impact: first frame where the block has moved more than 3 px from its resting place
  const hit = b.find((p) => p.x - b0 > 3);
  const tHit = hit ? hit.t : null;
  // block stop: last frame where it still moves more than 0.5 px per frame (ignore frames cut by the edge)
  let tStop = null;
  for (let k = b.length - 1; k > 0; k--) if (Math.abs(b[k].x - b[k - 1].x) > 0.5) { tStop = b[k].t; break; }
  const before = c.filter((p) => tHit && p.t < tHit - 0.08 && p.x - p.bw / 2 > 2);
  const after = c.filter((p) => tHit && p.t > tHit + 0.08 && p.t < tHit + 0.7);
  const blkAfter = b.filter((p) => tHit && p.t > tHit && p.t < tHit + 0.4 && p.x + p.bw / 2 < W - 2);
  // is the car's approach speed constant? compare the first and second half
  const h = Math.floor(before.length / 2);
  const v1 = lin(before.slice(0, h)), v2 = lin(before.slice(h));
  const vBefore = lin(before), vAfter = lin(after), vBlk = lin(blkAfter);
  return {
    frames: fr.length, carSeen: c.length, blockSeen: b.length,
    asked: spec.timing,
    measured: { carFirstSeen: c[0] && r2(c[0].t), impact: tHit && r2(tHit), blockStops: tStop && r2(tStop) },
    carSpeedBefore_px_s: vBefore && r2(vBefore), firstHalf: v1 && r2(v1), secondHalf: v2 && r2(v2),
    carSpeedAfter_px_s: vAfter && r2(vAfter), carKeeps: vBefore && vAfter && r2(vAfter / vBefore),
    blockSpeedAfter_px_s: vBlk && r2(vBlk),
    blockCutByEdge: b.some((p) => p.x + p.bw / 2 >= W - 2),
  };
}

const name = process.argv[2];
const dir = `${OUT}/${name}`;
const spec = JSON.parse(await readFile(`${dir}/spec.json`, 'utf8'));
const fr = await frames(`${dir}/output.mp4`);
const res = spec.kind === 'throw' ? analyseThrow(fr, spec) : analyseCrash(fr, spec);
await writeFile(`${dir}/measured.json`, JSON.stringify(res, null, 2));
const { path, ...summary } = res;
console.log(name, JSON.stringify(summary, null, 1));
if (path && process.env.PATHS) console.log(path.filter((_, k) => k % 3 === 0).map((p) => p.join(',')).join('  '));
