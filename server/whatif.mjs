// What-if pipeline: engine → caption → PAN (several seeds) → physics lock → verified video.
//   startWhatIf: from a real photo of the student's own throw (camera mode)
//   startGenerate: from a place the student types (no camera)
import { writeFile, copyFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { generate, uploadBytes } from './pan.mjs';
import { startJob, runPython, dataUrlBytes, getJob, JOBS_DIR } from './jobs.mjs';
import { describeFrame } from './describe.mjs';
import { WORLDS, OBJECTS, arc, captionTiming, throwCaption, imaginedScene, imaginedGeometry, planShot, frameFit, maxFitSpeed, flightNumbers, PAN_W, PAN_H } from '../whatif-core.js';

function tooBig(fit, best, units = 'm/s') {
  return `This throw is too big to film in one shot: the ball ${fit.tooHigh ? 'flies above the top of the frame' : 'lands outside the frame'}. Try ${best} ${units} or less.`;
}

const STAGES = ['Reading the scene', 'Computing the physics', 'Rendering with PAN', 'Locking to the physics', 'Checking the result'];
const RELEASE_AT = 0.9; // s into the clip: time PAN gets for the wind-up before the ball leaves the hand
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);

function readWhatIf(w = {}, base = {}) {
  const world = WORLDS[w.world] ? w.world : 'earth';
  const object = OBJECTS[w.object] ? w.object : 'same';
  const speed = num(w.speed ?? (base.speed ?? 3) * num(w.speedX, 0.3, 3, 1), 0.5, 15, 3);
  const angleDeg = num(w.angleDeg ?? (base.angleDeg ?? 40) + num(w.angleDelta, -60, 60, 0), 5, 85, 40);
  return { world, g: WORLDS[world].g, object, speed, angleDeg };
}

function engineNumbers(wi, h0) {
  const f = flightNumbers({ speed: wi.speed, angleDeg: wi.angleDeg, g: wi.g, h0 });
  const e = flightNumbers({ speed: wi.speed, angleDeg: wi.angleDeg, g: 9.81, h0 });
  return {
    world: WORLDS[wi.world].name, g: wi.g, speed: +wi.speed.toFixed(2), angleDeg: +wi.angleDeg.toFixed(1),
    object: OBJECTS[wi.object].name, releaseHeightM: +h0.toFixed(2),
    flightS: +f.flightS.toFixed(2), rangeM: +f.rangeM.toFixed(2), peakM: +f.peakM.toFixed(2),
    earth: { flightS: +e.flightS.toFixed(2), rangeM: +e.rangeM.toFixed(2), peakM: +e.peakM.toFixed(2) },
  };
}

async function renderSeeds(ctx, { caption, seconds, fileId, seeds }) {
  let done = 0;
  ctx.detail(`${seeds.length} versions in parallel`);
  const runs = await Promise.allSettled(seeds.map(async (seed) => {
    const folder = `${ctx.dir}/seed-${seed}`;
    const r = await generate({ caption, seconds, seed, startingFrame: fileId }, folder);
    ctx.detail(`${++done} of ${seeds.length} versions ready`);
    return { seed, folder, seconds: r.seconds };
  }));
  const ok = runs.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw new Error(`PAN failed: ${runs.map((r) => r.reason?.message).join('; ')}`);
  return ok;
}

function firstFrame(mp4, jpg) {
  return new Promise((resolve) => {
    const p = spawn('ffmpeg', ['-v', 'error', '-y', '-i', mp4, '-frames:v', '1', '-q:v', '3', jpg]);
    p.on('close', () => resolve());
    p.on('error', () => resolve());
  });
}

