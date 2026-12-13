// Tracker core: color blob detection + ballistic fitting.
// Pure functions, no DOM, so they can be unit-tested in Node.
// Coordinates are processing-frame pixels, y grows downward, t in seconds.

export const G_EARTH = 9.81;

export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

// Fill `mask` (Uint8Array w*h) with 1 where the pixel matches the color range,
// then flood-fill connected regions. Returns blobs sorted by area (largest first).
// After the call, mask holds 2 for pixels that belong to a kept blob, 0 otherwise.
export function detectBlobs(data, w, h, p, exclude, mask, stack) {
  const n = w * h;
  let lo = ((p.hMin % 360) + 360) % 360, hi = ((p.hMax % 360) + 360) % 360;
  const wrap = lo > hi;
  const sMin = p.sMin, vMin = p.vMin;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    if (exclude && exclude[i]) { mask[i] = 0; continue; }
    const r = data[j], g = data[j + 1], b = data[j + 2];
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    if (max < vMin * 255) { mask[i] = 0; continue; }
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const d = max - min;
    if (d === 0 || d < sMin * max) { mask[i] = 0; continue; }
    let hh;
    if (max === r) hh = ((g - b) / d) % 6;
    else if (max === g) hh = (b - r) / d + 2;
    else hh = (r - g) / d + 4;
    hh *= 60; if (hh < 0) hh += 360;
    mask[i] = (wrap ? (hh >= lo || hh <= hi) : (hh >= lo && hh <= hi)) ? 1 : 0;
  }
  return labelBlobs(mask, w, h, p, stack);
}

// Flood-fill pixels marked 1 in `mask` into blobs (kept blob pixels become 2).
export function labelBlobs(mask, w, h, p, stack) {
  const n = w * h;
  const blobs = [];
  for (let i = 0; i < n; i++) {
    if (mask[i] !== 1) continue;
    let sp = 0; stack[sp++] = i; mask[i] = 2;
    let count = 0, sx = 0, sy = 0, minx = w, maxx = 0, miny = h, maxy = 0;
    const members = [];
    while (sp) {
      const k = stack[--sp];
      const x = k % w, y = (k - x) / w;
      count++; sx += x; sy += y;
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
      members.push(k);
      if (x > 0 && mask[k - 1] === 1) { mask[k - 1] = 2; stack[sp++] = k - 1; }
      if (x < w - 1 && mask[k + 1] === 1) { mask[k + 1] = 2; stack[sp++] = k + 1; }
      if (y > 0 && mask[k - w] === 1) { mask[k - w] = 2; stack[sp++] = k - w; }
      if (y < h - 1 && mask[k + w] === 1) { mask[k + w] = 2; stack[sp++] = k + w; }
    }
    if (count < p.minArea || count > p.maxArea) {
      for (const k of members) mask[k] = 0; // drop speckle and giant regions
      continue;
    }
    blobs.push({
      x: sx / count + 0.5, y: sy / count + 0.5, area: count,
      d: 2 * Math.sqrt(count / Math.PI),
      bw: maxx - minx + 1, bh: maxy - miny + 1,
    });
  }
  blobs.sort((a, b) => b.area - a.area);
  return blobs;
}

// Background-difference detector for a region of the full-resolution frame:
// a pixel is "ball" when it differs from the learned empty background AND leans toward the ball's hue
// (p.hue, degrees; any colour). This still finds a pale, motion-blurred streak on a white wall.
// Lean = how far the pixel's colour points along the ball's hue, minus how far it points off it.
export function detectDiffBlobs(data, w, h, bg, p, mask, stack) {
  const n = w * h, hr = ((p.hue ?? 120) * Math.PI) / 180, ch = Math.cos(hr), sh = Math.sin(hr), K = Math.sqrt(3) / 2;
  const T = p.leanT ?? p.greenT ?? 10;
  for (let i = 0, j = 0, q = 0; i < n; i++, j += 4, q += 3) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    const diff = Math.abs(r - bg[q]) + Math.abs(g - bg[q + 1]) + Math.abs(b - bg[q + 2]);
    const ca = r - (g + b) / 2, cb = (g - b) * K;         // the pixel's colour in the chroma plane (hue = its angle)
    const along = ca * ch + cb * sh, off = Math.abs(ca * sh - cb * ch);
    mask[i] = diff > p.diffT && along - off > T ? 1 : 0;
  }
  return labelBlobs(mask, w, h, p, stack);
}

