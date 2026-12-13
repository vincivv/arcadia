import {
  G_EARTH, rgbToHsv, detectBlobs, detectDiffBlobs, fitBallistic, findBallistic, predictLanding,
  landingSpread, launchParams, simulate, posAt, velAt, median, measureDisc, accelSpread, updateStaticAge,
} from './core.js';
import { runJob, createPlayer, drawObject, showError } from './pan-ui.js';
import { OBJECTS, WORLDS, PAN_W, PAN_H } from './whatif-core.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), vctx = view.getContext('2d');
const proc = document.createElement('canvas');
const pctx = proc.getContext('2d', { willReadFrequently: true });
const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, autoplay: true });

const C = { ball: '#b6ff3b', model: '#3be8ff', guess: '#ffd43b', ghost: '#b48cff', bad: '#ff5d6c', dim: '#7d8a98' };
const PROC_W = 640;

// ---------- settings ----------
const P = { hMin: 65, hMax: 160, sMin: 0.22, vMin: 0.18, minArea: 4, maxArea: 40000 };
let startSpeed = 300;      // processing px/s that counts as "thrown"
let ballM = 0.045;         // ball diameter in meters

// ---------- runtime state ----------
let srcKind = 'sim', srcEl = null, srcW = 1280, srcH = 720, procW = PROC_W, procH = 360, k = 2;
let mask = null, stack = null, exclude = null, imgData = null;
let diffRun = 0, retries = 0;
let clickMode = null;      // 'pick' | 'floor' | 'guess'
let showMask = false;
let floorY = null, guessX = null;
// floor: 'manual' (F), 'sim', or 'auto' (learned from where the ball bounces or comes to rest)
let floorSrc = null, floorHits = [], landWatch = null;
// the ball's own color, from the P pick; remembered across reloads so other greens never get a look-in
let ballColor = null;
const COLOR_KEY = 'panacadabra.ball.v1';
let ppmCal = null;         // px per meter from ball-size calibration
const ppmLearned = [];     // px per meter learned from previous throws (gravity = 9.81)
let sizeSamples = [];      // ball size while it sits still: a rough scale before the first throw
let calibrating = null;
let prevBlobs = [], lastSel = null, locked = false, ballD = null; // locked = we know which blob is the ball
let recent = [];           // recent detections {t,x,y,d}
let state = 'idle', cooldownUntil = 0, lastSeen = -1;
// phase: 'ready' → (Start) → 'recording' → (lands or Stop) → 'result' → (Next) → 'ready'
let phase = 'ready', rec = [], recStartT = null, simThrowAt = null, nowT = 0;
const frozen = document.createElement('canvas'), fctx = frozen.getContext('2d');
let flight = null;         // current throw being tracked
let last = null;           // finished throw result
const history = [];
let ghost = { angle: 0, speed: 1, g: G_EARTH, anim: 0 };
let fpsEma = 0, lastFrameT = null, msEma = 0;
let hint = '', hintUntil = 0;
// learned empty background (processing res, RGB float) + full-res region buffers
let bgModel = null, bgFrames = 0;
// auto-ignore: pixels that have matched the ball color for a long unbroken run are scenery
let staticAge = null, exNow = null, autoIgnore = true;
const STATIC_SEC = 1.2;
const roiC = document.createElement('canvas'), roiX = roiC.getContext('2d', { willReadFrequently: true });
let roiMask = new Uint8Array(1), roiStack = new Int32Array(1), roiBg = new Float32Array(3);
const WHITE_SIM = new URLSearchParams(location.search).get('sim') === 'white';
const USE_DIFF = new URLSearchParams(location.search).get('diff') !== '0';

const ppm = () => ppmCal || (ppmLearned.length ? median(ppmLearned) : sizeSamples.length >= 15 ? median(sizeSamples) / ballM : null);
const dMed = () => median(recent.slice(-15).map((p) => p.d)) || 5;
const targetY = () => (floorY ?? procH - 1) - dMed() / 2;
const cm = (px) => (ppm() ? (px / ppm()) * 100 : null);
const fmtCm = (px) => { const c = cm(Math.abs(px)); return c == null ? `${Math.round(Math.abs(px))} px` : c >= 100 ? `${(c / 100).toFixed(2)} m` : `${c.toFixed(1)} cm`; };
// the ball's hue: the picked colour, else the middle of the hue range (green for the simulator)
function ballHue() {
  if (ballColor) return ballColor.h;
  const lo = P.hMin, hi = P.hMax < P.hMin ? P.hMax + 360 : P.hMax;
  return ((lo + hi) / 2) % 360;
}
// on a real camera we track nothing until the kid has clicked the ball once (other greens are everywhere)
const needPick = () => srcKind !== 'sim' && !ballColor;
function toast(msg, s = 2.5) { hint = msg; hintUntil = performance.now() + s * 1000; }

function saveBallColor() {
  try { localStorage.setItem(COLOR_KEY, JSON.stringify({ color: ballColor, hMin: P.hMin, hMax: P.hMax, sMin: P.sMin, vMin: P.vMin })); } catch {}
}
function loadBallColor() {
  try {
    const o = JSON.parse(localStorage.getItem(COLOR_KEY) || 'null'); if (!o?.color) return false;
    ballColor = o.color;
    setRange('hMin', o.hMin); setRange('hMax', o.hMax); setRange('sMin', Math.round(o.sMin * 100)); setRange('vMin', Math.round(o.vMin * 100));
    return true;
  } catch { return false; }
}

// Mean hue/saturation of a blob's own pixels (mask = 2 after labelling), read near its centre.
function blobColor(b) {
  const r = Math.max(1.5, b.d / 2), cx = b.x - 0.5, cy = b.y - 0.5, d = imgData.data;
  let hx = 0, hy = 0, ss = 0, n = 0;
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(procH - 1, Math.ceil(cy + r)); y++)
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(procW - 1, Math.ceil(cx + r)); x++) {
      const i = y * procW + x; if (mask[i] !== 2 || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const [h, s] = rgbToHsv(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
      hx += Math.cos(h * Math.PI / 180); hy += Math.sin(h * Math.PI / 180); ss += s; n++;
    }
  return n ? { h: (Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360, s: ss / n, n } : null;
}
// Does this blob have the ball's color? Leaves, shirts and posters that only graze the hue range fail.
function colorOk(b, loose) {
  if (!ballColor) return true;
  const c = blobColor(b); if (!c) return !loose; // pale blur with no colour info: not trusted
  const dh = Math.abs(((c.h - ballColor.h + 540) % 360) - 180);
  return dh <= (loose ? 20 : 14) && c.s >= ballColor.s * (loose ? 0.3 : 0.5) && c.s <= Math.min(1, ballColor.s * 1.8 + 0.1);
}

// Auto floor: the ball's bottom where it bounced or came to rest, median of the last few.
function learnFloor(yCenter, d, why) {
  if (floorSrc === 'manual' || floorSrc === 'sim') return;
  floorHits.push(Math.min(procH - 1, yCenter + d / 2)); if (floorHits.length > 5) floorHits.shift();
  const first = floorSrc !== 'auto';
  floorY = median(floorHits); floorSrc = 'auto';
  if (first) toast(`Found the floor from the ball's ${why}. (F sets it by hand.)`, 4);
}

// Ball size from a full-resolution crop around the detection. The low-res blob size reads a
// small ball ~18% too big, which pulled calibrated g down to ~8.2 m/s².
function fullResDiameter(det) {
  const f = srcW / procW, R = Math.round(Math.max(16, 2.2 * det.d * f));
  const sx = Math.max(0, Math.round(det.x * f - R)), sy = Math.max(0, Math.round(det.y * f - R));
  const sw = Math.min(srcW - sx, 2 * R), sh = Math.min(srcH - sy, 2 * R);
  if (sw < 8 || sh < 8) return null;
  if (roiC.width !== sw || roiC.height !== sh) { roiC.width = sw; roiC.height = sh; }
  roiX.drawImage(srcEl, sx, sy, sw, sh, 0, 0, sw, sh);
  const m = measureDisc(roiX.getImageData(0, 0, sw, sh).data, sw, sh, P.hMin, P.hMax);
  return m ? m.d / f : null;
}

// ---------- simulator (lets you test the whole pipeline without throwing) ----------
class Sim {
  constructor() {
    this.c = document.createElement('canvas'); this.c.width = 1280; this.c.height = 720;
    this.x = this.c.getContext('2d');
    this.ppm = 200; this.floor = 640; this.r = 0.045 * this.ppm / 2;
    this.white = WHITE_SIM; this.dt = WHITE_SIM ? 1 / 30 : 1 / 60; // white wall = 30 fps webcam with blur
    this.t = 0; this.reset();
  }
  reset() { this.mode = 'rest'; this.p = { x: 170, y: 525 }; this.v = { x: 0, y: 0 }; this.timer = 0; }
  throw() {
    if (this.mode !== 'rest') return;
    const sp = 3.2 + Math.random() * 2.4, an = (20 + Math.random() * 40) * Math.PI / 180;
    this.rel = { x: 215, y: 470 };
    this.v0 = { x: sp * Math.cos(an) * this.ppm, y: -sp * Math.sin(an) * this.ppm };
    this.mode = 'carry'; this.timer = 0; this.carryFrom = { ...this.p };
  }
  step(dt) {
    this.t += dt; this.timer += dt;
    const g = G_EARTH * this.ppm, drag = 0.015;
    if (this.mode === 'rest') { this.p = { x: 170 + Math.sin(this.t * 3) * 0.6, y: 525 + Math.cos(this.t * 2) * 0.6 }; }
    else if (this.mode === 'carry') {
      const T = 0.18, s = Math.min(1, this.timer / T), e = s * s;
      this.p = { x: this.carryFrom.x + (this.rel.x - this.carryFrom.x) * e, y: this.carryFrom.y + (this.rel.y - this.carryFrom.y) * e };
      if (s >= 1) { this.mode = 'fly'; this.v = { ...this.v0 }; this.bounces = 0; }
    } else if (this.mode === 'fly') {
      const n = 4, h = dt / n;
      for (let i = 0; i < n; i++) {
        const sp = Math.hypot(this.v.x, this.v.y) / this.ppm;
        this.v.x -= drag * sp * this.v.x * h; this.v.y += (g - drag * sp * this.v.y) * h;
        this.p.x += this.v.x * h; this.p.y += this.v.y * h;
        if (this.p.y >= this.floor - this.r) {
          this.p.y = this.floor - this.r; this.v.y *= -0.35; this.v.x *= 0.6; this.bounces++;
          if (this.bounces > 2 || Math.abs(this.v.y) < 40) { this.mode = 'roll'; this.v.y = 0; }
        }
      }
      if (this.p.x > 1300) { this.mode = 'gone'; this.timer = 0; }
    } else if (this.mode === 'roll') {
      this.v.x *= Math.pow(0.05, dt); this.p.x += this.v.x * dt;
      if (Math.abs(this.v.x) < 3) { this.mode = 'landed'; this.timer = 0; }
    } else if (this.mode === 'landed' && this.timer > 2.2) { this.mode = 'gone'; this.timer = 0; }
    else if (this.mode === 'gone' && this.timer > 0.6) this.reset();
  }
  draw() {
    const x = this.x, W = 1280, H = 720;
    const bg = x.createLinearGradient(0, 0, 0, H);
    if (this.white) { bg.addColorStop(0, '#f2f1ee'); bg.addColorStop(1, '#e4e2dd'); } else { bg.addColorStop(0, '#2a2f37'); bg.addColorStop(1, '#3a3530'); }
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    x.fillStyle = this.white ? '#cfc9c0' : '#4a4038'; x.fillRect(0, this.floor, W, H - this.floor); // floor
    x.fillStyle = '#23282f'; x.fillRect(520, 160, 260, 300);                            // door
    x.fillStyle = '#2e3d2a'; x.fillRect(1150, 380, 60, 260);                            // plant pot
    x.fillStyle = '#4f9a32'; x.beginPath(); x.arc(1180, 330, 46, 0, 7); x.fill();      // dull green plant (a distractor)
    x.fillStyle = '#c9a27a'; x.beginPath(); x.ellipse(150, 545, 26, 14, -0.4, 0, 7); x.fill(); // "hand"
    if (this.mode !== 'gone' && this.white && this.mode === 'fly') {
      // webcam blur: the ball is smeared over a 1/30 s exposure, so it turns pale on the white wall
      const N = 12, exp = 1 / 30; x.fillStyle = 'rgb(150,225,95)'; x.globalAlpha = 0.1; // webcam-dull green, smeared
      for (let i = 0; i < N; i++) { const s = -exp * i / N; x.beginPath(); x.arc(this.p.x + this.v.x * s, this.p.y + this.v.y * s, this.r, 0, 7); x.fill(); }
      x.globalAlpha = 1;
    } else if (this.mode !== 'gone') {
      const sp = Math.hypot(this.v.x, this.v.y), len = this.mode === 'fly' ? sp / 120 : 0;
      x.save(); x.translate(this.p.x, this.p.y); x.rotate(Math.atan2(this.v.y, this.v.x));
      x.fillStyle = 'rgb(140,255,60)'; x.beginPath();
      x.ellipse(0, 0, this.r + len / 2, this.r, 0, 0, 7); x.fill(); x.restore();
    }
  }
}
let sim = null;

// ---------- sources ----------
async function setSource(kind) {
  srcKind = kind;
  $('camera').hidden = kind !== 'camera';
  $('file').hidden = kind !== 'file';
  if (video.srcObject) { video.srcObject.getTracks().forEach((t) => t.stop()); video.srcObject = null; }
  resetThrows(true); lastSel = null; locked = false; ballD = null; ppmCal = null; ppmLearned.length = 0;
  floorY = null; floorSrc = null; floorHits = []; landWatch = null; ballColor = null;
  if (kind === 'sim') {
    sim = new Sim(); srcEl = sim.c; srcW = 1280; srcH = 720; setupSizes();
    floorY = sim.floor * procW / srcW; floorSrc = 'sim';
    lastSel = { x: 170 * procW / srcW, y: 525 * procW / srcW }; locked = true;
    toast('Simulator: press Start (Space). It throws for you.', 4);
  } else if (kind === 'camera') {
    await startCamera($('camera').value || undefined);
  } else if (kind === 'file') {
    $('file').click();
  }
}

async function startCamera(deviceId) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
      audio: false,
    });
    video.srcObject = stream; await video.play();
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const sel = $('camera'), cur = stream.getVideoTracks()[0].getSettings().deviceId;
    sel.innerHTML = devs.map((d, i) => `<option value="${d.deviceId}" ${d.deviceId === cur ? 'selected' : ''}>${d.label || 'Camera ' + (i + 1)}</option>`).join('');
    srcEl = camSource(); srcW = video.videoWidth; srcH = video.videoHeight; setupSizes(); pumpFlip();
    floorY = null; floorSrc = null; floorHits = [];
    const fr = stream.getVideoTracks()[0].getSettings().frameRate;
    probeShutter(stream.getVideoTracks()[0]);
    const known = loadBallColor();
    toast(`Camera ${srcW}×${srcH} @ ${fr ? Math.round(fr) : '?'} fps. ` + (known ? 'Remembered your ball color. Throw it once and the floor finds itself.' : 'Pick the ball color (P): click the ball once.'), 5);
    loopVideo();
  } catch (e) { toast('Camera failed: ' + e.message + ' (allow camera access in Chrome, or pick Simulated throws)', 8); throw e; }
}

