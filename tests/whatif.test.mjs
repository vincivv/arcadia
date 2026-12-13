import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arc, flightNumbers, captionTiming, throwCaption, imaginedScene, OBJECTS, WORLDS } from '../whatif-core.js';

const ppm = 250, base = { x0: 100, y0: 450, speed: 2, angleDeg: 45, direction: 1, ppm, floorY: 625 };

test('arc lands when the closed form says it does', () => {
  for (const w of Object.values(WORLDS)) {
    const p = arc({ ...base, g: w.g });
    const h0 = (base.floorY - base.y0) / ppm;
    const f = flightNumbers({ speed: base.speed, angleDeg: base.angleDeg, g: w.g, h0 });
    assert.ok(Math.abs(p.land.t - f.flightS) < 0.01, `${w.name}: ${p.land.t} vs ${f.flightS}`);
    assert.ok(Math.abs((p.land.x - base.x0) / ppm - f.rangeM) < 0.02, `${w.name} range`);
  }
});

test('Moon flight is longer than Earth flight by about the gravity ratio (from the same height)', () => {
  const e = flightNumbers({ speed: 3, angleDeg: 40, g: 9.81 }), m = flightNumbers({ speed: 3, angleDeg: 40, g: 1.62 });
  assert.ok(Math.abs(m.flightS / e.flightS - 9.81 / 1.62) < 1e-9);
});

test('mass does not change the path: bowling ball and tennis ball land together', () => {
  const a = arc({ ...base, g: 9.81, e: OBJECTS.bowling.restitution }), b = arc({ ...base, g: 9.81, e: OBJECTS.tennis.restitution });
  assert.equal(a.land.t, b.land.t);
  assert.equal(a.land.x, b.land.x);
});

test('a bowling ball barely bounces, a basketball bounces high', () => {
  const peakAfter = (e) => { const p = arc({ ...base, g: 9.81, e }); return Math.min(...p.pts.filter((q) => q.t > p.land.t + 0.01).map((q) => q.y)); };
  assert.ok(peakAfter(OBJECTS.bowling.restitution) > base.floorY - 2);
  assert.ok(peakAfter(OBJECTS.basketball.restitution) < base.floorY - 20);
});

test('caption: 7 keys in order, events cover the clip with no gaps, actions name a subject', () => {
  const p = arc({ ...base, g: 1.62 });
  const timing = captionTiming(p, 0.9);
  const c = throwCaption({ scene: imaginedScene('a gym', OBJECTS.tennis), object: OBJECTS.tennis, path: p, timing, g: 1.62 });
  assert.deepEqual(Object.keys(c), ['video_style', 'lighting', 'perspective_view', 'subjects_lifecycle', 'init_frame_visual_description', 'events', 'quality']);
  let t = 0;
  for (const ev of c.events) {
    const [a, b] = ev.time_range_sec.split(' to ').map(Number);
    assert.equal(a, t); assert.ok(b > a); t = b;
    for (const act of ev.contained_actions) assert.match(act.action, /^<\|Subject\d\|>/);
  }
  assert.equal(t, timing.seconds);
  assert.ok(JSON.stringify(c).length < 5500, 'caption fits the 1536-token prompt limit');
});

test('frame fit: a huge Moon throw is refused, the suggested speed fits, defaults fit', async () => {
  const { imaginedFit, OBJECTS, WORLDS } = await import('../whatif-core.js');
  const big = imaginedFit(OBJECTS.basketball, { speed: 5.2, angleDeg: 57, g: WORLDS.moon.g });
  assert.equal(big.fits, false);
  assert.ok(big.best > 1 && big.best < 5.2);
  assert.equal(imaginedFit(OBJECTS.basketball, { speed: big.best, angleDeg: 57, g: WORLDS.moon.g }).fits, true);
  assert.equal(imaginedFit(OBJECTS.tennis, { speed: 2.2, angleDeg: 45, g: WORLDS.moon.g }).fits, true);
});

test('camera distance: small throws stay close, bigger ones move the camera back', async () => {
  const { planShot, OBJECTS, WORLDS } = await import('../whatif-core.js');
  const at = (speed) => planShot(OBJECTS.tennis, { speed, angleDeg: 45, g: WORLDS.moon.g });
  assert.equal(at(2.2).shot.id, 'close');
  assert.equal(at(2.8).shot.id, 'back');
  assert.equal(at(3.4).shot.id, 'far');
  assert.equal(at(4.5).fits, false);
});
