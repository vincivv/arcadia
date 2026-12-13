// Crash lab page: pick a car, a speed and a target; the engine (crash-core.js) computes the crash instantly and
// draws it; the student predicts the car's speed right after impact; PAN renders the crash test and our server
// locks its timing to the engine. Every number on screen is the engine's; PAN supplies the picture.
import { CARS, TARGETS, planClip, stateAt, KMH_PER_MS } from './crash-core.js';
import { createProblemPanel, snapshotStack } from './problem-ui.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const kmh = (ms) => ms * KMH_PER_MS;
const fmtKmh = (ms) => { const v = kmh(ms); return `${Math.abs(v) < 9.95 ? v.toFixed(1) : v.toFixed(0)} km/h`; };
const group = (n) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const state = {
  car: 'sedan', target: 'parked', speedKmh: 50,
  plan: null, revealed: false, guessKmh: null,
  // diagram playback
  t: 0, playing: false, rate: null, lastWall: 0, endHold: 0, flashT: null,
  // PAN result
  result: null, tracks: null, mode: 'locked', job: null,
};

// ---------- controls ----------
function buildChips() {
  $('cars').innerHTML = Object.values(CARS).map((c) => `<button type="button" data-car="${c.id}" aria-pressed="false">
    <span><span class="sw" style="background:${c.css}"></span>${esc(c.name)}</span><small>${group(c.massKg)} kg · ${c.lengthM} m</small></button>`).join('');
  $('targets').innerHTML = Object.values(TARGETS).map((t) => `<button type="button" data-target="${t.id}" aria-pressed="false">
    <span><span class="sw" style="background:${t.css}"></span>${esc(t.name)}</span><small>${Number.isFinite(t.massKg) ? `${group(t.massKg)} kg` : 'fixed'} · ${t.id === 'barrier' ? 'rigid' : t.stiffnessNPerM >= 300000 ? 'stiff' : 'soft'}</small></button>`).join('');
  $('cars').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { state.car = b.dataset.car; recompute(); } });
  $('targets').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { state.target = b.dataset.target; recompute(); } });
  $('speed').addEventListener('input', () => { state.speedKmh = +$('speed').value; recompute(); });
}
function syncChips() {
  for (const b of $('cars').children) { const on = b.dataset.car === state.car; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  for (const b of $('targets').children) { const on = b.dataset.target === state.target; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  $('speedV').textContent = `${state.speedKmh} km/h`;
  $('speed').setAttribute('aria-valuetext', `${state.speedKmh} kilometres per hour`);
}

let recomputeTimer = 0;
function recompute() {
  syncChips();
  state.plan = planClip({ car: state.car, target: state.target, speedKmh: state.speedKmh });
  state.revealed = false; state.guessKmh = null;
  $('pIn').value = ''; $('pRes').innerHTML = '';
  buildRates();
  fillCards();
  // replay the diagram shortly after the last change
  clearTimeout(recomputeTimer);
  state.t = 0; state.playing = false; draw();
  recomputeTimer = setTimeout(() => playSim(true), 350);
}

// ---------- prediction ----------
function lockPrediction(guess) {
  const e = state.plan.engine;
  state.revealed = true;
  fillCards();
  if (guess == null) { $('pRes').innerHTML = `Engine: <b>${fmtKmh(e.v1AfterMs)}</b><div class="hint">${why(e)}</div>`; draw(); return; }
  state.guessKmh = guess;
  const truth = kmh(e.v1AfterMs), off = Math.abs(guess - truth);
  const cls = off <= 3 ? 'good' : off <= 10 ? 'meh' : 'bad';
  const verdict = off <= 3 ? 'Spot on!' : off <= 10 ? 'Close.' : 'Not quite.';
  $('pRes').innerHTML = `<span class="${cls}">${verdict}</span> You <b>${guess} km/h</b> · engine <b>${fmtKmh(e.v1AfterMs)}</b><div class="hint">${why(e)}</div>`;
  draw();
}
function why(e) {
  if (!e.target.movable) return `The barrier can't move, so the car bounces back at ${e.restitution} × its speed.`;
  const m1 = e.car.massKg, m2 = e.target.massKg;
  return `Momentum is shared with a ${group(m2)} kg target: ${m2 > m1 ? 'heavier' : 'lighter'} than the car, so it slows ${m2 > m1 ? 'a lot' : 'a little'}.`;
}

// ---------- result cards ----------
function fillCards() {
  const e = state.plan.engine, b = e.before, a = e.after, movable = e.target.movable;
  $('cards').classList.toggle('locked', !state.revealed);
  $('cP').innerHTML = movable ? `conserved <small>✓</small>` : `to ground`;
  $('cP2').innerHTML = `<div><span>car</span> ${group(b.carMomentumNs)} → ${group(a.carMomentumNs)}</div>`
    + `<div><span>${movable ? 'target' : 'ground'}</span> 0 → ${group(movable ? a.targetMomentumNs : b.totalMomentumNs - a.carMomentumNs)}</div>`;
  $('cPx').innerHTML = movable
    ? `kg·m/s. Total stays <b>${group(b.totalMomentumNs)}</b>: what the car loses, the target gains.`
    : `kg·m/s. The barrier is bolted down, so the Earth takes it.`;
  $('cJ').innerHTML = `${group(e.impulseNs)}<small>N·s</small>`;
  $('cJx').innerHTML = `m·Δv = ${group(e.car.massKg)} kg × ${(e.v1Ms - e.v1AfterMs).toFixed(1)} m/s. Same push the other way on the ${movable ? 'target' : 'barrier'}.`;
  $('cF').innerHTML = `${(e.avgForceN / 1000).toFixed(0)}<small>kN</small> · ${e.avgG.toFixed(1)}<small>g</small>`;
  $('cFx').innerHTML = `Impulse ÷ <b>${(e.contactS * 1000).toFixed(0)} ms</b> of contact. Peak ≈ ${e.peakG.toFixed(0)} g.`;
  $('cE').innerHTML = `${(e.energyLostJ / 1000).toFixed(0)}<small>kJ</small> · ${e.energyLostPct.toFixed(0)}<small>%</small>`;
  $('cEx').innerHTML = `${(b.totalKeJ / 1000).toFixed(0)} → ${(a.totalKeJ / 1000).toFixed(0)} kJ, lost to bent metal, heat and sound.`;
}

// ---------- engine diagram ----------
const sim = $('sim'), sctx = sim.getContext('2d');
function buildRates() {
  const k = state.plan.slowMo;
  const rates = [[1, 'Real time'], [k, `Slow ×${k}`], [k * 5, `×${k * 5}`]].filter((r, i, arr) => i === 0 || r[0] !== arr[i - 1][0]);
  if (!state.rateChosen || !rates.some((r) => r[0] === state.rate)) state.rate = k;
  $('sRates').innerHTML = rates.map(([r, l]) => `<button data-r="${r}" class="${r === state.rate ? 'on' : ''}" title="1 s on screen = ${(1 / r).toFixed(3)} s of the crash">${l}</button>`).join('');
}
$('sRates').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.rate = +b.dataset.r; state.rateChosen = true; for (const x of $('sRates').children) x.classList.toggle('on', x === b);
});

