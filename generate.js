// "Imagine it": no camera. The student sets up a throw; the engine answers instantly (diagram + numbers);
// PAN films the same throw in a place they describe; the server's physics lock pins the ball to the answer.
import { WORLDS, OBJECTS, flightNumbers, planShot } from './whatif-core.js';
import { runJob, createPlayer, showError } from './pan-ui.js';

const $ = (id) => document.getElementById(id);
const S = { place: $('place').value, object: 'tennis', speed: 2.2, angle: 45, world: 'moon' };
const H0 = 1.05; // release height in metres (hand at waist height)
let busy = false, last = null, lastObject = null;
const player = createPlayer($('stage'));

function chipGroup(id, key, attr) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S[key] = b.dataset[attr];
    [...$(id).children].forEach((x) => x.classList.toggle('on', x === b));
    if (key === 'place') $('place').value = S.place;
    update();
  });
}
chipGroup('places', 'place', 'p');
chipGroup('objs', 'object', 'o');
chipGroup('worlds', 'world', 'w');
$('place').addEventListener('input', (e) => { S.place = e.target.value; [...$('places').children].forEach((x) => x.classList.toggle('on', x.dataset.p === S.place)); });
$('speed').addEventListener('input', (e) => { S.speed = +e.target.value / 10; update(); });
$('angle').addEventListener('input', (e) => { S.angle = +e.target.value; update(); });

// ---------- does it fit in one shot? ----------
let fitBest = null;
$('fitBtn').addEventListener('click', () => {
  if (fitBest == null) return;
  S.speed = fitBest; $('speed').value = Math.round(fitBest * 10); update();
});

// ---------- the engine's answer ----------
function numbers(g) { return flightNumbers({ speed: S.speed, angleDeg: S.angle, g, h0: H0 }); }
function update() {
  $('speedV').textContent = `${S.speed.toFixed(1)} m/s`;
  $('angleV').textContent = `${S.angle}°`;
  const W = WORLDS[S.world], n = numbers(W.g), e = numbers(9.81);
  const cell = (k, v, ev) => `<div><div class="k">${k}</div><div class="v mono">${v}</div><div class="e mono">Earth ${ev}</div></div>`;
  $('nums').innerHTML = cell('In the air', `${n.flightS.toFixed(2)} s`, `${e.flightS.toFixed(2)} s`)
    + cell('Distance', `${n.rangeM.toFixed(2)} m`, `${e.rangeM.toFixed(2)} m`)
    + cell('Top', `${n.peakM.toFixed(2)} m`, `${e.peakM.toFixed(2)} m`);
  const ratio = 9.81 / W.g;
  $('explain').innerHTML = S.world === 'earth'
    ? `Gravity pulls down at <b>9.81 m/s²</b>. The horizontal speed never changes; gravity only bends the path down.`
    : `${W.name} pulls ${ratio > 1 ? `<b>${ratio.toFixed(1)}× weaker</b>` : `<b>${(1 / ratio).toFixed(1)}× stronger</b>`} than Earth (${W.g} m/s²). The ball leaves your hand exactly the same way, so it rises ${ratio > 1 ? 'higher' : 'less'} and stays up ${ratio > 1 ? 'longer' : 'shorter'}: ${n.flightS.toFixed(2)} s instead of ${e.flightS.toFixed(2)} s.`
    + (OBJECTS[S.object].massKg >= 3 ? ` A ${OBJECTS[S.object].massKg} kg bowling ball follows the same path as a tennis ball: mass does not change how things fall.` : '');
  const fit = planShot(OBJECTS[S.object], { speed: S.speed, angleDeg: S.angle, g: W.g });
  fitBest = fit.fits ? null : fit.best;
  $('fitNote').hidden = fit.fits;
  if (!fit.fits) $('fitMsg').innerHTML = `Too big to film, even with the camera far back: the ball ${fit.tooHigh ? 'flies above the top of the frame' : 'lands outside the frame'}. The physics is right; the camera can't see it. <b>${fitBest.toFixed(1)} m/s</b> or less fits.`;
  const far = fit.fits && fit.shot.id !== 'close';
  $('shotNote').hidden = !far;
  if (far) $('shotNote').innerHTML = `<b>Camera ${fit.shot.name}</b> so the whole throw fits: the person will be ${fit.shot.person}.`
    + (fit.shot.id === 'far' && S.object === 'tennis' ? ' A tennis ball is a small dot from that far; a basketball is easier to see.' : '');
  $('go').disabled = busy || !fit.fits;
  $('go').textContent = busy ? 'Generating with PAN…' : fit.fits ? `▶ Generate with PAN · ${WORLDS[S.world].name}` : 'Too big to film: lower the speed';
  $('chain').disabled = !fit.fits;
  $('chain').hidden = !last || busy;
  $('chainNote').hidden = !last || busy;
  $('again').hidden = !last || busy;
  t0 = performance.now();
}

