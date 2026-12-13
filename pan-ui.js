// Browser side of the PAN pipeline, shared by every page: start a job, show its stages, and play the result
// with the engine's trajectory and numbers drawn on top.

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST a job and follow it, drawing its stages into listEl (a .job element). Resolves with the result. */
export async function runJob(url, body, listEl, onStage) {
  listEl.hidden = false;
  listEl.innerHTML = '<ol><li class="now">Sending…</li></ol>';
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let job = await res.json();
  if (!res.ok) throw new Error(job.error || `server said ${res.status}`);
  for (;;) {
    drawStages(listEl, job);
    onStage?.(job);
    if (job.status === 'done') return job.result;
    if (job.status === 'error') throw new Error(job.error || 'job failed');
    await sleep(800);
    const r = await fetch(`/api/jobs/${job.id}`);
    if (r.ok) job = await r.json();
  }
}

export function drawStages(el, job) {
  const i = job.status === 'done' ? job.stages.length : job.stages.indexOf(job.stage);
  el.innerHTML = '<ol>' + job.stages.map((s, k) => {
    const cls = k < i ? 'ok' : k === i && job.status === 'running' ? 'now' : '';
    const t = job.timings?.[s] != null ? `${job.timings[s]} s` : k === i && job.status === 'running' ? `${Math.max(0, job.seconds - Object.values(job.timings || {}).reduce((a, b) => a + b, 0)).toFixed(0)} s` : '';
    const detail = k === i && job.detail ? ` <span style="color:var(--dim)">· ${esc(job.detail)}</span>` : '';
    return `<li class="${cls}"><span>${esc(s)}${detail}</span><span class="t">${t}</span></li>`;
  }).join('') + '</ol>' + (job.status === 'done' ? `<div class="panNote">Done in <b>${job.seconds} s</b>.</div>` : '');
}
export function showError(el, err) {
  el.hidden = false;
  el.insertAdjacentHTML('beforeend', `<div class="err">${esc(err.message || String(err))}</div>`);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Paint a swapped object over the ball in the starting photo, so PAN starts with it in the hand.
 * ctx in PAN pixels; r = radius in px.
 */
export function drawObject(ctx, kind, x, y, r) {
  ctx.save();
  if (kind === 'basketball') {
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
    g.addColorStop(0, '#ffa04a'); g.addColorStop(0.7, '#e8681a'); g.addColorStop(1, '#a8420c');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(25,12,5,.85)'; ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip();
    ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x - r * 1.05, y, r * 0.75, r * 1.1, 0, -Math.PI / 2, Math.PI / 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x + r * 1.05, y, r * 0.75, r * 1.1, 0, Math.PI / 2, Math.PI * 1.5); ctx.stroke();
  } else if (kind === 'bowling') {
    const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.05, x, y, r);
    g.addColorStop(0, '#5a5f6a'); g.addColorStop(0.25, '#1b1d22'); g.addColorStop(1, '#050506');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#000';
    for (const [dx, dy, s] of [[-0.22, -0.3, 0.12], [0.12, -0.36, 0.12], [-0.02, 0.02, 0.15]]) {
      ctx.beginPath(); ctx.arc(x + dx * r, y + dy * r, s * r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.beginPath(); ctx.ellipse(x - r * 0.45, y - r * 0.5, r * 0.18, r * 0.09, -0.6, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'tennis') {
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
    g.addColorStop(0, '#eaff7a'); g.addColorStop(1, '#9fd61c');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

/**
 * A result player that covers `host` (position: relative). result = the what-if job result.
 * Shows the locked video (or PAN's raw version), the engine's arc and live numbers.
 */
import { createProblemPanel, snapshotStack } from './problem-ui.js';

export function createPlayer(host, { onClose, side = document.querySelector('#app > aside') } = {}) {
  const el = document.createElement('div');
  el.className = 'player'; el.hidden = true;
  el.innerHTML = `
    <div class="screen">
      <video playsinline muted preload="auto"></video>
      <canvas class="overlay"></canvas>
      <div class="tag"><i>PAN</i> · physics-locked</div>
      <button class="close" title="Back (Esc)">✕ Back</button>
    </div>`;
  // the right-hand panel while a result is open: same blocks as Throw it (Last throw, Replay)
  const ps = document.createElement('div');
  ps.className = 'pside'; ps.hidden = true;
  ps.innerHTML = `
    <section class="sec">
      <h3>This throw <span class="aux" data-a="world"></span></h3>
      <div class="tiles stats">
        <div><div class="k">Launch speed</div><div class="v mono" data-a="sSpeed">–</div></div>
        <div><div class="k">Launch angle</div><div class="v mono" data-a="sAngle">–</div></div>
        <div><div class="k">Peak height</div><div class="v mono" data-a="sApex">–</div></div>
        <div><div class="k">Distance</div><div class="v mono" data-a="sRange">–</div></div>
        <div><div class="k">Flight time</div><div class="v mono" data-a="sTime">–</div></div>
        <div><div class="k">Gravity</div><div class="v mono" data-a="sG">–</div></div>
        <div class="wide"><div class="k">Physics check</div><div class="v mono" data-a="sCheck" style="font-size:13px">–</div></div>
      </div>
    </section>
    <section class="sec">
      <h3>Replay <span class="aux">drag the graph</span></h3>
      <div class="exHead">
        <button data-a="play">▶ Replay</button>
        <input type="range" min="0" max="1000" value="0" data-a="seek" aria-label="Replay time">
      </div>
      <div class="tiles exGrid mono">
        <div><div class="k">Time</div><div class="v" data-a="eTime">–</div></div>
        <div><div class="k">Speed</div><div class="v" data-a="eSpd">–</div></div>
        <div><div class="k">Height</div><div class="v" data-a="eH">–</div></div>
        <div><div class="k">→ sideways</div><div class="v" data-a="eVx" style="color:var(--model)">–</div></div>
        <div><div class="k">↑ up/down</div><div class="v" data-a="eVy" style="color:var(--guess)">–</div></div>
        <div><div class="k">Gravity</div><div class="v" data-a="eG" style="color:var(--bad)">–</div></div>
      </div>
      <svg class="exG" data-a="graph" viewBox="0 0 300 120" preserveAspectRatio="none"></svg>
      <div class="note" data-a="note"></div>
      <div class="pbtns">
        <button data-a="rate" title="Playback speed">Speed 1×</button>
        <button data-a="arc" class="on" title="Draw the engine's trajectory">Arc</button>
        <a data-a="save" download="arcadia-whatif.mp4"><button>Save video</button></a>
      </div>
    </section>`;
  side?.prepend(ps);
  // Claude writes a problem about the video on screen, from the engine's numbers
  const prob = createProblemPanel({ mode: 'imagine', context: () => {
    if (!R?.engine) return null;
    const e = R.engine, v = R.verify || {};
    return { image: snapshotStack(video, cv), facts: {
      'what happened': 'a world model (PAN) filmed an imagined throw; the physics engine fixed the trajectory',
      object: e.object, world: e.world, 'gravity (m/s^2)': e.g,
      'launch speed (m/s)': e.speed, 'launch angle (deg above horizontal)': e.angleDeg,
      'release height above floor (m)': e.releaseHeightM,
      'peak height above release (m)': +(e.peakM - e.releaseHeightM).toFixed(2), 'peak height above floor (m)': e.peakM,
      'flight time (s)': e.flightS, 'horizontal distance (m)': e.rangeM,
      'same throw on Earth': `flight ${e.earth.flightS} s, distance ${e.earth.rangeM} m, peak ${e.earth.peakM} m above floor`,
      'gravity measured in the video (m/s^2)': v.gravity ?? null,
    }, checks: videoChecks() };
  }, quiz: (on, P) => { // hide numbers on the video and mark the moment the question is about
    quizOn = on; quizT = null;
    if (!on || !track) return;
    const P0 = track.path[0][0], tTop = track.apex?.[0], tLand = track.land?.[0];
    quizT = P.moment === 'top' ? tTop : P.moment === 'landing' ? tLand : P.moment === 'release' ? P0
      : P.moment === 'time' && P.moment_s > 0 ? Math.min(tLand ?? Infinity, P0 + P.moment_s) : null;
    video.pause();
    if (quizT != null) video.currentTime = quizT;
  } });
  // what the locked video itself shows (the ball's path in it), for "you calculated X, the video measured Y"
  function videoChecks() {
    if (!track?.path?.length) return {};
    const c = {}, add = (k, label, value, unit) => { if (value != null && Number.isFinite(value)) c[k] = { label, value, unit }; };
    const P = track.path, [t0, x0, y0] = P[0], ppm = track.ppm || 200;
    if (track.apex) {
      add('time_to_top', 'time from release to the top', track.apex[0] - t0, 's');
      add('peak_height', 'peak height above release', (y0 - track.apex[2]) / ppm, 'm');
      add('speed_at_top', 'speed at the top', stateAt(track.apex[0]).speed, 'm/s');
    }
    if (track.land) {
      add('flight_time', 'flight time', track.land[0] - t0, 's');
      add('distance', 'horizontal distance', Math.abs(track.land[1] - x0) / ppm, 'm');
    }
    add('launch_speed', 'launch speed', stateAt(t0).speed, 'm/s');
    add('gravity', 'gravity measured in the video', R?.verify?.gravity, 'm/s²');
    return c;
  }
  ps.append(prob.el);
  host.appendChild(el);
  const video = el.querySelector('video'), cv = el.querySelector('canvas'), cx = cv.getContext('2d');
  const q = (a) => el.querySelector(`[data-a="${a}"]`) || ps.querySelector(`[data-a="${a}"]`);
  let R = null, track = null, showArc = true, raf = 0, rates = [1, 0.5, 0.25], ri = 0, rawMode = false, lastPanel = -1, quizOn = false, quizT = null;

  function fit() {
    const box = el.querySelector('.screen').getBoundingClientRect();
    const s = Math.min(box.width / 1248, box.height / 704);
    const w = Math.round(1248 * s), h = Math.round(704 * s);
    for (const n of [video, cv]) { n.style.width = `${w}px`; n.style.height = `${h}px`; }
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  }
  function draw() {
    raf = requestAnimationFrame(draw);
    fit();
    const t = video.currentTime, dur = video.duration || 5;
    q('seek').value = Math.round((t / dur) * 1000);
    q('play').textContent = video.paused ? (video.ended ? '↺ Replay' : '▶ Play') : '❚❚ Pause';
    if (track && Math.abs(t - lastPanel) > 1e-3) { lastPanel = t; panelAt(t); }
    cx.setTransform(cv.width / 1248, 0, 0, cv.height / 704, 0, 0);
    cx.clearRect(0, 0, 1248, 704);
    if (!track || !showArc) return;
    drawThrow(t);
    if (quizOn && quizT != null) { // the moment the question is about: a pulsing red point
      const p = posAt(quizT); if (!p) return;
      const r = 16 + 3 * Math.sin(performance.now() / 180);
      cx.save(); cx.fillStyle = 'rgba(255,60,80,.3)'; cx.strokeStyle = '#ff3c50'; cx.lineWidth = 3.5;
      cx.beginPath(); cx.arc(p.x, p.y, r, 0, 7); cx.fill(); cx.stroke();
      cx.font = '800 26px ui-monospace, SF Mono, Menlo, monospace'; cx.fillStyle = '#ff3c50'; cx.fillText('?', p.x + r + 6, p.y - r + 4);
      cx.restore();
    }
  }
  // Same look as Throw it: the trajectory grows behind the ball (never shown ahead of it), the ball gets a white
  // outline, arrows show its velocity (sideways, up/down, total) with the speed in m/s, and a dashed line drops
  // to the floor with the height. Peak and landing get marked once the ball has been there.
  const C = { model: '#3be8ff', guess: '#ffd43b', dim: '#9aa6b2', white: '#fff' };
  function lbl(text, x, y, color, bold) {
    if (quizOn && /\d/.test(text)) return; // quiz mode: no numbers on the video
    cx.font = `${bold ? 700 : 500} 17px ui-monospace, SF Mono, Menlo, monospace`;
    const w = cx.measureText(text).width;
    cx.fillStyle = 'rgba(7,9,12,.72)'; cx.fillRect(x - 5, y - 17, w + 10, 23);
    cx.fillStyle = color; cx.fillText(text, x, y);
  }
  function arrow(x0, y0, x1, y1, color, w, dash) {
    const a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 5) return;
    cx.save(); cx.strokeStyle = color; cx.fillStyle = color; cx.lineWidth = w; if (dash) cx.setLineDash(dash);
    cx.beginPath(); cx.moveTo(x0, y0); cx.lineTo(x1 - 11 * Math.cos(a), y1 - 11 * Math.sin(a)); cx.stroke(); cx.setLineDash([]);
    cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x1 - 15 * Math.cos(a - 0.4), y1 - 15 * Math.sin(a - 0.4));
    cx.lineTo(x1 - 15 * Math.cos(a + 0.4), y1 - 15 * Math.sin(a + 0.4)); cx.closePath(); cx.fill(); cx.restore();
  }
  function ring(x, y, color, r = 9) { cx.strokeStyle = color; cx.lineWidth = 2.5; cx.beginPath(); cx.arc(x, y, r, 0, 7); cx.stroke(); }
  function posAt(t) { // engine position at video time t, interpolated between frames
    const P = track.path; if (!P.length || t < P[0][0]) return null;
    let i = P.findIndex(([pt]) => pt > t); if (i < 0) return { x: P[P.length - 1][1], y: P[P.length - 1][2] };
    if (i === 0) i = 1;
    const [t0, x0, y0] = P[i - 1], [t1, x1, y1] = P[i], f = (t - t0) / Math.max(1e-6, t1 - t0);
    return { x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f };
  }
  function drawThrow(t) {
    const P = track.path, ppm = track.ppm || 200, floorY = track.floorY ?? 640;
    const tLand = track.land ? track.land[0] : P[P.length - 1][0];
    const upto = P.filter(([pt]) => pt <= t);
    if (!upto.length) return;
    // the trajectory so far: dashed, behind the ball
    cx.save(); cx.lineWidth = 3.5; cx.setLineDash([10, 8]); cx.strokeStyle = 'rgba(59,232,255,.9)';
    cx.beginPath(); upto.forEach(([, x, y], i) => (i ? cx.lineTo(x, y) : cx.moveTo(x, y)));
    const now = posAt(t); if (now) cx.lineTo(now.x, now.y);
    cx.stroke(); cx.restore();
    ring(P[0][1], P[0][2], C.dim);
    if (track.apex && t >= track.apex[0]) {
      const peakM = R.engine.peakM - R.engine.releaseHeightM;
      ring(track.apex[1], track.apex[2], C.dim);
      lbl(`peak ${peakM >= 1 ? `${peakM.toFixed(2)} m` : `${Math.round(peakM * 100)} cm`}`, track.apex[1] + 14, track.apex[2] - 12, C.dim);
    }
    if (track.land && t >= tLand) lbl(`lands · ${R.engine.rangeM.toFixed(2)} m`, track.land[1] - 60, track.land[2] - 26, C.guess, true);
    if (!now || t > tLand + 0.05 || rawMode) return; // the ball's outline and arrows only while it flies, on the locked video
    const a = posAt(Math.max(P[0][0], t - 0.02)), b = posAt(t + 0.02) || now;
    const dt = (b && a) ? 0.04 : 1, vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt, sc = 0.13;
    const X = now.x, Y = now.y;
    cx.save(); cx.setLineDash([4, 6]); cx.strokeStyle = 'rgba(255,255,255,.45)'; cx.lineWidth = 2;
    cx.beginPath(); cx.moveTo(X, Y); cx.lineTo(X, floorY); cx.stroke(); cx.restore();
    arrow(X, Y, X + vx * sc, Y, C.model, 3, [7, 5]);
    arrow(X, Y, X, Y + vy * sc, C.guess, 3, [7, 5]);
    arrow(X, Y, X + vx * sc, Y + vy * sc, C.white, 4);
    ring(X, Y, C.white, Math.max(13, (R.pick?.r_px || 12) * 1.35)); cx.lineWidth = 3.5; cx.stroke();
    lbl(`${(Math.hypot(vx, vy) / ppm).toFixed(1)} m/s`, X + vx * sc + (vx >= 0 ? 10 : -95), Y + vy * sc - 8, C.white, true);
    lbl(`${Math.max(0, (floorY - Y) / ppm).toFixed(2)} m`, X + 8, (Y + floorY) / 2, 'rgba(255,255,255,.8)');
  }
  const unitM = (m) => (m >= 1 ? `${m.toFixed(2)}<span class="u">m</span>` : `${Math.round(m * 100)}<span class="u">cm</span>`);
  function fillStats() {
    const e = R.engine, v = R.verify || {};
    q('world').textContent = `${e.object} · ${e.world}`;
    q('sSpeed').innerHTML = `${(+e.speed).toFixed(2)}<span class="u">m/s · ${(e.speed * 3.6).toFixed(1)} km/h</span>`;
    q('sAngle').innerHTML = `${(+e.angleDeg).toFixed(1)}<span class="u">°</span>`;
    q('sApex').innerHTML = unitM(Math.max(0, e.peakM - e.releaseHeightM));
    q('sRange').innerHTML = `${unitM(e.rangeM)}<div class="e">Earth ${e.earth.rangeM} m</div>`;
    q('sTime').innerHTML = `${(+e.flightS).toFixed(2)}<span class="u">s</span><div class="e">Earth ${e.earth.flightS} s</div>`;
    q('sG').innerHTML = `${(+e.g).toFixed(2)}<span class="u">m/s²</span>`;
    const ok = v.gravity != null && v.points >= 12 && Math.abs(v.gravity - v.target) <= 0.1 * v.target;
    q('sCheck').innerHTML = ok
      ? `<span style="color:var(--ball)">${v.gravity} m/s² measured</span> in the video · target ${v.target}<br><span style="color:var(--dim)">PAN alone was <b style="color:var(--pan)">${R.pick.raw_rms_cm} cm</b> off; locked to the engine</span>`
      : `<span style="color:var(--pan)">Check failed</span> · ball seen in only ${v.points ?? 0} frames`;
  }
  // the ball's state at video time t, from the engine path (path time = real seconds)
  function stateAt(t) {
    const P = track.path, ppm = track.ppm || 200, floorY = track.floorY ?? 640, t0 = P[0][0];
    const tEnd = track.land ? track.land[0] : P[P.length - 1][0];
    const tc = Math.min(Math.max(t, t0), tEnd), h = 0.02;
    const a = posAt(Math.max(t0, tc - h)), b = posAt(Math.min(tEnd, tc + h)), p = posAt(tc);
    const dt = Math.max(1e-6, Math.min(tEnd, tc + h) - Math.max(t0, tc - h));
    const vx = Math.abs(b.x - a.x) / dt / ppm, vy = -(b.y - a.y) / dt / ppm;
    return { tau: tc - t0, vx, vy, speed: Math.hypot(vx, vy), height: Math.max(0, (floorY - p.y) / ppm) };
  }
  function panelAt(t) {
    const s = stateAt(t), e = R.engine, g = R.verify?.gravity ?? e.g;
    q('eTime').textContent = `${s.tau.toFixed(2)} s`;
    q('eSpd').textContent = `${s.speed.toFixed(1)} m/s`;
    q('eH').textContent = `${s.height.toFixed(2)} m`;
    q('eVx').textContent = `${s.vx.toFixed(1)} m/s`;
    q('eVy').textContent = `${s.vy > 0.05 ? '+' : ''}${s.vy.toFixed(1)} m/s`;
    q('eG').textContent = (+g).toFixed(2);
    q('note').innerHTML = `<span style="color:var(--model)">Sideways</span> stays ${s.vx.toFixed(1)} m/s. <span style="color:var(--guess)">Up/down</span> drops ${(g / 10).toFixed(2)} m/s every 0.1 s: ${e.world} gravity.`
      + (Math.abs(s.vy) < 0.15 ? ' <b>At the top it still moves sideways.</b>' : '');
    drawGraph(s.tau);
  }
  function drawGraph(cur) {
    const P = track.path, t0 = P[0][0], tEnd = track.land ? track.land[0] : P[P.length - 1][0], T = Math.max(0.05, tEnd - t0);
    const W = 300, H = 120, pl = 6, pr = 6, pt = 10, pb = 14, N = 60, rows = [];
    for (let i = 0; i <= N; i++) rows.push(stateAt(t0 + T * i / N));
    const vals = rows.flatMap((r) => [r.speed, r.vy, r.vx, 0]);
    let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const X = (tau) => pl + (W - pl - pr) * tau / T, Y = (v) => pt + (H - pt - pb) * (1 - (v - lo) / (hi - lo));
    const path = (f) => rows.map((r, i) => `${i ? 'L' : 'M'}${X(r.tau).toFixed(1)},${Y(f(r)).toFixed(1)}`).join('');
    const apexTau = track.apex ? track.apex[0] - t0 : null, c = stateAt(t0 + cur);
    q('graph').innerHTML = `
      <line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="#2a323c" stroke-width="1"/>
      ${apexTau > 0 && apexTau < T ? `<line x1="${X(apexTau)}" x2="${X(apexTau)}" y1="${pt}" y2="${H - pb}" stroke="#2a323c" stroke-dasharray="3 3"/><text x="${X(apexTau) + 3}" y="${H - 3}" fill="#7d8a98" font-size="9" font-family="ui-monospace,monospace">top</text>` : ''}
      <path d="${path((r) => r.vx)}" fill="none" stroke="${C.model}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
      <path d="${path((r) => r.vy)}" fill="none" stroke="${C.guess}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
      <path d="${path((r) => r.speed)}" fill="none" stroke="#fff" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
      <line x1="${X(cur)}" x2="${X(cur)}" y1="${pt}" y2="${H - pb}" stroke="#fff" stroke-width="1" opacity=".55" vector-effect="non-scaling-stroke"/>
      <circle cx="${X(cur)}" cy="${Y(c.speed)}" r="3.5" fill="#fff"/>
      <text x="${pl + 2}" y="${pt}" fill="#fff" font-size="9" font-family="ui-monospace,monospace">speed ${c.speed.toFixed(1)}</text>
      <text x="${pl + 70}" y="${pt}" fill="${C.model}" font-size="9" font-family="ui-monospace,monospace">→ ${c.vx.toFixed(1)}</text>
      <text x="${pl + 115}" y="${pt}" fill="${C.guess}" font-size="9" font-family="ui-monospace,monospace">↑ ${c.vy.toFixed(1)}</text>`;
  }
  async function open(result) {
    if (R !== result) prob.clear();
    R = result; track = null;
    try { track = await (await fetch(R.track)).json(); } catch {}
    el.hidden = false; ps.hidden = !track; side?.classList.add('pan-open'); side?.scrollTo?.(0, 0);
    q('save').href = R.video; lastPanel = -1;
    fillStats(); video.src = R.video; prob.setReady(!!R.engine);
    video.loop = false; video.playbackRate = rates[ri];
    video.play().catch(() => {});
    cancelAnimationFrame(raf); draw();
  }
  function close() { prob.clear(); el.hidden = true; ps.hidden = true; side?.classList.remove('pan-open'); video.pause(); cancelAnimationFrame(raf); onClose?.(); }
  el.querySelector('.close').onclick = close;
  const toggle = () => { if (!video.paused) return video.pause(); if (video.ended || video.currentTime >= (video.duration || 0) - 0.05) video.currentTime = 0; video.play().catch(() => {}); };
  q('play').onclick = toggle;
  q('seek').oninput = (e) => { video.pause(); video.currentTime = (+e.target.value / 1000) * (video.duration || 5); };
  q('rate').onclick = () => { ri = (ri + 1) % rates.length; video.playbackRate = rates[ri]; q('rate').textContent = `Speed ${rates[ri]}×`; };
  { // drag the graph to scrub, like Throw it
    const g = q('graph');
    const at = (e) => { if (!track) return; const r = g.getBoundingClientRect(), P = track.path, t0 = P[0][0], tEnd = track.land ? track.land[0] : P[P.length - 1][0];
      const f = Math.min(1, Math.max(0, (e.clientX - r.left - r.width * 6 / 300) / (r.width * 288 / 300))); video.pause(); video.currentTime = t0 + f * (tEnd - t0); };
    g.addEventListener('pointerdown', (e) => { g.setPointerCapture(e.pointerId); at(e); });
    g.addEventListener('pointermove', (e) => { if (e.buttons) at(e); });
  }
  q('arc').onclick = () => { showArc = !showArc; q('arc').classList.toggle('on', showArc); };
  window.addEventListener('keydown', (e) => {
    if (el.hidden || e.target.closest?.('input, textarea')) return;
    if (e.key === 'Escape') { close(); e.stopPropagation(); }
    if (e.key === ' ') { e.preventDefault(); e.stopImmediatePropagation(); toggle(); }
  }, true);
  return { open, close, get isOpen() { return !el.hidden; } };
}
