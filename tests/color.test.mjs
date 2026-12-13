import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectDiffBlobs } from '../core.js';

// a pale wall with one blurred ball-coloured streak; the detector must find it for any ball colour
function scene(rgb) {
  const w = 60, h = 40, data = new Uint8ClampedArray(w * h * 4), bg = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w), on = Math.hypot(x - 30, y - 20) < 5;
    const wall = [228, 222, 214], c = on ? rgb.map((v, k) => Math.round(0.6 * v + 0.4 * wall[k])) : wall; // 40% blur toward the wall
    data.set([...c, 255], i * 4); bg.set(wall, i * 3);
  }
  return { w, h, data, bg, mask: new Uint8Array(w * h), stack: new Int32Array(w * h) };
}
const find = (rgb, hue) => { const s = scene(rgb); return detectDiffBlobs(s.data, s.w, s.h, s.bg, { diffT: 45, leanT: 10, hue, minArea: 6, maxArea: 2000 }, s.mask, s.stack); };

test('flight detector follows the picked colour, not just green', () => {
  assert.equal(find([200, 30, 40], 355).length, 1, 'red ball, red hue');
  assert.equal(find([220, 40, 140], 330).length, 1, 'pink ball, pink hue');
  assert.equal(find([120, 220, 60], 100).length, 1, 'green ball, green hue');
  assert.equal(find([240, 140, 30], 30).length, 1, 'orange ball, orange hue');
});
test('flight detector ignores other colours', () => {
  assert.equal(find([120, 220, 60], 355).length, 0, 'green streak, red ball');
  assert.equal(find([200, 30, 40], 100).length, 0, 'red streak, green ball');
  assert.equal(find([40, 80, 220], 355).length, 0, 'blue streak, red ball');
});
