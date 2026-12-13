// Generate N Moon clips from one photo, with caption timings taken from the engine's computed arc.
// Usage: FRAME=out/earth-frame0.png SEEDS=1,2,3 node lock-gen.mjs
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadEnv, generate, upload } from './pan.mjs';
import { throwCaption } from './captions.mjs';
import { arc, G } from './physics.mjs';

const OUT = fileURLToPath(new URL('./out', import.meta.url));
export const THROW = { x0: 91, y0: 459, speed: 2.0, angleDeg: 45, ppm: 250, floorY: 627 }; // the measured throw
const RELEASE = 1.0, SECONDS = 5;

await loadEnv();
const path = arc({ ...THROW, g: G.moon });
const r1 = (v) => Math.round(v * 10) / 10;
const timing = {
  release: RELEASE, apex: r1(RELEASE + path.events.apex.t), land: r1(RELEASE + path.events.land.t), seconds: SECONDS, world: 'moon',
  apexWhere: "at about the thrower's shoulder height, a third of the way across the room",
  landWhere: 'about two thirds of the way across the room',
};
console.log('caption timing', timing);
const fileId = await upload(process.env.FRAME);
const seeds = (process.env.SEEDS || '1,2,3').split(',').map(Number);
const res = await Promise.allSettled(seeds.map(async (seed) => {
  const label = `lock-moon-s${seed}`;
  const caption = throwCaption(timing);
  const r = await generate(label, { caption, seconds: SECONDS, seed, startingFrame: fileId }, OUT);
  await writeFile(`${r.folder}/spec.json`, JSON.stringify({ seed, timing, throw: THROW, world: 'moon', elapsed: r.elapsed }, null, 2));
}));
res.forEach((r, i) => console.log(seeds[i], r.status === 'fulfilled' ? 'OK' : `FAILED: ${r.reason.message}`));
