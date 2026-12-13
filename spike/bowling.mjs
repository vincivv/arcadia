// Same throw (same speed and angle, Earth gravity), but the object is a bowling ball.
// Usage: node bowling.mjs   (uses out/earth-frame0.png as the photo)
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadEnv, generate, upload } from './pan.mjs';
import { arc, G } from './physics.mjs';

const OUT = fileURLToPath(new URL('./out', import.meta.url));
const THROW = { x0: 91, y0: 459, speed: 2.0, angleDeg: 45, ppm: 250, floorY: 627 };
const S1 = '<|Subject1|>', S2 = '<|Subject2|>';
const cam = (r) => [{ time_range_sec: r, camera_motion: ['static'] }];

await loadEnv();
const p = arc({ ...THROW, g: G.earth, e: 0 });
const r2 = (v) => Math.round(v * 100) / 100;
const rel = 1.2, apex = r2(rel + p.events.apex.t), land = r2(rel + p.events.land.t), secs = 5;
console.log('engine: release', rel, 'apex', apex, 'land', land, 'range m', ((p.events.land.x - THROW.x0) / THROW.ppm).toFixed(2));

const caption = {
  video_style: 'Realistic footage from a locked-off tripod camera in one uninterrupted continuous shot, like a physics classroom recording.',
  lighting: 'Bright, even indoor light with soft shadows. A plain white wall and a light wooden floor.',
  perspective_view: 'Fixed side-on wide view at waist height, perpendicular to the throw. The whole person on the left, the full floor and the wall up to the ceiling are in frame.',
  subjects_lifecycle: [
    { subject_id: S1, display_name: 'Thrower', subject_attribute: 'Adult in a dark navy sweater and black trousers, standing at the far left of the frame facing right.' },
    { subject_id: S2, display_name: 'Bowling ball', subject_attribute: 'A heavy, glossy black 7 kg bowling ball with three finger holes, about 22 cm across, the same size and colour throughout.' },
  ],
  init_frame_visual_description: 'A person in a dark navy sweater and black trousers stands at the far left of a bare room, side-on to the camera, facing right, holding a heavy glossy black bowling ball low in front of the body with both hands. Behind is a plain white wall; below is a light wooden floor. The right three quarters of the frame are empty wall and floor.',
  events: [
    { event_index: 0, time_range_sec: `0 to ${rel}`, event_description: 'The thrower bends the knees, swings the heavy bowling ball back and then forward between the legs with both hands, visibly straining under its weight.', camera_motion: cam(`0 to ${rel}`),
      contained_actions: [{ time_range_sec: `0 to ${rel}`, action: `${S1} swings the bowling ball back and forward underhand with both hands, straining.` }] },
    { event_index: 1, time_range_sec: `${rel} to ${land}`, event_description: `The bowling ball leaves the hands at ${rel} s, rises only a little in a short low arc and drops onto the floor less than a metre in front of the thrower at ${land} s.`, camera_motion: cam(`${rel} to ${land}`),
      contained_actions: [{ time_range_sec: `${rel} to ${land}`, action: `${S2} flies in a short low arc and lands on the floor just in front of the thrower.` }] },
    { event_index: 2, time_range_sec: `${land} to ${secs}`, event_description: 'The bowling ball hits the floor with a heavy dead impact, does not bounce at all, and rolls slowly a short way to the right before stopping. The thrower straightens up and shakes out the arms.', camera_motion: cam(`${land} to ${secs}`),
      contained_actions: [
        { time_range_sec: `${land} to ${secs}`, action: `${S2} lands without bouncing and rolls slowly to a stop.` },
        { time_range_sec: `${land} to ${secs}`, action: `${S1} straightens up and shakes out the arms.` },
      ] },
  ],
  quality: { video_quality: 'Sharp natural detail, the ball stays crisp and clearly visible in every frame.', text_logos_overlays: null, artifacts: null },
};

const fileId = await upload(fileURLToPath(new URL('./out/earth-frame0.png', import.meta.url)));
const runs = [
  ['bowl-photo-s1', { caption, seconds: secs, seed: 1, startingFrame: fileId }],
  ['bowl-photo-s2', { caption, seconds: secs, seed: 2, startingFrame: fileId }],
  ['bowl-text-s1', { caption, seconds: secs, seed: 1 }],
];
const res = await Promise.allSettled(runs.map(async ([label, opts]) => {
  const r = await generate(label, opts, OUT);
  await writeFile(`${r.folder}/spec.json`, JSON.stringify({ label, timing: { release: rel, apex, land }, caption }, null, 2));
}));
res.forEach((r, i) => console.log(runs[i][0], r.status === 'fulfilled' ? 'OK' : `FAILED: ${r.reason.message}`));
