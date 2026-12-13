// The engine's side: a throw measured on Earth, re-run under another gravity. Pixels use the full 1248x704 frame.
export const G = { earth: 9.81, moon: 1.62, mars: 3.71 };

// Piecewise flight with bounces (restitution e on the floor, slight horizontal loss per bounce).
export function arc({ x0, y0, speed, angleDeg, g, ppm, floorY, e = 0.6, dt = 1 / 240, tMax = 6 }) {
  const th = angleDeg * Math.PI / 180;
  let vx = speed * Math.cos(th) * ppm, vy = -speed * Math.sin(th) * ppm; // y grows downward
  const a = g * ppm;
  let x = x0, y = y0, t = 0;
  const pts = [{ t, x, y }], events = { apex: null, land: null };
  while (t < tMax) {
    const vyPrev = vy;
    vy += a * dt; x += vx * dt; y += vy * dt; t += dt;
    if (events.apex === null && vyPrev < 0 && vy >= 0) events.apex = { t, x, y };
    if (y >= floorY) {
      y = floorY;
      if (events.land === null) events.land = { t, x, y };
      vy = -vy * e; vx *= 0.9;
      if (Math.abs(vy) < 0.15 * ppm) vy = 0;
    }
    pts.push({ t, x, y });
  }
  return { pts, events };
}
export const at = (path, t) => {
  if (t <= 0) return path.pts[0];
  const i = Math.min(path.pts.length - 1, Math.round(t / (path.pts[1].t - path.pts[0].t)));
  return path.pts[i];
};