function playSim(fromStart) {
  const tl = state.plan.engine.timeline;
  if (fromStart || state.t >= tl.endS) state.t = 0;
  state.playing = true; state.lastWall = performance.now(); state.endHold = 0;
  $('sPlay').textContent = '❚❚ Pause';
}
function pauseSim() { state.playing = false; $('sPlay').textContent = '▶ Play'; }
$('sPlay').addEventListener('click', () => (state.playing ? pauseSim() : playSim(false)));
$('sReplay').addEventListener('click', () => playSim(true));
$('sScrub').addEventListener('input', () => { pauseSim(); state.t = (+$('sScrub').value / 1000) * state.plan.engine.timeline.endS; draw(); });

function frameSim(now) {
  if (state.playing) {
    const tl = state.plan.engine.timeline;
    const dt = Math.min(0.05, (now - state.lastWall) / 1000);
    state.lastWall = now;
    state.t = Math.min(tl.endS, state.t + dt / state.rate);
    if (state.t >= tl.endS) pauseSim();
    draw();
  }
  requestAnimationFrame(frameSim);
}

function sizeCanvas(c) {
  const r = c.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(10, Math.round(r.width * dpr)), h = Math.max(10, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return dpr;
}

/** Side view of a car. x = rear bumper (px), len = drawn length (px, shorter when crushed), full = undamaged length. */
function drawCar(ctx, xRear, groundY, len, full, h, color, dir = 1, crushed = 0) {
  ctx.save();
  ctx.translate(xRear, groundY);
  ctx.scale(dir, 1);
  const wheelR = h * 0.2, bodyTop = -h * 0.62, bodyBot = -wheelR * 0.75;
  const front = len;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, bodyBot);
  ctx.lineTo(0, bodyTop + h * 0.08);
  ctx.quadraticCurveTo(0, bodyTop, full * 0.05, bodyTop);
  ctx.lineTo(full * 0.2, bodyTop);
  ctx.lineTo(full * 0.3, -h * 0.98);            // rear pillar
  ctx.lineTo(Math.min(full * 0.62, front - full * 0.2), -h * 0.98);
  ctx.lineTo(Math.min(full * 0.74, front - full * 0.08), bodyTop);   // windscreen
  if (crushed > 0.01) { // folded bonnet: a zigzag front edge
    const zx = front, n = 4;
    ctx.lineTo(zx - full * 0.04, bodyTop + h * 0.04);
    for (let i = 0; i <= n; i++) ctx.lineTo(zx - (i % 2 ? full * 0.035 : 0), bodyTop + ((bodyBot - bodyTop) * i) / n);
  } else {
    ctx.lineTo(front - full * 0.03, bodyTop + h * 0.03);
    ctx.quadraticCurveTo(front, bodyTop + h * 0.06, front, bodyTop + h * 0.2);
    ctx.lineTo(front, bodyBot);
  }
  ctx.closePath();
  ctx.fill();
  // windows
  ctx.fillStyle = 'rgba(10,16,24,.85)';
  ctx.beginPath();
  ctx.moveTo(full * 0.23, bodyTop - h * 0.02);
  ctx.lineTo(full * 0.315, -h * 0.92);
  ctx.lineTo(Math.min(full * 0.6, front - full * 0.22), -h * 0.92);
  ctx.lineTo(Math.min(full * 0.7, front - full * 0.1), bodyTop - h * 0.02);
  ctx.closePath(); ctx.fill();
  // shine line
  ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = Math.max(1, h * 0.03);
  ctx.beginPath(); ctx.moveTo(full * 0.04, bodyTop + h * 0.12); ctx.lineTo(front - full * 0.04, bodyTop + h * 0.12); ctx.stroke();
  // wheels
  for (const wx of [full * 0.2, Math.min(full * 0.8, front - full * 0.1)]) {
    ctx.fillStyle = '#0b0d10'; ctx.beginPath(); ctx.arc(wx, -wheelR, wheelR, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5b6470'; ctx.beginPath(); ctx.arc(wx, -wheelR, wheelR * 0.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function drawTarget(ctx, T, x0, groundY, ppm, moved) {
  const len = T.lengthM * ppm, h = T.heightM * ppm;
  ctx.save();
  if (T.id === 'barrier') {
    const g = ctx.createLinearGradient(x0, groundY - h, x0 + len, groundY);
    g.addColorStop(0, '#b9c0c8'); g.addColorStop(1, '#7f8892');
    ctx.fillStyle = g; ctx.fillRect(x0, groundY - h, len, h);
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1;
    for (let i = -h; i < len; i += Math.max(6, ppm * 0.35)) { ctx.beginPath(); ctx.moveTo(x0 + Math.max(0, i), groundY - Math.max(0, -i)); ctx.lineTo(x0 + Math.min(len, i + h), groundY - h + Math.max(0, i + h - len)); ctx.stroke(); }
    ctx.fillStyle = '#596270'; ctx.fillRect(x0 - 2, groundY - 3, len + 4, 3);
  } else if (T.id === 'parked') {
    drawCar(ctx, x0, groundY, len, len, h, T.css, 1, 0);
  } else if (T.id === 'barrels') {
    const n = 3, w = len / n;
    for (let i = 0; i < n; i++) {
      const spread = moved * (i * 0.18); // the barrels scatter a little as they slide
      const bx = x0 + i * w + spread, bw = w * 0.86;
      ctx.fillStyle = T.css; ctx.fillRect(bx, groundY - h, bw, h);
      ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(bx + bw * 0.7, groundY - h, bw * 0.3, h);
      ctx.fillStyle = '#111'; ctx.fillRect(bx - 1, groundY - h - h * 0.07, bw + 2, h * 0.09);
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(bx, groundY - h * 0.55, bw, h * 0.05);
    }
  } else if (T.id === 'hay') {
    const cols = 2, rows = 2, w = len / cols, bh = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const bx = x0 + c * w + (r ? moved * 0.15 : 0), by = groundY - (r + 1) * bh;
      ctx.fillStyle = T.css; ctx.fillRect(bx + 1, by + 1, w - 2, bh - 2);
      ctx.strokeStyle = 'rgba(120,80,20,.45)'; ctx.lineWidth = 1;
      for (let k = 1; k < 6; k++) { ctx.beginPath(); ctx.moveTo(bx + 3, by + (bh * k) / 6); ctx.lineTo(bx + w - 3, by + (bh * k) / 6 + 1); ctx.stroke(); }
      ctx.strokeStyle = '#6b4a1a'; ctx.beginPath(); ctx.moveTo(bx + w * 0.3, by + 1); ctx.lineTo(bx + w * 0.3, by + bh - 1); ctx.moveTo(bx + w * 0.7, by + 1); ctx.lineTo(bx + w * 0.7, by + bh - 1); ctx.stroke();
    }
  }
  ctx.restore();
}

function arrow(ctx, x, y, lenPx, color, label, sub) {
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 3; ctx.lineCap = 'round';
  const dir = Math.sign(lenPx) || 1, L = Math.abs(lenPx);
  if (L > 4) {
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dir * (L - 8), y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + dir * L, y); ctx.lineTo(x + dir * (L - 11), y - 6); ctx.lineTo(x + dir * (L - 11), y + 6); ctx.closePath(); ctx.fill();
  } else { ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); }
  ctx.font = '600 13px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#e8edf2';
  ctx.fillText(label, x + dir * Math.max(L, 30) / 2, y - 8);
  if (sub) { ctx.font = '11px -apple-system, sans-serif'; ctx.fillStyle = '#7d8a98'; ctx.fillText(sub, x + dir * Math.max(L, 30) / 2, y - 23); }
  ctx.restore();
}