// Pick the blob to track: nearest to the gate point if one is given, else the largest.
export function pickBlob(blobs, gate) {
  if (!blobs.length) return null;
  if (!gate) return blobs[0];
  let best = null, bd = Infinity;
  for (const b of blobs) {
    const dd = Math.hypot(b.x - gate.x, b.y - gate.y);
    if (dd < gate.r && dd < bd) { bd = dd; best = b; }
  }
  return best;
}

function solve3(A, v) {
  const m = A.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-12) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

// Least squares: x(τ) = x0 + vx τ ; y(τ) = y0 + vy τ + ½ ay τ²  (τ = t - t0)
// If fixedAy is given (gravity in px/s², known once the scale is known), only
// position and velocity are fitted. That is far steadier on the first few frames.
export function fitBallistic(pts, fixedAy) {
  const n = pts.length;
  if (n < (fixedAy ? 3 : 4)) return null;
  if (fixedAy) return fitFixedG(pts, fixedAy);
  const t0 = pts[0].t;
  let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0, Sx = 0, Stx = 0, Sy = 0, Sty = 0, St2y = 0;
  for (const p of pts) {
    const t = p.t - t0, t2 = t * t;
    S0++; S1 += t; S2 += t2; S3 += t2 * t; S4 += t2 * t2;
    Sx += p.x; Stx += t * p.x; Sy += p.y; Sty += t * p.y; St2y += t2 * p.y;
  }
  const detx = S0 * S2 - S1 * S1;
  if (Math.abs(detx) < 1e-12) return null;
  const vx = (S0 * Stx - S1 * Sx) / detx;
  const x0 = (Sx - vx * S1) / S0;
  const c = solve3([[S0, S1, S2], [S1, S2, S3], [S2, S3, S4]], [Sy, Sty, St2y]);
  if (!c) return null;
  const fit = { t0, x0, vx, y0: c[0], vy: c[1], ay: 2 * c[2], n, tEnd: pts[n - 1].t };
  let se = 0, maxRes = 0;
  for (const p of pts) {
    const q = posAt(fit, p.t);
    const r = Math.hypot(p.x - q.x, p.y - q.y);
    se += r * r; if (r > maxRes) maxRes = r;
  }
  fit.rms = Math.sqrt(se / n);
  fit.maxRes = maxRes;
  return fit;
}

function fitFixedG(pts, ay) {
  const n = pts.length, t0 = pts[0].t;
  let S1 = 0, S2 = 0, Sx = 0, Stx = 0, Sy = 0, Sty = 0;
  for (const p of pts) {
    const t = p.t - t0, yy = p.y - 0.5 * ay * t * t;
    S1 += t; S2 += t * t; Sx += p.x; Stx += t * p.x; Sy += yy; Sty += t * yy;
  }
  const det = n * S2 - S1 * S1;
  if (Math.abs(det) < 1e-12) return null;
  const vx = (n * Stx - S1 * Sx) / det, x0 = (Sx - vx * S1) / n;
  const vy = (n * Sty - S1 * Sy) / det, y0 = (Sy - vy * S1) / n;
  const fit = { t0, x0, vx, y0, vy, ay, n, tEnd: pts[n - 1].t, fixedG: true };
  let se = 0, maxRes = 0;
  for (const p of pts) {
    const q = posAt(fit, p.t);
    const r = Math.hypot(p.x - q.x, p.y - q.y);
    se += r * r; if (r > maxRes) maxRes = r;
  }
  fit.rms = Math.sqrt(se / n); fit.maxRes = maxRes;
  return fit;
}

export function posAt(fit, t) {
  const tau = t - fit.t0;
  return { x: fit.x0 + fit.vx * tau, y: fit.y0 + fit.vy * tau + 0.5 * fit.ay * tau * tau };
}

export function velAt(fit, t) {
  const tau = t - fit.t0;
  return { vx: fit.vx, vy: fit.vy + fit.ay * tau };
}

