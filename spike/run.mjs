// Spike: does FastPAN2 follow timed captions? Generates the clips named on the command line.
// Usage: node spike/run.mjs throw-earth throw-moon crash
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadEnv, generate, upload } from './pan.mjs';
import { throwCaption, crashCaption } from './captions.mjs';

const OUT = fileURLToPath(new URL('./out', import.meta.url));
const SECONDS = 5;

export const SPECS = {
  'throw-earth': { kind: 'throw', timing: { release: 1.0, apex: 1.4, land: 1.8, seconds: SECONDS, world: 'earth' } },
  'throw-moon': { kind: 'throw', timing: { release: 1.0, apex: 2.6, land: 4.2, seconds: SECONDS, world: 'moon' } },
  // same Moon caption, but opening on a frame (set FRAME=path) instead of text alone
  'throw-moon-frame': { kind: 'throw', timing: { release: 1.0, apex: 2.6, land: 4.2, seconds: SECONDS, world: 'moon' }, frame: true },
  crash: { kind: 'crash', timing: { impact: 2.0, stop: 3.5, seconds: SECONDS } },
};

if (import.meta.url === `file://${process.argv[1]}`) {
  await loadEnv();
  const names = process.argv.slice(2);
  const results = await Promise.allSettled(names.map(async (name) => {
    const spec = SPECS[name];
    if (!spec) throw new Error(`unknown clip ${name}`);
    const caption = spec.kind === 'throw' ? throwCaption(spec.timing) : crashCaption(spec.timing);
    const opts = { caption, seconds: SECONDS, seed: +(process.env.SEED || 42) };
    if (spec.frame) opts.startingFrame = await upload(process.env.FRAME);
    const label = opts.seed === 42 ? name : `${name}-s${opts.seed}`;
    const r = await generate(label, opts, OUT);
    await writeFile(`${r.folder}/spec.json`, JSON.stringify({ name, seed: opts.seed, ...spec, caption, elapsed: r.elapsed }, null, 2));
    return name;
  }));
  for (const [i, r] of results.entries()) console.log(names[i], r.status === 'fulfilled' ? 'OK' : `FAILED: ${r.reason.message}`);
}
