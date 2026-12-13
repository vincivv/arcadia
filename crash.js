// Crash lab page: pick a car, a speed and a target; the engine (crash-core.js) computes the crash instantly and
// draws it; the student predicts the car's speed right after impact; PAN renders the crash test and our server
// locks its timing to the engine. Every number on screen is the engine's; PAN supplies the picture.
import { CARS, TARGETS, planClip, stateAt, KMH_PER_MS } from './crash-core.js';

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
  if (guess == null) { $('pRes').innerHTML = `The car leaves the impact at <b>${fmtKmh(e.v1AfterMs)}</b>. ${why(e)}`; draw(); return; }
  state.guessKmh = guess;
  const truth = kmh(e.v1AfterMs), off = Math.abs(guess - truth);
  const cls = off <= 3 ? 'good' : off <= 10 ? 'meh' : 'bad';
  const verdict = off <= 3 ? 'Spot on!' : off <= 10 ? 'Close.' : 'Not quite.';
  $('pRes').innerHTML = `<span class="${cls}">${verdict}</span> You said <b>${guess} km/h</b>; the engine says <b>${fmtKmh(e.v1AfterMs)}</b> (off by ${off.toFixed(off < 10 ? 1 : 0)}).<div class="hint">${why(e)}</div>`;
  draw();
}
function why(e) {
  if (!e.target.movable) return `The barrier can't move, so the car's momentum is taken by the ground. With restitution e = ${e.restitution}, the car bounces back at e × ${fmtKmh(e.v1Ms)}.`;
  const m1 = e.car.massKg, m2 = e.target.massKg;
  return `Momentum is shared: ${group(m1)} kg × ${fmtKmh(e.v1Ms)} = car + ${e.target.name.toLowerCase()} afterwards. The ${m2 > m1 ? 'heavier' : 'lighter'} the target (${group(m2)} kg here), the ${m2 > m1 ? 'more' : 'less'} the car slows.`;
}

// ---------- result cards ----------
function fillCards() {
  const e = state.plan.engine, b = e.before, a = e.after, movable = e.target.movable;
  $('cards').classList.toggle('locked', !state.revealed);
  $('cP').innerHTML = movable ? `conserved <small>✓</small>` : `→ ground`;
  $('cP2').innerHTML = `<div><span>car</span> ${group(b.carMomentumNs)} → ${group(a.carMomentumNs)}</div>`
    + `<div><span>${movable ? 'target' : 'ground'}</span> 0 → ${group(movable ? a.targetMomentumNs : b.totalMomentumNs - a.carMomentumNs)}</div>`;
  $('cPx').innerHTML = movable
    ? `In kg·m/s. The total stays <b>${group(b.totalMomentumNs)}</b>: what the car loses, the ${esc(e.target.name.toLowerCase())} gains.`
    : `In kg·m/s. The barrier is bolted down, so the Earth takes the car's momentum (and then some, because the car bounces back).`;
  $('cJ').innerHTML = `${group(e.impulseNs)}<small>N·s</small>`;
  $('cJx').innerHTML = `The car's change in momentum, m·Δv = ${group(e.car.massKg)} kg × ${(e.v1Ms - e.v1AfterMs).toFixed(1)} m/s. The ${movable ? 'target gets' : 'barrier gets'} the same push the other way.`;
  $('cF').innerHTML = `${(e.avgForceN / 1000).toFixed(0)}<small>kN</small> · ${e.avgG.toFixed(1)}<small>g</small>`;
  $('cFx').innerHTML = `Impulse ÷ contact time (<b>${(e.contactS * 1000).toFixed(0)} ms</b>, crumple ${e.maxCrushM.toFixed(2)} m). Peak ≈ ${e.peakG.toFixed(0)} g. ${e.avgG > 15 ? 'Seatbelts and airbags spread this over the body.' : 'A softer target stretches the time, so the force drops.'}`;
  $('cE').innerHTML = `${(e.energyLostJ / 1000).toFixed(0)}<small>kJ</small> · ${e.energyLostPct.toFixed(0)}<small>%</small>`;
  $('cEx').innerHTML = `Kinetic energy turned into bent metal, heat and sound: ${(b.totalKeJ / 1000).toFixed(0)} kJ before, ${(a.totalKeJ / 1000).toFixed(0)} kJ after. Momentum is kept; motion energy is not.`;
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
  $('job').hidden = false; $('honest').hidden = true; $('takes').hidden = true;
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
    go.disabled = false; go.textContent = '▶ Render crash test with PAN';
  }
}
$('go').addEventListener('click', render);