// The tracked path starts with the hand still carrying the ball (not ballistic).
// Find the earliest start index from which everything fits one parabola.
// The tracked path starts with the hand still carrying the ball (not ballistic).
// strict: earliest start whose whole tail fits one parabola tightly (best during flight,
//         when the tail is short and air drag hasn't added up yet).
// window: earliest start whose next few points fit (best after landing, when drag bends
//         the late part of the path and would otherwise push the release point late).
export function findBallistic(pts, tol, minPts = 6, fixedAy, mode = 'strict') {
  const n = pts.length;
  if (n < minPts) return null;
  const W = minPts + 2;
  for (let k = 0; k <= n - minPts; k++) {
    if (mode === 'window') {
      const w = fitBallistic(pts.slice(k, Math.min(n, k + W)), fixedAy);
      if (!w || w.ay <= 0 || w.rms > tol || w.maxRes > 2.5 * tol) continue;
      const f = fitBallistic(pts.slice(k), fixedAy);
      if (!f || f.ay <= 0 || f.rms > 4 * tol) continue;
      return { k, fit: f };
    }
    const f = fitBallistic(pts.slice(k), fixedAy);
    if (f && f.ay > 0 && f.rms <= tol && f.maxRes <= 2.5 * tol) return { k, fit: f };
  }
  return null;
}

// Where the parabola reaches y = targetY (the ball center at floor contact).
export function predictLanding(fit, targetY) {
  const a = 0.5 * fit.ay, b = fit.vy, c = fit.y0 - targetY;
  if (a <= 0) return null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const tau = (-b + Math.sqrt(disc)) / (2 * a);
  if (tau < 0) return null;
  return { tau, t: fit.t0 + tau, x: fit.x0 + fit.vx * tau, y: targetY };
}

// Error bar: refit leaving one point out each time, take the spread of the landing x.
export function landingSpread(pts, targetY, fixedAy) {
  if (pts.length < 5 || pts.length > 40) return null;
  const xs = [];
  for (let i = 0; i < pts.length; i++) {
    const f = fitBallistic(pts.filter((_, j) => j !== i), fixedAy);
    const l = f && predictLanding(f, targetY);
    if (l) xs.push(l.x);
  }
  if (xs.length < 4) return null;
  const m = xs.reduce((s, v) => s + v, 0) / xs.length;
  const v = xs.reduce((s, x) => s + (x - m) * (x - m), 0) * (xs.length - 1) / xs.length; // jackknife variance
  return Math.sqrt(v);
}

// Launch numbers in SI units. ppm = processing pixels per meter.
export function launchParams(fit, tRelease, ppm) {
  const p = posAt(fit, tRelease), v = velAt(fit, tRelease);
  const speed = Math.hypot(v.vx, v.vy) / ppm;
  const angle = Math.atan2(-v.vy, Math.abs(v.vx)) * 180 / Math.PI;
  let apexHeight = 0, tApex = tRelease;
  if (v.vy < 0) {
    tApex = fit.t0 - fit.vy / fit.ay;
    apexHeight = (p.y - posAt(fit, tApex).y) / ppm;
  }
  return { speed, angle, apexHeight, tApex, dir: Math.sign(fit.vx) || 1, release: p };
}

// "Ghost" re-run of a throw with changed angle / speed / gravity. No air.
export function simulate({ x0, y0, dir, speed, angleDeg, g, ppm, targetY, dt = 1 / 120, maxT = 6 }) {
  const th = angleDeg * Math.PI / 180;
  const vx = dir * speed * Math.cos(th), vy = speed * Math.sin(th);
  const path = [];
  for (let t = 0; t <= maxT; t += dt) {
    const x = x0 + vx * t * ppm;
    const y = y0 - (vy * t - 0.5 * g * t * t) * ppm;
    path.push({ t, x, y });
    if (t > 0 && y >= targetY) break;
  }
  // exact landing time
  const a = 0.5 * g * ppm, b = -vy * ppm, c = y0 - targetY;
  const disc = b * b - 4 * a * c;
  const tl = disc >= 0 ? (-b + Math.sqrt(disc)) / (2 * a) : null;
  const land = tl != null ? { t: tl, x: x0 + vx * tl * ppm, y: targetY } : null;
  return { path, land };
}

