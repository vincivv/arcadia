// What-if engine: the physics of a throw under other conditions, and the timed caption that asks PAN to render it.
// Pure functions, used by the browser (instant preview) and the server (caption + lock). Units: metres, seconds,
// and PAN-frame pixels (1248×704) where noted. y grows downward in pixels.

export const PAN_W = 1248, PAN_H = 704;

export const WORLDS = {
  earth: { name: 'Earth', g: 9.81 },
  moon: { name: 'Moon', g: 1.62 },
  mars: { name: 'Mars', g: 3.71 },
  jupiter: { name: 'Jupiter', g: 24.79 },
};

// Objects the student can swap in. diameterM sets the size PAN is asked for; restitution is the bounce
// (fraction of vertical speed kept); color is the tracking model the lock uses to find PAN's ball.
export const OBJECTS = {
  same: { name: 'Same ball', restitution: 0.6, mass: 'light' },
  basketball: { name: 'Basketball', diameterM: 0.24, restitution: 0.75, massKg: 0.62,
    look: 'an orange basketball with black seams', color: { kind: 'hsv', hMin: 8, hMax: 32, sMin: 0.5, vMin: 0.35 } },
  bowling: { name: 'Bowling ball', diameterM: 0.218, restitution: 0.04, massKg: 7.0,
    look: 'a heavy, glossy black bowling ball with three finger holes', color: { kind: 'dark' } },
  tennis: { name: 'Tennis ball', diameterM: 0.067, restitution: 0.6, massKg: 0.058,
    look: 'a bright neon green tennis ball', color: { kind: 'hsv', hMin: 55, hMax: 110, sMin: 0.45, vMin: 0.4 } },
};

/**
 * Trajectory from a release point. Mirrors server/lock.py arc() exactly (same bounce rule) so the
 * preview, the caption timings and the lock agree.
 * @param p {x0,y0} release in px, speed m/s, angleDeg above horizontal, direction ±1, g m/s², ppm px/m, floorY px (ball centre on floor), e restitution
 */
export function arc({ x0, y0, speed, angleDeg, direction = 1, g, ppm, floorY, e = 0.6, tMax = 12, dt = 1 / 480 }) {
  const th = (angleDeg * Math.PI) / 180;
  let vx = direction * speed * Math.cos(th) * ppm, vy = -speed * Math.sin(th) * ppm;
  const a = g * ppm;
  let x = x0, y = y0, t = 0, apex = null, land = null;
  const pts = [{ t, x, y }];
  while (t < tMax) {
    const vyPrev = vy;
    vy += a * dt; x += vx * dt; y += vy * dt; t += dt;
    if (!apex && vyPrev < 0 && vy >= 0) apex = { t, x, y };
    if (y >= floorY) {
      y = floorY;
      if (!land) land = { t, x, y };
      vy = -vy * e; vx *= 0.9;
      if (Math.abs(vy) < 0.15 * ppm) { vy = 0; vx *= 0.985; }
    }
    pts.push({ t, x, y });
  }
  return { pts, apex: apex || { t: 0, x: x0, y: y0 }, land, dt };
}
/** Can PAN film this in one shot? The top of the arc must stay below the top edge and the ball must land inside the frame. */
export function frameFit(path, margin = 24) {
  const tooHigh = path.apex.y < margin;
  const tooFar = !path.land || path.land.x > PAN_W - margin || path.land.x < margin;
  return { fits: !tooHigh && !tooFar, tooHigh, tooFar };
}
/** The fastest throw (same angle) that still fits in the frame, rounded down to 0.1 m/s. */
export function maxFitSpeed(args) {
  let lo = 0.3, hi = args.speed;
  if (frameFit(arc({ ...args, speed: hi })).fits) return hi;
  for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (frameFit(arc({ ...args, speed: m })).fits) lo = m; else hi = m; }
  return Math.floor(lo * 10) / 10;
}
export function at(path, t) {
  const i = Math.max(0, Math.min(path.pts.length - 1, Math.round(t / path.dt)));
  return path.pts[i];
}

/** Closed-form numbers for the panel (no bounce): flight time, range, peak height, all in metres/seconds. */
export function flightNumbers({ speed, angleDeg, g, h0 = 0 }) {
  const th = (angleDeg * Math.PI) / 180, vx = speed * Math.cos(th), vy = speed * Math.sin(th);
  const tUp = vy / g, peak = h0 + (vy * vy) / (2 * g);
  const tDown = Math.sqrt((2 * peak) / g), T = tUp + tDown;
  return { flightS: T, rangeM: vx * T, peakM: peak, tUpS: tUp };
}

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

function where(x, y) {
  const fx = x / PAN_W;
  const across = fx < 0 ? 'beyond the left edge of the frame' : fx > 1 ? 'beyond the right edge of the frame'
    : fx < 0.2 ? 'near the left side of the frame' : fx < 0.4 ? 'about a third of the way across the frame'
    : fx < 0.6 ? 'near the middle of the frame' : fx < 0.8 ? 'about two thirds of the way across the frame' : 'near the right side of the frame';
  const fy = y / PAN_H;
  const height = fy < 0.12 ? 'at the very top of the frame' : fy < 0.3 ? 'high up in the frame' : fy < 0.5 ? 'at about head height' : fy < 0.7 ? 'at about chest height' : 'just above the floor';
  return { across, height };
}