function showResultNotes(r) {
  const m = r.measured, w = r.warp, e = r.engine, k = r.plan.slowMo;
  const k2 = (ms) => (ms == null ? '–' : fmtKmh(ms));
  const tgt = e.target.movable;
  $('honest').hidden = false;
  $('honest').innerHTML = `<b>What PAN rendered vs what the engine computed.</b> PAN put the impact at <b>${m.impactS.toFixed(2)} s</b> (asked ${r.plan.impactPanS} s). `
    + `Read as ×${k} slow motion, its car approached at <b>${k2(w.raw.approachMs)}</b> (engine ${k2(e.v1Ms)}) and left the impact at <b>${k2(w.raw.carAfterMs)}</b> (engine ${k2(e.v1AfterMs)})`
    + (tgt ? `; the ${esc(e.target.name.toLowerCase())} moved off at <b>${k2(w.raw.targetAfterMs)}</b> (engine ${k2(e.v2AfterMs)}).` : '.')
    + ` We retimed the clip ×${w.preFactor.toFixed(2)} before the impact and ×${w.postFactor.toFixed(2)} after it, shown at ×${w.slowMo} slow motion: `
    + `the time-locked car now approaches at ${k2(w.locked.approachMs)} and leaves at ${k2(w.locked.carAfterMs)}${tgt ? `, the target at ${k2(w.locked.targetAfterMs)}` : ''}. `
    + `Retiming can't fix PAN's momentum split, so the numbers on screen are always the engine's.`;
  const rows = r.seeds.map((s) => `<tr class="${s.take === r.pick ? 'pick' : ''}"><td>${s.take === r.pick ? '▶ ' : ''}take ${s.take}</td>`
    + (s.ok ? `<td>${s.impactS.toFixed(2)} s</td><td>${(s.impactS - r.plan.impactPanS >= 0 ? '+' : '') + (s.impactS - r.plan.impactPanS).toFixed(2)}</td><td>${s.score.toFixed(2)}</td>`
      : `<td colspan="3">${esc((s.error || 'failed').slice(0, 40))}</td>`) + '</tr>').join('');
  $('takes').innerHTML = `<tr><th>PAN take</th><th>impact</th><th>vs asked</th><th>score</th></tr>${rows}`;
  $('takes').hidden = false;
}

// ---------- PAN player with overlays ----------
const vid = $('vid'), ov = $('ov'), octx = ov.getContext('2d');
function openPlayer(mode) {
  if (!state.result) return;
  $('player').hidden = false; $('showVideo').hidden = false;
  pauseSim();
  setMode(mode || state.mode);
}
function closePlayer() { $('player').hidden = true; vid.pause(); }
function setMode(mode) {
  state.mode = mode;
  $('mLocked').classList.toggle('on', mode === 'locked'); $('mRaw').classList.toggle('on', mode === 'raw');
  $('mLocked').setAttribute('aria-pressed', mode === 'locked'); $('mRaw').setAttribute('aria-pressed', mode === 'raw');
  const src = mode === 'locked' ? state.result.video : state.result.raw;
  if (!vid.src.endsWith(src)) { vid.src = src; vid.load(); }
  vid.loop = true;
  vid.play().catch(() => {});
  ov.width = state.tracks.width; ov.height = state.tracks.height;
  const w = state.result.warp;
  $('vTag').innerHTML = mode === 'locked' ? `<i>PAN</i> · time-locked to the engine · ×${w.slowMo} slow motion` : `<i>PAN</i> · raw, exactly as generated`;
  $('vLegend').innerHTML = `<span><b style="background:var(--model)"></b>engine speed</span>${mode === 'raw' ? '<span><b style="background:var(--pan)"></b>PAN measured</span>' : ''}<span><i style="color:#e8edf2"></i>where the engine puts it</span>`;
}
$('mLocked').addEventListener('click', () => setMode('locked'));
$('mRaw').addEventListener('click', () => setMode('raw'));
$('closeVid').addEventListener('click', closePlayer);
$('showVideo').addEventListener('click', () => openPlayer());
$('vPlay').addEventListener('click', () => (vid.paused ? vid.play() : vid.pause()));
vid.addEventListener('play', () => { $('vPlay').textContent = '❚❚ Pause'; });
vid.addEventListener('pause', () => { $('vPlay').textContent = '▶ Play'; });
$('vScrub').addEventListener('input', () => { if (vid.duration) vid.currentTime = (+$('vScrub').value / 1000) * vid.duration; });
for (const b of document.querySelectorAll('.player .bar [data-rate]')) {
  b.addEventListener('click', () => {
    vid.playbackRate = +b.dataset.rate;
    for (const x of document.querySelectorAll('.player .bar [data-rate]')) x.classList.toggle('on', x === b);
  });
}