function momentumPanel(ctx, x, y, w, e, t, scale = 1, hidden = false) {
  const tl = e.timeline, after = t >= tl.contactEndS && !hidden, rowH = 18 * scale, barW = w - 70 * scale;
  const groundP = e.target.movable ? 0 : e.before.totalMomentumNs - e.after.carMomentumNs;
  const pmax = Math.max(e.before.totalMomentumNs, Math.abs(e.after.carMomentumNs) + Math.abs(e.after.targetMomentumNs) + groundP);
  ctx.save();
  ctx.fillStyle = 'rgba(7,9,12,.82)'; ctx.strokeStyle = '#1c232c'; ctx.lineWidth = 1;
  const H = 30 * scale + rowH * 2.6;
  roundRect(ctx, x, y, w, H, 10 * scale); ctx.fill(); ctx.stroke();
  ctx.font = `600 ${11 * scale}px -apple-system, sans-serif`; ctx.fillStyle = '#7d8a98'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText('MOMENTUM (engine)', x + 10 * scale, y + 13 * scale);
  const rows = [['before', e.before.carMomentumNs, 0, 0]];
  if (after) {
    const ground = e.target.movable ? 0 : e.before.totalMomentumNs - e.after.carMomentumNs;
    rows.push(['after', e.after.carMomentumNs, e.target.movable ? e.after.targetMomentumNs : 0, ground]);
  }
  rows.forEach(([name, pc, pt, pg], i) => {
    const ry = y + 28 * scale + i * rowH * 1.2;
    ctx.fillStyle = '#7d8a98'; ctx.font = `${11 * scale}px ui-monospace, monospace`; ctx.fillText(name, x + 10 * scale, ry + rowH / 2);
    let bx = x + 58 * scale;
    const seg = (p, color, hatch) => {
      const sw = (Math.abs(p) / pmax) * barW;
      if (sw < 0.5) return;
      if (p < 0) { // backwards momentum: an outlined segment (it cancels part of the rest)
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.strokeRect(bx + 1, ry + 3, sw - 2, rowH - 6); bx += sw; return;
      }
      ctx.fillStyle = color; ctx.fillRect(bx, ry + 2, sw, rowH - 4);
      if (hatch) { ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = 1; for (let k = 0; k < sw; k += 6) { ctx.beginPath(); ctx.moveTo(bx + k, ry + rowH - 2); ctx.lineTo(bx + k + 6, ry + 2); ctx.stroke(); } }
      bx += sw;
    };
    seg(pc, e.car.css); seg(pt, e.target.css); seg(pg, '#59636e', true);
  });
  if (!after) { ctx.fillStyle = '#4b5663'; ctx.font = `${11 * scale}px -apple-system, sans-serif`; ctx.fillText(hidden && t >= tl.contactEndS ? 'after: predict first ↓' : 'after: appears at impact', x + 58 * scale, y + 28 * scale + rowH * 1.2 + rowH / 2); }
  ctx.restore();
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function draw() {
  if (!state.plan) return;
  const dpr = sizeCanvas(sim), W = sim.width / dpr, H = sim.height / dpr;
  const ctx = sctx; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const e = state.plan.engine, tl = e.timeline, C = e.car, T = e.target;
  const st = stateAt(tl, state.t);
  // camera: fixed width that fits the widest moment, following the middle of the action
  if (!tl._span) tl._span = Math.max(...tl.samples.map((s) => s[3] + T.lengthM - (s[1] - C.lengthM))) + 4;
  const viewM = Math.max(16, tl._span), ppm = W / viewM;
  const startLeft = -tl.gapM - C.lengthM - 1.5;
  const mid = (st.carFrontM - C.lengthM + st.tgtRearM + T.lengthM) / 2;
  const left = Math.max(startLeft, mid - viewM / 2);
  const X = (m) => (m - left) * ppm;
  const groundY = H * 0.68;

  // background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0d1117'); bg.addColorStop(0.68, '#151b23'); bg.addColorStop(0.681, '#1a2029'); bg.addColorStop(1, '#0c1015');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // floor ticks every metre, labels every 5 m (0 = the target's face before impact)
  ctx.strokeStyle = '#2a333e'; ctx.fillStyle = '#4b5663'; ctx.font = '11px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let m = Math.floor(left); m <= left + viewM + 1; m++) {
    const x = X(m), major = m % 5 === 0;
    ctx.beginPath(); ctx.moveTo(x, groundY); ctx.lineTo(x, groundY + (major ? 10 : 5)); ctx.stroke();
    if (major) ctx.fillText(`${m} m`, x, groundY + 13);
  }
  ctx.strokeStyle = '#3a4552'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, groundY); ctx.lineTo(W, groundY); ctx.stroke();

  // target, then car (the car's crushed front stops at the target's face)
  const moved = Math.max(0, st.tgtRearM) * ppm;
  drawTarget(ctx, T, X(st.tgtRearM), groundY, ppm, moved);
  const crush = Math.max(0, st.carFrontM - st.tgtRearM);
  const carFrontVis = st.carFrontM - crush;
  drawCar(ctx, X(st.carFrontM - C.lengthM), groundY, (C.lengthM - crush) * ppm, C.lengthM * ppm, C.heightM * ppm, C.css, 1, crush);

  // impact flash
  const sinceImpact = state.t - tl.tImpactS;
  if (sinceImpact >= 0) {
    const wall = sinceImpact * state.rate; // seconds on screen since the impact
    const a = clamp(1 - wall / 0.45, 0, 1);
    if (a > 0) {
      const fx = X(carFrontVis), fy = groundY - C.heightM * ppm * 0.45, r = (20 + 60 * (1 - a)) * Math.max(1, ppm / 25);
      const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, r);
      g.addColorStop(0, `rgba(255,240,200,${0.95 * a})`); g.addColorStop(0.4, `rgba(255,159,67,${0.6 * a})`); g.addColorStop(1, 'rgba(255,159,67,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(fx, fy, r, 0, Math.PI * 2); ctx.fill();
    }
  }

  // velocity arrows (engine), hidden after the impact until the student predicts or skips
  const hide = !state.revealed && state.t > tl.tImpactS;
  const arrowScale = ppm * 0.3; // arrow length = distance covered in 0.3 s
  const carMid = X(st.carFrontM - C.lengthM / 2 - crush / 2), carTop = groundY - C.heightM * ppm - 16;
  arrow(ctx, carMid, carTop, st.carMs * arrowScale, C.css, hide ? '? km/h' : fmtKmh(st.carMs), 'car');
  if (T.movable) {
    const tMid = X(st.tgtRearM + T.lengthM / 2), tTop = groundY - T.heightM * ppm - 16;
    arrow(ctx, tMid, tTop, st.tgtMs * arrowScale, T.css, hide ? '? km/h' : fmtKmh(st.tgtMs), T.name.toLowerCase());
  }
  // contact readout
  if (state.revealed && state.t >= tl.tImpactS && state.t <= tl.contactEndS + 0.05) {
    ctx.font = '700 15px ui-monospace, monospace'; ctx.fillStyle = '#ff9f43'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(`${(e.avgForceN / 1000).toFixed(0)} kN · ${e.avgG.toFixed(1)} g for ${(e.contactS * 1000).toFixed(0)} ms`, X(carFrontVis), groundY + 30);
  }
  momentumPanel(ctx, W - 290, 12, 278, e, state.t, 1, !state.revealed);

  // caption line
  ctx.font = '12px -apple-system, sans-serif'; ctx.fillStyle = '#7d8a98'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  const phase = state.t < tl.tImpactS ? 'approach at constant speed' : state.t < tl.contactEndS ? 'contact: crumple zone squashing' : 'sliding to rest with friction';
  ctx.fillText(`${C.name} ${group(C.massKg)} kg → ${T.name}${T.movable ? ` ${group(T.massKg)} kg` : ''} · ${phase}`, 14, H - 12);

  $('sTime').textContent = `t = ${state.t.toFixed(3)} s`;
  if (document.activeElement !== $('sScrub')) $('sScrub').value = Math.round((state.t / tl.endS) * 1000);
}