$('file').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  video.srcObject = null; video.src = URL.createObjectURL(f); video.loop = true;
  await video.play();
  srcEl = video; srcW = video.videoWidth; srcH = video.videoHeight; setupSizes(); floorY = null; floorSrc = null; floorHits = [];
  toast('Video loaded. Pick the ball color (P) and set the floor (F).', 4);
  loopVideo();
});

// Some cameras let the browser set a short exposure (less motion blur). Most Mac webcams don't.
async function probeShutter(track) {
  const b = $('btnShutter'); b.hidden = true;
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  const maxFps = caps.frameRate?.max;
  const canManual = caps.exposureMode?.includes?.('manual') && caps.exposureTime;
  console.log('camera capabilities', caps);
  if (!canManual) { setTimeout(() => toast(`This camera does not allow a fast shutter from the browser${maxFps ? ` (max ${Math.round(maxFps)} fps)` : ''}. Add light and use a dark background.`, 7), 5200); return; }
  b.hidden = false; b.classList.remove('on');
  b.onclick = async () => {
    const on = !b.classList.contains('on');
    try {
      if (on) {
        const et = Math.max(caps.exposureTime.min, Math.min(caps.exposureTime.max, 20)); // ~2 ms (units of 100 µs)
        await track.applyConstraints({ advanced: [{ exposureMode: 'manual', exposureTime: et }] });
        toast(`Fast shutter on (${(et / 10).toFixed(1)} ms). Image gets darker: add light.`);
      } else {
        await track.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] });
        toast('Auto exposure back on');
      }
      b.classList.toggle('on', on);
    } catch (e) { toast('Camera refused: ' + e.message); }
  };
}

function setupSizes() {
  procW = Math.min(PROC_W, srcW); procH = Math.round(procW * srcH / srcW);
  proc.width = procW; proc.height = procH;
  const vw = Math.min(srcW, 1600); view.width = vw; view.height = Math.round(vw * srcH / srcW);
  k = view.width / procW;
  mask = new Uint8Array(procW * procH); stack = new Int32Array(procW * procH); exclude = null;
  staticAge = new Uint16Array(procW * procH); exNow = new Uint8Array(procW * procH);
  bgModel = new Float32Array(procW * procH * 3); bgFrames = 0;
  $('dProc').textContent = `${procW}×${procH}`;
}

// ---------- frame loop ----------
let loopToken = 0;
// A webcam shows the true view (your left is on the screen's right), which reads as mirrored.
// Flip camera frames once, at the source, so tracking, arcs and the photo sent to PAN all agree.
const camFlip = document.createElement('canvas'), camFlipX = camFlip.getContext('2d');
let flipCam = localStorage.getItem('panacadabra.flipCam') !== '0';
function camSource() {
  if (!flipCam) return video;
  camFlip.width = video.videoWidth; camFlip.height = video.videoHeight;
  return camFlip;
}
function pumpFlip() {
  if (srcEl !== camFlip) return;
  camFlipX.setTransform(-1, 0, 0, 1, camFlip.width, 0); camFlipX.drawImage(video, 0, 0);
}
function setFlip(on) {
  flipCam = on; localStorage.setItem('panacadabra.flipCam', on ? '1' : '0');
  $('btnFlip').classList.toggle('on', on);
  if (srcKind === 'camera' && video.srcObject) { srcEl = camSource(); resetThrows(false); loopVideo(); }
  toast(on ? 'Camera flipped left-right.' : 'Camera not flipped.', 2.5);
}

function loopVideo() {
  const my = ++loopToken;
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const cb = (now, meta) => {
      if (my !== loopToken || (srcEl !== video && srcEl !== camFlip)) return;
      pumpFlip();
      const t = meta.captureTime != null ? meta.captureTime / 1000 : meta.mediaTime > 0 ? meta.mediaTime : (meta.expectedDisplayTime ?? now) / 1000;
      frame(t); video.requestVideoFrameCallback(cb);
    };
    video.requestVideoFrameCallback(cb);
  } else {
    const cb = () => { if (my !== loopToken || (srcEl !== video && srcEl !== camFlip)) return; pumpFlip(); frame(performance.now() / 1000); requestAnimationFrame(cb); };
    requestAnimationFrame(cb);
  }
}
function loopSim() {
  if (srcKind === 'sim' && sim) { sim.step(sim.dt); sim.draw(); frame(sim.t); }
  requestAnimationFrame(loopSim);
}

function frame(t) {
  if (!srcEl || !mask) return;
  if (lastFrameT != null && t > lastFrameT) { const f = 1 / (t - lastFrameT); fpsEma = fpsEma ? fpsEma * 0.9 + f * 0.1 : f; }
  if (lastFrameT != null && t < lastFrameT - 0.5) resetThrows(false); // video looped
  lastFrameT = t;

  const t0 = performance.now();
  pctx.drawImage(srcEl, 0, 0, procW, procH);
  imgData = pctx.getImageData(0, 0, procW, procH);
  const ex = buildExclude(t);
  const blobs = needPick() ? [] : detectBlobs(imgData.data, procW, procH, P, ex, mask, stack);
  let det = needPick() ? null : choose(blobs, t);
  if (!det && state === 'flight' && bgFrames > 10 && USE_DIFF) det = roiDetect(t);
  if (!det && state === 'flight') {
    const relaxed = { ...P, sMin: P.sMin * 0.45, vMin: P.vMin * 0.8, minArea: 3 };
    det = choose(detectBlobs(imgData.data, procW, procH, relaxed, ex, mask, stack), t, true);
    if (det) det.relaxed = true;
  }
  // colourless fallbacks (background difference) can drift onto people / lights: trust only a few in a row
  if (det && state === 'flight') { diffRun = det.diff ? diffRun + 1 : 0; if (diffRun > 4) det = null; } else diffRun = 0;
  msEma = msEma ? msEma * 0.9 + (performance.now() - t0) * 0.1 : performance.now() - t0;

  if (state !== 'flight') updateBg();
  nowT = t;
  if (phase === 'recording') grabReplay(t);
  if (phase !== 'result') grabStill(t);
  if (simThrowAt != null && sim && srcKind === 'sim' && sim.t >= simThrowAt) { simThrowAt = null; sim.throw(); }
  track(det, t);
  render(det, t);
  diag(det);
}

// Ignore green scenery: anything that has matched the ball color on the same pixels for more
// than ~1.2 s (plants, posters, shirts). The ball itself is kept: the area around the locked
// ball, and around where the arc says it is during a throw, is never ignored.
function buildExclude(t) {
  if (!autoIgnore) return exclude;
  updateStaticAge(imgData.data, procW, procH, P, staticAge);
  const lim = Math.max(8, Math.round(STATIC_SEC * (fpsEma || 30))), n = procW * procH;
  for (let i = 0; i < n; i++) exNow[i] = staticAge[i] > lim ? 1 : 0;
  dilate(exNow, procW, procH, 3); // leaf edges sway in and out: ignore a 3 px margin too
  if (exclude) for (let i = 0; i < n; i++) if (exclude[i]) exNow[i] = 1;
  const keep = (cx, cy, r) => {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(procW - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(procH - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++)
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && !(exclude && exclude[y * procW + x])) exNow[y * procW + x] = 0;
  };
  const d = ballD || dMed();
  if (locked && lastSel && state !== 'flight' && t - lastSeen < 1) keep(lastSel.x, lastSel.y, Math.max(12, 3 * d));
  if (state === 'flight' && flight?.fit) { const q = posAt(flight.fit, t); keep(q.x, q.y, Math.max(10, 2.5 * d)); }
  return exNow;
}

// Grow the 1s in a mask by r pixels (separable max filter, row pass then column pass).
let dilTmp = null;
function dilate(m, w, h, r) {
  if (!dilTmp || dilTmp.length !== m.length) dilTmp = new Uint8Array(m.length);
  const t = dilTmp;
  for (let y = 0; y < h; y++) {
    const o = y * w; let last = -1e9;
    for (let x = 0; x < w; x++) { if (m[o + x]) last = x; t[o + x] = x - last <= r ? 1 : 0; }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (m[o + x]) last = x; if (last - x <= r) t[o + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) { if (t[y * w + x]) last = y; m[y * w + x] = y - last <= r ? 1 : 0; }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) last = y; if (last - y <= r) m[y * w + x] = 1; }
  }
}

// Keep a slowly-updated picture of the empty scene (skipping anything green).
function updateBg() {
  const d = imgData.data, a = bgFrames < 5 ? 1 : 0.08, n = procW * procH;
  for (let i = 0, j = 0, q = 0; i < n; i++, j += 4, q += 3) {
    if (mask[i] && bgFrames >= 5) continue;
    bgModel[q] += (d[j] - bgModel[q]) * a; bgModel[q + 1] += (d[j + 1] - bgModel[q + 1]) * a; bgModel[q + 2] += (d[j + 2] - bgModel[q + 2]) * a;
  }
  bgFrames++;
}

// Look for the ball at full camera resolution around where the arc says it should be.
function roiDetect(t) {
  const F = flight, n = F.pts.length;
  let c;
  if (F.fit) c = posAt(F.fit, t);
  else if (n >= 2) { const a = F.pts[n - 2], b = F.pts[n - 1], dt = Math.max(1e-3, b.t - a.t); c = { x: b.x + (b.x - a.x) / dt * (t - b.t), y: b.y + (b.y - a.y) / dt * (t - b.t) }; }
  else return null;
  const f = srcW / procW, R = Math.round(Math.max(70, 9 * dMed() * f));
  const sx = Math.max(0, Math.round(c.x * f - R)), sy = Math.max(0, Math.round(c.y * f - R));
  const sw = Math.min(srcW - sx, 2 * R), sh = Math.min(srcH - sy, 2 * R);
  if (sw < 8 || sh < 8) return null;
  if (roiC.width !== sw || roiC.height !== sh) { roiC.width = sw; roiC.height = sh; }
  roiX.drawImage(srcEl, sx, sy, sw, sh, 0, 0, sw, sh);
  const data = roiX.getImageData(0, 0, sw, sh).data, N = sw * sh;
  if (roiMask.length < N) { roiMask = new Uint8Array(N); roiStack = new Int32Array(N); roiBg = new Float32Array(N * 3); }
  for (let y = 0, q = 0; y < sh; y++) {
    const py = Math.min(procH - 1, Math.floor((sy + y) / f));
    for (let x = 0; x < sw; x++, q += 3) {
      const b = (py * procW + Math.min(procW - 1, Math.floor((sx + x) / f))) * 3;
      roiBg[q] = bgModel[b]; roiBg[q + 1] = bgModel[b + 1]; roiBg[q + 2] = bgModel[b + 2];
    }
  }
  const blobs = detectDiffBlobs(data, sw, sh, roiBg, { diffT: 45, leanT: 10, hue: ballHue(), minArea: 6, maxArea: N / 3 }, roiMask, roiStack);
  let best = null, bd = Infinity;
  for (const b of blobs) { const dd = Math.hypot(sx + b.x - c.x * f, sy + b.y - c.y * f); if (dd < R && dd < bd) { bd = dd; best = b; } }
  return best ? { t, x: (sx + best.x) / f, y: (sy + best.y) / f, d: best.d / f, diff: true } : null;
}