async function lockAndFinish(ctx, { gens, wi, color, ballM, ppm, ppmHint = null, floorY, direction, caption, engine, scene, extra = {} }) {
  ctx.stage('Locking to the physics', 'measuring PAN\'s versions');
  const req = {
    clips: gens.map((g) => `${g.folder}/output.mp4`), out: ctx.dir,
    g: wi.g, speed: wi.speed, angleDeg: wi.angleDeg, direction, ppm, ppmHint, fitFrame: !ppm, floorY, ballM,
    restitution: OBJECTS[wi.object].restitution, releaseHint: RELEASE_AT, color,
  };
  await writeFile(`${ctx.dir}/lock-request.json`, JSON.stringify(req, null, 2));
  const lock = await runPython('lock.py', [`${ctx.dir}/lock-request.json`], {
    onLine: (l) => { if (l.startsWith('verifying')) ctx.stage('Checking the result', 'measuring the locked video'); else ctx.detail(l); },
  });
  if (lock.error) throw new Error(lock.error);
  const pickSeed = gens.find((g) => lock.pick.path.startsWith(g.folder))?.seed;
  await firstFrame(`${ctx.dir}/locked.mp4`, `${ctx.dir}/frame0.jpg`);
  return {
    video: ctx.url('locked.mp4'), raw: ctx.url('raw.mp4'), track: ctx.url('track.json'), frame0: ctx.url('frame0.jpg'),
    engine, caption, scene,
    pick: { seed: pickSeed, ...lock.pick, path: undefined },
    candidates: lock.candidates.map((c, i) => ({ seed: gens[i]?.seed, rawCm: c.raw_rms_cm, lockedFromCm: c.retimed_rms_cm, error: c.error })),
    verify: lock.verify,
    panSeconds: Math.max(...gens.map((g) => g.seconds)),
    // what the next what-if in this same scene needs (generate mode chains on this)
    sceneState: { ppm: lock.pick.ppm, floorY: lock.pick.floorY, direction, color, ballM, release: lock.pick.release, frameJob: ctx.id, describe: scene },
    ...extra,
  };
}

/**
 * Camera mode. body: {
 *   frame: JPEG data URL, 1248×704, the moment before release (an object swap is already painted in by the app);
 *   throw: { release: {x, y} PAN px, speed m/s, angleDeg, direction ±1, ppm PAN px per m, floorY PAN px (ball centre on floor),
 *            ballM ball diameter m, color: { kind: 'hsv', hMin, hMax, sMin, vMin } },
 *   whatif: { world, object, speedX | speed, angleDelta | angleDeg },  seeds?: 1–3 }
 * or, to chain a new what-if in a generated scene: { sceneFrom: <generate job id>, whatif }.
 */
export function startWhatIf(body) {
  let T = body.throw || {};
  let frameBytes;
  if (body.sceneFrom) {
    const prev = getJob(String(body.sceneFrom));
    if (!prev?.result?.sceneState) throw new Error('that scene is not available any more; generate it again');
    const s = prev.result.sceneState;
    T = { release: { x: s.release[0], y: s.release[1] }, speed: prev.result.engine.speed, angleDeg: prev.result.engine.angleDeg,
      direction: s.direction, ppm: s.ppm, floorY: s.floorY, ballM: s.ballM, color: s.color, describe: s.describe, startFrame: `${JOBS_DIR}${s.frameJob}/start.jpg` };
  } else {
    frameBytes = dataUrlBytes(body.frame).bytes;
    if (!T.release || !T.ppm) throw new Error('missing throw geometry (release point and scale)');
  }
  const wi = readWhatIf(body.whatif, T);
  const seeds = [11, 23, 37].slice(0, num(body.seeds, 1, 3, 3));
  const obj = OBJECTS[wi.object];
  const ballM = obj.diameterM || num(T.ballM, 0.02, 0.4, 0.067);
  const color = obj.color || widen(T.color);
  const direction = T.direction >= 0 ? 1 : -1;

  return startJob('whatif', STAGES, async (ctx) => {
    ctx.stage('Reading the scene', 'Claude describes your photo for PAN');
    if (!frameBytes) frameBytes = await readFile(T.startFrame);
    await writeFile(`${ctx.dir}/start.jpg`, frameBytes);
    const [scene, fileId] = await Promise.all([
      T.describe ? Promise.resolve(T.describe) : describeFrame(frameBytes),
      uploadBytes(frameBytes, 'start.jpg', 'image/jpeg'),
    ]);
    if (obj.look) scene.ballLook = obj.look;

    ctx.stage('Computing the physics');
    const path = arc({ x0: T.release.x, y0: T.release.y, speed: wi.speed, angleDeg: wi.angleDeg, direction, g: wi.g, ppm: T.ppm, floorY: T.floorY, e: obj.restitution });
    const fit = frameFit(path);
    if (!fit.fits) throw new Error(tooBig(fit, maxFitSpeed({ x0: T.release.x, y0: T.release.y, speed: wi.speed, angleDeg: wi.angleDeg, direction, g: wi.g, ppm: T.ppm, floorY: T.floorY, e: obj.restitution }).toFixed(1)));
    const timing = captionTiming(path, RELEASE_AT);
    const caption = throwCaption({ scene, object: obj.look ? obj : null, path, timing, g: wi.g, direction });
    const engine = { ...engineNumbers(wi, Math.max(0, (T.floorY - T.release.y) / T.ppm)), timing };
    await writeFile(`${ctx.dir}/caption.json`, JSON.stringify(caption, null, 2));

    ctx.stage('Rendering with PAN');
    const gens = await renderSeeds(ctx, { caption, seconds: timing.seconds, fileId, seeds });
    return lockAndFinish(ctx, { gens, wi, color, ballM, ppm: T.ppm, floorY: T.floorY, direction, caption, engine, scene });
  });
}

