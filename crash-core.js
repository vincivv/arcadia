// Crash lab physics engine: a full-size car hits a target in one dimension.
// Pure ES module (no DOM, no Node APIs) so the page, the server and the tests share it.
//
// Coordinates: x in metres along the road, positive = to the right (the car drives right).
// x = 0 is the target's near face before impact. carFrontM is the car's front bumper, tgtRearM the target's near face.
// The engine is the source of truth; PAN only renders what these numbers say.

export const G_MS2 = 9.81;
export const KMH_PER_MS = 3.6;

// Frontal stiffness of a car's crumple zone per kilogram of car (N/m per kg).
// With 500 N/m/kg a car hitting a rigid wall at 56 km/h crushes ~0.7 m over ~0.08 s,
// close to real full-width frontal crash tests (peak ~35 g, average ~22 g).
const CAR_STIFFNESS_N_PER_M_PER_KG = 500;
// After the impact the car brakes hard (modern cars brake automatically after a collision) and its crushed
// front scrapes: effective friction coefficient while it slides to rest.
export const CAR_POST_IMPACT_MU = 0.6;

export const CARS = {
  compact: { id: 'compact', name: 'Compact hatchback', massKg: 1200, lengthM: 4.0, heightM: 1.45,
    paint: 'bright red', css: '#ff3b30', body: 'compact five-door hatchback', hue: [340, 15] },
  sedan: { id: 'sedan', name: 'Family sedan', massKg: 1500, lengthM: 4.8, heightM: 1.45,
    paint: 'bright cobalt blue', css: '#2f6bff', body: 'four-door family sedan', hue: [200, 245] },
  suv: { id: 'suv', name: 'SUV', massKg: 2200, lengthM: 4.8, heightM: 1.75,
    paint: 'bright emerald green', css: '#1fd1a5', body: 'large five-door SUV', hue: [95, 192] },
  pickup: { id: 'pickup', name: 'Pickup truck', massKg: 2500, lengthM: 5.6, heightM: 1.85,
    paint: 'bright orange', css: '#ff8a1f', body: 'pickup truck', hue: [10, 32] },
};

// massKg: Infinity = immovable. stiffnessNPerM: Infinity = rigid (only the car crumples).
// restitution: how much of the closing speed comes back as separating speed (0 = they stick, 1 = perfect bounce).
// slideMu: friction coefficient while the target slides on the concrete floor after the hit.
export const TARGETS = {
  barrier: { id: 'barrier', name: 'Concrete barrier', massKg: Infinity, lengthM: 1.0, heightM: 1.6,
    stiffnessNPerM: Infinity, restitution: 0.12, slideMu: 0, css: '#9aa3ad', hue: null,
    look: 'a massive solid grey concrete crash block, about as tall as the car, bolted to the floor' },
  parked: { id: 'parked', name: 'Parked car', massKg: 1300, lengthM: 4.0, heightM: 1.45,
    stiffnessNPerM: 650000, restitution: 0.15, slideMu: 0.4, css: '#ffd60a', hue: [40, 66],
    look: 'a parked bright yellow compact hatchback with nobody inside, facing right with its handbrake on' },
  barrels: { id: 'barrels', name: 'Crash barrels', massKg: 1200, lengthM: 2.8, heightM: 1.2,
    stiffnessNPerM: 120000, restitution: 0.05, slideMu: 0.45, css: '#ffcc00', hue: [40, 66],
    look: 'a crash cushion of three big bright yellow plastic water-filled barrels with black lids, standing in a short row' },
  hay: { id: 'hay', name: 'Hay bales', massKg: 1600, lengthM: 2.4, heightM: 1.8,
    stiffnessNPerM: 80000, restitution: 0.08, slideMu: 0.5, css: '#e2b857', hue: [32, 58],
    look: 'a stack of large rectangular golden straw hay bales tied with twine, two bales high' },
};

export const SPEED_MIN_KMH = 10, SPEED_MAX_KMH = 80;

