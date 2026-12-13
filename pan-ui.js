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
export function createPlayer(host, { onClose } = {}) {
  const el = document.createElement('div');
  el.className = 'player'; el.hidden = true;
  el.innerHTML = `
    <div class="screen">
      <video playsinline muted preload="auto"></video>
      <canvas class="overlay"></canvas>
      <div class="tag"></div>
      <button class="close" title="Back (Esc)">✕ Back</button>
      <div class="verdict"></div>
      <div class="hud"></div>
    </div>
    <div class="bar">
      <button data-a="play">❚❚</button>
      <input type="range" min="0" max="1000" value="0" data-a="seek">
      <span class="mono" data-a="time">0.00 s</span>
      <button data-a="rate" title="Playback speed">1×</button>
      <button data-a="locked" class="on" title="The video with the ball locked to the engine's trajectory">Physics-locked</button>
      <button data-a="raw" title="PAN's own version, before the lock">PAN raw</button>
      <button data-a="arc" class="on" title="Draw the engine's trajectory">Arc</button>
      <a data-a="save" download="panacadabra-whatif.mp4"><button>Save video</button></a>
    </div>`;
  host.appendChild(el);
  const video = el.querySelector('video'), cv = el.querySelector('canvas'), cx = cv.getContext('2d');
  const q = (a) => el.querySelector(`[data-a="${a}"]`);
  let R = null, track = null, showArc = true, raf = 0, rates = [1, 0.5, 0.25], ri = 0, rawMode = false;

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
    q('time').textContent = `${t.toFixed(2)} s`;
    q('play').textContent = video.paused ? (video.ended ? '↺' : '▶') : '❚❚';
    cx.setTransform(cv.width / 1248, 0, 0, cv.height / 704, 0, 0);
    cx.clearRect(0, 0, 1248, 704);
    if (!track || !showArc) return;
    drawThrow(t);
  }
  // Same look as Throw it: the trajectory grows behind the ball (never shown ahead of it), the ball gets a white
  // outline, arrows show its velocity (sideways, up/down, total) with the speed in m/s, and a dashed line drops
  // to the floor with the height. Peak and landing get marked once the ball has been there.
  const C = { model: '#3be8ff', guess: '#ffd43b', dim: '#9aa6b2', white: '#fff' };
  function lbl(text, x, y, color, bold) {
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
  function hud() {
    const e = R.engine, v = R.verify || {};
    const rows = [['World', `${e.world} · g ${e.g}`], ['Throw', `${e.speed} m/s at ${e.angleDeg}°`], ['Released', `${e.releaseHeightM} m up`], ['Object', e.object],
      ['Flight', `${e.flightS} s (Earth ${e.earth.flightS} s)`], ['Distance', `${e.rangeM} m (Earth ${e.earth.rangeM} m)`]];
    el.querySelector('.hud').innerHTML = rows.map(([k, v2]) => `<span>${k}</span><span>${v2}</span>`).join('');
    const ok = v.gravity != null && v.points >= 12 && Math.abs(v.gravity - v.target) <= 0.1 * v.target;
    el.querySelector('.verdict').innerHTML = ok
      ? `<b>${v.gravity} m/s²</b> measured in this video (target ${v.target}).<br>PAN's own version was <b style="color:var(--pan)">${R.pick.raw_rms_cm} cm</b> off the physics; the lock pins the ball to the engine's path.`
      : `<b style="color:var(--pan)">Check failed:</b> the ball was not visible long enough to measure gravity (${v.points ?? 0} frames). Try a smaller throw so it stays in the frame.`;
  }
  function setSource(which) {
    const t = video.currentTime, playing = !video.paused;
    rawMode = which === 'raw';
    video.src = which === 'raw' ? R.raw : R.video;
    q('locked').classList.toggle('on', which !== 'raw'); q('raw').classList.toggle('on', which === 'raw');
    el.querySelector('.tag').innerHTML = which === 'raw' ? '<i>PAN</i> as generated' : '<i>PAN</i> + physics lock';
    video.addEventListener('loadedmetadata', () => { video.currentTime = t; if (playing) video.play().catch(() => {}); }, { once: true });
  }
  async function open(result) {
    R = result; track = null;
    try { track = await (await fetch(R.track)).json(); } catch {}
    el.hidden = false;
    q('save').href = R.video;
    hud(); setSource('locked');
    video.loop = false; video.playbackRate = rates[ri];
    video.play().catch(() => {});
    cancelAnimationFrame(raf); draw();
  }
  function close() { el.hidden = true; video.pause(); cancelAnimationFrame(raf); onClose?.(); }
  el.querySelector('.close').onclick = close;
  const toggle = () => { if (!video.paused) return video.pause(); if (video.ended || video.currentTime >= (video.duration || 0) - 0.05) video.currentTime = 0; video.play().catch(() => {}); };
  q('play').onclick = toggle;
  q('seek').oninput = (e) => { video.pause(); video.currentTime = (+e.target.value / 1000) * (video.duration || 5); };
  q('rate').onclick = () => { ri = (ri + 1) % rates.length; video.playbackRate = rates[ri]; q('rate').textContent = `${rates[ri]}×`; };
  q('locked').onclick = () => setSource('locked');
  q('raw').onclick = () => setSource('raw');
  q('arc').onclick = () => { showArc = !showArc; q('arc').classList.toggle('on', showArc); };
  window.addEventListener('keydown', (e) => {
    if (el.hidden || e.target.closest?.('input, textarea')) return;
    if (e.key === 'Escape') { close(); e.stopPropagation(); }
    if (e.key === ' ') { e.preventDefault(); e.stopImmediatePropagation(); toggle(); }
  }, true);
  return { open, close, get isOpen() { return !el.hidden; } };
}
