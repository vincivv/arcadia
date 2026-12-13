// Crash lab pipeline: the engine computes the crash, PAN renders crash-test footage with the engine's timings,
// crash_track.py measures each take, the closest take is time-warped so the car's speeds match the engine.
import { writeFile, copyFile } from 'node:fs/promises';
import { startJob, runPython } from './jobs.mjs';
import { generate, FPS, WIDTH, HEIGHT } from './pan.mjs';
import { CARS, TARGETS, planClip, SPEED_MIN_KMH, SPEED_MAX_KMH, KMH_PER_MS } from '../crash-core.js';

export const STAGES = ['Physics', 'Rendering with PAN', 'Measuring', 'Locking time', 'Done'];
const S1 = '<|Subject1|>', S2 = '<|Subject2|>';
const cam = (range) => [{ time_range_sec: range, camera_motion: ['static'] }];
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (f) => `${Math.round(f * 100)}%`;

function portion(f) {
  const opts = [[1 / 2, 'half'], [1 / 3, 'a third'], [1 / 4, 'a quarter'], [1 / 5, 'a fifth'], [1 / 6, 'a sixth'], [1 / 7, 'a seventh']];
  return opts.reduce((a, o) => (Math.abs(o[0] - f) < Math.abs(a[0] - f) ? o : a))[1];
}

function lengthsTxt(n) {
  if (n < 0.35) return 'a short distance';
  if (n < 0.75) return 'half a car length';
  if (n < 1.25) return 'one car length';
  if (n < 1.75) return 'one and a half car lengths';
  return `${Math.round(n)} car lengths`;
}

const TARGET_WORDS = {
  barrier: { short: 'concrete block', the: 'the concrete block', is: 'is', it: 'It stands' },
  parked: { short: 'yellow car', the: 'the parked yellow car', is: 'is', it: 'It stands' },
  barrels: { short: 'yellow barrels', the: 'the yellow barrels', is: 'are', it: 'They stand' },
  hay: { short: 'hay bales', the: 'the hay bales', is: 'are', it: 'They stand' },
};