/** One-dimensional collision with restitution. Returns velocities right after contact (m/s). m2 may be Infinity. */
export function collide1D(m1Kg, v1Ms, m2Kg, v2Ms, restitution) {
  if (!Number.isFinite(m2Kg)) return { v1AfterMs: v2Ms - restitution * (v1Ms - v2Ms), v2AfterMs: v2Ms };
  const M = m1Kg + m2Kg, P = m1Kg * v1Ms + m2Kg * v2Ms;
  return {
    v1AfterMs: (P - m2Kg * restitution * (v1Ms - v2Ms)) / M,
    v2AfterMs: (P + m1Kg * restitution * (v1Ms - v2Ms)) / M,
  };
}

/**
 * Contact model: the car's crumple zone and the target act like springs in series.
 * Loading phase lasts a quarter period, unloading is shorter by the restitution (energy kept),
 * so contact time = (pi/2) sqrt(mEff/k) (1 + e), maximum crush = closing speed * sqrt(mEff/k).
 */
export function contactModel(m1Kg, m2Kg, carStiffness, targetStiffness, closingMs, restitution) {
  const mEffKg = Number.isFinite(m2Kg) ? (m1Kg * m2Kg) / (m1Kg + m2Kg) : m1Kg;
  const kNPerM = Number.isFinite(targetStiffness) ? 1 / (1 / carStiffness + 1 / targetStiffness) : carStiffness;
  const root = Math.sqrt(mEffKg / kNPerM);
  const contactS = (Math.PI / 2) * root * (1 + restitution);
  const maxCrushM = closingMs * root;
  return { mEffKg, kNPerM, contactS, maxCrushM, peakForceN: kNPerM * maxCrushM };
}

const ke = (mKg, vMs) => (Number.isFinite(mKg) ? 0.5 * mKg * vMs * vMs : 0);
const mom = (mKg, vMs) => (Number.isFinite(mKg) ? mKg * vMs : 0);

/**
 * Compute the whole crash. opts: { car, target, speedKmh, approachS? }
 * approachS = engine seconds from the start of the timeline to the impact (default 0.6 s, the car already moving).
 */
export function computeCrash({ car = 'sedan', target = 'barrier', speedKmh = 50, approachS } = {}) {
  const C = typeof car === 'string' ? CARS[car] : car;
  const T = typeof target === 'string' ? TARGETS[target] : target;
  if (!C) throw new Error(`unknown car "${car}"`);
  if (!T) throw new Error(`unknown target "${target}"`);
  const v = Number(speedKmh);
  if (!Number.isFinite(v) || v < SPEED_MIN_KMH || v > SPEED_MAX_KMH) throw new Error(`speed must be ${SPEED_MIN_KMH}-${SPEED_MAX_KMH} km/h`);

  const m1Kg = C.massKg, m2Kg = T.massKg, movable = Number.isFinite(m2Kg);
  const v1Ms = v / KMH_PER_MS, v2Ms = 0, e = T.restitution;
  const { v1AfterMs, v2AfterMs } = collide1D(m1Kg, v1Ms, m2Kg, v2Ms, e);
  const contact = contactModel(m1Kg, m2Kg, CAR_STIFFNESS_N_PER_M_PER_KG * m1Kg, T.stiffnessNPerM, v1Ms - v2Ms, e);

  // Impulse = change of momentum. The target receives +J, the car -J (Newton's third law).
  const impulseNs = m1Kg * (v1Ms - v1AfterMs);
  const avgForceN = impulseNs / contact.contactS;
  const avgG = avgForceN / m1Kg / G_MS2; // what the people in the striking car feel on average
  const peakG = contact.peakForceN / m1Kg / G_MS2;

  const before = {
    carMs: v1Ms, targetMs: v2Ms,
    carMomentumNs: mom(m1Kg, v1Ms), targetMomentumNs: mom(m2Kg, v2Ms),
    carKeJ: ke(m1Kg, v1Ms), targetKeJ: ke(m2Kg, v2Ms),
  };
  before.totalMomentumNs = before.carMomentumNs + before.targetMomentumNs;
  before.totalKeJ = before.carKeJ + before.targetKeJ;
  const after = {
    carMs: v1AfterMs, targetMs: v2AfterMs,
    carMomentumNs: mom(m1Kg, v1AfterMs), targetMomentumNs: mom(m2Kg, v2AfterMs),
    carKeJ: ke(m1Kg, v1AfterMs), targetKeJ: ke(m2Kg, v2AfterMs),
  };
  after.totalMomentumNs = after.carMomentumNs + after.targetMomentumNs;
  after.totalKeJ = after.carKeJ + after.targetKeJ;
  const energyLostJ = Math.max(0, before.totalKeJ - after.totalKeJ);

  // Timeline: start with the car's front approachS before the face, impact, contact with constant (average) force,
  // then both slide to rest with friction. If the car catches the target again they move on together.
  const tImpactS = approachS ?? 0.6;
  const gapM = v1Ms * tImpactS;
  const tl = simulateTimeline({ m1Kg, m2Kg, v1Ms, v1AfterMs, v2AfterMs, tImpactS, gapM, contactS: contact.contactS,
    carMu: CAR_POST_IMPACT_MU, targetMu: T.slideMu, movable });

  return {
    car: { ...C }, target: { ...T, massKg: movable ? m2Kg : null, movable },
    speedKmh: v, restitution: e,
    v1Ms, v1AfterMs, v2AfterMs,
    contactS: contact.contactS, maxCrushM: contact.maxCrushM, peakForceN: contact.peakForceN,
    impulseNs, avgForceN, avgG, peakG,
    before, after, energyLostJ, energyLostPct: (100 * energyLostJ) / before.totalKeJ,
    slide: tl.slide,
    timeline: tl.timeline,
  };
}