function gravityWords(g) {
  if (g < 2.5) return { flight: 'drifts upward slowly and floats in a long, slow, high arc, as if in very low gravity', fall: 'sinks down gently and slowly', hang: 'hangs in the air for a long moment at the top' };
  if (g < 6) return { flight: 'rises in a smooth, slightly slow and floaty arc, as if in low gravity', fall: 'comes down at a gentle pace', hang: 'slows near the top' };
  if (g > 15) return { flight: 'shoots out and is yanked down hard in a short, steep, very fast arc, as if pulled by very strong gravity', fall: 'slams down very fast', hang: 'barely rises' };
  return { flight: 'flies in a natural arc', fall: 'falls back down', hang: 'reaches the top of its arc' };
}

/**
 * Timing for the caption: everything is relative to the clip start. release = when the ball leaves the hand.
 * Returns times rounded to 0.1 s (PAN's resolution in practice) and the clip length (5–12 s).
 */
export function captionTiming(path, release) {
  const apexT = release + path.apex.t;
  const landT = path.land ? release + path.land.t : null;
  // after landing: let the bounce play for a second, then end
  let seconds = Math.ceil((landT ?? release + 2.5) + 1.4);
  seconds = Math.max(5, Math.min(12, seconds));
  return { release: r1(release), apex: r1(apexT), land: landT != null ? r1(Math.min(landT, seconds - 0.4)) : null, seconds };
}

const cam = (range) => [{ time_range_sec: range, camera_motion: ['static'] }];

/**
 * Raw timed caption for a throw. scene: description of the starting photo (from Claude) or of an imagined place:
 *   { video_style, lighting, perspective_view, thrower, room, init_frame, ballLook }
 * object: OBJECTS entry (look overrides scene.ballLook when swapping). path: arc() result in PAN px.
 */
export function throwCaption({ scene, object, path, timing, g, direction = 1 }) {
  const S1 = '<|Subject1|>', S2 = '<|Subject2|>';
  const ball = object?.look || scene.ballLook || 'the ball';
  const heavy = object?.massKg >= 3;
  const gw = gravityWords(g);
  const A = where(path.apex.x, path.apex.y);
  const L = path.land ? where(path.land.x, path.land.y) : null;
  const { release, apex, land, seconds } = timing;
  const bounce = object?.restitution ?? 0.6;
  const afterLand = bounce < 0.15 ? `hits the floor with a heavy, dead thud, does not bounce at all, and rolls slowly a short way`
    : bounce > 0.7 ? 'bounces high off the floor several times, each bounce lower' : 'bounces off the floor a few times, each bounce lower, and rolls';
  const swing = heavy ? `${S1} bends the knees, swings ${ball} back and then forward with both hands, visibly straining under its weight, and lets go`
    : `${S1} swings the arm back and then forward in one smooth underhand throw and lets go`;
  const events = [
    { event_index: 0, time_range_sec: `0 to ${release}`, event_description: `The thrower winds up and throws ${ball} toward the ${direction >= 0 ? 'right' : 'left'} side of the frame, releasing it at ${release} s.`,
      camera_motion: cam(`0 to ${release}`), contained_actions: [{ time_range_sec: `0 to ${release}`, action: swing }] },
  ];
  if (land != null) {
    events.push({ event_index: 1, time_range_sec: `${release} to ${land}`,
      event_description: `After leaving the hand, ${ball} ${gw.flight}. It ${gw.hang} ${A.height}, ${A.across}, at ${apex} s, then ${gw.fall} and touches the floor ${L.across} at ${land} s.`,
      camera_motion: cam(`${release} to ${land}`), contained_actions: [
        { time_range_sec: `${release} to ${apex}`, action: `${S2} rises ${A.across}.` },
        { time_range_sec: `${apex} to ${land}`, action: `${S2} comes down and reaches the floor ${L.across}.` },
        { time_range_sec: `${release} to ${land}`, action: `${S1} lowers the arm and watches ${ball} fly.` },
      ] });
    events.push({ event_index: 2, time_range_sec: `${land} to ${seconds}`, event_description: `${ball[0].toUpperCase() + ball.slice(1)} ${afterLand}. The thrower stands and watches.`,
      camera_motion: cam(`${land} to ${seconds}`), contained_actions: [
        { time_range_sec: `${land} to ${seconds}`, action: `${S2} ${afterLand}.` },
        { time_range_sec: `${land} to ${seconds}`, action: `${S1} stands still and watches.` },
      ] });
  } else {
    events.push({ event_index: 1, time_range_sec: `${release} to ${seconds}`,
      event_description: `After leaving the hand, ${ball} ${gw.flight}, reaching its highest point ${A.height}, ${A.across}, at ${apex} s, and keeps flying until it leaves the frame.`,
      camera_motion: cam(`${release} to ${seconds}`), contained_actions: [
        { time_range_sec: `${release} to ${seconds}`, action: `${S2} flies across the room in an arc.` },
        { time_range_sec: `${release} to ${seconds}`, action: `${S1} lowers the arm and watches.` },
      ] });
  }
  return {
    video_style: scene.video_style || 'Realistic footage from a locked-off tripod camera in one uninterrupted continuous shot.',
    lighting: scene.lighting || 'Even, natural indoor light.',
    perspective_view: scene.perspective_view || 'Fixed side-on wide view; the camera never moves.',
    subjects_lifecycle: [
      { subject_id: S1, display_name: 'Thrower', subject_attribute: scene.thrower || 'A person standing side-on to the camera.' },
      { subject_id: S2, display_name: object?.name && object.look ? object.name : 'Ball', subject_attribute: `${ball[0].toUpperCase() + ball.slice(1)}, the same size and colour throughout, clearly visible in every frame.` },
    ],
    init_frame_visual_description: scene.init_frame || `${scene.thrower || 'A person'} holds ${ball}. ${scene.room || ''}`.trim(),
    events,
    quality: { video_quality: 'Sharp, natural detail; the ball stays crisp and clearly visible in every frame.', text_logos_overlays: null, artifacts: null },
  };
}