/** Raw PAN caption (7 keys, in order) for a realistic, full-size crash test with the engine's timings. */
export function crashCaption(plan) {
  const { engine: e, slowMo, impactPanS: tI, seconds, layout: L } = plan;
  const C = e.car, T = e.target, tw = TARGET_WORDS[T.id];
  const carName = `${C.paint} ${C.body}`;
  const slow = slowMo >= 2;
  const keep = e.v1AfterMs / e.v1Ms;
  // when things come to rest, in clip seconds (null = still moving when the clip ends)
  const carStop = plan.carStopPanS < seconds - 0.2 ? Math.max(tI + 0.4, plan.carStopPanS) : null;
  const tgtStop = T.movable && plan.targetStopPanS < seconds - 0.2 ? Math.max(tI + 0.4, plan.targetStopPanS) : null;
  const settle = T.movable ? (carStop && tgtStop ? r1(Math.max(carStop, tgtStop)) : null) : (carStop ? r1(carStop) : null);
  const tEnd = settle && settle < seconds - 0.4 ? settle : seconds;

  const otherColours = T.hue ? `The only ${C.paint.replace('bright ', '')} thing in the scene is the test car, and the only ${T.id === 'hay' ? 'golden straw' : 'yellow'} things are ${tw.the}.`
    : `The only ${C.paint.replace('bright ', '')} thing in the scene is the test car.`;

  // how badly the front end deforms follows the engine's average deceleration
  const damage = e.avgG < 4 ? 'The car\'s front bumper dents and the bonnet buckles slightly.'
    : e.avgG < 12 ? 'The car\'s bonnet and front bumper crumple.' : 'The whole front end of the car crumples and folds up.';
  let crash, carAction, tgtAction;
  if (!T.movable) {
    crash = `At ${tI} s the car's front bumper slams into the concrete block. The block does not move at all. ${damage} The car stops almost instantly, then bounces back a little to the left`
      + (carStop ? ` and comes to rest at ${r1(carStop)} s with its crushed front close to the block.` : ` and is still easing backwards when the clip ends.`);
    carAction = `${S1} crashes into the block, its front end crumples, it stops dead and rebounds slightly to the left.`;
    tgtAction = `${S2} stays perfectly still.`;
  } else {
    const shove = { parked: 'is rammed from behind and shoved forward to the right, skidding on its locked tyres',
      barrels: 'burst open in a spray of water and the barrels are shoved to the right, sliding along the floor',
      hay: 'are knocked off their spot and pushed to the right in a burst of loose straw, sliding along the floor' }[T.id];
    const pushedM = (L.targetNearEndFrac - L.targetNearFrac) * L.frameWidthM;
    const tStopTxt = tgtStop ? `${tw.is === 'are' ? 'come' : 'comes'} to rest at ${r1(tgtStop)} s, about ${pct(L.targetNearEndFrac)} of the way across the frame` : `${tw.is} still sliding slowly when the clip ends, ${tw.is === 'are' ? 'their' : 'its'} near side about ${pct(L.targetNearEndFrac)} of the way across the frame`;
    const keepTxt = keep > 0.75 ? 'most of its speed' : keep > 0.45 ? 'about half of its speed' : keep > 0.2 ? 'about a third of its speed' : 'only a little speed';
    const cStopTxt = carStop ? `and stops at ${r1(carStop)} s` : 'still rolling slowly as the clip ends';
    crash = `At ${tI} s the car's front bumper slams into ${tw.the}. ${damage} ${tw.the[0].toUpperCase() + tw.the.slice(1)} ${shove}, travelling about ${Math.max(1, Math.round(pushedM))} metres (${lengthsTxt(pushedM / C.lengthM)}) while slowing down, and ${tStopTxt}. The car keeps rolling forward behind ${tw.is === 'are' ? 'them' : 'it'} with ${keepTxt}, braking, ${cStopTxt}.`;
    carAction = `${S1} hits ${tw.the}, its front crumples, and it rolls on to the right more slowly, braking.`;
    tgtAction = `${S2} is pushed to the right and slides along the floor, slowing down.`;
  }

  const events = [
    { event_index: 0, time_range_sec: `0 to ${tI}`,
      event_description: `The ${carName} drives steadily to the right at a constant speed, wheels turning, no braking, and its front bumper reaches ${tw.the} at exactly ${tI} s. ${tw.the[0].toUpperCase() + tw.the.slice(1)} ${tw.is === 'are' ? 'do' : 'does'} not move yet.`,
      camera_motion: cam(`0 to ${tI}`),
      contained_actions: [{ time_range_sec: `0 to ${tI}`, action: `${S1} drives right at a constant speed toward ${tw.the}.` }] },
    { event_index: 1, time_range_sec: `${tI} to ${tEnd}`, event_description: crash, camera_motion: cam(`${tI} to ${tEnd}`),
      contained_actions: [
        { time_range_sec: `${tI} to ${tEnd}`, action: carAction },
        { time_range_sec: `${tI} to ${tEnd}`, action: tgtAction },
      ] },
  ];
  if (tEnd < seconds) {
    events.push({ event_index: 2, time_range_sec: `${tEnd} to ${seconds}`,
      event_description: `Everything is at rest. The crumpled ${C.paint} car and ${tw.the} stay still in the empty hall. Nothing moves.`,
      camera_motion: cam(`${tEnd} to ${seconds}`),
      contained_actions: [{ time_range_sec: `${tEnd} to ${seconds}`, action: `${S1} and ${S2} stay still.` }] });
  }

  return {
    video_style: slow
      ? 'Photorealistic high-speed camera footage of a professional vehicle crash test, played back in smooth slow motion. One uninterrupted continuous shot from a locked-off camera. Real full-size vehicles and real materials.'
      : 'Photorealistic footage of a professional low-speed vehicle crash test, filmed in real time. One uninterrupted continuous shot from a locked-off camera. Real full-size vehicles and real materials.',
    lighting: `A large indoor crash-test hall lit by bright, even white floodlights; crisp detail, no flicker. A smooth plain light-grey concrete floor and plain dark grey walls. ${otherColours}`,
    perspective_view: `Fixed very wide side-on view from far away, at the height of the car doors, exactly perpendicular to the car's path. The vehicles look small: the car fills only about ${portion(L.carLengthFrac)} of the frame width, and the whole test track fits in the frame with empty floor on both sides. The camera never moves or zooms.`,
    subjects_lifecycle: [
      { subject_id: S1, display_name: 'Test car', subject_attribute: `A real full-size ${carName}, about ${C.lengthM} metres long, with tinted windows and black tyres, nobody visible inside, the same size and colour throughout.` },
      { subject_id: S2, display_name: TARGETS[T.id].name, subject_attribute: `${T.look[0].toUpperCase() + T.look.slice(1)}, about ${T.lengthM} metres long, the same size and colour throughout.` },
    ],
    init_frame_visual_description: `Side-on view of an indoor crash-test hall with a light-grey concrete floor. A real full-size ${carName} is already driving to the right in the left part of the frame, its whole body in view from front bumper to rear bumper: its rear is about ${pct(L.carRearStartFrac)} and its front about ${pct(L.carFrontStartFrac)} of the way across. There is ${T.look}. ${tw.it} on the floor in the path of the car, the near side about ${pct(L.targetNearFrac)} of the way across the frame. A long stretch of empty floor, about ${lengthsTxt(plan.engine.timeline.gapM / C.lengthM)}, separates the car's front bumper from ${tw.the}, and the floor to the right of ${tw.the} is empty for many metres.`,
    events,
    quality: { video_quality: `Sharp, photorealistic detail. The ${C.paint} car and ${tw.the} stay fully inside the frame and keep the same size and colour in every frame.`, text_logos_overlays: null, artifacts: null },
  };
}