/** Numerical timeline (dt = 1 ms) sampled every sampleS. Returns samples [tS, carFrontM, carMs, tgtRearM, tgtMs]. */
export function simulateTimeline({ m1Kg, m2Kg, v1Ms, v1AfterMs, v2AfterMs, tImpactS, gapM, contactS, carMu, targetMu, movable, sampleS = 0.01 }) {
  const dt = 0.001;
  const aCar = carMu * G_MS2, aTgt = targetMu * G_MS2;
  const samples = [];
  let t = 0, xc = -gapM, vc = v1Ms, xt = 0, vt = 0;
  let phase = 'approach', joined = false, gapAfterContactM = 0, secondContact = false;
  let carStopS = null, targetStopS = movable ? null : 0, nextSample = 0;
  const tContactEnd = tImpactS + contactS;
  const toward0 = (v, a) => (v > 0 ? Math.max(0, v - a * dt) : Math.min(0, v + a * dt));
  const push = () => { const ts = +t.toFixed(4); if (!samples.length || ts > samples[samples.length - 1][0]) samples.push([ts, xc, vc, xt, vt]); };
  for (let guard = 0; guard < 60000; guard++) {
    if (t >= nextSample - 1e-9) { push(); nextSample += sampleS; }
    if (phase === 'approach') {
      if (t + dt >= tImpactS) { phase = 'contact'; }
    } else if (phase === 'contact') {
      // constant average force over the contact time: velocities change linearly
      const f = Math.min(1, (t - tImpactS) / contactS);
      vc = v1Ms + (v1AfterMs - v1Ms) * f;
      vt = movable ? v2AfterMs * f : 0;
      if (t >= tContactEnd) { phase = 'slide'; vc = v1AfterMs; vt = movable ? v2AfterMs : 0; gapAfterContactM = xt - xc; }
    } else {
      if (joined) {
        const a = (m1Kg * aCar + m2Kg * aTgt) / (m1Kg + m2Kg);
        vc = vt = toward0(vc, a);
      } else {
        vc = toward0(vc, aCar);
        vt = movable ? toward0(vt, aTgt) : 0;
        // second contact: the car (slower to stop) catches the target; perfectly inelastic, momentum conserved
        if (movable && vc > vt && xt - xc < gapAfterContactM - 1e-6) {
          const v = (m1Kg * vc + m2Kg * vt) / (m1Kg + m2Kg);
          vc = vt = v; joined = true; secondContact = true;
        }
      }
      if (carStopS === null && vc === 0) carStopS = t;
      if (targetStopS === null && vt === 0) targetStopS = t;
      if (carStopS !== null && targetStopS !== null && t > Math.max(carStopS, targetStopS) + 0.3) { push(); break; }
    }
    xc += vc * dt; xt += vt * dt; t += dt;
  }
  const last = samples[samples.length - 1];
  const atContactEnd = samples.reduce((a, s) => (Math.abs(s[0] - tContactEnd) < Math.abs(a[0] - tContactEnd) ? s : a), samples[0]);
  return {
    timeline: { tImpactS, contactEndS: tContactEnd, endS: last[0], gapM, sampleS, samples },
    slide: {
      carM: last[1] - atContactEnd[1], targetM: last[3] - atContactEnd[3],
      carStopS: carStopS ?? last[0], targetStopS: targetStopS ?? last[0], secondContact,
    },
  };
}