// ---------- PAN job ----------
const STAGES_FALLBACK = ['Physics', 'Rendering with PAN', 'Measuring', 'Locking time', 'Done'];
function drawJob(job) {
  const stages = job.stages || STAGES_FALLBACK;
  const i = job.status === 'done' ? stages.length : stages.indexOf(job.stage);
  const spent = Object.values(job.timings || {}).reduce((a, b) => a + b, 0);
  $('job').innerHTML = '<ol>' + stages.map((s, k) => {
    const isDone = s === 'Done' && job.status === 'done';
    const cls = k < i || isDone ? 'ok' : k === i && job.status === 'running' ? 'now' : '';
    const t = job.timings?.[s] != null ? `${job.timings[s]} s` : k === i && job.status === 'running' ? `${Math.max(0, (job.seconds || 0) - spent).toFixed(0)} s` : '';
    const detail = k === i && job.detail && job.status === 'running' ? ` <span style="color:var(--dim)">· ${esc(job.detail)}</span>` : '';
    return `<li class="${cls}"><span>${esc(s)}${detail}</span><span class="t">${t}</span></li>`;
  }).join('') + '</ol>' + (job.status === 'error' ? `<div class="err">${esc(job.error || 'failed')}</div>` : '')
    + (job.status === 'done' ? `<div class="panNote">Done in <b>${job.seconds} s</b>.</div>` : '');
}