/** Validate the request body. */
export function parseCrashBody(body = {}) {
  const car = String(body.car || 'sedan'), target = String(body.target || 'barrier');
  if (!CARS[car]) throw new Error(`car must be one of ${Object.keys(CARS).join(', ')}`);
  if (!TARGETS[target]) throw new Error(`target must be one of ${Object.keys(TARGETS).join(', ')}`);
  const speedKmh = Number(body.speedKmh ?? 50);
  if (!Number.isFinite(speedKmh) || speedKmh < SPEED_MIN_KMH || speedKmh > SPEED_MAX_KMH) throw new Error(`speedKmh must be ${SPEED_MIN_KMH}-${SPEED_MAX_KMH}`);
  const seeds = Math.round(Number(body.seeds ?? 3));
  if (!(seeds >= 1 && seeds <= 3)) throw new Error('seeds must be 1-3');
  const seed = Number.isInteger(body.seed) ? body.seed : Math.floor(Math.random() * 1e6);
  return { car, target, speedKmh: Math.round(speedKmh), seeds, seed };
}

/** Summary of the engine result that the page and the tracker need (the timeline stays: overlays use it). */
function engineSummary(e) {
  const { car, target, ...rest } = e;
  return { ...rest, car: { id: car.id, name: car.name, massKg: car.massKg, lengthM: car.lengthM, css: car.css, paint: car.paint },
    target: { id: target.id, name: target.name, massKg: target.massKg, lengthM: target.lengthM, css: target.css, movable: target.movable } };
}