/** Linear interpolation of the timeline at engine time tS → { carFrontM, carMs, tgtRearM, tgtMs }. */
export function stateAt(timeline, tS) {
  const s = timeline.samples;
  if (tS <= s[0][0]) {
    const [t0, x, v, xt, vt] = s[0];
    return { carFrontM: x + v * (tS - t0), carMs: v, tgtRearM: xt, tgtMs: vt };
  }
  if (tS >= s[s.length - 1][0]) { const [, x, v, xt, vt] = s[s.length - 1]; return { carFrontM: x, carMs: v, tgtRearM: xt, tgtMs: vt }; }
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid][0] <= tS) lo = mid; else hi = mid; }
  const a = s[lo], b = s[hi], f = (tS - a[0]) / (b[0] - a[0] || 1);
  const L = (i) => a[i] + (b[i] - a[i]) * f;
  return { carFrontM: L(1), carMs: L(2), tgtRearM: L(3), tgtMs: L(4) };
}

/**
 * Plan the PAN clip: PAN renders the crash as slow-motion crash-test footage. slowMo = how many video seconds
 * show one real second, chosen so the approach in the clip lasts about approachPanS seconds.
 * Returns the engine result (with a matching approach) plus the caption timings in clip seconds.
 */
export function planClip({ car, target, speedKmh, approachPanS = 2.0, gapCarLengths = 1.2 }) {
  const C = typeof car === 'string' ? CARS[car] : car;
  const v1Ms = speedKmh / KMH_PER_MS;
  const approachRealS = (gapCarLengths * C.lengthM) / v1Ms;
  const slowMo = Math.max(1, Math.min(8, Math.round(approachPanS / approachRealS)));
  const engine = computeCrash({ car, target, speedKmh, approachS: approachPanS / slowMo });
  const tl = engine.timeline, k = slowMo, r1 = (x) => Math.round(x * 10) / 10;
  const impactPanS = r1(tl.tImpactS * k);
  const carStopPanS = r1(engine.slide.carStopS * k), targetStopPanS = r1(engine.slide.targetStopS * k);
  const settlePanS = Math.max(engine.target.movable ? targetStopPanS : 0, carStopPanS);
  const seconds = Math.max(5, Math.min(8, Math.ceil(Math.min(settlePanS + 0.8, impactPanS + 4.5))));
  // Where everything is at the end of the clip (engine time seconds / slowMo), to frame the shot so it all fits.
  const endState = stateAt(tl, seconds / k);
  const T = engine.target, L = engine.car.lengthM;
  const startCarRearM = -tl.gapM - L;
  const minM = startCarRearM - 0.6 * L; // generous left margin: PAN tends to push the car toward the edge
  const maxM = Math.max(endState.tgtRearM + T.lengthM, endState.carFrontM, T.lengthM) + (T.movable ? 0.6 : 1.2) * L;
  const frameWidthM = maxM - minM;
  const frac = (xM) => (xM - minM) / frameWidthM;
  const layout = {
    frameWidthM,
    carLengthFrac: L / frameWidthM,
    carRearStartFrac: frac(startCarRearM), carFrontStartFrac: frac(-tl.gapM),
    targetNearFrac: frac(0), targetFarFrac: frac(T.lengthM),
    carFrontEndFrac: frac(endState.carFrontM),
    targetNearEndFrac: frac(endState.tgtRearM), targetFarEndFrac: frac(endState.tgtRearM + T.lengthM),
    targetMovingAtEnd: Math.abs(endState.tgtMs) > 0.05, carMovingAtEnd: Math.abs(endState.carMs) > 0.05,
  };
  return { engine, slowMo, impactPanS, carStopPanS, targetStopPanS, seconds, layout };
}

/** Plain-number helpers for display. */
export const fmt = {
  kmh: (ms) => `${(ms * KMH_PER_MS).toFixed(Math.abs(ms * KMH_PER_MS) < 10 ? 1 : 0)} km/h`,
  kNs: (ns) => `${(ns / 1000).toFixed(1)} kN·s`,
};