// How long (in frames) each pixel has matched the ball color without a break.
// Plants, posters and green shirts match for seconds on end; a flying ball never sits on the
// same pixel for more than a frame or two. Pixels with a long run get ignored.
export function updateStaticAge(data, w, h, p, age) {
  const n = w * h;
  let lo = ((p.hMin % 360) + 360) % 360, hi = ((p.hMax % 360) + 360) % 360;
  const wrap = lo > hi, sMin = p.sMin, vMin = p.vMin;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const d = max - min;
    let hit = false;
    if (max >= vMin * 255 && d > 0 && d >= sMin * max) {
      let hh;
      if (max === r) hh = ((g - b) / d) % 6; else if (max === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
      hh *= 60; if (hh < 0) hh += 360;
      hit = wrap ? (hh >= lo || hh <= hi) : (hh >= lo && hh <= hi);
    }
    age[i] = hit ? (age[i] < 65535 ? age[i] + 1 : 65535) : 0;
  }
}

// Spread (1σ) of the fitted vertical acceleration, by jackknife (leave one point out).
// Used for the live "g = 9.7 ± 0.3" readout.
export function accelSpread(pts) {
  const use = pts.length > 40 ? pts.slice(-40) : pts;
  if (use.length < 6) return null;
  const as = [];
  for (let i = 0; i < use.length; i++) {
    const f = fitBallistic(use.filter((_, j) => j !== i));
    if (f) as.push(f.ay);
  }
  if (as.length < 5) return null;
  const m = as.reduce((s, v) => s + v, 0) / as.length;
  return Math.sqrt(as.reduce((s, a) => s + (a - m) * (a - m), 0) * (as.length - 1) / as.length);
}

// Size of a still ball, measured on a full-resolution crop.
// Blob area at low resolution counts every soft edge pixel as a whole pixel and reads the
// ball ~15-20% too big, which made calibrated g come out low (8.2 instead of 9.8). Here each
// pixel gets a "ball color" score (chroma, if its hue is in range) and counts as the fraction
// of ball it holds: (score - background) / (peak - background). Summed over the ball, that
// is the true area even when the edge is soft or slightly blurred.
export function measureDisc(data, w, h, hueLo, hueHi) {
  const n = w * h, score = new Float32Array(n);
  const lo = ((hueLo % 360) + 360) % 360, hi = ((hueHi % 360) + 360) % 360, wrap = lo > hi;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (!d) continue;
    let hh;
    if (max === r) hh = ((g - b) / d) % 6; else if (max === g) hh = (b - r) / d + 2; else hh = (r - g) / d + 4;
    hh *= 60; if (hh < 0) hh += 360;
    const inRange = wrap ? (hh >= lo || hh <= hi) : (hh >= lo && hh <= hi);
    score[i] = inRange ? d : 0;
  }
  // peak: brightest score near the middle of the crop
  const cx = w >> 1, cy = h >> 1, rr = Math.max(2, Math.round(Math.min(w, h) / 6));
  let peak = 0, seed = -1;
  for (let y = Math.max(0, cy - rr); y <= Math.min(h - 1, cy + rr); y++)
    for (let x = Math.max(0, cx - rr); x <= Math.min(w - 1, cx + rr); x++) {
      const i = y * w + x; if (score[i] > peak) { peak = score[i]; seed = i; }
    }
  if (seed < 0 || peak <= 0) return null;
  // background: median score along the crop border
  const border = [];
  for (let x = 0; x < w; x++) { border.push(score[x], score[(h - 1) * w + x]); }
  for (let y = 0; y < h; y++) { border.push(score[y * w], score[y * w + w - 1]); }
  border.sort((a, b) => a - b);
  const bg = border[border.length >> 1];
  if (peak - bg < 20) return null;
  const span = peak - bg, thr = bg + 0.08 * span;
  // flood fill from the peak over every pixel with a trace of ball color, adding its coverage
  const seen = new Uint8Array(n), stack = [seed]; seen[seed] = 1;
  let area = 0, touchesEdge = false;
  while (stack.length) {
    const k = stack.pop(); area += Math.min(1, (score[k] - bg) / span);
    const x = k % w, y = (k - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesEdge = true;
    const nb = [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1];
    for (const q of nb) if (q >= 0 && !seen[q] && score[q] >= thr) { seen[q] = 1; stack.push(q); }
  }
  if (touchesEdge) return null; // crop too small or ball merged with something
  return { d: 2 * Math.sqrt(area / Math.PI), area, peak, bg };
}

export function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