/** Scene for generate mode, from a place the student types (no photo). The thrower always stands at the left, facing right. */
/** Camera distances for imagined scenes, closest first. Scale in PAN px per metre; a 1.75 m adult is ~1.75*ppm px tall. */
export const SHOTS = [
  { id: 'close', ppm: 210, name: 'close', person: 'about half the frame height',
    view: 'Fixed side-on wide view at waist height, perpendicular to the throw.' },
  { id: 'back', ppm: 150, name: 'further back', person: 'about a third of the frame height',
    view: 'Fixed side-on wide shot from a camera set well back, at waist height, perpendicular to the throw, with plenty of open wall above the person.' },
  { id: 'far', ppm: 110, name: 'far back', person: 'small, about a quarter of the frame height',
    view: 'Fixed side-on very wide shot from a camera set far back across a large room, at waist height, perpendicular to the throw, with a lot of open wall above the person and open floor around them.' },
];

export function imaginedScene(place, object, shot = SHOTS[0]) {
  const ball = object?.look || OBJECTS.tennis.look;
  const room = place?.trim() || 'a bright school gym with a plain pale wall and a polished wooden floor';
  return {
    video_style: 'Realistic, natural-looking footage from a locked-off tripod camera in one uninterrupted continuous shot, like a physics demonstration recording.',
    lighting: 'Bright, even light with soft shadows.',
    perspective_view: `${shot.view} The whole person, head to feet, is ${shot.person} and stands at the far left of the frame; the floor runs across the bottom of the frame and the right three quarters of the frame are open space.`,
    thrower: `An adult in a plain dark long-sleeved top and dark trousers, standing side-on at the far left of the frame, facing right; their whole body, head to feet, is ${shot.person}.`,
    room: `The setting is ${room}.`,
    init_frame: `An adult in a plain dark long-sleeved top stands side-on at the far left of the frame, facing right, holding ${ball} in one hand at waist height; their whole body, head to feet, is ${shot.person}. The setting is ${room}; the floor runs across the bottom of the frame and the rest of the frame to the right is open and uncluttered.`,
    ballLook: ball,
  };
}

/** Release geometry for an imagined shot, in PAN px (the lock refines it from PAN's actual video). */
export function imaginedGeometry(object, ppm = SHOTS[0].ppm) {
  const floorY = 640;
  const d = (object?.diameterM || 0.067) * ppm;
  return { ppm, x0: 190, y0: floorY - 1.05 * ppm, floorY: floorY - d / 2 };
}
/** The arc an imagined throw makes in PAN's frame at a given camera scale. */
export function imaginedArc(object, { speed, angleDeg, g }, ppm = SHOTS[0].ppm) {
  const geo = imaginedGeometry(object, ppm);
  return arc({ x0: geo.x0, y0: geo.y0, speed, angleDeg, direction: 1, g, ppm: geo.ppm, floorY: geo.floorY, e: object?.restitution ?? 0.6 });
}
function fitAt(object, { speed, angleDeg, g }, ppm, safety) {
  const geo = imaginedGeometry(object, ppm);
  const a = { x0: geo.x0, y0: geo.y0, speed, angleDeg, direction: 1, g, ppm: geo.ppm * safety, floorY: geo.floorY, e: object?.restitution ?? 0.6 };
  const fit = frameFit(arc(a));
  return { ...fit, best: fit.fits ? speed : maxFitSpeed(a) };
}
/** Pick the closest camera that keeps the whole throw in frame. PAN sometimes frames up to ~15% tighter than asked,
 *  so each shot is checked at 1.15x scale. If even the widest shot can't fit it, fits=false and best is the top speed there. */
export function planShot(object, wi, safety = 1.15) {
  for (const shot of SHOTS) {
    const f = fitAt(object, wi, shot.ppm, safety);
    if (f.fits) return { ...f, shot };
  }
  const shot = SHOTS[SHOTS.length - 1];
  return { ...fitAt(object, wi, shot.ppm, safety), shot };
}
export const imaginedFit = planShot;