// Choose which blob is the ball: in flight, the one near the predicted spot;
// otherwise the one that moved most (so a static green object can't steal it).
function choose(blobs, t, loose) {
  let pick = null;
  if (state === 'flight' && ballColor) { // in the air: only things that are the ball's colour and size
    const d0 = dMed();
    blobs = blobs.filter((b) => b.d > 0.3 * d0 && b.d < 3 * d0 && colorOk(b, loose));
  }
  if (state === 'flight' && flight?.fit) {
    const q = posAt(flight.fit, t), r = Math.max(25, 5 * dMed());
    let bd = Infinity;
    for (const b of blobs) { const d = Math.hypot(b.x - q.x, b.y - q.y); if (d < r && d < bd) { bd = d; pick = b; } }
    if (!pick && flight.pts.length && flight.pts.length < 8) { // only early on: later, off-arc blobs are leaves, not the ball
      const lp = flight.pts[flight.pts.length - 1];
      for (const b of blobs) { const d = Math.hypot(b.x - lp.x, b.y - lp.y); if (d < r * 2 && d < bd) { bd = d; pick = b; } }
    }
  } else {
    const bd0 = ballD || dMed();
    // a ball is a compact blob: leaf edges and slivers are long and thin
    const compact = (b) => b.area >= 0.45 * b.bw * b.bh && Math.max(b.bw, b.bh) <= 2.5 * Math.min(b.bw, b.bh);
    const sizeOk = (b) => !ballD || (b.d > ballD * 0.4 && b.d < ballD * 2.5);
    const onEdge = (b) => b.x - b.bw / 2 < 3 || b.x + b.bw / 2 > procW - 3 || b.y - b.bh / 2 < 3 || b.y + b.bh / 2 > procH - 3;
    const ballLike = (b) => compact(b) && sizeOk(b) && !onEdge(b) && colorOk(b);
    const lp = recent[recent.length - 1];
    if (locked && lp && t - lastSeen < 0.5) {
      // we have the ball: follow it, never jump to some other green thing across the frame
      const pv = recent[recent.length - 2], dt = t - lp.t;
      const vx = pv && lp.t > pv.t ? (lp.x - pv.x) / (lp.t - pv.t) : 0, vy = pv && lp.t > pv.t ? (lp.y - pv.y) / (lp.t - pv.t) : 0;
      const qx = lp.x + vx * dt, qy = lp.y + vy * dt, r = Math.max(40, 6 * bd0, 1.5 * Math.hypot(vx, vy) * dt);
      let bd = Infinity;
      for (const b of blobs) {
        if (!compact(b) || !sizeOk(b)) continue;
        const d = Math.hypot(b.x - qx, b.y - qy);
        if (d < r && d < bd && colorOk(b)) { bd = d; pick = b; }
      }
    } else {
      // (re)acquire: a ball-colored, ball-shaped blob, preferring one that moves
      let best = -1;
      for (const b of blobs) {
        if (!ballLike(b)) continue;
        let m = Infinity; for (const p of prevBlobs) m = Math.min(m, Math.hypot(b.x - p.x, b.y - p.y));
        if (m === Infinity) m = 0;
        if (m > 2.5 && m > best) { best = m; pick = b; }
      }
      if (!pick && lastSel) {
        let bd = Infinity;
        for (const b of blobs) { const d = Math.hypot(b.x - lastSel.x, b.y - lastSel.y); if (d < Math.max(40, 6 * bd0) && d < bd && ballLike(b)) { bd = d; pick = b; } }
      }
      if (!pick && (!locked || ballColor)) pick = blobs.find(ballLike) || null;
      if (pick && ballColor) locked = true;
    }
  }
  prevBlobs = blobs;
  if (pick) lastSel = pick;
  return pick ? { t, x: pick.x, y: pick.y, d: pick.d } : null;
}

// ---------- throw tracking ----------
function track(det, t) {
  if (det) {
    const lp = recent[recent.length - 1];
    // a big jump means we switched to a different green thing: start the history over
    if (lp && state !== 'flight' && Math.hypot(det.x - lp.x, det.y - lp.y) > Math.max(60, 10 * dMed())) recent = [];
    recent.push(det); lastSeen = t;
  }
  while (recent.length && recent[0].t < t - 1.2) recent.shift();

  if (landWatch) {
    const W = landWatch.pts, m = W.push(...(det ? [det] : []));
    if (t > landWatch.until) landWatch = null;
    else if (det && m >= 3) {
      const a = W[m - 3], b = W[m - 2], c = W[m - 1];
      if (b.y > a.y + 1 && c.y < b.y - 1.5 && b.y > landWatch.relY + 3 * landWatch.d) { learnFloor(b.y, landWatch.d, 'bounce'); landWatch = null; }
    }
  }

  if (calibrating && det) {
    const sp = speedNow();
    if (sp != null && sp < 40) { const d = fullResDiameter(det); if (d) calibrating.push(d); }
    if (calibrating.length >= 20) {
      ppmCal = median(calibrating) / ballM; calibrating = null;
      toast(`Calibrated: ${(ppmCal / 100).toFixed(2)} px per cm (ball ${(ballM * 100).toFixed(1)} cm)`); $('btnCal').classList.remove('on');
    }
  }

  if (state === 'idle' && det && locked && !ppmCal && !ppmLearned.length) {
    const sp = speedNow();
    if (sp != null && sp < 30) { const d = fullResDiameter(det); if (d) { sizeSamples.push(d); if (sizeSamples.length > 90) sizeSamples.shift(); } }
  }
  if (phase === 'recording') {
    if (recStartT == null) recStartT = t;
    if (det) rec.push(det);
    if (state !== 'flight' && t - recStartT > (autoPrev ? 2 : 6)) {
      if (autoPrev) { const a = autoPrev; autoPrev = null; stopClip(); last = a.last; phase = a.phase; setCtl(); updatePanel(); return; }
      stopRecording(t); return;
    }
  }
  if (state === 'cooldown' && t > cooldownUntil) state = 'idle';
  if (det && phase !== 'recording' && srcKind !== 'sim' && det.d > 0.06 * procW && performance.now() > hintUntil + 4000)
    toast('The ball is very close to the camera. Step back 2–3 m so it looks small, then throw sideways across the view.', 5);
  if (phase === 'recording' && state === 'idle' && det) {
    const sp = speedNow();
    if (sp != null && sp > startSpeed && steadyStart()) {
      state = 'flight';
      flight = { pts: recent.filter((p) => p.t >= t - 0.25), preds: [], startT: t, fit: null, k: 0 };
    }
  }
  if (state !== 'flight') return;

  const F = flight;
  F.frames = (F.frames || 0) + 1; if (det) F.seen = (F.seen || 0) + 1; if (det?.relaxed) F.relaxed = (F.relaxed || 0) + 1; if (det?.diff) F.diffs = (F.diffs || 0) + 1;
  if (det && det.t !== F.pts[F.pts.length - 1]?.t) F.pts.push(det);
  const pp = ppm(), fixedAy = pp ? G_EARTH * pp : undefined;
  const tol = Math.max(1.3, 0.18 * dMed());
  const r = findBallistic(F.pts, tol, fixedAy ? 5 : 6, fixedAy);
  if (r) {
    F.fit = r.fit; F.k = r.k;
    const ty = targetY(), l = predictLanding(r.fit, ty);
    if (l) {
      const seg = F.pts.slice(r.k);
      F.preds.push({ t, tau: t - F.pts[r.k].t, x: l.x, sd: landingSpread(seg, ty, fixedAy) ?? 0, tLand: l.t });
    }
  }

  // landing / end conditions
  const n = F.pts.length, ty = targetY();
  let end = null;
  // only "land" after the ball has actually been up in the air and is now coming down
  // (a throw that starts near the frame bottom must not end on its first frame)
  if (F.minY == null || (det && det.y < F.minY)) F.minY = det ? det.y : F.pts[0]?.y;
  const rose = F.minY != null && ty - F.minY > 1.5 * dMed();
  const falling = n >= 2 && F.pts[n - 1].y > F.pts[n - 2].y;
  if (det && det.y >= ty - 1 && rose && falling) end = 'floor';
  else if (!det && t - lastSeen > 0.4) end = 'lost';
  else if (det && n >= 4 && F.fit) {
    const a = F.pts[n - 3], b = F.pts[n - 2], c = F.pts[n - 1];
    if (b.y > a.y + 1 && c.y < b.y - 1.5 && velAt(F.fit, b.t).vy > 0) { F.pts.pop(); end = 'bounce'; }
  }
  if (!end && n >= 6 && t - F.startT > 0.5) { // detections stopped moving: ball at rest, or noise
    const w = F.pts.filter((p) => p.t >= t - 0.35);
    if (w.length >= 4) {
      const span = Math.max(Math.max(...w.map((p) => p.x)) - Math.min(...w.map((p) => p.x)), Math.max(...w.map((p) => p.y)) - Math.min(...w.map((p) => p.y)));
      if (span < Math.max(6, 1.5 * dMed())) end = 'stopped';
    }
  }
  if (!end && t - F.startT > 2.5) end = 'timeout';
  if (end) finish(end, t);
}

// The last few detections look like one ball: same size, away from the frame edge.
// Flickering leaf patches change size frame to frame and sit at the border.
function steadyTrack() {
  const r = recent.slice(-4); if (r.length < 4 || r[3].t - r[0].t > 0.25) return false;
  const ds = r.map((p) => p.d), m = 3;
  if (Math.max(...ds) > 1.8 * Math.min(...ds)) return false;
  return r.every((p) => p.x > m && p.x < procW - m && p.y > m && p.y < procH - m);
}
function steadyStart() { // 3 recent detections, close in time, similar size, not hugging the frame edge
  const r = recent.slice(-3); if (r.length < 3 || r[2].t - r[0].t > 0.2) return false;
  const ds = r.map((p) => p.d); if (Math.max(...ds) > 2.2 * Math.min(...ds)) return false;
  return r.every((p) => p.x > 3 && p.x < procW - 3 && p.y > 3 && p.y < procH - 3);
}
function speedNow() {
  const n = recent.length; if (n < 3) return null;
  const a = recent[n - 3], b = recent[n - 1];
  if (b.t - a.t <= 0 || b.t - a.t > 0.2) return null;
  return Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t);
}

// Size spread of the clean (colour-matched) detections: a ball flying toward or away from
// the camera grows or shrinks a lot, and one camera cannot measure that depth.
function sizeRatio(pts) {
  const ds = pts.filter((p) => !p.diff && !p.relaxed).map((p) => p.d).sort((a, b) => a - b);
  if (ds.length < 6) return 1;
  return ds[Math.floor(ds.length * 0.9)] / Math.max(0.5, ds[Math.floor(ds.length * 0.1)]);
}
function finish(reason, t) {
  const F = flight; flight = null; state = 'cooldown'; cooldownUntil = t + 0.9;
  const tol = Math.max(1.3, 0.18 * Math.min(12, dMed()));
  let free = findBallistic(F.pts, tol, 6, undefined, 'window'), rough = false;
  // a small ball on a 30 fps webcam is noisier than the simulator: try again with a looser fit
  if (!free || free.fit.n < 6) { free = findBallistic(F.pts, tol * 2.5, 6, undefined, 'window'); rough = !!free; }
  if (free) { // a real throw covers ground and lasts: reject tiny jittery "arcs"
    const sg = F.pts.slice(free.k), bd = median(sg.map((p) => p.d)) || dMed();
    const ex = Math.max(Math.max(...sg.map((p) => p.x)) - Math.min(...sg.map((p) => p.x)), Math.max(...sg.map((p) => p.y)) - Math.min(...sg.map((p) => p.y)));
    if (srcKind !== 'sim' && (free.fit.n < 8 || ex < Math.max(40, 8 * bd) || sg[sg.length - 1].t - sg[0].t < 0.2 || sizeRatio(sg) > 2.5)) free = null;
  }
  if (free && free.fit.n >= 6 && srcKind !== 'sim') (window.__throws ||= []).push({ rough, rms: +free.fit.rms.toFixed(2), n: free.fit.n, pts: F.pts.map((p) => [+p.t.toFixed(4), +p.x.toFixed(1), +p.y.toFixed(1), +p.d.toFixed(1)]) });
  if (!free || free.fit.n < 6) {
    const p0 = F.pts[0], p1 = F.pts[F.pts.length - 1];
    window.__lastFail = {
      reason, pts: F.pts.length, frames: F.frames || 0, seen: F.seen || 0,
      ballPx: +dMed().toFixed(1), span: p0 && p1 ? { dx: Math.round(p1.x - p0.x), dy: Math.round(p1.y - p0.y), dt: +(p1.t - p0.t).toFixed(2) } : null,
      bestFitPts: free ? free.fit.n : 0,
      raw: F.pts.map((p) => [+p.t.toFixed(4), +p.x.toFixed(1), +p.y.toFixed(1), +p.d.toFixed(1)]),
    };
    (window.__fails ||= []).push(window.__lastFail);
    console.log('[panacadabra] no clean arc', JSON.stringify({ ...window.__lastFail, raw: undefined }));
    const wasAuto = autoPrev; autoPrev = null;
    // Start was pressed and this was only the wind-up / hand moving the ball: keep recording, wait for the real throw
    if (phase === 'recording' && reason !== 'manual' && recStartT != null && t - recStartT < 6 && t - F.startT < 0.7 && (retries = (retries || 0) + 1) <= 3) {
      state = 'idle'; recent = recent.slice(-2); return;
    }
    const xs = F.pts.map((p) => p.x), ys = F.pts.map((p) => p.y);
    const extent = xs.length ? Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) : 0;
    if (wasAuto && (F.pts.length < 10 || extent < Math.max(30, 6 * dMed()))) { // just the ball being carried around: go back quietly
      if (recorder && recorder.state !== 'inactive') try { recorder.stop(); } catch {}
      last = wasAuto.last; phase = wasAuto.phase; setCtl(); updatePanel(); return;
    }
    phase = 'ready'; setCtl(); stopClip(); updatePanel();
    const sr = sizeRatio(F.pts);
    if (srcKind !== 'sim' && sr > 3) {
      const ds = F.pts.filter((p) => !p.diff && !p.relaxed).map((p) => p.d);
      toast(`The ball flew toward or away from the camera (it looked ${Math.round(Math.max(...ds))} px, then ${Math.max(1, Math.round(Math.min(...ds)))} px). One camera can't see depth: stand 2–3 m away and throw sideways, across the view.`, 9);
    } else toast('Could not find a clean arc. Throw slower and sideways across the frame.', 5);
    return;
  }
  autoPrev = null; phase = 'result'; setCtl(); stopClip();
  frozen.width = view.width; frozen.height = view.height; fctx.drawImage(srcEl, 0, 0, frozen.width, frozen.height);
  const seg = F.pts.slice(free.k), rel = seg[0];
  locked = true; ballD = median(seg.map((p) => p.d));
  // learn the scale from gravity if we were not calibrated (needs a long, clean arc)
  if (!ppmCal && free.fit.n >= 10 && free.fit.rms < tol) {
    ppmLearned.push(free.fit.ay / G_EARTH); if (ppmLearned.length > 6) ppmLearned.shift();
  }
  const pp = ppm();
  const fit = pp && free.fit.n < 10 ? fitBallistic(seg, G_EARTH * pp) : free.fit;
  // a bounce well below the release point is the floor (a catch at hand height is not)
  const bp = seg[seg.length - 1];
  if (reason === 'bounce' && bp.y > rel.y + 3 * ballD) learnFloor(bp.y, ballD, 'bounce');
  else landWatch = { until: t + 1.5, relY: rel.y, d: ballD, pts: [] }; // watch for the bounce after the flight
  const ty = targetY();
  let landX, measured = reason === 'floor' || reason === 'bounce';
  const lp = seg[seg.length - 1];
  if (measured) {
    const v = velAt(fit, lp.t);
    landX = lp.x + (v.vy > 0 ? (ty - lp.y) * v.vx / v.vy : 0);
  } else {
    const l = predictLanding(fit, ty); landX = l ? l.x : lp.x; measured = false;
  }
  const lpar = pp ? launchParams(fit, rel.t, pp) : null;
  const landT = measured ? lp.t : (predictLanding(fit, ty)?.t ?? lp.t);
  const range = Math.abs(landX - rel.x);
  // the model's early call: first prediction made ≥0.15 s after release
  let preds = F.preds.filter((p) => p.tau >= 0);
  if (!preds.length) { // stopped by hand before live tracking kicked in: replay the calls offline
    const fixedAy = pp ? G_EARTH * pp : undefined;
    for (let j = fixedAy ? 5 : 6; j <= seg.length; j++) {
      const f = fitBallistic(seg.slice(0, j), fixedAy), l = f && predictLanding(f, ty);
      if (l) preds.push({ t: seg[j - 1].t, tau: seg[j - 1].t - rel.t, x: l.x, sd: landingSpread(seg.slice(0, j), ty, fixedAy) ?? 0 });
    }
  }
  const early = preds.find((p) => p.tau >= 0.15) || preds[0] || null;
  const tolLock = pp ? Math.max(0.03 * pp, 0.05 * range) : 0.05 * range;
  let lockTau = null;
  for (let i = 0; i < preds.length; i++) {
    if (preds.slice(i).every((p) => Math.abs(p.x - landX) <= tolLock)) { lockTau = preds[i].tau; break; }
  }
  last = {
    reason, fit, free: free.fit, seg, preds, early, landX, measured, rel, lpar, range,
    flightT: landT - rel.t, gMeasured: ppmCal ? free.fit.ay / ppmCal : null, lockTau,
    guessX, targetY: ty, pts: F.pts, n: seg.length, seen: F.seen || seg.length, frames: F.frames || seg.length, relaxed: F.relaxed || 0, diffs: F.diffs || 0,
  };
  toast(`Ball seen in ${last.seen} of ${last.frames} flight frames` + (last.diffs || last.relaxed ? ` · ${last.diffs} via background, ${last.relaxed} as pale blur` : ''), 6);
  history.unshift({
    range, err: early ? Math.abs(early.x - landX) : null, guess: guessX != null ? Math.abs(guessX - landX) : null,
    speed: lpar?.speed, angle: lpar?.angle,
  });
  if (history.length > 8) history.pop();
  ghost.anim = 0;
  updatePanel();
  exploreReset();
  coachThrow();
}

