// Measure a clip with Panacadabra's own core.js: gravity from the fitted parabola, distance from the engine's arc, ghost balls.
// Usage: node verify.mjs lock-moon-s1 [output.mp4|locked.mp4]
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { detectBlobs, fitBallistic } from '../core.js';
import { arc, at, G } from './physics.mjs';

const OUT = fileURLToPath(new URL('./out', import.meta.url));
const W = 624, H = 352, FPS = 24, S = 0.5; // processing at half the 1248x704 frame
const P = { hMin: 55, hMax: 160, sMin: 0.35, vMin: 0.3, minArea: 4, maxArea: 4000 };

const name = process.argv[2], file = process.argv[3] || 'locked.mp4';
const info = JSON.parse(await readFile(`${OUT}/${name}/lock.json`, 'utf8'));
const spec = JSON.parse(await readFile(`${OUT}/${name}/spec.json`, 'utf8'));
const T = spec.throw;

const buf = await new Promise((res, rej) => {
  const ff = spawn('ffmpeg', ['-v', 'error', '-i', `${OUT}/${name}/${file}`, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  const c = []; ff.stdout.on('data', (d) => c.push(d)); ff.on('error', rej); ff.on('close', () => res(Buffer.concat(c)));
});
const size = W * H * 4, n = Math.floor(buf.length / size);
const mask = new Uint8Array(W * H), stack = new Int32Array(W * H);
const path = arc({ x0: info.release[0], y0: info.release[1], speed: T.speed, angleDeg: T.angleDeg, g: G.moon, ppm: T.ppm, floorY: T.floorY });

let ghosts = 0; const flight = [], errs = [];
const tLand = info.t_rel + path.events.land.t;
for (let k = info.k_rel; k < n; k++) {
  const blobs = detectBlobs(buf.subarray(k * size, (k + 1) * size), W, H, P, null, mask, stack).filter((b) => b.area >= 8);
  const t = k / FPS, q = at(path, t - info.t_rel);
  // a ghost = a green blob that is neither our ball nor its mirror image in the floor (640 = contact line)
  const near = (b, x, y) => Math.hypot(b.x / S - x, b.y / S - y) < 40;
  if (blobs.some((b) => !near(b, q.x, q.y) && !near(b, q.x, 2 * 640 - q.y))) ghosts++;
  const b = blobs.find((c) => near(c, q.x, q.y)) || blobs[0]; if (!b) continue;
  if (t <= tLand + 0.6) errs.push(Math.hypot(b.x / S - q.x, b.y / S - q.y));
  if (t > info.t_rel + 0.08 && t < tLand - 0.04) flight.push({ t, x: b.x, y: b.y });
}
const fit = fitBallistic(flight);
const rms = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
const ppmHalf = T.ppm * S;
console.log(JSON.stringify({
  clip: `${name}/${file}`,
  gravity_m_s2: fit && +(fit.ay / ppmHalf).toFixed(2), target_g: G.moon,
  parabolaFitRms_px: fit && +(fit.rms / S).toFixed(1),
  offArc_rms_cm: +(rms / T.ppm * 100).toFixed(1), offArc_max_cm: +(Math.max(...errs) / T.ppm * 100).toFixed(1),
  framesWithGhostBall: ghosts,
}));
