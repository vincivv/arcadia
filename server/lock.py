"""Physics lock: make a PAN-generated throw obey the engine's computed trajectory.

PAN renders the scene, the thrower and the ball; it gets the story and rough timing right but not the
physics. For every candidate clip (one per seed) this script:
  1. tracks PAN's ball (colour model + continuity gating) and finds the release (ball clear of the hand),
  2. calibrates scale/floor from the request, or from the ball's own size and resting height,
  3. computes the engine's trajectory from PAN's release point (same equations as whatif-core.js),
  4. scores the clip against it, with the best playback-speed factor for the flight (retime),
then for the best clip only:
  5. erases PAN's ball and its floor reflection (ball-free median background plate),
  6. pastes PAN's own ball back on the computed trajectory with motion blur and a faint reflection,
  7. re-tracks the result and fits gravity, to verify the lock.

Usage: python lock.py <job.json>   (see whatif.mjs for the fields). Progress lines start with '@'.
Prints one JSON line with the result and writes <out>/locked.mp4, <out>/raw.mp4, <out>/track.json.
"""
import json, subprocess, sys
import numpy as np
from scipy import ndimage

W, H, FPS = 1248, 704, 24


def say(msg):
    print('@' + msg, flush=True)


# ---------- video io ----------
def read_frames(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3)


def write_video(path, frames):
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
                          '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
                          '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path], stdin=subprocess.PIPE)
    for f in frames:
        p.stdin.write(np.ascontiguousarray(f).tobytes())
    p.stdin.close(); p.wait()