let recorder = null, clipChunks = [], lastClip = null;
function startClip() {
  if (!video.srcObject || typeof MediaRecorder === 'undefined') return;
  try {
    const mt = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    recorder = new MediaRecorder(video.srcObject, { mimeType: mt, videoBitsPerSecond: 12e6 });
    clipChunks = []; recorder.ondataavailable = (e) => e.data.size && clipChunks.push(e.data);
    recorder.onstop = () => { lastClip = new Blob(clipChunks, { type: recorder.mimeType }); $('btnClip').disabled = false; };
    recorder.start();
  } catch { recorder = null; }
}
function stopClip() { if (recorder && recorder.state !== 'inactive') setTimeout(() => recorder.stop(), 300); }

function startRecording() {
  if (!srcEl) return;
  startClip();
  phase = 'recording'; rec = []; recStartT = null; flight = null; state = 'idle'; recent = []; last = null; autoPrev = null;
  for (const r of replayBuf) if (r) r.t = -1e9;
  retries = 0; problemClear();
  coachStop();
  if (srcKind === 'sim' && sim) { if (sim.mode !== 'rest') sim.reset(); simThrowAt = sim.t + 0.5; }
  setCtl(); updatePanel();
}
let autoPrev = null; // result shown before an automatic start, restored if it was not a real throw
function autoStart(t) {
  autoPrev = { last, phase };
  if (typeof coachStop === 'function') coachStop();
  startClip();
  phase = 'recording'; rec = recent.slice(); recStartT = t; flight = null; last = null;
  setCtl(); updatePanel();
}
function stopRecording(t = nowT) {
  if (phase !== 'recording') return;
  if (state === 'flight') { finish('manual', t); return; }
  // no live flight: look for a throw in the whole recording
  const sp = (a, b) => Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1e-3, b.t - a.t);
  let i0 = rec.findIndex((p, i) => i + 2 < rec.length && sp(p, rec[i + 2]) > startSpeed * 0.6);
  if (i0 < 0) { phase = 'ready'; setCtl(); stopClip(); toast('No throw seen in that recording. Press Start, then throw across the frame.', 4); return; }
  let pts = rec.slice(Math.max(0, i0 - 3));
  const ty = targetY();
  for (let i = 2; i < pts.length; i++) {
    const a = pts[i - 2], b = pts[i - 1], c = pts[i];
    if (c.y >= ty - 1) { pts = pts.slice(0, i + 1); break; }
    if (b.y > a.y + 1 && c.y < b.y - 1.5) { pts = pts.slice(0, i); break; }
  }
  flight = { pts, preds: [], startT: pts[0].t, fit: null, k: 0 };
  state = 'flight'; finish('manual', t);
}
function nextThrow() { problemClear(); stopClip(); phase = 'ready'; last = null; state = 'idle'; flight = null; setCtl(); updatePanel(); }
function ctlPress() { phase === 'ready' ? startRecording() : phase === 'recording' ? stopRecording() : nextThrow(); }
function setCtl() {
  const b = $('ctl');
  b.className = phase;
  b.innerHTML = phase === 'ready' ? '● Start <kbd>Space</kbd>' : phase === 'recording' ? '■ Stop <kbd>Space</kbd>' : '↻ Next throw <kbd>Space</kbd>';
}

function resetThrows(all) {
  phase = 'ready'; if (typeof setCtl === 'function' && $('ctl')) setCtl();
  flight = null; state = 'idle'; recent = []; prevBlobs = []; lastFrameT = null;
  if (all) { last = null; guessX = null; history.length = 0; sizeSamples = []; }
  updatePanel();
}

// ---------- drawing ----------
let labelSlots = [];
function render(det, t) {
  labelSlots = [];
  if (phase === 'result' && frozen.width) { // scrubbing the explorer shows the real camera frame of that moment
    const rf = last && last.fit && !$('exWrap').hidden ? replayFrame(last.rel.t + ex.tau) : null;
    vctx.drawImage(rf ? rf.c : frozen, 0, 0, view.width, view.height);
  }
  else vctx.drawImage(srcEl, 0, 0, view.width, view.height);
  const X = (x) => x * k, Y = (y) => y * k;

  if (showMask && imgData) {
    const m = pctx.createImageData(procW, procH);
    for (let i = 0; i < mask.length; i++) if (mask[i]) { m.data[i * 4 + 1] = 255; m.data[i * 4 + 3] = 170; }
      else if ((exNow || exclude) && (exNow || exclude)[i]) { m.data[i * 4] = 255; m.data[i * 4 + 3] = 70; }
    pctx.putImageData(m, 0, 0);
    vctx.drawImage(proc, 0, 0, view.width, view.height);
  }

  // floor
  const fy = floorY ?? procH - 1;
  vctx.save(); vctx.setLineDash([10, 8]); vctx.strokeStyle = 'rgba(255,255,255,.35)'; vctx.lineWidth = 2;
  vctx.beginPath(); vctx.moveTo(0, Y(fy)); vctx.lineTo(view.width, Y(fy)); vctx.stroke(); vctx.restore();
  label(floorSrc === 'auto' ? 'floor (auto)' : floorY == null ? 'floor? finds itself after the first bounce' : 'floor', 10, Y(fy) - 8, 'rgba(255,255,255,.55)');

  const F = flight, L = last;
  const pts = F ? F.pts : L ? L.seg : [];
  const fit = F ? F.fit : L ? L.fit : null;

  // tracked trail
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]; vctx.fillStyle = C.ball; vctx.globalAlpha = 0.35 + 0.65 * (i / pts.length);
    vctx.beginPath(); vctx.arc(X(p.x), Y(p.y), Math.max(3, k * 1.6), 0, 7); vctx.fill();
  }
  vctx.globalAlpha = 1;

  // fitted path + landing call
  if (fit) {
    const ty = F ? targetY() : L.targetY;
    const l = predictLanding(fit, ty);
    const tStart = F ? F.pts[F.k].t : L.rel.t;
    const tEnd = l ? l.t : fit.tEnd;
    vctx.strokeStyle = C.model; vctx.lineWidth = 2.5; vctx.setLineDash(F ? [] : [6, 6]);
    vctx.beginPath();
    for (let i = 0; i <= 60; i++) { const q = posAt(fit, tStart + (tEnd - tStart) * i / 60); i ? vctx.lineTo(X(q.x), Y(q.y)) : vctx.moveTo(X(q.x), Y(q.y)); }
    vctx.stroke(); vctx.setLineDash([]);
    if (F && l) {
      const pr = F.preds[F.preds.length - 1];
      marker(l.x, fy, C.model, 'MODEL', pr?.sd);
      const dt = Math.max(0, l.t - t);
      const sp = predictText(l.x);
      label(`lands in ${dt.toFixed(2)} s ${sp}`, X(l.x) + 10, Y(fy) - 40, C.model, true);
    }
  }
  if (F && phase === 'recording') { const s = liveStats(t); drawHud(s); updateLivePanel(s); }
  if (L && !F) {
    if (L.early) marker(L.early.x, fy, C.model, `MODEL @${L.early.tau.toFixed(2)}s`, L.early.sd, true);
    marker(L.landX, fy, C.ball, L.measured ? 'REAL' : 'REAL≈');
    if (L.lpar) { // release + apex
      const a = posAt(L.fit, L.lpar.tApex);
      ring(L.rel.x, L.rel.y, C.dim); if (L.lpar.apexHeight > 0.02) { ring(a.x, a.y, C.dim); label(`peak ${(L.lpar.apexHeight * 100).toFixed(0)} cm`, X(a.x) + 10, Y(a.y) - 10, C.dim); }
    }
    drawGhost();
  }
  drawExplore(!!F);
  if (guessX != null) marker(guessX, fy, C.guess, 'GUESS');

  // current detection
  if (det) {
    vctx.strokeStyle = state === 'flight' ? C.model : C.ball; vctx.lineWidth = 2;
    vctx.beginPath(); vctx.arc(X(det.x), Y(det.y), Math.max(10, X(det.d) * 0.8), 0, 7); vctx.stroke();
  }

  // banner + hint
  setBanner();
  $('hint').textContent = performance.now() < hintUntil ? hint
    : clickMode === 'pick' ? 'Click on the ball to sample its color'
    : clickMode === 'floor' ? 'Click where the ball will land (floor / table edge)'
    : clickMode === 'guess' ? 'Click on the floor where you think it lands'
    : calibrating ? `Hold the ball still in the throw plane… ${calibrating.length}/20`
    : '';
  $('hint').style.display = $('hint').textContent ? '' : 'none';
}

function predictText(x) {
  const pp = ppm(); if (!pp || !flight) return '';
  const rel = flight.pts[flight.k]; return `· ${(Math.abs(x - rel.x) / pp).toFixed(2)} m`;
}

function marker(x, fy, color, text, sdPx, hollow) {
  const X = x * k, Y = fy * k;
  vctx.strokeStyle = color; vctx.fillStyle = color; vctx.lineWidth = 2.5;
  vctx.beginPath(); vctx.moveTo(X, Y - 28); vctx.lineTo(X, Y + 6); vctx.stroke();
  vctx.beginPath(); vctx.moveTo(X, Y - 28); vctx.lineTo(X + 16, Y - 22); vctx.lineTo(X, Y - 16); hollow ? vctx.stroke() : vctx.fill();
  if (sdPx) { // error bar ±1σ
    const s = Math.min(sdPx * k, 300);
    vctx.lineWidth = 2; vctx.beginPath(); vctx.moveTo(X - s, Y + 12); vctx.lineTo(X + s, Y + 12);
    vctx.moveTo(X - s, Y + 6); vctx.lineTo(X - s, Y + 18); vctx.moveTo(X + s, Y + 6); vctx.lineTo(X + s, Y + 18); vctx.stroke();
  }
  // stack labels that would overlap (guess / model / real often land close together)
  vctx.font = '700 13px ui-monospace, SF Mono, Menlo, monospace';
  const w = vctx.measureText(text).width, x0 = X + 4, x1 = X + 4 + w;
  let row = 0;
  while (labelSlots.some((s) => s.row === row && x0 < s.x1 + 10 && x1 > s.x0 - 10)) row++;
  labelSlots.push({ row, x0, x1 });
  label(text, x0, Y + 34 + row * 20, color, true);
}
function ring(x, y, color) { vctx.strokeStyle = color; vctx.lineWidth = 1.5; vctx.beginPath(); vctx.arc(x * k, y * k, 7, 0, 7); vctx.stroke(); }
function label(text, x, y, color, bold) {
  vctx.font = `${bold ? 700 : 500} 13px ui-monospace, SF Mono, Menlo, monospace`;
  const w = vctx.measureText(text).width;
  vctx.fillStyle = 'rgba(7,9,12,.72)'; vctx.fillRect(x - 4, y - 13, w + 8, 18);
  vctx.fillStyle = color; vctx.fillText(text, x, y);
}