export function startCrash(body) {
  const opts = parseCrashBody(body);
  const plan = planClip(opts);
  const caption = crashCaption(plan);
  const { engine: e } = plan;
  return startJob('crash', STAGES, async (ctx) => {
    ctx.stage('Physics', `${e.car.name} → ${e.target.name} at ${opts.speedKmh} km/h`);
    const spec = {
      fps: FPS, width: WIDTH, height: HEIGHT, seconds: plan.seconds, slowMo: plan.slowMo, impactPanS: plan.impactPanS,
      car: { id: e.car.id, lengthM: e.car.lengthM, heightM: e.car.heightM, hue: CARS[e.car.id].hue },
      target: { id: e.target.id, lengthM: e.target.lengthM, heightM: e.target.heightM, hue: TARGETS[e.target.id].hue, movable: e.target.movable },
      engine: { v1Ms: e.v1Ms, v1AfterMs: e.v1AfterMs, v2AfterMs: e.v2AfterMs, tImpactS: e.timeline.tImpactS,
        carStopS: e.slide.carStopS, targetStopS: e.slide.targetStopS },
    };
    await writeFile(`${ctx.dir}/spec.json`, JSON.stringify(spec, null, 2));
    await writeFile(`${ctx.dir}/caption.json`, JSON.stringify(caption, null, 2));

    ctx.stage('Rendering with PAN', `${opts.seeds} take${opts.seeds > 1 ? 's' : ''} of ${plan.seconds} s in parallel`);
    const status = Array(opts.seeds).fill('queued');
    const seeds = Array.from({ length: opts.seeds }, (_, i) => opts.seed + i * 7919);
    const takes = await Promise.allSettled(seeds.map((seed, i) => generate({ caption, seconds: plan.seconds, seed }, `${ctx.dir}/take${i + 1}`,
      (st, s) => { status[i] = `${st} ${s}s`; ctx.detail(status.map((x, j) => `take ${j + 1}: ${x}`).join(' · ')); })
      .then((g) => { status[i] = 'done'; return { ...g, seed, take: i + 1 }; })));
    const ok = takes.filter((t) => t.status === 'fulfilled').map((t) => t.value);
    const failed = takes.filter((t) => t.status === 'rejected').map((t) => t.reason?.message || String(t.reason));
    if (!ok.length) throw new Error(`PAN failed: ${failed[0] || 'no takes'}`);

    ctx.stage('Measuring', `tracking the car in ${ok.length} take${ok.length > 1 ? 's' : ''}`);
    const measured = await Promise.all(ok.map(async (g) => {
      const dir = `${ctx.dir}/take${g.take}`;
      try {
        const m = await runPython('crash_track.py', ['measure', `${dir}/output.mp4`, `${ctx.dir}/spec.json`, `${dir}/measure.json`]);
        return { ...m, take: g.take, seed: g.seed, panSeconds: g.seconds };
      } catch (err) { return { ok: false, error: err.message, take: g.take, seed: g.seed, score: 99 }; }
    }));
    const usable = measured.filter((m) => m.ok);
    if (!usable.length) throw new Error(`could not track the car in any take: ${measured[0]?.error || 'unknown'}`);
    const pick = usable.reduce((a, m) => (m.score < a.score ? m : a));

    ctx.stage('Locking time', `take ${pick.take}: retiming so the car moves at the engine's speeds`);
    const pd = `${ctx.dir}/take${pick.take}`;
    const warp = await runPython('crash_track.py', ['warp', `${pd}/output.mp4`, `${ctx.dir}/spec.json`, `${pd}/measure.json`,
      `${ctx.dir}/locked.mp4`, `${ctx.dir}/tracks.json`], { onLine: (l) => ctx.detail(l) });
    await copyFile(`${pd}/output.mp4`, `${ctx.dir}/raw.mp4`);
    const lean = (m) => { const { tracks, ...rest } = m; return rest; };
    return {
      request: opts,
      engine: engineSummary(e),
      plan: { slowMo: plan.slowMo, impactPanS: plan.impactPanS, seconds: plan.seconds, layout: plan.layout },
      caption,
      video: ctx.url('locked.mp4'), raw: ctx.url('raw.mp4'), tracks: ctx.url('tracks.json'),
      seeds: measured.map(lean), failed,
      pick: pick.take, measured: lean(pick), warp,
      fps: FPS, width: WIDTH, height: HEIGHT, kmhPerMs: KMH_PER_MS,
    };
  });
}