/** Generate mode. body: { place: string, whatif: { world, object, speed, angleDeg }, seeds?: 1–3 } */
export function startGenerate(body) {
  const wi = readWhatIf({ ...body.whatif, object: body.whatif?.object === 'same' ? 'tennis' : body.whatif?.object || 'tennis' });
  const obj = OBJECTS[wi.object];
  const seeds = [11, 23, 37].slice(0, num(body.seeds, 1, 3, 3));
  const place = String(body.place || '').slice(0, 200);
  const fit = planShot(obj, wi);  // closest camera that keeps the whole throw in frame
  if (!fit.fits) throw new Error(tooBig(fit, fit.best.toFixed(1)) + ' (even with the camera far back)');  // refuse before spending credits
  const geo = imaginedGeometry(obj, fit.shot.ppm);
  return startJob('imagine', STAGES, async (ctx) => {
    ctx.stage('Reading the scene', 'writing the scene for PAN');
    const scene = imaginedScene(place, obj, fit.shot);

    ctx.stage('Computing the physics');
    const path = arc({ x0: geo.x0, y0: geo.y0, speed: wi.speed, angleDeg: wi.angleDeg, direction: 1, g: wi.g, ppm: geo.ppm, floorY: geo.floorY, e: obj.restitution });
    const timing = captionTiming(path, RELEASE_AT);
    const caption = throwCaption({ scene, object: obj, path, timing, g: wi.g });
    const engine = { ...engineNumbers(wi, 1.05), timing };
    await writeFile(`${ctx.dir}/caption.json`, JSON.stringify(caption, null, 2));

    ctx.stage('Rendering with PAN');
    const gens = await renderSeeds(ctx, { caption, seconds: timing.seconds, seeds });
    // the scale comes from the ball's real size and the floor from where PAN's ball comes to rest
    const result = await lockAndFinish(ctx, { gens, wi, color: obj.color, ballM: obj.diameterM, ppm: null, ppmHint: geo.ppm, floorY: null, direction: 1, caption, engine, scene, extra: { place, shot: fit.shot.name } });
    await copyFile(`${ctx.dir}/frame0.jpg`, `${ctx.dir}/start.jpg`).catch(() => {});
    const h0 = Math.max(0, (result.pick.floorY - result.pick.release[1]) / result.pick.ppm);
    result.engine = { ...engineNumbers(wi, h0), timing };
    result.sceneState.describe = scene;
    return result;
  });
}

// The app's colour range is tuned for a dim webcam; PAN's footage is cleaner and more saturated.
function widen(c) {
  if (!c || c.kind === 'dark') return c || OBJECTS.tennis.color;
  return { kind: 'hsv', hMin: c.hMin ?? 55, hMax: c.hMax ?? 160, sMin: Math.max(0.3, c.sMin ?? 0.3), vMin: Math.max(0.25, c.vMin ?? 0.25) };
}

export const _test = { readWhatIf, engineNumbers, PAN_W, PAN_H };
