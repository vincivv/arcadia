import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARS, TARGETS, computeCrash, collide1D, planClip, stateAt, SPEED_MIN_KMH, SPEED_MAX_KMH } from '../crash-core.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);
const ALL = [];
for (const car of Object.keys(CARS)) for (const target of Object.keys(TARGETS)) for (const speedKmh of [10, 33, 56, 80]) ALL.push({ car, target, speedKmh });

test('momentum is conserved for every movable target', () => {
  for (const o of ALL.filter((o) => TARGETS[o.target].massKg !== Infinity)) {
    const r = computeCrash(o);
    close(r.after.totalMomentumNs, r.before.totalMomentumNs, 1e-6 * r.before.totalMomentumNs, `${o.car}->${o.target}@${o.speedKmh}`);
    // impulse on the car and on the target are equal and opposite
    close(r.after.targetMomentumNs - r.before.targetMomentumNs, r.impulseNs, 1e-6 * r.impulseNs, 'third law');
  }
});

test('kinetic energy never increases', () => {
  for (const o of ALL) {
    const r = computeCrash(o);
    assert.ok(r.after.totalKeJ <= r.before.totalKeJ + 1e-9, `${o.car}->${o.target}@${o.speedKmh}`);
    close(r.before.totalKeJ - r.after.totalKeJ, r.energyLostJ, 1e-6 * r.before.totalKeJ, 'energy lost bookkeeping');
    assert.ok(r.energyLostPct >= 0 && r.energyLostPct <= 100);
  }
});

test('immovable barrier: car rebounds at -e*v and the impulse is m(1+e)v', () => {
  for (const car of Object.keys(CARS)) {
    const r = computeCrash({ car, target: 'barrier', speedKmh: 50 });
    const v = 50 / 3.6, m = CARS[car].massKg, e = TARGETS.barrier.restitution;
    close(r.v1AfterMs, -e * v, 1e-9, 'rebound speed');
    assert.equal(r.v2AfterMs, 0);
    close(r.impulseNs, m * (1 + e) * v, 1e-6, 'impulse');
    close(r.avgForceN * r.contactS, r.impulseNs, 1e-6, 'F * dt = J');
    assert.equal(r.slide.targetM, 0);
  }
});

test('a 56 km/h barrier crash looks like a real crash test', () => {
  const r = computeCrash({ car: 'sedan', target: 'barrier', speedKmh: 56 });
  assert.ok(r.contactS > 0.05 && r.contactS < 0.15, `contact ${r.contactS}s`);
  assert.ok(r.avgG > 15 && r.avgG < 35, `avg ${r.avgG} g`);
  assert.ok(r.peakG > r.avgG && r.peakG < 60, `peak ${r.peakG} g`);
  assert.ok(r.maxCrushM > 0.4 && r.maxCrushM < 1, `crush ${r.maxCrushM} m`);
});

test('collide1D: equal masses, elastic swap; perfectly inelastic sticks', () => {
  const a = collide1D(1000, 10, 1000, 0, 1);
  close(a.v1AfterMs, 0, 1e-12); close(a.v2AfterMs, 10, 1e-12);
  const b = collide1D(1500, 10, 500, 0, 0);
  close(b.v1AfterMs, 7.5, 1e-12); close(b.v2AfterMs, 7.5, 1e-12);
});

test('softer targets give a longer contact and a smaller force at the same speed', () => {
  const hard = computeCrash({ car: 'sedan', target: 'parked', speedKmh: 50 });
  const soft = computeCrash({ car: 'sedan', target: 'barrels', speedKmh: 50 });
  assert.ok(soft.contactS > hard.contactS);
  assert.ok(soft.avgG < hard.avgG);
});

test('heavier car keeps more of its speed against the same target', () => {
  const light = computeCrash({ car: 'compact', target: 'parked', speedKmh: 50 });
  const heavy = computeCrash({ car: 'pickup', target: 'parked', speedKmh: 50 });
  assert.ok(heavy.v1AfterMs / heavy.v1Ms > light.v1AfterMs / light.v1Ms);
});

test('timeline is monotonic in time, starts at constant speed and ends at rest', () => {
  for (const o of ALL) {
    const r = computeCrash(o), tl = r.timeline, s = tl.samples;
    for (let i = 1; i < s.length; i++) assert.ok(s[i][0] > s[i - 1][0], 'time increases');
    close(s[0][2], r.v1Ms, 1e-9, 'starts at the chosen speed');
    close(s[0][1], -tl.gapM, 1e-9, 'starts gapM before the face');
    const last = s[s.length - 1];
    assert.equal(last[2], 0, 'car at rest'); assert.equal(last[4], 0, 'target at rest');
    // car front reaches the target's face at the impact time (constant approach speed)
    close(stateAt(tl, tl.tImpactS).carFrontM, 0, r.v1Ms * 0.011, `${o.car}->${o.target}@${o.speedKmh} face at impact`);
    // the target only moves forward and never before the impact
    for (let i = 1; i < s.length; i++) {
      assert.ok(s[i][3] >= s[i - 1][3] - 1e-12, 'target never moves backwards');
      if (s[i][0] < tl.tImpactS - 1e-9) assert.equal(s[i][3], 0, 'target still before impact');
    }
    // the car never passes through the target (overlap limited to the crush)
    for (const x of s) assert.ok(x[1] - x[3] < r.maxCrushM + 0.5, 'no tunnelling');
    assert.ok(r.slide.carStopS >= tl.tImpactS && r.slide.targetStopS >= 0);
  }
});

test('post-impact speeds in the timeline match the collision result', () => {
  const r = computeCrash({ car: 'suv', target: 'hay', speedKmh: 40 });
  const st = stateAt(r.timeline, r.timeline.contactEndS + 0.0001);
  close(st.carMs, r.v1AfterMs, 0.05); close(st.tgtMs, r.v2AfterMs, 0.05);
});

test('invalid input is rejected', () => {
  assert.throws(() => computeCrash({ car: 'tank' }));
  assert.throws(() => computeCrash({ target: 'wall of jelly' }));
  assert.throws(() => computeCrash({ speedKmh: SPEED_MIN_KMH - 1 }));
  assert.throws(() => computeCrash({ speedKmh: SPEED_MAX_KMH + 1 }));
  assert.throws(() => computeCrash({ speedKmh: 'fast' }));
});

test('clip plan: 5-8 s, impact near 2 s, everything framed', () => {
  for (const o of ALL) {
    const p = planClip(o);
    assert.ok(p.seconds >= 5 && p.seconds <= 8);
    assert.ok(p.slowMo >= 1 && p.slowMo <= 8 && Number.isInteger(p.slowMo));
    assert.ok(p.impactPanS > 1.2 && p.impactPanS < 3.2, `impact ${p.impactPanS}`);
    const L = p.layout;
    for (const k of ['carRearStartFrac', 'carFrontStartFrac', 'targetNearFrac', 'targetFarFrac', 'carFrontEndFrac', 'targetFarEndFrac']) {
      assert.ok(L[k] >= 0 && L[k] <= 1, `${o.car}->${o.target}@${o.speedKmh} ${k}=${L[k]}`);
    }
    assert.ok(L.carLengthFrac > 0.12, 'car big enough to track');
  }
});