function ghostRun(base = false) {
  const L = last; if (!L || !L.lpar) return null;
  const pp = ppm();
  return simulate({
    x0: L.rel.x, y0: L.rel.y, dir: L.lpar.dir, speed: L.lpar.speed * (base ? 1 : ghost.speed),
    angleDeg: L.lpar.angle + (base ? 0 : ghost.angle), g: base ? G_EARTH : ghost.g, ppm: pp, targetY: L.targetY,
  });
}
const ghostChanged = () => ghost.angle !== 0 || ghost.speed !== 1 || ghost.g !== G_EARTH;
function drawGhost() {
  const L = last; if (!L || !L.lpar) return;
  if (!ghostChanged()) return;
  const s = ghostRun(); if (!s) return;
  const X = (x) => x * k, Y = (y) => y * k;
  vctx.strokeStyle = C.ghost; vctx.lineWidth = 2.5; vctx.setLineDash([3, 7]);
  vctx.beginPath(); s.path.forEach((p, i) => (i ? vctx.lineTo(X(p.x), Y(p.y)) : vctx.moveTo(X(p.x), Y(p.y)))); vctx.stroke(); vctx.setLineDash([]);
  // animated ghost ball, real time (slowed for Jupiter-fast flights)
  ghost.anim += 1 / 60; const T = s.land?.t ?? 1, tt = ghost.anim % (T + 0.8);
  const p = s.path[Math.min(s.path.length - 1, Math.round(Math.min(tt, T) * 120))];
  vctx.fillStyle = C.ghost; vctx.globalAlpha = 0.85; vctx.beginPath(); vctx.arc(X(p.x), Y(p.y), Math.max(6, last.seg[0].d * k * 0.6), 0, 7); vctx.fill(); vctx.globalAlpha = 1;
  if (s.land) marker(s.land.x, floorY ?? procH - 1, C.ghost, 'GHOST');
}

function setBanner() {
  const b = $('banner');
  let html;
  if (needPick()) html = `<span class="step" style="color:var(--guess)">STEP 1</span>Hold the ball up and <b style="color:var(--ball)">click on it</b>`;
  else if (state === 'flight' && phase === 'recording') html = `<span class="step" style="color:var(--bad)">●</span><span style="color:var(--model)">TRACKING · predicting landing</span>`;
  else if (phase === 'recording') html = `<span class="step" style="color:var(--bad)">● REC ${recStartT != null ? (nowT - recStartT).toFixed(1) : '0.0'}s</span>Throw now. It stops by itself when the ball lands`;
  else if (phase === 'ready' && !last) html = guessX == null
    ? `<span class="step">READY</span>Guess where it lands <kbd>G</kbd>, then press <b>Start</b>`
    : `<span class="step">READY</span>Press <b>Start</b> (Space), then throw`;
  else if (last) {
    const g = last.guessX != null ? Math.abs(last.guessX - last.landX) : null, m = last.early ? Math.abs(last.early.x - last.landX) : null;
    html = `<span class="step">3</span>` +
      (m != null ? `Model off by <span style="color:var(--model)">${fmtCm(m)}</span>` : 'Throw tracked') +
      (g != null ? ` · you off by <span style="color:var(--guess)">${fmtCm(g)}</span>` : '') +
      ` · explore it, or press Next throw`;
  }
  if (b.innerHTML !== html) b.innerHTML = html;
}

// ---------- live numbers during flight ----------
function liveStats(t) {
  const F = flight; if (!F || !F.fit || !F.pts[F.k]) return null;
  const pp = ppm(), rel = F.pts[F.k], ty = targetY();
  const v = velAt(F.fit, t), q = posAt(F.fit, t), l = predictLanding(F.fit, ty);
  const seg = F.pts.slice(F.k);
  let g = null, gsd = null;
  if (ppmCal && seg.length >= 6) { // measured g needs a real scale, not one learned from gravity
    const free = fitBallistic(seg);
    if (free && free.ay > 0) { g = free.ay / ppmCal; const sd = accelSpread(seg); gsd = sd != null ? sd / ppmCal : null; }
  }
  return {
    tau: Math.max(0, t - rel.t),
    speed: pp ? Math.hypot(v.vx, v.vy) / pp : null,
    height: pp ? Math.max(0, (ty - q.y) / pp) : null,
    landIn: l ? Math.max(0, l.t - t) : null,
    landDist: l && pp ? Math.abs(l.x - rel.x) / pp : null,
    flightT: l ? l.t - rel.t : null,
    lpar: pp ? launchParams(F.fit, rel.t, pp) : null,
    g, gsd,
  };
}

function drawHud(s) {
  if (!s) return;
  const sc = Math.max(0.8, view.width / 1100), pp = ppm();
  const gTxt = s.g != null ? `${s.g.toFixed(2)} ± ${s.gsd != null ? s.gsd.toFixed(2) : '…'} m/s²`
    : pp ? '9.81 assumed (C to measure)' : 'needs scale (C)';
  const rows = [
    ['TIME', `${s.tau.toFixed(2)} s`],
    ['SPEED', s.speed != null ? `${s.speed.toFixed(1)} m/s · ${(s.speed * 3.6).toFixed(0)} km/h` : 'needs scale (C)'],
    ['HEIGHT', s.height != null ? `${s.height.toFixed(2)} m` : '–'],
    ['GRAVITY', gTxt],
    ['LANDS', s.landIn != null ? `in ${s.landIn.toFixed(2)} s${s.landDist != null ? ` · ${s.landDist.toFixed(2)} m` : ''}` : '…'],
  ];
  const x = 16 * sc, y = 16 * sc, lh = 26 * sc, w = 360 * sc, h = 16 * sc + rows.length * lh;
  vctx.save();
  vctx.fillStyle = 'rgba(7,9,12,.8)'; vctx.strokeStyle = 'rgba(59,232,255,.45)'; vctx.lineWidth = 1.5;
  vctx.beginPath(); vctx.roundRect ? vctx.roundRect(x, y, w, h, 10 * sc) : vctx.rect(x, y, w, h); vctx.fill(); vctx.stroke();
  rows.forEach(([k2, v2], i) => {
    const yy = y + 12 * sc + lh * (i + 0.7);
    vctx.font = `600 ${11 * sc}px ui-monospace, SF Mono, Menlo, monospace`; vctx.fillStyle = C.dim; vctx.fillText(k2, x + 14 * sc, yy);
    vctx.font = `700 ${16 * sc}px ui-monospace, SF Mono, Menlo, monospace`;
    vctx.fillStyle = k2 === 'GRAVITY' && s.g != null ? C.ball : k2 === 'LANDS' ? C.model : '#e8edf2';
    vctx.fillText(v2, x + 100 * sc, yy);
  });
  vctx.restore();
}

function updateLivePanel(s) {
  const set = (id, v) => { const el = $(id); if (el.innerHTML !== v) el.innerHTML = v; };
  const u = (v, unit) => `${v}<span class="u">${unit}</span>`;
  $('statsTitle').textContent = 'Live · this throw';
  if (!s) return;
  set('sSpeed', s.lpar ? u(s.lpar.speed.toFixed(2), `m/s · ${(s.lpar.speed * 3.6).toFixed(1)} km/h`) : '…');
  set('sAngle', s.lpar ? u(s.lpar.angle.toFixed(1), '°') : '…');
  set('sApex', s.lpar ? u((s.lpar.apexHeight * 100).toFixed(0), 'cm') : '…');
  set('sRange', s.landDist != null ? u(s.landDist.toFixed(2), 'm predicted') : '…');
  set('sTime', s.flightT != null ? u(s.flightT.toFixed(2), 's predicted') : '…');
  if (s.g != null) { $('sGk').textContent = 'Gravity (live fit)'; set('sG', u(`${s.g.toFixed(2)}±${s.gsd != null ? s.gsd.toFixed(2) : '…'}`, 'm/s²')); }
  else { $('sGk').textContent = 'Gravity'; set('sG', ppm() ? u('9.81', 'assumed') : '…'); }
}

// ---------- side panel ----------
function updatePanel() {
  $('statsTitle').textContent = 'Last throw';
  const L = last, set = (id, v) => { $(id).innerHTML = v; };
  const u = (v, unit) => `${v}<span class="u">${unit}</span>`;
  if (!L) {
    ['sSpeed', 'sAngle', 'sApex', 'sRange', 'sTime', 'sG', 'sLock', 'cGuess', 'cModel', 'cReal'].forEach((id) => set(id, '–'));
  } else {
    const pp = ppm();
    set('sSpeed', L.lpar ? u(L.lpar.speed.toFixed(2), `m/s · ${(L.lpar.speed * 3.6).toFixed(1)} km/h`) : '?');
    set('sAngle', L.lpar ? u(L.lpar.angle.toFixed(1), '°') : '?');
    set('sApex', L.lpar ? u((L.lpar.apexHeight * 100).toFixed(0), 'cm') : '?');
    set('sRange', pp ? u((L.range / pp).toFixed(2), 'm') : u(Math.round(L.range), 'px'));
    set('sTime', u(L.flightT.toFixed(2), 's'));
    if (L.gMeasured) { $('sGk').textContent = 'Gravity (measured)'; set('sG', u(L.gMeasured.toFixed(2), 'm/s²')); }
    else { $('sGk').textContent = 'Gravity'; set('sG', u('9.81', 'm/s² assumed')); }
    set('sLock', L.lockTau != null
      ? `<span class="lock">locked ${L.lockTau.toFixed(2)} s after release</span> · ${Math.round(100 * L.lockTau / Math.max(L.flightT, 1e-3))}% into flight`
      : 'never settled (short arc)');
    set('cGuess', L.guessX != null ? `${fmtCm(L.guessX - L.landX)} off` : '–');
    set('cModel', L.early ? `${fmtCm(L.early.x - L.landX)} off @${L.early.tau.toFixed(2)}s` : '–');
    set('cReal', `${pp ? (L.range / pp).toFixed(2) + ' m' : Math.round(L.range) + ' px'}${L.measured ? '' : ' (extrap.)'}`);
  }
  updateGhostText();
  const h = $('hist');
  h.innerHTML = history.length ? history.map((x, i) => `<div><span>#${history.length - i} ${fmtCm(x.range)}${x.angle != null ? ` · ${x.angle.toFixed(0)}°` : ''}</span><span>${x.err != null ? `model ${fmtCm(x.err)}` : ''}${x.guess != null ? ` · you ${fmtCm(x.guess)}` : ''}</span></div>`).join('')
    : '<div><span>none yet</span></div>';
  drawProgress();
}
function updateGhostText() {
  $('gAngleV').textContent = `${ghost.angle >= 0 ? '+' : ''}${ghost.angle}°`;
  $('gSpeedV').textContent = `×${ghost.speed.toFixed(2)}`;
  const s = ghostRun();
  if (!last) { $('gOut').textContent = 'Throw once to unlock the ghost.'; return; }
  if (!last.lpar) { $('gOut').textContent = 'Need a scale: calibrate (C) or make one long throw.'; return; }
  if (!ghostChanged()) { $('gOut').textContent = 'Move a slider or pick a planet to re-run this throw.'; return; }
  const b = ghostRun(true);
  if (!s?.land || !b?.land) { $('gOut').textContent = 'Ghost never lands in frame.'; return; }
  // compare with the same throw re-run unchanged, so only the change you made shows up
  const d = (s.land.x - b.land.x) * last.lpar.dir / ppm();
  const dist = Math.abs(d) >= 1 ? `${Math.abs(d).toFixed(2)} m` : `${Math.abs(d * 100).toFixed(0)} cm`;
  $('gOut').innerHTML = `Ghost lands <b style="color:var(--ghost)">${dist} ${d >= 0 ? 'farther' : 'shorter'}</b> · flight ${s.land.t.toFixed(2)} s`;
}

function diag(det) {
  $('dFps').textContent = fpsEma ? `${fpsEma.toFixed(0)} fps` : '–';
  $('dMs').textContent = `${msEma.toFixed(1)} ms`;
  $('dBall').textContent = det ? `${det.d.toFixed(1)} px` : 'not seen';
  $('dScale').textContent = ppmCal ? `${(ppmCal / 100).toFixed(2)} px/cm (calibrated)` : ppmLearned.length ? `${(ppm() / 100).toFixed(2)} px/cm (from gravity)` : ppm() ? `${(ppm() / 100).toFixed(2)} px/cm (rough, ball size)` : 'unknown';
  const f = flight?.fit || last?.fit; $('dFit').textContent = f ? `${f.n} / ${f.rms.toFixed(2)} px${f.fixedG ? ' (g fixed)' : ''}` : '–';
  $('dState').textContent = state;
}

// ---------- input ----------
function procXY(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * procW, y: (e.clientY - r.top) / r.height * procH };
}
view.addEventListener('click', (e) => {
  const p = procXY(e);
  if (!clickMode && !needPick() && exploreClick(p)) return;
  if (!clickMode && needPick()) clickMode = 'pick';
  if (clickMode === 'pick' && imgData) {
    // the ball is the most colourful thing near the click: average the most saturated third
    const px = [];
    for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++) {
      if (dx * dx + dy * dy > 100) continue;
      const x = Math.round(p.x) + dx, y = Math.round(p.y) + dy; if (x < 0 || y < 0 || x >= procW || y >= procH) continue;
      const j = (y * procW + x) * 4, [h, s, v] = rgbToHsv(imgData.data[j], imgData.data[j + 1], imgData.data[j + 2]);
      if (v > 0.15) px.push({ h, s, v });
    }
    px.sort((a, b) => b.s - a.s);
    const top = px.slice(0, Math.max(5, Math.floor(px.length / 3)));
    let sx = 0, sy = 0, ss = 0, sv = 0;
    for (const q of top) { sx += Math.cos(q.h * Math.PI / 180); sy += Math.sin(q.h * Math.PI / 180); ss += q.s; sv += q.v; }
    const n = Math.max(1, top.length);
    const h = (Math.atan2(sy, sx) * 180 / Math.PI + 360) % 360, s = ss / n, v = sv / n;
    if (s < 0.2) { toast('That spot is not colourful. Click right on the ball.', 3); setMode(null); return; }
    // reds, oranges and pinks sit next to skin and lips, so their hue window is narrower
    const warm = Math.abs(((h - 10 + 540) % 360) - 180) < 40, half = warm ? 14 : 22;
    setRange('hMin', Math.round((h - half + 360) % 360)); setRange('hMax', Math.round((h + half) % 360));
    setRange('sMin', Math.round(Math.max(15, s * 55))); setRange('vMin', Math.round(Math.max(10, v * 45)));
    lastSel = { x: p.x, y: p.y }; locked = true; ballD = null; recent = [];
    ballColor = { h, s, v }; saveBallColor();
    toast(`Locked on the ball · hue ${h.toFixed(0)}°, sat ${(s * 100).toFixed(0)}%, bright ${(v * 100).toFixed(0)}%`);
  } else if (clickMode === 'floor') { floorY = p.y; floorSrc = 'manual'; toast('Floor set'); }
  else if (clickMode === 'guess') { guessX = p.x; last = null; updatePanel(); toast('Guess placed. Press Start (Space), then throw!'); }
  setMode(null);
});
function setMode(m) {
  clickMode = clickMode === m ? null : m;
  $('btnPick').classList.toggle('on', clickMode === 'pick');
  $('btnFloor').classList.toggle('on', clickMode === 'floor');
  $('btnGuess').classList.toggle('on', clickMode === 'guess');
}
function setRange(id, v) { $(id).value = v; $(id).dispatchEvent(new Event('input')); }

