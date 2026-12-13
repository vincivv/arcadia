import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectBlobs, pickBlob, fitBallistic, findBallistic, predictLanding,
  landingSpread, launchParams, simulate, G_EARTH, measureDisc, accelSpread,
} from '../core.js';

// Deterministic noise
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;

function throwPoints({ fps = 60, ppm = 160, speed = 4, angle = 45, noise = 0.5, carry = true }) {
  const pts = [];
  const th = angle * Math.PI / 180, vx = speed * Math.cos(th) * ppm, vy = -speed * Math.sin(th) * ppm;
  const g = G_EARTH * ppm, x0 = 100, y0 = 250;
  let t = 0;
  if (carry) { // hand carries the ball up and forward, not ballistic
    for (let i = 0; i < 10; i++, t += 1 / fps) {
      const s = i / 10;
      pts.push({ t, x: x0 - 60 + 60 * s * s, y: y0 + 40 - 40 * s, d: 8 });
    }
  }
  const tr = t;
  for (let i = 0; i < 40; i++, t += 1 / fps) {
    const tau = t - tr;
    const y = y0 + vy * tau + 0.5 * g * tau * tau;
    if (y > 330) break;
    pts.push({ t, x: x0 + vx * tau + rnd() * noise * 2, y: y + rnd() * noise * 2, d: 8 });
  }
  return { pts, tr, ppm, g, x0, y0, vx, vy };
}

test('fit recovers gravity and velocity from clean ballistic points', () => {
  const { pts, ppm } = throwPoints({ carry: false, noise: 0 });
  const f = fitBallistic(pts);
  assert.ok(Math.abs(f.ay / ppm - G_EARTH) < 1e-6);
  assert.ok(f.rms < 1e-6);
});

test('findBallistic trims the hand-carry part', () => {
  const { pts, tr, ppm } = throwPoints({});
  const r = findBallistic(pts, 1.5);
  assert.ok(r, 'found a fit');
  assert.ok(Math.abs(pts[r.k].t - tr) < 2.5 / 60, `release ~${tr}, got ${pts[r.k].t}`);
  const g = r.fit.ay / ppm;
  assert.ok(Math.abs(g - G_EARTH) < 0.6, `g=${g}`);
  const lp = launchParams(r.fit, pts[r.k].t, ppm);
  assert.ok(Math.abs(lp.speed - 4) < 0.25, `speed=${lp.speed}`);
  assert.ok(Math.abs(lp.angle - 45) < 4, `angle=${lp.angle}`);
});

test('early prediction (first 8 ballistic frames) lands near truth', () => {
  const { pts, x0, y0, vx, vy, g } = throwPoints({ carry: false });
  const target = 330;
  const tau = (-vy + Math.sqrt(vy * vy - 2 * g * (y0 - target))) / g;
  const truthX = x0 + vx * tau;
  // free fit: gravity unknown, so 8 frames is shaky
  const free = predictLanding(fitBallistic(pts.slice(0, 8)), target);
  // known gravity (scale known): much steadier
  const early = fitBallistic(pts.slice(0, 8), g);
  const l = predictLanding(early, target);
  assert.ok(l);
  console.log(`8-frame landing error: free ${Math.abs(free.x - truthX).toFixed(1)} px, fixed-g ${Math.abs(l.x - truthX).toFixed(1)} px`);
  assert.ok(Math.abs(l.x - truthX) < 6, `pred ${l.x} truth ${truthX}`);
  const sd = landingSpread(pts.slice(0, 8), target, g);
  assert.ok(sd > 0 && sd < 15, `sd=${sd}`);
});

test('simulate matches analytic range on flat ground', () => {
  const ppm = 100, speed = 5, ang = 45;
  const s = simulate({ x0: 0, y0: 500, dir: 1, speed, angleDeg: ang, g: G_EARTH, ppm, targetY: 500 });
  const R = speed * speed / G_EARTH * ppm;
  assert.ok(Math.abs(s.land.x - R) < 0.5, `${s.land.x} vs ${R}`);
  const moon = simulate({ x0: 0, y0: 500, dir: 1, speed, angleDeg: ang, g: 1.62, ppm, targetY: 500 });
  assert.ok(moon.land.x > s.land.x * 5);
});

test('detectBlobs finds a green disc and ignores a small speck and an excluded region', () => {
  const w = 120, h = 80, data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = 40; data[i * 4 + 1] = 40; data[i * 4 + 2] = 50; data[i * 4 + 3] = 255; }
  const paint = (cx, cy, r) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) { const j = (y * w + x) * 4; data[j] = 90; data[j + 1] = 230; data[j + 2] = 40; }
  };
  paint(30, 40, 5);  // ball
  paint(100, 10, 0.6); // speck (1 px)
  paint(90, 60, 8);  // static green thing, excluded
  const exclude = new Uint8Array(w * h);
  for (let y = 50; y < 70; y++) for (let x = 80; x < 100; x++) exclude[y * w + x] = 1;
  const p = { hMin: 70, hMax: 170, sMin: 0.35, vMin: 0.25, minArea: 4, maxArea: 5000 };
  const blobs = detectBlobs(data, w, h, p, exclude, new Uint8Array(w * h), new Int32Array(w * h));
  assert.equal(blobs.length, 1);
  assert.ok(Math.abs(blobs[0].x - 30.5) < 1 && Math.abs(blobs[0].y - 40.5) < 1);
  assert.ok(Math.abs(blobs[0].d - 10) < 1.5);
  assert.equal(pickBlob(blobs, { x: 200, y: 200, r: 10 }), null);
});

// Antialiased green disc on a dark background, supersampled; optional box blur.
function discImage(w, h, D, blur = 0) {
  const data = new Uint8ClampedArray(w * h * 4), cx = w / 2, cy = h / 2, r = D / 2, S = 8;
  const cov = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = 0;
    for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) {
      const px = x + (a + 0.5) / S, py = y + (b + 0.5) / S;
      if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) c++;
    }
    cov[y * w + x] = c / (S * S);
  }
  let cv = cov;
  for (let it = 0; it < blur; it++) {
    const o = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let s = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += cv[(y + dy) * w + x + dx];
      o[y * w + x] = s / 9;
    }
    cv = o;
  }
  for (let i = 0; i < w * h; i++) {
    const c = cv[i], j = i * 4;
    data[j] = 42 + (140 - 42) * c; data[j + 1] = 47 + (255 - 47) * c; data[j + 2] = 55 + (60 - 55) * c; data[j + 3] = 255;
  }
  return data;
}

test('measureDisc reads a small soft-edged ball at its true size (unlike blob area)', () => {
  for (const [D, blur] of [[9, 0], [9, 2], [14, 0], [20, 3]]) {
    const w = Math.ceil(D * 4), h = w, data = discImage(w, h, D, blur);
    const m = measureDisc(data, w, h, 65, 160);
    assert.ok(m, `measured D=${D}`);
    assert.ok(Math.abs(m.d - D) / D < 0.05, `D=${D} blur=${blur}: got ${m.d.toFixed(2)}`);
  }
});

test('accelSpread gives a small, honest error bar for g', () => {
  const { pts, ppm } = throwPoints({ carry: false, noise: 0.5 });
  const f = fitBallistic(pts), sd = accelSpread(pts);
  assert.ok(sd > 0, `sd=${sd}`);
  assert.ok(Math.abs(f.ay / ppm - G_EARTH) < 4 * sd / ppm + 0.05, `g=${f.ay / ppm} sd=${sd / ppm}`);
  assert.ok(sd / ppm < 1.0, `sd=${sd / ppm}`);
});