// diagram: side view, metres, the Earth throw and the what-if
const cv = $('preview'), cx = cv.getContext('2d');
let t0 = performance.now();
function path(g) {
  const th = (S.angle * Math.PI) / 180, vx = S.speed * Math.cos(th), vy = S.speed * Math.sin(th);
  const T = numbers(g).flightS, pts = [];
  for (let t = 0; t <= T + 1e-9; t += T / 120) pts.push([vx * t, H0 + vy * t - 0.5 * g * t * t, t]);
  return { pts, T };
}
function draw() {
  requestAnimationFrame(draw);
  const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = r.width, h = r.height;
  cx.fillStyle = '#05070a'; cx.fillRect(0, 0, w, h);
  const E = path(9.81), Wp = path(WORLDS[S.world].g);
  const maxX = Math.max(3, ...Wp.pts.map((p) => p[0]), ...E.pts.map((p) => p[0])) * 1.1 + 0.8;
  const maxY = Math.max(2.2, ...Wp.pts.map((p) => p[1]), ...E.pts.map((p) => p[1])) * 1.15;
  const padL = 70, padB = 70, padT = 120;
  const s = Math.min((w - padL - 40) / maxX, (h - padB - padT) / maxY);
  const X = (m) => padL + m * s, Y = (m) => h - padB - m * s;
  // grid every metre (or 5 m when zoomed out)
  const step = maxX > 25 ? 5 : maxX > 10 ? 2 : 1;
  cx.strokeStyle = '#111821'; cx.lineWidth = 1; cx.fillStyle = '#4a5663'; cx.font = '11px ui-monospace, monospace';
  for (let m = 0; m <= maxX; m += step) { cx.beginPath(); cx.moveTo(X(m), Y(0)); cx.lineTo(X(m), padT * 0.6); cx.stroke(); cx.fillText(`${m} m`, X(m) - 8, Y(0) + 18); }
  for (let m = step; m <= maxY; m += step) { cx.beginPath(); cx.moveTo(padL, Y(m)); cx.lineTo(w - 20, Y(m)); cx.stroke(); cx.fillText(`${m} m`, 18, Y(m) + 4); }
  cx.strokeStyle = '#3a4552'; cx.lineWidth = 2; cx.beginPath(); cx.moveTo(padL - 30, Y(0)); cx.lineTo(w - 20, Y(0)); cx.stroke();
  // the thrower (1.75 m)
  const px = X(-0.25);
  cx.strokeStyle = '#7d8a98'; cx.lineWidth = 3; cx.lineCap = 'round';
  cx.beginPath(); cx.arc(px, Y(1.62), 0.11 * s, 0, 7); cx.stroke();
  cx.beginPath(); cx.moveTo(px, Y(1.5)); cx.lineTo(px, Y(0.9)); cx.lineTo(px - 0.12 * s, Y(0)); cx.moveTo(px, Y(0.9)); cx.lineTo(px + 0.12 * s, Y(0));
  cx.moveTo(px, Y(1.35)); cx.lineTo(X(0), Y(H0)); cx.stroke();
  const line = (P, color, dash) => { cx.strokeStyle = color; cx.lineWidth = 3; cx.setLineDash(dash); cx.beginPath(); P.pts.forEach(([x, y], i) => (i ? cx.lineTo(X(x), Y(y)) : cx.moveTo(X(x), Y(y)))); cx.stroke(); cx.setLineDash([]); };
  line(E, '#7d8a98', [6, 8]);
  line(Wp, '#3be8ff', [10, 7]);
  // both balls fly in real time, side by side
  const t = ((performance.now() - t0) / 1000) % (Math.max(E.T, Wp.T) + 1);
  const rpx = Math.max(5, ((OBJECTS[S.object].diameterM || 0.067) / 2) * s);
  const ball = (P, color) => { const p = P.pts[Math.min(P.pts.length - 1, Math.round((Math.min(t, P.T) / P.T) * 120))]; cx.fillStyle = color; cx.beginPath(); cx.arc(X(p[0]), Y(p[1]), rpx, 0, 7); cx.fill(); };
  ball(E, '#7d8a98');
  ball(Wp, S.object === 'basketball' ? '#ff8a2a' : S.object === 'bowling' ? '#c7ccd6' : '#b6ff3b');
  cx.fillStyle = '#e8edf2'; cx.font = '600 13px -apple-system, sans-serif';
  const land = Wp.pts[Wp.pts.length - 1];
  cx.fillText(`${WORLDS[S.world].name}: lands at ${land[0].toFixed(2)} m`, Math.min(w - 220, X(land[0]) - 60), Y(0) + 40);
}
update(); draw();

// ---------- PAN ----------
async function go(chain) {
  if (busy) return;
  busy = true; update();
  try {
    const whatif = { world: S.world, object: S.object, speed: S.speed, angleDeg: S.angle };
    const canChain = chain && last?.sceneState && lastObject === S.object;
    last = canChain
      ? await runJob('/api/whatif', { sceneFrom: last.sceneState.frameJob, whatif }, $('job'))
      : await runJob('/api/generate', { place: S.place, whatif }, $('job'));
    lastObject = S.object;
    $('intro').hidden = true;
    player.open(last);
  } catch (e) { showError($('job'), e); }
  busy = false; update();
}
$('go').onclick = () => go(false);
$('chain').onclick = () => go(true);
$('again').onclick = () => last && player.open(last);