$('btnPick').onclick = () => setMode('pick');
$('btnFloor').onclick = () => setMode('floor');
$('btnGuess').onclick = () => setMode('guess');
$('btnCal').onclick = () => {
  calibrating = calibrating ? null : []; $('btnCal').classList.toggle('on', !!calibrating);
};
$('btnIgnore').onclick = () => {
  if (exclude) { exclude = null; $('btnIgnore').classList.remove('on'); toast('Static mask cleared'); return; }
  exclude = new Uint8Array(mask.length);
  for (let y = 0; y < procH; y++) for (let x = 0; x < procW; x++) {
    if (!mask[y * procW + x]) continue;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < procW && yy < procH) exclude[yy * procW + xx] = 1;
    }
  }
  $('btnIgnore').classList.add('on'); toast('Everything ball-coloured right now is ignored (take the ball out of view first)');
};
$('btnMask').onclick = () => { showMask = !showMask; $('btnMask').classList.toggle('on', showMask); };
$('ctl').onclick = ctlPress;
$('btnFlip').onclick = () => setFlip(!flipCam);
$('btnFlip').classList.toggle('on', flipCam);
$('btnClip').onclick = () => {
  if (!lastClip) return;
  const a = document.createElement('a'); a.href = URL.createObjectURL(lastClip);
  a.download = `throw-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.${lastClip.type.includes('mp4') ? 'mp4' : 'webm'}`; a.click();
};
$('btnReset').onclick = () => resetThrows(true);
$('source').onchange = (e) => setSource(e.target.value);
$('camera').onchange = (e) => startCamera(e.target.value);

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const key = e.key.toLowerCase();
  if (key === ' ' || key === 'enter') { e.preventDefault(); ctlPress(); }
  else if (key === 'p') setMode('pick'); else if (key === 'f') setMode('floor'); else if (key === 'g') setMode('guess');
  else if (key === 'c') $('btnCal').click(); else if (key === 'i') $('btnIgnore').click();
  else if (key === 'm') $('btnMask').click(); else if (key === 'r') resetThrows(true);
});

// sliders
const bind = (id, fn, fmt) => { const el = $(id); const f = () => { fn(+el.value); $(id + 'V').textContent = fmt(+el.value); }; el.addEventListener('input', f); f(); };
bind('hMin', (v) => (P.hMin = v), (v) => `${v}°`);
bind('hMax', (v) => (P.hMax = v), (v) => `${v}°`);
bind('sMin', (v) => (P.sMin = v / 100), (v) => `${v}%`);
bind('vMin', (v) => (P.vMin = v / 100), (v) => `${v}%`);
bind('startSpd', (v) => (startSpeed = v), (v) => `${v}`);
bind('ballCm', (v) => { ballM = v / 100; }, (v) => `${v}`);
$('gAngle').addEventListener('input', (e) => { ghost.angle = +e.target.value; ghost.anim = 0; updateGhostText(); });
$('gSpeed').addEventListener('input', (e) => { ghost.speed = +e.target.value / 100; ghost.anim = 0; updateGhostText(); });
$('gGrav').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  ghost.g = +b.dataset.g; ghost.anim = 0;
  [...$('gGrav').children].forEach((x) => x.classList.toggle('on', x === b)); updateGhostText();
});

// Start on the camera; fall back to the simulator if there is no camera or no permission.
(async () => {
  loopSim();
  const qv = new URLSearchParams(location.search).get('video');
  if (qv) {
    $('source').value = 'file'; srcKind = 'file';
    video.src = qv; video.loop = true; await video.play().catch(() => {});
    await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
    srcEl = video; srcW = video.videoWidth; srcH = video.videoHeight; setupSizes(); loopVideo(); return;
  }
  try {
    $('source').value = 'camera';
    await setSource('camera');
    if (srcEl !== video && srcEl !== camFlip) throw new Error('no camera');
  } catch {
    $('source').value = 'sim';
    await setSource('sim');
  }
})();

// debug handle (handy in the browser console)
window.__lt = {
  get state() { return state; }, get flight() { return flight; }, get last() { return last; },
  get recent() { return recent; }, get sim() { return sim; }, get floorY() { return floorY; }, get floorSrc() { return floorSrc; }, clearFloor() { floorY = null; floorSrc = null; floorHits = []; }, ppm,
  // advance the simulator by n frames without waiting for the screen (for testing)
  replay(t) { const r = replayFrame(t); return r ? { t: r.t, w: r.c.width } : null; },
  tick(n = 1) { for (let i = 0; i < n; i++) { sim.step(sim.dt); sim.draw(); frame(sim.t); } },
};