const nearest = (arr, j, idx) => { // nearest frame (within 8) that has a box
  for (let d = 0; d <= 8; d++) for (const s of [j - d, j + d]) if (arr[s] && arr[s][idx]) return arr[s][idx];
  return null;
};
/** PAN's own speed of an object in the raw clip (real m/s, assuming the planned slow motion). */
function panSpeed(raw, j, idx, rear) {
  const a = nearest(raw, Math.max(0, j - 3), idx), b = nearest(raw, Math.min(raw.length - 1, j + 3), idx);
  if (!a || !b) return null;
  const pick = (bx) => (rear ? bx[0] : (bx[0] + bx[2]) / 2);
  const r = state.result, frames = Math.min(raw.length - 1, j + 3) - Math.max(0, j - 3);
  return ((pick(b) - pick(a)) / frames) * r.fps / r.measured.pxPerM * r.plan.slowMo;
}

function drawOverlay() {
  requestAnimationFrame(drawOverlay);
  if ($('player').hidden || !state.result || !state.tracks) return;
  // keep the canvas exactly over the video picture
  if (vid.clientWidth && (ov.style.width !== `${vid.clientWidth}px` || ov.style.height !== `${vid.clientHeight}px`)) {
    ov.style.width = `${vid.clientWidth}px`; ov.style.height = `${vid.clientHeight}px`;
  }
  const r = state.result, tr = state.tracks, e = r.engine, tl = e.timeline, ctx = octx;
  const locked = state.mode === 'locked';
  const list = locked ? tr.frames : tr.raw;
  const tv = vid.currentTime || 0, fps = tr.fps;
  const j = clamp(Math.floor(tv * fps + 1e-3), 0, list.length - 1);
  const impactV = locked ? tr.impactOutS : tr.impactRawS;
  const k = locked ? tr.slowMo : r.plan.slowMo;
  const te = tl.tImpactS + (tv - impactV) / k; // engine time shown by this video frame
  const st = stateAt(tl, te);
  const ppm = r.measured.pxPerM;
  ctx.clearRect(0, 0, ov.width, ov.height);

  const carBox = nearest(list, j, 1), tgtBox = nearest(list, j, 2);
  // engine ghosts, anchored where the car's front was at the impact frame
  const jImp = clamp(Math.round(impactV * fps), 0, list.length - 1);
  const carAtImp = nearest(list, jImp, 1);
  if (carAtImp) {
    const X0 = carAtImp[2], y0 = carAtImp[1], y1 = carAtImp[3];
    const xm = (m) => X0 + m * ppm;
    ctx.save(); ctx.setLineDash([10, 7]); ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(232,237,242,.75)';
    const crush = Math.max(0, st.carFrontM - st.tgtRearM);
    ctx.strokeRect(xm(st.carFrontM - e.car.lengthM), y0, (e.car.lengthM - crush) * ppm, y1 - y0);
    if (e.target.movable) {
      const tb0 = nearest(list, jImp, 2);
      const ty0 = tb0 ? tb0[1] : y0, ty1 = tb0 ? tb0[3] : y1;
      ctx.strokeStyle = 'rgba(232,237,242,.5)';
      ctx.strokeRect(xm(st.tgtRearM), ty0, e.target.lengthM * ppm, ty1 - ty0);
    }
    ctx.restore();
  }
  // velocity arrows anchored on the tracked boxes: engine speed always, PAN's measured speed in raw mode
  const scale = 4.2; // px per km/h
  const drawArrow = (x, y, v, color, label, dashed) => {
    ctx.save();
    const L = clamp(kmh(v) * scale, -340, 340), dir = Math.sign(L) || 1, A = Math.abs(L);
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 6; ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 6;
    if (dashed) ctx.setLineDash([12, 9]);
    if (A > 10) {
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dir * (A - 16), y); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(x + dir * A, y); ctx.lineTo(x + dir * (A - 20), y - 11); ctx.lineTo(x + dir * (A - 20), y + 11); ctx.closePath(); ctx.fill();
    } else { ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); }
    ctx.font = '700 24px ui-monospace, Menlo, monospace'; ctx.textAlign = dir > 0 ? 'left' : 'right'; ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#fff'; ctx.fillText(label, x, y - 12);
    ctx.restore();
  };
  if (carBox) {
    const cx = (carBox[0] + carBox[2]) / 2, cy = carBox[1] - 30;
    drawArrow(cx - 40, cy, st.carMs, '#3be8ff', `${fmtKmh(st.carMs)}`);
    if (!locked) { const v = panSpeed(tr.raw, j, 1, true); if (v != null) drawArrow(cx - 40, cy - 56, v, '#ff9f43', `PAN ${fmtKmh(v)}`, true); }
  }
  if (e.target.movable && tgtBox) {
    const tx = (tgtBox[0] + tgtBox[2]) / 2, ty = tgtBox[1] - 30;
    drawArrow(tx - 40, ty, st.tgtMs, '#3be8ff', `${fmtKmh(st.tgtMs)}`);
    if (!locked) { const v = panSpeed(tr.raw, j, 2, false); if (v != null) drawArrow(tx - 40, ty - 56, v, '#ff9f43', `PAN ${fmtKmh(v)}`, true); }
  }
  // impact flash at the contact point
  const since = tv - impactV;
  if (since >= -0.02 && since < 0.5 && carAtImp) {
    const a = clamp(1 - since / 0.5, 0, 1);
    const fx = carAtImp[2], fy = (carAtImp[1] + carAtImp[3]) / 2, rr = 40 + 160 * (1 - a);
    const g = ctx.createRadialGradient(fx, fy, 0, fx, fy, rr);
    g.addColorStop(0, `rgba(255,245,215,${0.9 * a})`); g.addColorStop(0.35, `rgba(255,159,67,${0.55 * a})`); g.addColorStop(1, 'rgba(255,159,67,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(fx, fy, rr, 0, Math.PI * 2); ctx.fill();
    ctx.font = '800 30px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillText(`IMPACT · ${e.avgG.toFixed(1)} g`, fx, carAtImp[3] + 52);
  }
  momentumPanel(ctx, 16, 110, 430, e, te, 1.6);

  // HUD and verdict
  $('hud').innerHTML = `<span>crash time</span><span>${te.toFixed(3)} s</span><span>car</span><span>${fmtKmh(st.carMs)}</span>`
    + (e.target.movable ? `<span>target</span><span>${fmtKmh(st.tgtMs)}</span>` : '')
    + `<span>slow motion</span><span>×${k}</span>` + (locked ? `<span>retime</span><span>×${tr.a.toFixed(2)} / ×${tr.b.toFixed(2)}</span>` : '');
  const w = r.warp;
  $('verdict').innerHTML = locked
    ? `<b>Time-locked.</b> Car approach ${fmtKmh(w.locked.approachMs)} (engine ${fmtKmh(w.engine.approachMs)}), after impact ${w.locked.carAfterMs == null ? '–' : fmtKmh(w.locked.carAfterMs)} (engine ${fmtKmh(w.engine.carAfterMs)}).`
    : `<b style="color:var(--pan)">PAN raw.</b> PAN's own speeds (orange) vs the engine (blue). Impact at ${r.measured.impactS.toFixed(2)} s, asked ${r.plan.impactPanS} s.`;
  $('vTime').textContent = `${tv.toFixed(2)} s`;
  if (vid.duration && document.activeElement !== $('vScrub')) $('vScrub').value = Math.round((tv / vid.duration) * 1000);
}

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
  const playerOn = !$('player').hidden;
  if (e.key === ' ' && tag !== 'BUTTON') { e.preventDefault(); if (playerOn) $('vPlay').click(); else $('sPlay').click(); }
  else if (e.key === 'r' || e.key === 'R') { if (!playerOn) playSim(true); }
  else if ((e.key === 't' || e.key === 'T') && playerOn) setMode(state.mode === 'locked' ? 'raw' : 'locked');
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