async function render() {
  const go = $('go');
  go.disabled = true; go.textContent = 'Rendering…';

  $('job').hidden = false; $('honestWrap').hidden = true;
  drawJob({ status: 'running', stage: 'Physics', stages: STAGES_FALLBACK, timings: {}, seconds: 0, detail: 'sending' });
  // rendering reveals the engine's answer: keep the prediction if one was typed
  const typed = $('pIn').value.trim();
  if (!state.revealed) lockPrediction(typed === '' ? null : Math.round(+typed));
  const body = { car: state.car, target: state.target, speedKmh: state.speedKmh };
  try {
    const res = await fetch('/api/crash', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let job = await res.json();
    if (!res.ok) throw new Error(job.error || `server said ${res.status}`);
    for (;;) {
      drawJob(job);
      if (job.status === 'done') break;
      if (job.status === 'error') throw new Error(job.error || 'job failed');
      await new Promise((r) => setTimeout(r, 1000));
      const r = await fetch(`/api/jobs/${job.id}`);
      if (r.ok) job = await r.json();
    }
    const result = job.result;
    state.tracks = await (await fetch(result.tracks)).json();
    state.result = result;
    showResultNotes(result);
    openPlayer('locked');
  } catch (err) {
    $('job').insertAdjacentHTML('beforeend', `<div class="err">${esc(err.message || String(err))}</div>`);
  } finally {
    go.disabled = false; go.textContent = state.result ? 'Render again' : 'Render with PAN';
  }
}
$('go').addEventListener('click', render);
$('cards').addEventListener('click', (ev) => { if ($('cards').classList.contains('locked')) return; ev.target.closest('.card')?.classList.toggle('open'); });

function showResultNotes(r) {
  const m = r.measured, w = r.warp, e = r.engine, k = r.plan.slowMo;
  const k2 = (ms) => (ms == null ? '–' : fmtKmh(ms));
  const tgt = e.target.movable;
  $('honestWrap').hidden = false;
  const row = (k, raw, lk, eng) => `<tr><td>${k}</td><td>${raw}</td><td class="lk">${lk}</td><td>${eng}</td></tr>`;
  $('honest').innerHTML = `<tr><th></th><th>PAN</th><th>locked</th><th>engine</th></tr>`
    + row('Approach', k2(w.raw.approachMs), k2(w.locked.approachMs), k2(e.v1Ms))
    + row('Car after', k2(w.raw.carAfterMs), k2(w.locked.carAfterMs), k2(e.v1AfterMs))
    + (tgt ? row('Target after', k2(w.raw.targetAfterMs), k2(w.locked.targetAfterMs), k2(e.v2AfterMs)) : '')
    + row('Impact at', `${m.impactS.toFixed(2)} s`, '', `${r.plan.impactPanS} s`);
  const rows = r.seeds.map((s) => `<tr class="${s.take === r.pick ? 'pick' : ''}"><td>${s.take === r.pick ? '▶ ' : ''}take ${s.take}</td>`
    + (s.ok ? `<td>${s.impactS.toFixed(2)} s</td><td>${(s.impactS - r.plan.impactPanS >= 0 ? '+' : '') + (s.impactS - r.plan.impactPanS).toFixed(2)}</td><td>${s.score.toFixed(2)}</td>`
      : `<td colspan="3">${esc((s.error || 'failed').slice(0, 40))}</td>`) + '</tr>').join('');
  $('takes').innerHTML = `<tr><th>take</th><th>impact</th><th>vs asked</th><th>score</th></tr>${rows}`;
}

// ---------- PAN player: same look as Throw it / Imagine it ----------
// On the video, each car gets corner brackets, a trail behind it and a speed arrow. The speed is what the car does
// in this video (tracked), so the label always matches the motion. The engine's physics sits in the side panel;
// the graph shows the engine as lines and the video as dots, like Throw it (model line vs tracked dots).
const vid = $('vid'), ov = $('ov'), octx = ov.getContext('2d');
const rates = [1, 0.5, 0.25]; let ri = 0;
const COL = { car: '#3be8ff', tgt: '#ffd43b', force: '#ff5d6c' };
// Claude writes a problem about the crash on screen, from the engine's numbers
const r2 = (x, d = 2) => +(+x).toFixed(d);
const probPanel = createProblemPanel({ mode: 'crash', context: () => {
  const r = state.result; if (!r?.engine) return null;
  const e = r.engine, mov = e.target.movable;
  return { image: snapshotStack(vid, ov), facts: {
    'what happened': `a ${e.car.name} hits ${mov ? 'a ' + e.target.name.toLowerCase() : 'a fixed ' + e.target.name.toLowerCase()} head-on; PAN filmed it, the physics engine fixed the motion`,
    'car': `${e.car.name}, mass ${e.car.massKg} kg`,
    'target': `${e.target.name}${mov ? `, mass ${e.target.massKg} kg, free to move` : ', does not move'}`,
    'car speed before (m/s)': r2(e.v1Ms, 1), 'car speed before (km/h)': Math.round(e.v1Ms * KMH_PER_MS),
    'car speed after (m/s)': r2(e.v1AfterMs, 1),
    'target speed after (m/s)': mov ? r2(e.v2AfterMs, 1) : null,
    'contact time (s)': r2(e.contactS, 3),
    'impulse on the car (N·s)': Math.round(e.impulseNs),
    'average force (N)': Math.round(e.avgForceN), 'average deceleration (g)': r2(e.avgG, 1),
    'kinetic energy lost (%)': Math.round(e.energyLostPct),
    'crush depth (m)': mov ? null : r2(e.maxCrushM),
  }, checks: crashChecks(r) };
}, quiz: (on, P) => { // hide numbers on the video and jump to the moment the question is about
  crashQuiz = on;
  const tr = state.tracks; if (!on || !tr) return;
  const imp = tr.impactOutS, dur = vid.duration || imp + 2;
  const tv = P.moment === 'impact' ? imp : P.moment === 'before_impact' ? Math.max(0, imp - 0.6)
    : P.moment === 'after_impact' ? Math.min(dur - 0.05, imp + 1.5)
    : P.moment === 'time_after_impact' ? Math.min(dur - 0.05, imp + Math.max(0, P.moment_s) * tr.slowMo) : null;
  vid.pause(); if (tv != null) vid.currentTime = tv;
} });
let crashQuiz = false;
// what the time-locked video itself shows (speeds measured from the cars in it), for "the video measured Y"
function crashChecks(r) {
  const e = r.engine, w = r.warp?.locked || {}, c = {}, mov = e.target.movable;
  const add = (k, label, value, unit) => { if (value != null && Number.isFinite(value)) c[k] = { label, value, unit }; };
  const mc = e.car.massKg, mt = e.target.massKg;
  add('car_speed_before_ms', 'car speed before, measured in the video', w.approachMs, 'm/s');
  add('car_speed_before_kmh', 'car speed before, measured in the video', w.approachMs != null ? w.approachMs * KMH_PER_MS : null, 'km/h');
  add('car_speed_after_ms', 'car speed after, measured in the video', w.carAfterMs, 'm/s');
  add('car_speed_after_kmh', 'car speed after, measured in the video', w.carAfterMs != null ? w.carAfterMs * KMH_PER_MS : null, 'km/h');
  if (w.approachMs != null) {
    add('car_momentum_before', 'car momentum before, from the video speed', mc * w.approachMs, 'kg·m/s');
    add('car_ke_before_kj', 'car kinetic energy before, from the video speed', 0.5 * mc * w.approachMs ** 2 / 1000, 'kJ');
  }
  if (mov && w.targetAfterMs != null) {
    add('target_speed_after_ms', 'target speed after, measured in the video', w.targetAfterMs, 'm/s');
    add('target_speed_after_kmh', 'target speed after, measured in the video', w.targetAfterMs * KMH_PER_MS, 'km/h');
    add('target_momentum_after', 'target momentum after, from the video speed', mt * w.targetAfterMs, 'kg·m/s');
    add('target_ke_after_kj', 'target kinetic energy after, from the video speed', 0.5 * mt * w.targetAfterMs ** 2 / 1000, 'kJ');
  }
  if (w.carAfterMs != null) add('car_ke_after_kj', 'car kinetic energy after, from the video speed', 0.5 * mc * w.carAfterMs ** 2 / 1000, 'kJ');
  return c;
}
$('probSlot').replaceWith(probPanel.el);
let probFor = null;
function openPlayer() {
  if (!state.result || !state.tracks) return;
  if (probFor !== state.result) { probPanel.clear(); probFor = state.result; }
  probPanel.setReady(true);
  $('player').hidden = false; $('showVideo').hidden = false;
  pauseSim();
  const r = state.result;
  if (!vid.src.endsWith(r.video)) { vid.src = r.video; vid.load(); }
  vid.loop = false; vid.playbackRate = rates[ri]; vid.currentTime = 0;
  vid.play().catch(() => {});
  ov.width = state.tracks.width; ov.height = state.tracks.height;
  $('vTag').innerHTML = `<i>PAN</i> · time-locked · ×${r.warp.slowMo} slow motion`;
  $('vSave').href = r.video;
  $('cside').hidden = false; document.querySelector('#app > aside').classList.add('pan-open');
  fillCrashStats();
}
function closePlayer() {
  probPanel.clear();
  $('player').hidden = true; vid.pause();
  $('cside').hidden = true; document.querySelector('#app > aside').classList.remove('pan-open');
}
const togglePlay = () => {
  if (!vid.paused) return vid.pause();
  if (vid.ended || (vid.duration && vid.currentTime >= vid.duration - 0.05)) vid.currentTime = 0;
  vid.play().catch(() => {});
};
$('closeVid').addEventListener('click', closePlayer);
$('showVideo').addEventListener('click', () => openPlayer());
$('vPlay').addEventListener('click', togglePlay);
$('vScrub').addEventListener('input', () => { vid.pause(); if (vid.duration) vid.currentTime = (+$('vScrub').value / 1000) * vid.duration; });
$('vRate').addEventListener('click', () => { ri = (ri + 1) % rates.length; vid.playbackRate = rates[ri]; $('vRate').textContent = `Speed ${rates[ri]}×`; });

const nearest = (arr, j, idx) => { // nearest frame (within 8) that has a box
  for (let d = 0; d <= 8; d++) for (const s of [j - d, j + d]) if (arr[s] && arr[s][idx]) return arr[s][idx];
  return null;
};
/** Speed of a car in the locked video at frame j, in real m/s. Car: rear edge (its front crumples). Target: front edge
 *  (its rear is hidden behind the car at contact), unless the front is cut by the frame edge. */
function videoSpeed(j, idx) {
  // least-squares slope of the edge position over ±6 frames: at ×8 slow motion 1 px of jitter is ~8 km/h, so
  // a two-point difference is far too noisy
  // The fit never spans the impact (that would blend 'before' and 'after' into a speed neither car had), a parked
  // target reads 0 until it is hit, and a car that is pushed (or pushes a car that can move) never reads backwards:
  // in a rear-end hit nothing can roll back, so a negative reading is the crumple fooling the tracker.
  const tr = state.tracks, list = tr.frames, r = state.result, cut = (bx) => bx[2] >= tr.width - 6;
  const mov = r.engine.target.movable, jImp = Math.round(tr.impactOutS * tr.fps);
  if (idx === 2 && mov && j < jImp) return 0;
  const lo = j < jImp ? Math.max(0, j - 6) : Math.max(jImp, j - 6), hi = j < jImp ? Math.min(jImp - 1, j + 6) : Math.min(list.length - 1, j + 6);
  const pts = [];
  for (let i = lo; i <= hi; i++) {
    const bx = list[i] && list[i][idx]; if (!bx) continue;
    pts.push([i, bx, cut(bx)]);
  }
  if (pts.length < 4) return null;
  const e = idx === 2 && !pts.some((p) => p[2]) ? 2 : 0;
  const n = pts.length, mx = pts.reduce((s2, p) => s2 + p[0], 0) / n, my = pts.reduce((s2, p) => s2 + p[1][e], 0) / n;
  let num = 0, den = 0; for (const p of pts) { num += (p[0] - mx) * (p[1][e] - my); den += (p[0] - mx) ** 2; }
  let v = (num / (den || 1)) * tr.fps / r.measured.pxPerM * tr.slowMo;
  if (mov) v = Math.max(0, v);
  return Math.abs(v) < 3 / KMH_PER_MS ? 0 : v;
}
const engT = (tv) => { const tr = state.tracks; return state.result.engine.timeline.tImpactS + (tv - tr.impactOutS) / tr.slowMo; };
/** Engine state at engine time te, plus the contact force from the car's deceleration. */
function engineAt(te) {
  const e = state.result.engine, tl = e.timeline, st = stateAt(tl, te), h = 0.006;
  const dv = (stateAt(tl, te + h).carMs - stateAt(tl, te - h).carMs) / (2 * h);
  const mc = e.car.massKg, mt = e.target.massKg, movable = e.target.movable;
  const force = Math.abs(dv) * mc;
  const pc = mc * st.carMs, pt = movable ? mt * st.tgtMs : 0;
  const kc = 0.5 * mc * st.carMs ** 2, kt = movable ? 0.5 * mt * st.tgtMs ** 2 : 0;
  return { ...st, force, g: Math.abs(dv) / 9.81, pc, pt, kc, kt };
}
const kN = (n) => (n >= 1000 ? `${(n / 1000).toFixed(0)}` : (n / 1000).toFixed(1));
function fillCrashStats() {
  const r = state.result, e = r.engine, w = r.warp, mov = e.target.movable;
  const u = (x, unit) => `${x}<span class="u">${unit}</span>`;
  $('xWho').textContent = `${e.car.name} → ${e.target.name}`;
  $('xIn').innerHTML = u(Math.round(kmh(e.v1Ms)), 'km/h');
  $('xDt').innerHTML = u(Math.round(e.contactS * 1000), 'ms');
  $('xCar').innerHTML = u(kmh(e.v1AfterMs).toFixed(0), 'km/h');
  $('xTgtK').textContent = mov ? 'Target after' : 'Crush depth';
  $('xTgt').innerHTML = mov ? u(kmh(e.v2AfterMs).toFixed(0), 'km/h') : u(Math.round(e.maxCrushM * 100), 'cm');
  $('xJ').innerHTML = u(group(e.impulseNs), 'N·s');
  $('xF').innerHTML = `${u(kN(e.avgForceN), 'kN')} <span class="u">· ${e.avgG.toFixed(1)} g</span>`;
  $('xP').innerHTML = mov ? u('conserved', '') : u('→ barrier', '');
  $('xE').innerHTML = u(Math.round(e.energyLostPct), '%');
  const row = (k, vv, ee) => (vv == null ? '' : `${k} <b>${fmtKmh(vv)}</b> <span style="color:var(--dim)">vs engine ${fmtKmh(ee)}</span><br>`);
  const close = (vv, ee) => vv != null && Math.abs(vv - ee) <= Math.max(1.5, 0.25 * Math.abs(ee));
  const okAfter = close(w.locked.carAfterMs, e.v1AfterMs) && (!mov || close(w.locked.targetAfterMs, e.v2AfterMs));
  $('xCheck').innerHTML = `<span style="color:var(--dim)">In the video:</span><br>`
    + row('approach', w.locked.approachMs, e.v1Ms) + row('car after', w.locked.carAfterMs, e.v1AfterMs) + (mov ? row('target after', w.locked.targetAfterMs, e.v2AfterMs) : '')
    + (okAfter ? '<span style="color:var(--ball)">PAN matches the physics after impact too</span>'
      : '<span style="color:var(--pan)">Approach is locked; after impact PAN drifts from the physics</span>');
}
function drawCrashGraph(teNow, list) {
  const r = state.result, e = r.engine, tr = state.tracks, mov = e.target.movable;
  const vd = vid.duration || (list.length / tr.fps);
  const t0 = engT(0), t1 = engT(vd), W = 300, H = 120, pl = 6, pr = 6, pt = 12, pb = 14, N = 90;
  const rows = []; for (let i = 0; i <= N; i++) rows.push(engineAt(t0 + (t1 - t0) * i / N));
  const dots = [];
  for (let j = 0; j < list.length; j += 2) {
    const te = engT(j / tr.fps), c = videoSpeed(j, 1), g = mov ? videoSpeed(j, 2) : null;
    if (c != null) dots.push([te, kmh(c), COL.car]); if (g != null) dots.push([te, kmh(g), COL.tgt]);
  }
  const vmax = Math.max(10, ...rows.map((x) => kmh(Math.max(x.carMs, x.tgtMs))), ...dots.map((d) => d[1])) * 1.1;
  const fmax = Math.max(1, ...rows.map((x) => x.force));
  const X = (te) => pl + (W - pl - pr) * (te - t0) / (t1 - t0), Y = (v) => pt + (H - pt - pb) * (1 - v / vmax);
  const YF = (f) => H - pb - (H - pt - pb) * 0.85 * f / fmax;
  const line = (f) => rows.map((x, i) => `${i ? 'L' : 'M'}${X(t0 + (t1 - t0) * i / N).toFixed(1)},${f(x).toFixed(1)}`).join('');
  const fArea = `${line((x) => YF(x.force))}L${X(t1)},${H - pb}L${X(t0)},${H - pb}Z`;
  const ti = e.timeline.tImpactS, cur = engineAt(teNow), fs = (x) => x.toFixed(1);
  $('xG').innerHTML = `
    <path d="${fArea}" fill="rgba(255,93,108,.22)" stroke="${COL.force}" stroke-width="1" vector-effect="non-scaling-stroke"/>
    <line x1="${X(ti)}" x2="${X(ti)}" y1="${pt}" y2="${H - pb}" stroke="#2a323c" stroke-dasharray="3 3"/>
    <text x="${X(ti) + 3}" y="${H - 3}" fill="#7d8a98" font-size="9" font-family="ui-monospace,monospace">impact</text>
    <path d="${line((x) => Y(kmh(x.carMs)))}" fill="none" stroke="${COL.car}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    ${mov ? `<path d="${line((x) => Y(kmh(x.tgtMs)))}" fill="none" stroke="${COL.tgt}" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ''}
    ${dots.map((d) => `<circle cx="${fs(X(d[0]))}" cy="${fs(Y(d[1]))}" r="1.8" fill="${d[2]}" opacity=".75"/>`).join('')}
    <line x1="${X(teNow)}" x2="${X(teNow)}" y1="${pt}" y2="${H - pb}" stroke="#fff" stroke-width="1" opacity=".55" vector-effect="non-scaling-stroke"/>
    <text x="${pl + 2}" y="${pt - 2}" fill="${COL.car}" font-size="9" font-family="ui-monospace,monospace">engine: car ${kmh(cur.carMs).toFixed(0)}</text>
    ${mov ? `<text x="${pl + 82}" y="${pt - 2}" fill="${COL.tgt}" font-size="9" font-family="ui-monospace,monospace">target ${kmh(cur.tgtMs).toFixed(0)}</text>` : ''}
    <text x="${pl + 152}" y="${pt - 2}" fill="${COL.force}" font-size="9" font-family="ui-monospace,monospace">force ${kN(cur.force)} kN</text>
`;
}

function drawOverlay() {
  requestAnimationFrame(drawOverlay);
  if ($('player').hidden || !state.result || !state.tracks) return;
  if (vid.clientWidth && (ov.style.width !== `${vid.clientWidth}px` || ov.style.height !== `${vid.clientHeight}px`)) {
    ov.style.width = `${vid.clientWidth}px`; ov.style.height = `${vid.clientHeight}px`;
  }
  const r = state.result, tr = state.tracks, e = r.engine, ctx = octx, mov = e.target.movable;
  const list = tr.frames, tv = vid.currentTime || 0, fps = tr.fps;
  const j = clamp(Math.floor(tv * fps + 1e-3), 0, list.length - 1);
  const te = engT(tv), now = engineAt(te);
  ctx.clearRect(0, 0, ov.width, ov.height);

  const lbl = (text, x, y, color, align = 'left') => {
    if (crashQuiz && /\d/.test(text)) return; // quiz mode: no numbers on the video
    ctx.font = '700 22px ui-monospace, SF Mono, Menlo, monospace';
    const w = ctx.measureText(text).width, x0 = align === 'right' ? x - w : x;
    ctx.fillStyle = 'rgba(7,9,12,.75)'; ctx.fillRect(x0 - 6, y - 21, w + 12, 28);
    ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.fillText(text, x0, y);
  };
  const brackets = (b, color) => { // corner marks hugging the car (like the ring around the ball)
    const [x0, y0, x1, y1] = b, L = Math.min(26, (x1 - x0) / 4, (y1 - y0) / 2);
    ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 3.5; ctx.lineCap = 'round'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 4;
    ctx.beginPath();
    for (const [x, y, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { ctx.moveTo(x + dx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * L); }
    ctx.stroke(); ctx.restore();
  };
  const trail = (idx, color) => { // dashed line on the floor behind the car, from where it started to where it is now
    const pts = [];
    for (let i = 0; i <= j; i++) { const b = list[i] && list[i][idx]; if (b) pts.push([(b[0] + b[2]) / 2, b[3] + 10]); }
    if (pts.length < 2 || Math.abs(pts[pts.length - 1][0] - pts[0][0]) < 6) return;
    ctx.save(); ctx.setLineDash([12, 9]); ctx.lineWidth = 3.5; ctx.strokeStyle = color; ctx.globalAlpha = 0.9;
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); ctx.restore();
  };
  const speedArrow = (b, v, color) => { // from the car's nose, length = its speed in this video
    const y = b[1] - 24, x = (b[0] + b[2]) / 2, L = clamp(kmh(v) * 3.2, -300, 300);
    ctx.save(); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 4;
    if (Math.abs(L) > 14) {
      const d = Math.sign(L);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + L - d * 14, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + L, y); ctx.lineTo(x + L - d * 18, y - 10); ctx.lineTo(x + L - d * 18, y + 10); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
    lbl(`${fmtKmh(v)}`, x, y - 16, '#fff');
  };
  const carBox = nearest(list, j, 1), tgtBox = nearest(list, j, 2);
  trail(1, COL.car); if (mov) trail(2, COL.tgt);
  if (carBox) { brackets(carBox, '#fff'); const v = videoSpeed(j, 1); if (v != null) speedArrow(carBox, v, COL.car); }
  const hit = j >= Math.round(tr.impactOutS * fps); // the target is parked until the hit: no arrow before it
  if (tgtBox) { brackets(tgtBox, mov ? 'rgba(255,255,255,.85)' : 'rgba(255,255,255,.5)'); if (mov && hit) { const v = videoSpeed(j, 2); if (v != null) speedArrow(tgtBox, v, COL.tgt); } }
  // impact flash + force at the contact point while they touch
  const jImp = clamp(Math.round(tr.impactOutS * fps), 0, list.length - 1), carAtImp = nearest(list, jImp, 1);
  const since = tv - tr.impactOutS;
  if (since >= -0.02 && since < 0.6 && carAtImp) {
    const a = clamp(1 - since / 0.6, 0, 1), fx = carAtImp[2], fy = (carAtImp[1] + carAtImp[3]) / 2, rr = 40 + 160 * (1 - a);
    const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, rr);
    g.addColorStop(0, `rgba(255,245,215,${0.85 * a})`); g.addColorStop(0.35, `rgba(255,93,108,${0.5 * a})`); g.addColorStop(1, 'rgba(255,93,108,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(fx, fy, rr, 0, Math.PI * 2); ctx.fill();
    lbl(`impact · ${kN(e.peakForceN)} kN peak · ${e.peakG.toFixed(1)} g`, fx - 170, carAtImp[3] + 56, COL.force);
  }

  // side panel: live tiles, bars, graph
  const pTot = Math.max(1, e.before.totalMomentumNs), kTot = Math.max(1, e.before.totalKeJ);
  $('lT').textContent = `${te - e.timeline.tImpactS >= 0 ? '+' : ''}${((te - e.timeline.tImpactS) * 1000).toFixed(0)} ms`;
  const vc = videoSpeed(j, 1), vt = mov ? (hit ? videoSpeed(j, 2) : 0) : null;
  // the same speeds as the labels on the video (what the cars do in it), the engine's underneath
  $('lCar').innerHTML = `${vc == null ? '–' : fmtKmh(vc)}<div class="e">engine ${fmtKmh(now.carMs)}</div>`;
  $('lTgt').innerHTML = mov ? `${vt == null ? '–' : fmtKmh(vt)}<div class="e">engine ${fmtKmh(now.tgtMs)}</div>` : '–';
  $('lF').textContent = `${kN(now.force)} kN`;
  $('lG').textContent = `${now.g.toFixed(1)} g`;
  $('lE').textContent = `${Math.round((now.kc + now.kt) / 1000)} kJ`;
  const pct = (x, tot) => `${clamp(100 * x / tot, 0, 100).toFixed(1)}%`;
  $('bPc').style.width = pct(Math.max(0, now.pc), pTot); $('bPt').style.width = pct(Math.max(0, now.pt), pTot);
  $('bEc').style.width = pct(now.kc, kTot); $('bEt').style.width = pct(now.kt, kTot);
  $('bEl').style.width = pct(Math.max(0, kTot - now.kc - now.kt), kTot);
  const during = te >= e.timeline.tImpactS && te <= e.timeline.contactEndS;
  $('xNote').innerHTML = (te < e.timeline.tImpactS
    ? `All the momentum is in the car. Energy: ${Math.round(e.before.totalKeJ / 1000)} kJ of motion.`
    : during ? `<b>Contact.</b> ${kN(now.force)} kN pushes the cars apart for ${Math.round(e.contactS * 1000)} ms: that push is the impulse, ${group(e.impulseNs)} N·s.`
      : mov ? `Momentum is shared but the total stays the same (bar length). ${Math.round(e.energyLostPct)}% of the energy went into crumpling metal (red stripes).`
        : `The barrier stops the car: ${Math.round(e.energyLostPct)}% of its energy crushed the front.`)
;
  drawCrashGraph(te, list);
  $('vPlay').textContent = vid.paused ? (vid.ended ? '↺ Replay' : '▶ Play') : '❚❚ Pause';
  if (vid.duration && document.activeElement !== $('vScrub')) $('vScrub').value = Math.round((tv / vid.duration) * 1000);
}
{ // drag the graph to scrub
  const g = $('xG');
  const at = (ev) => { const r = g.getBoundingClientRect(); if (!vid.duration) return; vid.pause(); vid.currentTime = clamp((ev.clientX - r.left - r.width * 6 / 300) / (r.width * 288 / 300), 0, 1) * vid.duration; };
  g.addEventListener('pointerdown', (ev) => { g.setPointerCapture(ev.pointerId); at(ev); });
  g.addEventListener('pointermove', (ev) => { if (ev.buttons) at(ev); });
}

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
  const playerOn = !$('player').hidden;
  if (e.key === ' ' && tag !== 'BUTTON') { e.preventDefault(); if (playerOn) togglePlay(); else $('sPlay').click(); }
  else if (e.key === 'r' || e.key === 'R') { if (!playerOn) playSim(true); }
  else if (e.key === 'Escape' && playerOn) closePlayer();
  else if ((e.key === 'v' || e.key === 'V') && state.result && !playerOn) openPlayer();
});

$('pForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('pIn').value.trim();
  if (v === '' || !Number.isFinite(+v)) { $('pIn').focus(); $('pRes').innerHTML = '<span class="hint">Type a number first (e.g. 20), or skip.</span>'; return; }
  lockPrediction(Math.round(+v));
});
$('pSkip').addEventListener('click', () => lockPrediction(null));

// ---------- start ----------
buildChips();
recompute();
new ResizeObserver(() => draw()).observe(sim);
requestAnimationFrame(frameSim);
requestAnimationFrame(drawOverlay);
// ?job=<id> reopens a finished render (handy for demos)
const qs = new URLSearchParams(location.search);
if (qs.get('job')) {
  fetch(`/api/jobs/${qs.get('job')}`).then((r) => r.json()).then(async (job) => {
    if (job.status !== 'done') return;
    const q = job.result.request;
    Object.assign(state, { car: q.car, target: q.target, speedKmh: q.speedKmh });
    $('speed').value = q.speedKmh; recompute(); lockPrediction(null);
    $('job').hidden = false; drawJob(job);
    state.tracks = await (await fetch(job.result.tracks)).json();
    state.result = job.result; showResultNotes(job.result); openPlayer('locked');
  }).catch(() => {});
}