// ---------- learning outcome: are the kid's guesses getting closer? ----------
function drawProgress() {
  const svg = $('prog'), g = history.slice().reverse().filter((x) => x.guess != null).map((x) => x.guess);
  if (!svg) return;
  if (g.length === 0) { svg.innerHTML = ''; return; }
  const W = 300, H = 84, pad = 10, max = Math.max(...g) * 1.15 || 1, n = Math.max(g.length, 2);
  const X = (i) => pad + (W - 2 * pad) * (n === 1 ? 0.5 : i / (n - 1)), Y = (v) => H - pad - (H - 2 * pad) * (v / max);
  const pts = g.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
  svg.innerHTML = `<polyline points="${pts}" fill="none" stroke="var(--guess)" stroke-width="2.5" stroke-linejoin="round"/>` +
    g.map((v, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="4" fill="var(--guess)"><title>throw ${i + 1}: off by ${fmtCm(v)}</title></circle>`).join('') +
    `<text x="${pad}" y="${pad + 2}" fill="var(--dim)" font-size="10">miss distance</text>`;
  const t = $('progTxt');
  if (g.length === 1) t.textContent = `First guess off by ${fmtCm(g[0])}. Guess again before the next throw.`;
  else {
    const first = g[0], lastG = g[g.length - 1], k = first / Math.max(lastG, 1e-6);
    t.innerHTML = k >= 1.2
      ? `First guess off by ${fmtCm(first)}, latest off by ${fmtCm(lastG)}: <b style="color:var(--guess)">${k.toFixed(1)}× closer</b> in ${g.length} throws.`
      : `First guess off by ${fmtCm(first)}, latest off by ${fmtCm(lastG)}. Watch the arc and adjust.`;
  }
}

// ---------- AI coach: sees the throw, explains it, asks a question, listens to the answer ----------
let coachTurns = [], coachStats = null, coachImg = null, coachLast = '', coachVoice = false, coachBusy = false, coachSeq = 0;
const coachEl = () => $('coach');
function coachState(s) { $('coachState').textContent = s || ''; }
function coachShow(text, you) {
  coachEl().innerHTML = '';
  if (you) { const y = document.createElement('span'); y.className = 'you'; y.textContent = `You: "${you}"`; coachEl().append(y, document.createElement('br')); }
  coachEl().append(document.createTextNode(text));
}
// Natural voice (Kokoro, in a worker); the browser's built-in voice covers the seconds before it loads.
let ttsWorker = null, ttsReady = false, ttsId = 0, audioCtx = null, playAt = 0, playing = [];
function ttsInit() {
  try {
    ttsWorker = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
    ttsWorker.onmessage = ({ data }) => {
      if (data.type === 'ready') { ttsReady = true; voiceLabel(); console.log('[voice] natural voice ready on', data.device); }
      else if (data.type === 'audio' && data.id === ttsId) playChunk(data.audio, data.sr);
      else if (data.type === 'done' && data.id === ttsId) {
        const left = Math.max(0, playAt - (audioCtx?.currentTime || 0));
        setTimeout(() => { if (data.id === ttsId) coachState(''); }, left * 1000);
      } else if (data.type === 'error') {
        console.warn('[voice]', data.error);
        if (!ttsReady) { ttsWorker = null; voiceLabel(); } else if (data.id === ttsId && coachLast) robotSpeak(coachLast);
      }
    };
    ttsWorker.postMessage({ type: 'load' });
  } catch (e) { console.warn('[voice] worker failed', e); ttsWorker = null; }
}
function playChunk(samples, sr) {
  audioCtx ||= new AudioContext();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const buf = audioCtx.createBuffer(1, samples.length, sr); buf.copyToChannel(samples, 0);
  const src = audioCtx.createBufferSource(); src.buffer = buf; src.connect(audioCtx.destination);
  playAt = Math.max(playAt, audioCtx.currentTime + 0.05); src.start(playAt); playAt += buf.duration;
  playing.push(src); src.onended = () => { playing = playing.filter((x) => x !== src); };
  coachState('speaking');
}
function stopAudio() {
  ttsId++; if (ttsWorker) ttsWorker.postMessage({ type: 'cancel', id: ttsId });
  for (const s of playing) try { s.stop(); } catch {}
  playing = []; playAt = 0;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
function robotSpeak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = speechSynthesis.getVoices().find((x) => /Samantha|Google US English|Karen|Daniel/.test(x.name) && /^en/.test(x.lang)) ||
    speechSynthesis.getVoices().find((x) => /^en/.test(x.lang));
  if (v) u.voice = v;
  u.rate = 1.02; u.pitch = 1.05;
  u.onstart = () => coachState('speaking'); u.onend = () => coachState('');
  speechSynthesis.speak(u);
}
function speak(text) {
  coachLast = text;
  if (!coachVoice) return;
  stopAudio();
  if (ttsWorker && ttsReady) { coachState('speaking'); ttsWorker.postMessage({ type: 'speak', id: ttsId, text, voice: 'af_heart', speed: 1 }); }
  else robotSpeak(text);
}
function voiceLabel() {
  const b = $('btnVoice'); if (!b) return;
  b.textContent = !coachVoice ? 'Voice off' : ttsReady ? 'Voice: natural' : ttsWorker ? 'Voice: loading…' : 'Voice: basic';
}
// browsers only allow audio after a click: unlock it on the first one
addEventListener('pointerdown', () => { audioCtx ||= new AudioContext(); if (audioCtx.state === 'suspended') audioCtx.resume(); }, { once: true });
function coachStop() { coachSeq++; stopAudio(); coachState(''); }

function throwStats(L) {
  const pp = ppm(), m = !!pp, conv = (px) => (m ? +(Math.abs(px) / pp).toFixed(2) : Math.round(Math.abs(px)));
  const dir = Math.sign(L.landX - L.rel.x) || 1;
  const gs = history.slice().reverse().filter((x) => x.guess != null).map((x) => conv(x.guess));
  return {
    units: m ? 'm' : 'px',
    guessOff: L.guessX != null ? conv(L.guessX - L.landX) : null,
    guessSide: L.guessX != null ? ((L.guessX - L.landX) * dir < 0 ? 'the guess was too short' : 'the guess was too far') : null,
    modelOff: L.early ? conv(L.early.x - L.landX) : null, modelTau: L.early ? +L.early.tau.toFixed(2) : null,
    range: conv(L.range), flightT: +L.flightT.toFixed(2),
    speed: L.lpar ? +L.lpar.speed.toFixed(1) : null, angle: L.lpar ? Math.round(L.lpar.angle) : null,
    apex: L.lpar ? +L.lpar.apexHeight.toFixed(2) : null, g: L.gMeasured ? +L.gMeasured.toFixed(1) : null,
    history: gs,
  };
}
// If the coach API is unreachable, still say something true and useful.
function localCoach(s) {
  const u = s.units === 'm' ? ' meters' : ' pixels';
  let a = s.guessOff != null ? `Your guess was off by ${s.guessOff}${u}, ${s.guessSide.replace('the guess was ', '')}. ` : 'Nice throw! ';
  if (s.angle != null) a += s.angle > 55 ? `You threw it steep, at ${s.angle} degrees, so it went high but not very far. ` :
    s.angle < 35 ? `You threw it flat, at ${s.angle} degrees, so gravity pulled it down before it could go far. ` :
    `${s.angle} degrees is close to 45, the angle that goes farthest. `;
  else a += 'Gravity pulled the ball down into a curve called a parabola. ';
  return a + 'If you threw the same way on the Moon, would it land closer or farther?';
}
async function coachAsk(answer) {
  if (!coachStats) return;
  const my = ++coachSeq; coachBusy = true; coachState(answer ? 'thinking about your answer…' : 'watching your throw…');
  $('btnTalk').disabled = true; $('coachInput').disabled = true; $('coachSend').disabled = true;
  let say = null;
  try {
    const r = await fetch('/api/coach', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: coachImg, stats: coachStats, turns: coachTurns, answer, problem: problem && !problem.solved ? problem.key : null }) });
    const j = await r.json(); say = j.say || null;
    if (!say && j.error) console.warn('[coach]', j.error);
  } catch (e) { console.warn('[coach] offline', e); }
  if (my !== coachSeq) return; // a new throw started meanwhile
  if (say && problem && /\[SOLVED\]/.test(say)) { say = say.replace(/\s*\[SOLVED\]\s*/g, ' ').trim(); problemSolved(); }
  if (!say) say = answer ? "Good thinking! Try it with the ghost: pick the Moon and see where it lands." : localCoach(coachStats);
  if (answer) coachTurns.push({ role: 'user', text: `The kid answered: "${answer}"` });
  coachTurns.push({ role: 'assistant', text: say });
  coachShow(say, answer); speak(say);
  coachBusy = false; coachState(coachVoice ? 'speaking' : ''); $('btnTalk').disabled = !SR; $('btnSay').disabled = false;
  $('coachInput').disabled = false; $('coachSend').disabled = false; $('btnProblem').disabled = !problemReady();
}
function coachThrow() {
  const L = last; if (!L) return;
  coachStop(); coachTurns = []; coachStats = throwStats(L); problemClear();
  setTimeout(() => { // let the result frame (arc + markers) draw first, then send what the kid sees
    try {
      const c = document.createElement('canvas'), w = 640, h = Math.round(view.height * w / view.width);
      c.width = w; c.height = h; c.getContext('2d').drawImage(view, 0, 0, w, h);
      coachImg = c.toDataURL('image/jpeg', 0.7).split(',')[1];
    } catch { coachImg = null; }
    coachAsk(null);
  }, 250);
}

// the kid answers out loud (Chrome's built-in speech recognition)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec2 = null;
function listen() {
  if (!SR || coachBusy || !coachStats) return;
  if (rec2) { rec2.stop(); return; }
  stopAudio();
  rec2 = new SR(); rec2.lang = 'en-US'; rec2.interimResults = true; rec2.maxAlternatives = 1;
  const b = $('btnTalk'); b.classList.add('rec'); b.firstChild.textContent = '● Listening… '; coachState('listening');
  let finalText = '';
  rec2.onresult = (e) => {
    let interim = '';
    for (const r of e.results) (r.isFinal ? (finalText = r[0].transcript) : (interim = r[0].transcript));
    coachState(`"${(finalText || interim).slice(0, 40)}"`);
  };
  rec2.onerror = (e) => { coachState(e.error === 'not-allowed' ? 'mic blocked' : ''); };
  rec2.onend = () => {
    rec2 = null; b.classList.remove('rec'); b.firstChild.textContent = '🎤 Answer';
    if (finalText.trim()) coachAsk(finalText.trim()); else if (!coachBusy) coachState('');
  };
  rec2.start();
}
$('btnTalk').onclick = listen;
$('coachForm').addEventListener('submit', (e) => { // typed answer: same path as the spoken one
  e.preventDefault();
  const v = $('coachInput').value.trim(); if (!v || coachBusy || !coachStats) return;
  $('coachInput').value = ''; $('coachInput').blur(); stopAudio(); coachAsk(v);
});
$('btnSay').onclick = () => coachLast && speak(coachLast);
$('btnVoice').onclick = () => {
  coachVoice = !coachVoice; $('btnVoice').classList.toggle('on', coachVoice); voiceLabel();
  if (!coachVoice) stopAudio();
};
document.addEventListener('keydown', (e) => { if (e.key === 'a' && !e.metaKey && !e.ctrlKey && e.target === document.body) listen(); });
if ('speechSynthesis' in window) speechSynthesis.getVoices(); // warm up the fallback voice list
// The coach answers in text only (no voice). To bring the voice back: coachVoice = true above and call ttsInit() here.
$('btnVoice').hidden = true; $('btnSay').hidden = true;

// ---------- throw explorer: scrub through the flight, see speed / height / g at any instant ----------
const ex = { tau: 0, playing: false, p0: 0, tau0: 0 };
const exT = () => Math.max(0.05, last?.flightT || 0.05);
function exState(tau) {
  const L = last; if (!L || !L.fit) return null;
  const t = L.rel.t + tau, q = posAt(L.fit, t), v = velAt(L.fit, t), pp = ppm();
  const fy = floorY ?? L.targetY;
  return {
    tau, q, v, pp,
    speed: Math.hypot(v.vx, v.vy), vx: Math.abs(v.vx), vy: -v.vy, // vy positive = going up
    height: fy - q.y,
    g: L.gMeasured ?? (pp ? G_EARTH : null), gMeasured: L.gMeasured != null,
  };
}
const exU = (px, pp, unit = 'm/s') => (pp ? `${(px / pp).toFixed(2)}` : `${Math.round(px)}`) + (pp ? ` ${unit}` : unit === 'm' ? ' px' : ' px/s');
function exploreReset() {
  ex.playing = false;
  // start at the top of the arc: that's where "speed is not zero, only up/down speed is" clicks
  ex.tau = last?.lpar ? Math.min(exT(), Math.max(0, last.lpar.tApex - last.rel.t)) : 0;
  exploreSync();
}
function exploreSet(tau, stop = true) {
  if (stop) ex.playing = false;
  ex.tau = Math.min(exT(), Math.max(0, tau));
  exploreSync();
}
function exploreSync() {
  const L = last, wrap = $('exWrap');
  if (!L || !L.fit || phase !== 'result') { wrap.hidden = true; return; }
  wrap.hidden = false;
  $('exT').value = Math.round(ex.tau / exT() * 1000);
  $('exPlay').textContent = ex.playing ? '❚❚ Pause' : '▶ Replay';
  const s = exState(ex.tau); if (!s) return;
  const pp = s.pp;
  $('exTime').textContent = `${s.tau.toFixed(2)} s`;
  $('exSpd').textContent = pp ? `${(s.speed / pp).toFixed(1)} m/s` : `${Math.round(s.speed)} px/s`;
  $('exH').textContent = pp ? `${Math.max(0, s.height / pp).toFixed(2)} m` : `${Math.round(s.height)} px`;
  $('exVx').textContent = pp ? `${(s.vx / pp).toFixed(1)} m/s` : `${Math.round(s.vx)}`;
  { const vy = +(s.vy / (pp || 1)).toFixed(1) || 0; $('exVy').textContent = pp ? `${vy > 0 ? '+' : ''}${vy.toFixed(1)} m/s` : `${Math.round(s.vy)}`; }
  $('exGk').textContent = s.gMeasured ? 'Gravity (measured)' : 'Gravity';
  $('exGv').textContent = s.g ? `${s.g.toFixed(2)}` : '–';
  const g10 = s.g ? (s.g / 10).toFixed(2) : null;
  $('exNote').innerHTML = !pp ? 'Calibrate the scale (C, ball held still) to see real meters and m/s.'
    : `<span style="color:var(--model)">Sideways speed</span> stays ${(s.vx / pp).toFixed(1)} m/s the whole flight. `
    + `<span style="color:var(--guess)">Up/down speed</span> drops ${g10} m/s every 0.1 s: that's gravity`
    + (s.gMeasured ? ' (measured from this throw).' : ' (9.81 assumed; press C with the ball held still to measure it).')
    + (Math.abs(s.vy / pp) < 0.25 ? ' <b>At the top it only stops going up; it never stops moving.</b>' : '');
  drawExGraph();
}
function drawExGraph() {
  const L = last, svg = $('exG'); if (!L) return;
  const W = 300, H = 120, pl = 6, pr = 6, pt = 10, pb = 14, T = exT(), pp = ppm() || 1;
  const N = 60, rows = [];
  for (let i = 0; i <= N; i++) { const s = exState(T * i / N); rows.push(s); }
  // measured speed from the tracked dots (central differences), to show the fit follows reality
  const seg = L.seg.filter((p) => p.t >= L.rel.t - 1e-6 && p.t <= L.rel.t + T + 1e-6), meas = [];
  for (let i = 1; i < seg.length - 1; i++) {
    const a = seg[i - 1], b = seg[i + 1], dt = b.t - a.t; if (dt <= 0) continue;
    meas.push({ tau: seg[i].t - L.rel.t, speed: Math.hypot(b.x - a.x, b.y - a.y) / dt });
  }
  const vals = rows.flatMap((r) => [r.speed, r.vy, r.vx, 0]).concat(meas.map((m) => m.speed));
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const X = (tau) => pl + (W - pl - pr) * tau / T, Y = (v) => pt + (H - pt - pb) * (1 - (v - lo) / (hi - lo));
  const path = (f) => rows.map((r, i) => `${i ? 'L' : 'M'}${X(r.tau).toFixed(1)},${Y(f(r)).toFixed(1)}`).join('');
  const cur = exState(ex.tau);
  const apexTau = L.lpar ? L.lpar.tApex - L.rel.t : null;
  const fmt = (v) => (ppm() ? (v / pp).toFixed(1) : Math.round(v));
  svg.innerHTML = `
    <line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="#2a323c" stroke-width="1"/>
    ${apexTau > 0 && apexTau < T ? `<line x1="${X(apexTau)}" x2="${X(apexTau)}" y1="${pt}" y2="${H - pb}" stroke="#2a323c" stroke-dasharray="3 3"/><text x="${X(apexTau) + 3}" y="${H - 3}" fill="#7d8a98" font-size="9" font-family="ui-monospace,monospace">top</text>` : ''}
    <path d="${path((r) => r.vx)}" fill="none" stroke="${C.model}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
    <path d="${path((r) => r.vy)}" fill="none" stroke="${C.guess}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
    <path d="${path((r) => r.speed)}" fill="none" stroke="#fff" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
    ${meas.map((m) => `<circle cx="${X(m.tau)}" cy="${Y(m.speed)}" r="1.8" fill="${C.ball}" opacity=".8"/>`).join('')}
    <line x1="${X(ex.tau)}" x2="${X(ex.tau)}" y1="${pt - 4}" y2="${H - pb}" stroke="#fff" stroke-width="1" opacity=".7"/>
    <circle cx="${X(ex.tau)}" cy="${Y(cur.speed)}" r="3.5" fill="#fff"/>
    <circle cx="${X(ex.tau)}" cy="${Y(cur.vy)}" r="3" fill="${C.guess}"/>
    <circle cx="${X(ex.tau)}" cy="${Y(cur.vx)}" r="3" fill="${C.model}"/>
    <text x="${pl + 2}" y="${pt - 1}" fill="#fff" font-size="9" font-family="ui-monospace,monospace">speed ${fmt(cur.speed)}</text>
    <text x="${pl + 72}" y="${pt - 1}" fill="${C.model}" font-size="9" font-family="ui-monospace,monospace">→ ${fmt(cur.vx)}</text>
    <text x="${pl + 120}" y="${pt - 1}" fill="${C.guess}" font-size="9" font-family="ui-monospace,monospace">↑ ${fmt(cur.vy)}</text>
    <text x="${W - pr - 2}" y="${pt - 1}" fill="${C.ball}" font-size="9" text-anchor="end" font-family="ui-monospace,monospace">• measured</text>
    ${problem && !problem.solved ? `<line x1="${X(problem.tau)}" x2="${X(problem.tau)}" y1="${pt}" y2="${H - pb}" stroke="#ff3c50" stroke-width="2"/><circle cx="${X(problem.tau)}" cy="${Y(exState(problem.tau).speed)}" r="5" fill="#ff3c50"/>` : ''}`;
}
function arrow(x0, y0, x1, y1, color, w = 3, dash) {
  const a = Math.atan2(y1 - y0, x1 - x0), L = Math.hypot(x1 - x0, y1 - y0); if (L < 4) return;
  vctx.save(); vctx.strokeStyle = color; vctx.fillStyle = color; vctx.lineWidth = w; if (dash) vctx.setLineDash(dash);
  vctx.beginPath(); vctx.moveTo(x0, y0); vctx.lineTo(x1 - 9 * Math.cos(a), y1 - 9 * Math.sin(a)); vctx.stroke(); vctx.setLineDash([]);
  vctx.beginPath(); vctx.moveTo(x1, y1); vctx.lineTo(x1 - 12 * Math.cos(a - 0.4), y1 - 12 * Math.sin(a - 0.4));
  vctx.lineTo(x1 - 12 * Math.cos(a + 0.4), y1 - 12 * Math.sin(a + 0.4)); vctx.closePath(); vctx.fill(); vctx.restore();
}
function drawExplore(inFlight) {
  const L = last, want = !!(L && L.fit && phase === 'result');
  if ($('exWrap').hidden === want) exploreSync(); // show / hide as throws come and go
  if (!want || inFlight) return;
  if (ex.playing) {
    ex.tau = ex.tau0 + (performance.now() - ex.p0) / 1000 * 0.25; // quarter speed
    if (ex.tau >= exT()) { ex.tau = exT(); ex.playing = false; }
    exploreSync();
  }
  if (problem && !problem.solved) { // quiz: only the red point, no numbers or arrows that give the answer away
    const q = posAt(L.fit, L.rel.t + problem.tau), R = Math.max(10, (L.seg[0]?.d || 10) * k * 0.6);
    vctx.save(); vctx.fillStyle = 'rgba(255,60,80,.35)'; vctx.strokeStyle = '#ff3c50'; vctx.lineWidth = 3;
    vctx.beginPath(); vctx.arc(q.x * k, q.y * k, R + 6 + 3 * Math.sin(performance.now() / 180), 0, 7); vctx.fill(); vctx.stroke(); vctx.restore();
    label('?', q.x * k + R + 10, q.y * k - R, '#ff3c50', true);
    return;
  }
  const s = exState(ex.tau); if (!s) return;
  const X = s.q.x * k, Y = s.q.y * k, sc = 0.13 * k; // arrow = where the ball goes in the next 0.13 s
  const fy = (floorY ?? L.targetY) * k;
  vctx.save(); vctx.setLineDash([3, 5]); vctx.strokeStyle = 'rgba(255,255,255,.4)'; vctx.lineWidth = 1.5;
  vctx.beginPath(); vctx.moveTo(X, Y); vctx.lineTo(X, fy); vctx.stroke(); vctx.restore();
  arrow(X, Y, X + s.v.vx * sc, Y, C.model, 2.5, [6, 4]);
  arrow(X, Y, X, Y + s.v.vy * sc, C.guess, 2.5, [6, 4]);
  arrow(X, Y, X + s.v.vx * sc, Y + s.v.vy * sc, '#fff', 3.5);
  vctx.strokeStyle = '#fff'; vctx.lineWidth = 3; vctx.beginPath(); vctx.arc(X, Y, Math.max(9, (L.seg[0]?.d || 10) * k * 0.7), 0, 7); vctx.stroke();
  const pp = s.pp;
  label(pp ? `${(s.speed / pp).toFixed(1)} m/s` : `${Math.round(s.speed)} px/s`, X + s.v.vx * sc + (s.v.vx >= 0 ? 8 : -70), Y + s.v.vy * sc - 6, '#fff', true);
  label(pp ? `${Math.max(0, s.height / pp).toFixed(2)} m` : `${Math.round(s.height)} px`, X + 6, (Y + fy) / 2, 'rgba(255,255,255,.75)');
}
function exploreClick(p) {
  const L = last; if (!L || !L.fit || phase !== 'result') return false;
  const T = exT(); let best = null;
  for (let i = 0; i <= 200; i++) {
    const tau = T * i / 200, q = posAt(L.fit, L.rel.t + tau), d = Math.hypot(q.x - p.x, q.y - p.y);
    if (!best || d < best.d) best = { d, tau };
  }
  const near = Math.max(25, 3 * (L.seg[0]?.d || 10));
  if (!best || best.d > near) return false;
  exploreSet(best.tau); return true;
}
$('exT').addEventListener('input', (e) => exploreSet(+e.target.value / 1000 * exT()));
$('exPlay').onclick = () => {
  if (ex.playing) { ex.playing = false; exploreSync(); return; }
  if (ex.tau >= exT() - 1e-3) ex.tau = 0;
  ex.playing = true; ex.p0 = performance.now(); ex.tau0 = ex.tau; exploreSync();
};
{
  const g = $('exG');
  const at = (e) => { const r = g.getBoundingClientRect(); exploreSet((e.clientX - r.left - r.width * 6 / 300) / (r.width * 288 / 300) * exT()); };
  g.addEventListener('pointerdown', (e) => { g.setPointerCapture(e.pointerId); at(e); });
  g.addEventListener('pointermove', (e) => { if (e.buttons) at(e); });
}

// ---------- video replay: the last ~2.5 s of camera frames, so the explorer scrubs the real throw ----------
const REPLAY_N = 75, replayBuf = []; let replayI = 0;
function grabReplay(t) {
  const w = Math.min(640, view.width), h = Math.round(w * view.height / view.width);
  let r = replayBuf[replayI % REPLAY_N];
  if (!r) { const c = document.createElement('canvas'); r = replayBuf[replayI % REPLAY_N] = { c, x: c.getContext('2d'), t: -1e9 }; }
  if (r.c.width !== w || r.c.height !== h) { r.c.width = w; r.c.height = h; }
  r.x.drawImage(srcEl, 0, 0, w, h); r.t = t; replayI++;
}
function replayFrame(t) {
  let best = null;
  for (const r of replayBuf) if (r && (!best || Math.abs(r.t - t) < Math.abs(best.t - t))) best = r;
  return best && Math.abs(best.t - t) < 0.12 ? best : null;
}

// ---------- physics problems built from the kid's own throw ----------
// The app writes the problem from the measured numbers (so they are always right); Claude only tutors.
let problem = null;
const r1 = (v, d = 1) => +v.toFixed(d);
function problemReady() { return !!(last && last.lpar && ppm() && phase === 'result'); }
function makeProblem() {
  const L = last, pp = ppm(); if (!L || !L.lpar || !pp) return null;
  const v0 = r1(L.lpar.speed), th = Math.round(L.lpar.angle), g = 9.8, rad = th * Math.PI / 180;
  const vx = v0 * Math.cos(rad), vy0 = v0 * Math.sin(rad), T = L.flightT;
  const tApex = L.lpar.tApex - L.rel.t;
  const meas = (tau) => { const v = velAt(L.fit, L.rel.t + tau); return { speed: Math.hypot(v.vx, v.vy) / pp, vy: -v.vy / pp }; };
  const types = [];
  if (th >= 15 && tApex > 0.05 && tApex < T) {
    types.push(() => ({ tau: tApex, q: 'What is the ball\'s speed at the red point, the very top of the arc?',
      given: `launch speed ${v0} m/s, launch angle ${th} degrees`, ans: vx, unit: 'm/s',
      method: 'At the top the vertical speed is zero, only the horizontal part is left: v0 times cos(angle). Horizontal speed never changes without air drag.',
      measured: meas(tApex).speed }));
    types.push(() => ({ tau: tApex, q: 'How high above the release point is the red point, the top of the arc?',
      given: `launch speed ${v0} m/s, launch angle ${th} degrees, g = 9.8 m/s²`, ans: vy0 * vy0 / (2 * g), unit: 'm',
      method: 'Vertical speed v0 times sin(angle) drops to zero at the top: height = (v0 sin angle) squared divided by (2 g).',
      measured: L.lpar.apexHeight }));
    types.push(() => ({ tau: tApex, q: 'How long after release does the ball reach the red point, the top of the arc?',
      given: `launch speed ${v0} m/s, launch angle ${th} degrees, g = 9.8 m/s²`, ans: vy0 / g, unit: 's',
      method: 'Vertical speed v0 sin(angle) drops by g every second until it is zero: time = v0 sin(angle) divided by g.',
      measured: tApex }));
  }
  const t = Math.max(0.05, Math.round(Math.min(T * 0.85, Math.max(T * 0.6, tApex + 0.1)) * 20) / 20);
  if (t < T) {
    types.push(() => { const vy = vy0 - g * t; return { tau: t, q: `What is the ball's speed at the red point, ${t} s after release?`,
      given: `launch speed ${v0} m/s, launch angle ${th} degrees, g = 9.8 m/s², time ${t} s`, ans: Math.hypot(vx, vy), unit: 'm/s',
      method: 'Split into parts: horizontal = v0 cos(angle) stays the same; vertical = v0 sin(angle) minus g times t. Speed = square root of (horizontal squared plus vertical squared).',
      measured: meas(t).speed }; });
    types.push(() => { const vy = vy0 - g * t; return { tau: t, q: `How fast is the ball moving up or down at the red point, ${t} s after release? (up is positive)`,
      given: `launch speed ${v0} m/s, launch angle ${th} degrees, g = 9.8 m/s², time ${t} s`, ans: vy, unit: 'm/s',
      method: 'Vertical speed starts at v0 sin(angle) and gravity takes away 9.8 m/s every second: vy = v0 sin(angle) minus g times t. Negative means falling.',
      measured: meas(t).vy }; });
  }
  if (!types.length) return null;
  // don't repeat the same kind twice in a row
  let i = Math.floor(Math.random() * types.length);
  if (problem && types.length > 1 && i === problem.kind) i = (i + 1) % types.length;
  const p = types[i]();
  p.kind = i;
  p.text = `${p.q} You know: ${p.given}. Work it out and type or say your answer, with how you got it.`;
  p.key = { question: p.q, given: p.given, answer: `${r1(p.ans, 2)} ${p.unit}`, method: p.method, measured: `${r1(p.measured, 2)} ${p.unit}` };
  return p;
}
function problemStart() {
  if (!problemReady() || coachBusy) return;
  const p = makeProblem(); if (!p) { toast('Need a longer, higher throw to make a problem from it.', 4); return; }
  problem = p; ex.playing = false; exploreSet(p.tau);
  document.querySelector('aside').classList.add('quiz');
  coachStop();
  coachTurns = [{ role: 'assistant', text: p.text }];
  const el = coachEl(); el.innerHTML = '';
  const h = document.createElement('span'); h.className = 'prob'; h.textContent = '📝 PROBLEM (red point)';
  el.append(h, document.createTextNode(p.text));
  coachLast = p.text; speak(`${p.q} You know: ${p.given.replace('m/s²', 'meters per second squared').replace(/m\/s/g, 'meters per second')}.`);
  $('coachInput').disabled = false; $('coachSend').disabled = false; $('coachInput').placeholder = 'Your answer + how you got it…';
  $('btnProblem').textContent = '📝 New problem';
}
function problemSolved() {
  if (!problem) return;
  problem.solved = true;
  document.querySelector('aside').classList.remove('quiz');
  toast(`Solved! You calculated it, the camera measured ${problem.key.measured}.`, 6);
}
function problemClear() {
  problem = null; document.querySelector('aside')?.classList.remove('quiz');
  if ($('btnProblem')) { $('btnProblem').textContent = '📝 Solve a problem about this throw'; $('btnProblem').disabled = true; }
  if ($('coachInput')) $('coachInput').placeholder = 'Or type your answer…';
}
$('btnProblem').onclick = problemStart;


// ---------- PAN: film the what-if in the student's own room ----------
// The engine (ghost settings + the measured throw) decides the trajectory; PAN renders the scene from a photo of
// the moment before release; the server's physics lock pins PAN's ball to the engine's trajectory.
const stillC = document.createElement('canvas'); stillC.width = PAN_W; stillC.height = PAN_H;
const stillX = stillC.getContext('2d');
const stills = []; let stillLastT = -1e9;
const panCrop = () => { // centre crop of the camera frame to PAN's 16:9 frame
  const a = PAN_W / PAN_H;
  return srcW / srcH > a ? { sx: (srcW - srcH * a) / 2, sy: 0, sw: srcH * a, sh: srcH } : { sx: 0, sy: (srcH - srcW / a) / 2, sw: srcW, sh: srcW / a };
};
function grabStill(t) { // full-resolution JPEG every 0.1 s, last 4 s (encoded off the main thread)
  if (!srcEl || t - stillLastT < 0.1) return;
  if (t < stillLastT) stills.length = 0;
  stillLastT = t;
  const c = panCrop();
  stillX.drawImage(srcEl, c.sx, c.sy, c.sw, c.sh, 0, 0, PAN_W, PAN_H);
  const item = { t, blob: null }; stills.push(item);
  stillC.toBlob((b) => { item.blob = b; }, 'image/jpeg', 0.92);
  while (stills.length > 40) stills.shift();
}
const toPanPx = (x, y) => { const c = panCrop(), ks = srcW / procW, s = PAN_W / c.sw; return { x: (x * ks - c.sx) * s, y: (y * ks - c.sy) * s }; };
const panScale = () => (srcW / procW) * (PAN_W / panCrop().sw);
let panObj = 'same', panBusy = false, panLast = null;
const panPlayer = createPlayer($('stage'));
const blobUrl = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });

async function panRequest() {
  const L = last;
  if (!L || !L.lpar || !ppm()) throw new Error('Throw once with a known scale first (calibrate with C, or one long throw).');
  // the photo: ~0.45 s before release, so PAN has a wind-up to animate
  const want = L.rel.t - 0.45;
  const pool = stills.filter((s) => s.blob && s.t <= L.rel.t - 0.15);
  if (!pool.length) throw new Error('No camera frame from before the throw was kept. Throw again.');
  const still = pool.reduce((a, b) => (Math.abs(b.t - want) < Math.abs(a.t - want) ? b : a));
  const ppmPan = ppm() * panScale();
  let frame = await blobUrl(still.blob);
  if (panObj !== 'same') { // paint the new object into the hand, so PAN starts with it
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = frame; });
    const c = document.createElement('canvas'); c.width = PAN_W; c.height = PAN_H;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const near = (L.pts || []).reduce((a, p) => (!a || Math.abs(p.t - still.t) < Math.abs(a.t - still.t) ? p : a), null) || L.rel;
    const b = toPanPx(near.x, near.y);
    drawObject(x, panObj, b.x, b.y, (OBJECTS[panObj].diameterM / 2) * ppmPan);
    frame = c.toDataURL('image/jpeg', 0.92);
  }
  const rp = posAt(L.fit, L.rel.t), rel = toPanPx(rp.x, rp.y);
  const world = Object.entries(WORLDS).find(([, w]) => Math.abs(w.g - ghost.g) < 0.01)?.[0] || 'earth';
  return {
    frame,
    throw: { release: rel, speed: L.lpar.speed, angleDeg: L.lpar.angle, direction: L.lpar.dir, ppm: ppmPan,
      floorY: toPanPx(0, L.targetY).y, ballM, color: { kind: 'hsv', hMin: P.hMin, hMax: P.hMax, sMin: P.sMin, vMin: P.vMin } },
    whatif: { world, object: panObj, speed: L.lpar.speed * ghost.speed, angleDeg: L.lpar.angle + ghost.angle },
  };
}
async function panRender() {
  if (panBusy) return;
  panBusy = true; panUi();
  try {
    const body = await panRequest();
    panLast = await runJob('/api/whatif', body, $('pJob'));
    panPlayer.open(panLast);
  } catch (e) { showError($('pJob'), e); }
  panBusy = false; panUi();
}
function panUi() {
  const ok = !!(last && last.lpar && ppm()) && phase === 'result';
  $('btnPan').disabled = !ok || panBusy;
  $('btnPan').innerHTML = panBusy ? 'Rendering with PAN…' : '▶ Render this what-if with PAN<kbd>V</kbd>';
  $('btnPanAgain').hidden = !panLast || panBusy;
  const w = Object.values(WORLDS).find((x) => Math.abs(x.g - ghost.g) < 0.01)?.name || 'Earth';
  if (!ok && last && phase === 'result' && !ppm()) $('pNote').innerHTML = 'PAN needs to know the scale of your room first: hold the ball still and press <b>C</b> (calibrate), or make one long throw.';
  if (ok && !panBusy) $('pNote').innerHTML = `PAN will film: <b>${OBJECTS[panObj].name.toLowerCase()}</b>, thrown at <b>${(last.lpar.speed * ghost.speed).toFixed(1)} m/s</b> and <b>${(last.lpar.angle + ghost.angle).toFixed(0)}°</b>, on <b>${w}</b>. About 35 s.`;
}
$('pObj').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  panObj = b.dataset.o; [...$('pObj').children].forEach((x) => x.classList.toggle('on', x === b)); panUi();
});
$('btnPan').onclick = panRender;
$('btnPanAgain').onclick = () => panLast && panPlayer.open(panLast);
document.addEventListener('keydown', (e) => { if (e.key === 'v' && !e.metaKey && !e.ctrlKey && e.target === document.body && !panPlayer.isOpen) panRender(); });
setInterval(panUi, 500);
window.__lt.panRequest = panRequest;