# ---------- ball colour models ----------
def hsv(f):
    a = f.astype(np.float32) / 255
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(-1), a.min(-1)
    d = mx - mn + 1e-6
    h = np.where(mx == r, (g - b) / d % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
    s = np.where(mx > 0, d / (mx + 1e-6), 0)
    return h, s, mx


def color_mask(f, model, loose=False):
    h, s, v = hsv(f)
    if model['kind'] == 'dark':  # bowling ball: very dark, low saturation
        return (v < (0.30 if loose else 0.22)) & (s < 0.6)
    lo, hi = model['hMin'], model['hMax']
    hue = (h >= lo) & (h <= hi) if lo <= hi else (h >= lo) | (h <= hi)
    smin, vmin = model.get('sMin', 0.35), model.get('vMin', 0.3)
    if loose:
        smin, vmin = smin * 0.55, vmin * 0.7
    return hue & (s >= smin) & (v >= vmin)


def blobs(mask, min_area=12):
    lab, n = ndimage.label(mask)
    if not n:
        return []
    idx = np.arange(1, n + 1)
    areas = ndimage.sum(mask, lab, idx)
    objs = ndimage.find_objects(lab)
    out = []
    for i, a in zip(idx, areas):
        if a < min_area:
            continue
        sl = objs[i - 1]
        ys, xs = np.nonzero(lab[sl] == i)
        bh, bw = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
        out.append(dict(x=float(xs.mean() + sl[1].start), y=float(ys.mean() + sl[0].start), area=int(a),
                        bw=int(bw), bh=int(bh), fill=float(a / max(1, bw * bh))))
    return out


def ball_blobs(f, model, exp_area=None):
    """Round-ish blobs of the ball's colour, found at half resolution, in full-resolution coordinates."""
    mask = color_mask(f[::2, ::2], model)
    if model.get('kind') == 'dark':  # glossy reflections punch holes in a black ball: close them so it stays one blob
        mask = ndimage.binary_closing(mask, iterations=2)
    half = blobs(mask, min_area=3)
    out = []
    for b in half:
        b = dict(x=b['x'] * 2 + 0.5, y=b['y'] * 2 + 0.5, area=b['area'] * 4, bw=b['bw'] * 2, bh=b['bh'] * 2, fill=b['fill'])
        if b['fill'] <= 0.35 or max(b['bw'], b['bh']) > 6 * min(b['bw'], b['bh']) + 4:
            continue
        if exp_area and not (exp_area * 0.2 < b['area'] < exp_area * 4):
            continue
        out.append(b)
    return out


def track(frames, model, exp_area=None, start=None):
    """Follow the ball: a round-ish blob of its colour and size, near where it was (re-acquired if lost)."""
    pts, prev, vel, lost = [], start, (0.0, 0.0), 0
    for f in frames:
        cands = ball_blobs(f, model, exp_area)
        pick = None
        if prev is not None:
            px, py = prev[0] + vel[0], prev[1] + vel[1]
            near = [b for b in cands if np.hypot(b['x'] - px, b['y'] - py) < 140 + 30 * lost]
            pick = min(near, key=lambda b: np.hypot(b['x'] - px, b['y'] - py) - 0.02 * b['area'], default=None)
        if pick is None and (prev is None or lost > 4):
            pick = max(cands, key=lambda b: b['area'], default=None)
            vel = (0.0, 0.0)
        if pick is None:
            pts.append(None); lost += 1
            continue
        if prev is not None and lost == 0:
            vel = (0.6 * vel[0] + 0.4 * (pick['x'] - prev[0]), 0.6 * vel[1] + 0.4 * (pick['y'] - prev[1]))
        prev, lost = (pick['x'], pick['y']), 0
        pts.append(pick)
    return pts


# ---------- background plate ----------
def ball_disk_mask(shape, x, y, r):
    yy, xx = np.ogrid[:shape[0], :shape[1]]
    return (xx - x) ** 2 + (yy - y) ** 2 <= r * r


def clean_plate(frames, pts, r, contact_y, step=4):
    """Per-pixel median over frames, leaving out the ball (and its floor reflection) in each frame."""
    idx = list(range(0, len(frames), step))
    stack = np.stack([frames[i] for i in idx]).astype(np.float32)
    for j, i in enumerate(idx):
        p = pts[i]
        if p:
            m = ball_disk_mask((H, W), p['x'], p['y'], 1.9 * r + 4)
            stack[j][m] = np.nan
            if contact_y is not None:
                ry = 2 * contact_y - p['y']
                y0, y1 = int(max(0, ry - 1.6 * r - 6)), int(min(H, ry + 2.8 * r + 10))
                x0, x1 = int(max(0, p['x'] - 2 * r - 10)), int(min(W, p['x'] + 2 * r + 10))
                if y0 < y1:
                    stack[j][y0:y1, x0:x1] = np.nan
    plate = np.nanmedian(stack, axis=0)
    hole = np.isnan(plate)
    if hole.any():
        plate[hole] = np.asarray(frames[-1], np.float32)[hole]
    return plate.astype(np.uint8)


def find_release(frames, pts, plate, r, hint_k, direction):
    """Release = first frame (near the caption's release time) where the ring around the ball is clear background
    for 3 frames in a row and the ball moves in the throw direction."""
    lo, hi = max(1, hint_k - int(0.45 * FPS)), min(len(frames) - 4, hint_k + int(0.8 * FPS))
    yy, xx = np.ogrid[:H, :W]

    def clear(k):
        p = pts[k]
        if not p:
            return False
        R0, R1 = 1.35 * r + 3, 2.2 * r + 8
        x0, x1 = int(max(0, p['x'] - R1)), int(min(W, p['x'] + R1 + 1))
        y0, y1 = int(max(0, p['y'] - R1)), int(min(H, p['y'] + R1 + 1))
        d2 = (xx[:, x0:x1] - p['x']) ** 2 + (yy[y0:y1] - p['y']) ** 2
        ring = (d2 >= R0 * R0) & (d2 <= R1 * R1)
        if ring.sum() < 20:
            return False
        diff = np.abs(frames[k][y0:y1, x0:x1].astype(np.int16) - plate[y0:y1, x0:x1].astype(np.int16)).sum(-1)
        return (diff[ring] > 60).mean() < 0.12

    def moving(k):
        a, b = pts[k], pts[k + 1]
        return a and b and (b['x'] - a['x']) * direction > 0.5

    for k in range(lo, hi):
        if all(clear(k + d) and moving(k + d) for d in range(3)):
            return k, 'ring'
    for k in range(hint_k, hi):  # fallback: first steady motion in the throw direction after the caption's release time
        if all(moving(k + d) for d in range(3)):
            return k, 'motion'
    return hint_k, 'caption'


# ---------- engine trajectory (mirrors whatif-core.js arc()) ----------
def arc(x0, y0, speed, angle, direction, g, ppm, floor_y, e, vx_keep=0.9, dt=1 / 480, t_max=12):
    th = np.radians(angle)
    vx, vy, a = direction * speed * np.cos(th) * ppm, -speed * np.sin(th) * ppm, g * ppm
    x, y, t = x0, y0, 0.0
    ts, xs, ys = [0.0], [x0], [y0]
    land = apex = None
    while t < t_max:
        vy_prev = vy
        vy += a * dt; x += vx * dt; y += vy * dt; t += dt
        if apex is None and vy_prev < 0 <= vy:
            apex = (t, x, y)
        if y >= floor_y:
            y = floor_y
            if land is None:
                land = (t, x, y)
            vy = -vy * e; vx *= vx_keep
            if abs(vy) < 0.15 * ppm:
                vy = 0.0
                vx *= 0.985  # rolling
        ts.append(t); xs.append(x); ys.append(y)
    ts, xs, ys = map(np.array, (ts, xs, ys))
    return (lambda tt: (np.interp(tt, ts, xs), np.interp(tt, ts, ys))), land, apex


def fit_ppm(ppm, rel, floor_y, req, direction, W, margin=24):
    """Largest scale <= ppm at which the computed throw stays in the frame (top of the arc below the top edge,
    landing inside the frame). Imagined scenes have no true scale, so we keep the throw filmable."""
    th = np.radians(req['angleDeg']); g = req['g']
    vx, vy = req['speed'] * np.cos(th), req['speed'] * np.sin(th)
    def fits(p):
        if rel['y'] - vy * vy / (2 * g) * p < margin:
            return False
        drop = max(0.0, (floor_y - rel['y']) / p)
        land_x = rel['x'] + direction * vx * (vy + np.sqrt(vy * vy + 2 * g * drop)) / g * p
        return margin <= land_x <= W - margin
    if fits(ppm):
        return ppm
    lo, hi = ppm / 4, ppm
    for _ in range(30):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if fits(mid) else (lo, mid)
    return lo


def score(pts, k_rel, path, t_end, s=1.0):
    t_rel = k_rel / FPS
    have = [(k / FPS, p['x'], p['y']) for k, p in enumerate(pts) if p and k >= k_rel]
    if len(have) < 5:
        return 1e9
    st, sx, sy = map(np.array, zip(*have))
    errs = []
    for t in np.arange(t_rel, t_end, 1 / FPS):
        src = t_rel + (t - t_rel) * s
        if src > st[-1]:
            break
        ax, ay = path(t - t_rel)
        errs.append(np.hypot(np.interp(src, st, sx) - ax, np.interp(src, st, sy) - ay))
    return float(np.sqrt(np.mean(np.square(errs)))) if len(errs) > 5 else 1e9


# ---------- compositing ----------
def sprite_from(frames, pts, k_rel, r):
    """Cut PAN's own ball from the sharpest in-flight frame, with a feathered round alpha."""
    best, best_score = None, -1
    for k in range(k_rel + 2, min(len(pts), k_rel + 36)):
        p = pts[k]
        if not p:
            continue
        roundness = min(p['bw'], p['bh']) / max(p['bw'], p['bh'])
        sc = roundness * p['fill'] - abs(p['area'] - np.pi * r * r) / (np.pi * r * r + 1) * 0.3
        if sc > best_score:
            best, best_score = k, sc
    if best is None:
        return None, None
    p = pts[best]
    R = int(np.ceil(r + 6))
    cx, cy = int(round(p['x'])), int(round(p['y']))
    pad = np.pad(frames[best], ((R, R), (R, R), (0, 0)), mode='edge')
    crop = pad[cy:cy + 2 * R, cx:cx + 2 * R].astype(np.float32)
    yy, xx = np.mgrid[:2 * R, :2 * R]
    d = np.hypot(xx - R + 0.5, yy - R + 0.5)
    alpha = np.clip((r + 0.8 - d) / 1.6, 0, 1).astype(np.float32)
    return crop, alpha


def paste(frame, crop, alpha, x, y, vx, vy, shutter=1 / 48, steps=None):
    """Alpha-blend the sprite at (x, y), smeared along its velocity over the shutter time (motion blur)."""
    R = crop.shape[0] // 2
    if steps is None:  # enough sub-steps that the smear has no gaps, no more
        steps = int(np.clip(np.hypot(vx, vy) * shutter / 2.5, 1, 7))
    pad = int(min(200, abs(vx) * shutter / 2 + abs(vy) * shutter / 2)) + 4
    S = 2 * R + 2 * pad
    acc_a = np.zeros((S, S), np.float32)
    acc_c = np.zeros((S, S, 3), np.float32)
    fx0, fy0 = x - np.floor(x), y - np.floor(y)
    for i in range(steps):
        dt = (i / (steps - 1) - 0.5) * shutter if steps > 1 else 0.0
        ox, oy = pad + vx * dt + fx0, pad + vy * dt + fy0
        big_a = np.zeros((S, S), np.float32); big_c = np.zeros((S, S, 3), np.float32)
        big_a[:2 * R, :2 * R] = alpha
        big_c[:2 * R, :2 * R] = crop * alpha[..., None]
        big_a = ndimage.shift(big_a, (oy, ox), order=1, prefilter=False)
        big_c = ndimage.shift(big_c, (oy, ox, 0), order=1, prefilter=False)
        acc_a += big_a / steps
        acc_c += big_c / steps
    ix, iy = int(np.floor(x)) - R - pad, int(np.floor(y)) - R - pad
    xa, ya, xb, yb = max(0, ix), max(0, iy), min(W, ix + S), min(H, iy + S)
    if xa >= xb or ya >= yb:
        return frame
    out = frame.astype(np.float32)
    a = acc_a[ya - iy:yb - iy, xa - ix:xb - ix, None]
    c = acc_c[ya - iy:yb - iy, xa - ix:xb - ix]
    out[ya:yb, xa:xb] = out[ya:yb, xa:xb] * (1 - a) + c
    return np.clip(out, 0, 255).astype(np.uint8)


def erase(f, plate, p, r, model, contact_y, grow_diff=False):
    out = f.copy()
    # work in a window around the ball only
    R = int(4 * r + 24)
    x0, x1, y0, y1 = int(max(0, p['x'] - R)), int(min(W, p['x'] + R)), int(max(0, p['y'] - R)), int(min(H, p['y'] + R))
    if x0 < x1 and y0 < y1:
        yy, xx = np.ogrid[y0:y1, x0:x1]
        d2 = (xx - p['x']) ** 2 + (yy - p['y']) ** 2
        m = d2 <= (1.55 * r + 3) ** 2
        if grow_diff:  # away from the thrower: anything near the ball that is not background (edges, highlights, shadow)
            diff = np.abs(f[y0:y1, x0:x1].astype(np.int16) - plate[y0:y1, x0:x1].astype(np.int16)).sum(-1) > 45
            m |= diff & (d2 <= (2.2 * r + 8) ** 2)
        soft = color_mask(f[y0:y1, x0:x1], model, loose=True)
        lab, n = ndimage.label(soft)
        if n:
            keep = np.unique(lab[m & soft]); keep = keep[keep > 0]
            if len(keep):
                m |= np.isin(lab, keep)
        m = ndimage.binary_dilation(m, iterations=3)
        out[y0:y1, x0:x1][m] = plate[y0:y1, x0:x1][m]
    if contact_y is not None:  # PAN's reflection of its ball on a glossy floor
        ry = 2 * contact_y - p['y']
        y0, y1 = int(max(0, ry - 1.6 * r - 6)), int(min(H, ry + 2.8 * r + 10))
        x0, x1 = int(max(0, p['x'] - 2 * r - 10)), int(min(W, p['x'] + 2 * r + 10))
        if y0 < y1 and x0 < x1:
            diff = np.abs(out[y0:y1, x0:x1].astype(np.int16) - plate[y0:y1, x0:x1].astype(np.int16)).sum(-1) > 24
            diff = ndimage.binary_dilation(diff, iterations=3)
            out[y0:y1, x0:x1][diff] = plate[y0:y1, x0:x1][diff]
    return out


# ---------- one candidate clip ----------
def analyse(path, req):
    frames = read_frames(path)
    model = req['color']
    ppm = req.get('ppm')
    hint = req.get('ppmHint')  # the scale the shot was planned at (imagined scenes)
    exp_area = np.pi * (req['ballM'] * (ppm or hint) / 2) ** 2 if (ppm or hint) else None
    start = tuple(req['startBall']) if req.get('startBall') else None
    pts = track(frames, model, exp_area, start)
    seen = [p for p in pts if p]
    if len(seen) < 10:
        return dict(path=path, error='ball not found in the video'), None
    # ball radius: the box's short side is its diameter (blur only stretches the long side). Use the upper-middle
    # views: the smallest boxes are the ball half-hidden in the hand or a stray speck of the same colour.
    sides = np.array(sorted(min(p['bw'], p['bh']) for p in seen), float)
    r = max(3.0, float(np.median(sides[len(sides) // 2: max(len(sides) // 2 + 1, int(len(sides) * 0.9))])) / 2)
    calibrated = 'request'
    if not ppm:
        ppm = 2 * r / req['ballM']
        calibrated = 'ball size'
        if hint and not (hint / 1.6 <= ppm <= hint * 2.6):  # implausible for the planned shot (PAN often frames tighter): trust the plan
            ppm, r, calibrated = float(hint), req['ballM'] * hint / 2, f'planned shot (ball measured {2 * r:.0f} px, implausible)'
    hint_k = int(round(req.get('releaseHint', 1.0) * FPS))
    direction = 1 if req.get('direction', 1) >= 0 else -1
    floor_y = req.get('floorY')
    floor_src = 'request'
    plate = clean_plate(frames, pts, r, (floor_y + r) if floor_y else None, step=8)
    k_rel, how = find_release(frames, pts, plate, r, hint_k, direction)
    rel = pts[k_rel] or next((p for p in pts[k_rel:] if p), seen[0])
    if not floor_y:  # resting height after landing: the lowest steady ball position after release
        after = [p['y'] for p in pts[k_rel:] if p]
        floor_y = float(np.percentile(after, 97)) if after else rel['y'] + 1.0 * ppm
        if floor_y < rel['y'] + 0.15 * ppm:
            floor_y = rel['y'] + 1.0 * ppm
        floor_src = 'ball resting height'
    clamp = 1.0
    if req.get('fitFrame') and calibrated != 'request':
        p_fit = fit_ppm(ppm, rel, floor_y, req, direction, frames[0].shape[1])
        clamp = ppm / p_fit
        if p_fit < ppm * 0.995:
            calibrated += f', limited to {p_fit:.0f} px/m so the throw stays in the frame (ball says {ppm:.0f})'
            ppm = p_fit
    t_rel = k_rel / FPS
    traj, land, apex = arc(rel['x'], rel['y'], req['speed'], req['angleDeg'], direction, req['g'], ppm, floor_y,
                           req.get('restitution', 0.6))
    t_land = land[0] if land else 3.0
    t_end = min(len(frames) / FPS, t_rel + t_land + 0.6)
    raw_rms = score(pts, k_rel, traj, t_end)
    ss = np.round(np.arange(0.4, 3.01, 0.05), 2)
    rms = [score(pts, k_rel, traj, t_end, s) for s in ss]
    s_best = float(ss[int(np.argmin(rms))])
    info = dict(path=path, k_rel=k_rel, t_rel=round(t_rel, 3), release_how=how, direction=direction, release=[round(rel['x'], 1), round(rel['y'], 1)],
                ppm=round(ppm, 2), ppm_from=calibrated, floorY=round(floor_y, 1), floor_from=floor_src, r_px=round(r, 1),
                land_s=round(t_land, 3), raw_rms_cm=round(raw_rms / ppm * 100, 1), retime=s_best,
                retimed_rms_cm=round(min(rms) / ppm * 100, 1), seen=len(seen), frames=len(frames), clamp=round(clamp, 2))
    # how we rank takes: closeness to the physics, but a take framed so tight that we had to shrink the scale a lot
    # looks wrong (the person is big, the throw is slow), so it pays for that
    info['rank'] = round(info['retimed_rms_cm'] * clamp ** 1.5, 1)
    return info, dict(frames=frames, pts=pts, traj=traj, plate=plate, r=r, model=model, land=land, apex=apex)


def render(info, d, out_dir):
    frames, pts, traj, r, model = d['frames'], d['pts'], d['traj'], d['r'], d['model']
    k_rel, t_rel, s = info['k_rel'], info['t_rel'], info['retime']
    rel_x, direction = info['release'][0], info['direction']
    contact_y = info['floorY'] + r
    n = len(frames)
    src_idx = [k if k <= k_rel else min(n - 1, int(round((t_rel + (k / FPS - t_rel) * s) * FPS))) for k in range(n)]
    seq = [frames[i] for i in src_idx]
    seq_pts = [pts[i] for i in src_idx]
    plate = clean_plate(seq, seq_pts, r, contact_y)
    crop, alpha = sprite_from(frames, pts, k_rel, r)
    locked, path_out = [], []
    for k, f in enumerate(seq):
        t = k / FPS
        if k < k_rel or crop is None:
            locked.append(f)
            continue
        out = f
        # erase PAN's ball wherever it is: the tracked one, plus ball-like blobs ahead of the release point
        # (never behind it, where the thrower is: dark hair or clothes can look like a dark ball)
        # Just past the hand only round blobs count (a sleeve is long, a ball is round); bigger PAN balls
        # (rolling toward the camera) count too, each erased at its own size. Erasing a static object is harmless:
        # it is replaced by the background, which already contains it.
        tracked = seq_pts[k]
        exp = np.pi * r * r
        def wanted(b):
            d = (b['x'] - rel_x) * direction
            if tracked and np.hypot(b['x'] - tracked['x'], b['y'] - tracked['y']) < 3 * r:
                return True
            round_ = b['fill'] >= 0.55 and max(b['bw'], b['bh']) <= 1.7 * min(b['bw'], b['bh']) + 2
            return d > 2.5 * r or (d > 0.6 * r and round_)
        cands = [b for b in ball_blobs(f, model) if exp * 0.2 < b['area'] < exp * 9 and wanted(b)]
        if tracked and not any(np.hypot(b['x'] - tracked['x'], b['y'] - tracked['y']) < r for b in cands):
            cands.append(tracked)
        for p in cands:
            rb = max(r, float(np.sqrt(p.get('area', exp) / np.pi)))
            out = erase(out, plate, p, rb, model, contact_y, grow_diff=(p['x'] - rel_x) * direction > 4 * r)
        x, y = traj(t - t_rel)
        x2, y2 = traj(t - t_rel + 1e-3)
        vx, vy = float((x2 - x) / 1e-3), float((y2 - y) / 1e-3)
        x, y = float(x), float(y)
        path_out.append([round(t, 4), round(x, 1), round(y, 1)])
        if -3 * r < x < W + 3 * r and y < H + 3 * r:
            ry = 2 * contact_y - y
            if ry < H + 2 * r:
                out = paste(out, crop[::-1], ndimage.gaussian_filter(alpha[::-1], 1.5) * 0.2, x, ry, vx, -vy)
            out = paste(out, crop, alpha, x, y, vx, vy)
        locked.append(out)
        if k % 12 == 0:
            say(f'compositing {int(100 * k / n)}%')
    write_video(f'{out_dir}/locked.mp4', locked)
    write_video(f'{out_dir}/raw.mp4', frames)
    # the engine path for every frame (from the release on), for the player's overlay
    full_path = [[round(k / FPS, 4), *map(lambda v: round(float(v), 1), traj(k / FPS - t_rel))] for k in range(k_rel, n)]
    return locked, full_path


def verify(locked, info, req):
    """Re-track the locked clip and fit a parabola to the flight: gravity and distance from the computed arc."""
    ppm, k_rel = info['ppm'], info['k_rel']
    exp_area = np.pi * (info['r_px']) ** 2
    pts = track(locked[k_rel:], req['color'], exp_area, tuple(info['release']))
    t_land = info['land_s']
    ts, ys, xs = [], [], []
    for i, p in enumerate(pts):
        t = i / FPS
        if p and 0.06 < t < t_land - 0.04:
            ts.append(t); ys.append(p['y']); xs.append(p['x'])
    if len(ts) < 6:
        return dict(gravity=None, note='flight too short to fit')
    c = np.polyfit(ts, ys, 2)
    g = 2 * c[0] / ppm
    fit_rms = float(np.sqrt(np.mean((np.polyval(c, ts) - ys) ** 2)))
    return dict(gravity=round(float(g), 2), target=req['g'], fit_rms_px=round(fit_rms, 2), points=len(ts))


def main():
    req = json.load(open(sys.argv[1]))
    out_dir = req['out']
    results, best = [], None
    for i, clip in enumerate(req['clips']):
        say(f'measuring clip {i + 1} of {len(req["clips"])}')
        info, d = analyse(clip, req)
        results.append(info)
        if d and (best is None or info['rank'] < best[0]['rank']):
            best = (info, d)
    if best is None:
        print(json.dumps(dict(error='PAN did not show the ball clearly in any clip', candidates=results)))
        return
    info, d = best
    say('compositing')
    locked, full_path = render(info, d, out_dir)
    say('verifying')
    check = verify(locked, info, req)
    apex, land = d['apex'], d['land']
    track_json = dict(fps=FPS, width=W, height=H, t_rel=info['t_rel'], release=info['release'], ppm=info['ppm'],
                      floorY=info['floorY'], retime=info['retime'], path=full_path,
                      apex=[round(info['t_rel'] + apex[0], 3), round(apex[1], 1), round(apex[2], 1)] if apex else None,
                      land=[round(info['t_rel'] + land[0], 3), round(land[1], 1), round(land[2], 1)] if land else None)
    json.dump(track_json, open(f'{out_dir}/track.json', 'w'))
    print(json.dumps(dict(pick=info, candidates=results, verify=check)))


if __name__ == '__main__':
    main()
