"""Physics lock: make a PAN throw follow the engine's computed arc.

1. Track PAN's ball and find the release (ball clears the hand).
2. Score each seed against the computed arc, keep the best.
3. Retime the flight so PAN's own ball is as close to the arc as playback speed allows.
4. Remove PAN's ball (clean background plate) and paste it back on the computed arc, with motion blur.
Writes out/<clip>/locked.mp4, out/<clip>/compare.mp4 and out/<clip>/lock.json.
Usage: python lock.py lock-moon-s1 lock-moon-s2 lock-moon-s3
"""
import json, subprocess, sys
import numpy as np
from scipy import ndimage
from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1248, 704, 24
OUT = 'out'
G = {'earth': 9.81, 'moon': 1.62, 'mars': 3.71}
CONTACT_Y = 640  # where the ball's bottom meets the floor at the thrower's depth (floor y 627 + ball radius 13)


def read_frames(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3)


def write_video(path, frames, w=W, h=H):
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}',
                          '-r', str(FPS), '-i', '-', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', path],
                         stdin=subprocess.PIPE)
    for f in frames:
        p.stdin.write(np.ascontiguousarray(f).tobytes())
    p.stdin.close(); p.wait()


def green_mask(f):
    f = f.astype(np.int16); r, g, b = f[..., 0], f[..., 1], f[..., 2]
    return (g > r + 22) & (g > b + 45) & (g > 90)


def removal_mask(f):
    """Looser than the tracking mask, to catch blurred edges and the dim side of PAN's ball."""
    f = f.astype(np.int16); r, g, b = f[..., 0], f[..., 1], f[..., 2]
    core = (g > r + 22) & (g > b + 45) & (g > 90)
    soft = (g > r + 8) & (g > b + 22)
    lab, n = ndimage.label(soft)
    if n:  # keep only soft regions that touch a core ball pixel
        keep = np.unique(lab[core]); keep = keep[keep > 0]
        soft = np.isin(lab, keep)
    return ndimage.binary_dilation(soft | core, iterations=7)


def clean_plate(seq):
    """Per-pixel median over frames, ignoring pixels covered by the ball in that frame."""
    stack = np.stack(seq).astype(np.float32)
    for i, f in enumerate(seq):
        stack[i][removal_mask(f)] = np.nan
        pb = track([f])[0]
        if pb:  # also leave out the ball's reflection on the floor, or a resting ball's reflection gets baked into the plate
            ry, rx = int(2 * CONTACT_Y - pb['y']), int(pb['x'])
            stack[i][max(0, ry - 40):max(0, min(H, ry + 70)), max(0, rx - 50):min(W, rx + 50)] = np.nan
    plate = np.nanmedian(stack, axis=0)
    hole = np.isnan(plate)
    plate[hole] = stack[0][hole] if not np.isnan(stack[0][hole]).any() else 0
    return np.nan_to_num(plate).astype(np.uint8)


def track(frames):
    out = []
    for f in frames:
        m = green_mask(f)
        lab, n = ndimage.label(m)
        if not n:
            out.append(None); continue
        sizes = ndimage.sum(m, lab, range(1, n + 1))
        k = int(np.argmax(sizes)) + 1
        if sizes[k - 1] < 30:
            out.append(None); continue
        ys, xs = np.nonzero(lab == k)
        out.append(dict(x=float(xs.mean()), y=float(ys.mean()), area=int(sizes[k - 1]), x0=int(xs.min()), x1=int(xs.max())))
    return out


def find_release(frames, pts):
    """First frame where the ball's left edge is clear of the thrower's dark clothing and it moves right."""
    for k in range(1, len(pts) - 3):
        p = pts[k]
        if not p or not pts[k - 1] or p['x'] <= pts[k - 1]['x'] + 1:
            continue
        f = frames[k].astype(np.int16)
        y0, y1 = max(0, int(p['y']) - 40), min(H, int(p['y']) + 40)
        dark = f[y0:y1, :500].sum(-1) < 210
        cols = np.nonzero(dark.any(0))[0]
        edge = cols.max() if len(cols) else 0
        if p['x0'] > edge + 6 and all(pts[k + d] and pts[k + d]['x'] > pts[k + d - 1]['x'] for d in (1, 2, 3)):
            return k
    return None


def arc(x0, y0, speed, angle, g, ppm, floor_y, e=0.6, dt=1 / 480, t_max=7):
    th = np.radians(angle)
    vx, vy, a = speed * np.cos(th) * ppm, -speed * np.sin(th) * ppm, g * ppm
    x, y, t = x0, y0, 0.0
    ts, xs, ys, land = [0.0], [x0], [y0], None
    while t < t_max:
        vy += a * dt; x += vx * dt; y += vy * dt; t += dt
        if y >= floor_y:
            y = floor_y
            land = land if land is not None else t
            vy = -vy * e; vx *= 0.9
            if abs(vy) < 0.15 * ppm:
                vy = 0
        ts.append(t); xs.append(x); ys.append(y)
    ts, xs, ys = map(np.array, (ts, xs, ys))
    return lambda tt: (np.interp(tt, ts, xs), np.interp(tt, ts, ys)), land


def score(pts, k_rel, path, t_end, s=1.0):
    """RMS px between PAN's ball and the arc, for output times t in [t_rel, t_end], PAN shown at t_rel + (t - t_rel) * s."""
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
        px, py = np.interp(src, st, sx), np.interp(src, st, sy)
        ax, ay = path(t - t_rel)
        errs.append(np.hypot(px - ax, py - ay))
    return float(np.sqrt(np.mean(np.square(errs)))) if len(errs) > 5 else 1e9


def sprite_from(frames, pts, k_rel, R=26):
    """Cut PAN's own ball, with a soft alpha, from a clean in-flight frame."""
    best = None
    for k in range(k_rel + 3, min(len(pts), k_rel + 30)):
        p = pts[k]
        if p and (best is None or abs(p['area'] - 600) < abs(pts[best]['area'] - 600)):
            best = k
    p = pts[best]; cx, cy = int(round(p['x'])), int(round(p['y']))
    crop = frames[best][cy - R:cy + R, cx - R:cx + R].astype(np.float32)
    c = crop.astype(np.int16)
    lean = np.minimum(c[..., 1] - c[..., 0] + 10, c[..., 1] - c[..., 2] - 15)
    alpha = np.clip(lean / 35.0, 0, 1)
    lab, n = ndimage.label(alpha > 0.3)
    if n:
        keep = lab == lab[R, R] if lab[R, R] else lab == (np.argmax(ndimage.sum(alpha > 0.3, lab, range(1, n + 1))) + 1)
        alpha *= ndimage.binary_dilation(keep, iterations=3)
    alpha = ndimage.gaussian_filter(alpha, 0.8)
    return crop, alpha


def paste(frame, crop, alpha, x, y, vx, vy, shutter=1 / 48, steps=6):
    """Alpha-blend the ball at (x, y), smeared along its velocity over the shutter time."""
    R = crop.shape[0] // 2
    out = frame.astype(np.float32)
    acc_c = np.zeros((2 * R + 40, 2 * R + 40, 3), np.float32); acc_a = np.zeros((2 * R + 40, 2 * R + 40), np.float32)
    for i in range(steps):
        dt = (i / (steps - 1) - 0.5) * shutter
        ox, oy = x + vx * dt, y + vy * dt
        fx, fy = ox - x, oy - y
        sa = ndimage.shift(alpha, (fy, fx), order=1)
        sc = np.stack([ndimage.shift(crop[..., ch] * alpha, (fy, fx), order=1) for ch in range(3)], -1)
        acc_a[20:20 + 2 * R, 20:20 + 2 * R] += sa / steps
        acc_c[20:20 + 2 * R, 20:20 + 2 * R] += sc / steps
    ix, iy = int(np.floor(x)), int(np.floor(y))
    subx, suby = x - ix, y - iy
    acc_a = ndimage.shift(acc_a, (suby, subx), order=1); acc_c = np.stack([ndimage.shift(acc_c[..., ch], (suby, subx), order=1) for ch in range(3)], -1)
    x0, y0 = ix - R - 20, iy - R - 20
    xa, ya, xb, yb = max(0, x0), max(0, y0), min(W, x0 + acc_a.shape[1]), min(H, y0 + acc_a.shape[0])
    if xa >= xb or ya >= yb:
        return frame
    a = acc_a[ya - y0:yb - y0, xa - x0:xb - x0, None]; c = acc_c[ya - y0:yb - y0, xa - x0:xb - x0]
    out[ya:yb, xa:xb] = out[ya:yb, xa:xb] * (1 - a) + c
    return np.clip(out, 0, 255).astype(np.uint8)


def draw_arc(img, path, t_rel, t_upto, t_end, scale=1.0):
    d = ImageDraw.Draw(img)
    ts = np.arange(0, t_end - t_rel, 1 / 120)
    xs, ys = path(ts)
    pts = [(x * scale, y * scale) for x, y in zip(xs, ys)]
    for i in range(0, len(pts) - 1, 6):  # dashed: computed arc
        d.line([pts[i], pts[min(i + 3, len(pts) - 1)]], fill=(255, 255, 255), width=3)
        d.line([pts[i], pts[min(i + 3, len(pts) - 1)]], fill=(40, 120, 255), width=2)
    return d


def lock(name, world='moon'):
    spec = json.load(open(f'{OUT}/{name}/spec.json'))
    T = spec['throw']
    frames = read_frames(f'{OUT}/{name}/output.mp4')
    pts = track(frames)
    k_rel = find_release(frames, pts)
    if k_rel is None:
        return dict(name=name, error='no release found')
    t_rel, rel = k_rel / FPS, pts[k_rel]
    path, t_land = arc(rel['x'], rel['y'], T['speed'], T['angleDeg'], G[world], T['ppm'], T['floorY'])
    t_end = min(len(frames) / FPS, t_rel + t_land + 0.6)
    raw_rms = score(pts, k_rel, path, t_end)
    ss = np.round(np.arange(0.5, 2.51, 0.05), 2)
    rms_s = [score(pts, k_rel, path, t_end, s) for s in ss]
    s_best = float(ss[int(np.argmin(rms_s))])
    return dict(name=name, k_rel=k_rel, t_rel=round(t_rel, 3), release=[round(rel['x'], 1), round(rel['y'], 1)],
                t_land_arc=round(t_land, 3), raw_rms=round(raw_rms, 1), retime=s_best, retimed_rms=round(min(rms_s), 1),
                seen=sum(p is not None for p in pts), frames=len(frames)), (frames, pts, path)


def render(info, data, world='moon'):
    frames, pts, path = data
    name, k_rel, t_rel, s = info['name'], info['k_rel'], info['t_rel'], info['retime']
    n_out = len(frames)
    # retimed source index for every output frame (hold the last frame when the source runs out)
    src_idx = [k if k <= k_rel else min(len(frames) - 1, int(round((t_rel + (k / FPS - t_rel) * s) * FPS))) for k in range(n_out)]
    seq = [frames[i] for i in src_idx]
    plate = clean_plate(seq[k_rel::4] + seq[:k_rel:8])
    crop, alpha = sprite_from(frames, pts, k_rel)
    locked, compare = [], []
    font = ImageFont.load_default(size=22)
    t_end = n_out / FPS
    for k, f in enumerate(seq):
        t = k / FPS
        if k < k_rel:
            out = f
        else:
            m = removal_mask(f)
            out = f.copy(); out[m] = plate[m]
            pb = track([f])[0]
            if pb:  # PAN's reflection of its own ball on the glossy floor
                ry = int(2 * CONTACT_Y - pb['y']); rx = int(pb['x'])  # reflections sit a little below the ideal mirror point
                ya, yb, xa, xb = max(0, ry - 40), min(H, ry + 70), max(0, rx - 50), min(W, rx + 50)
                if ya < yb and xa < xb:
                    diff = np.abs(out[ya:yb, xa:xb].astype(np.int16) - plate[ya:yb, xa:xb].astype(np.int16)).sum(-1) > 24
                    diff = ndimage.binary_dilation(diff, iterations=3)
                    out[ya:yb, xa:xb][diff] = plate[ya:yb, xa:xb][diff]
            x, y = path(t - t_rel)
            x2, y2 = path(t - t_rel + 1e-3)
            vx_, vy_ = float((x2 - x) / 1e-3), float((y2 - y) / 1e-3)
            ry = 2 * CONTACT_Y - float(y)
            if ry < H + 20:
                out = paste(out, crop[::-1], ndimage.gaussian_filter(alpha[::-1], 1.5) * 0.32, float(x), ry, vx_, -vy_)
            out = paste(out, crop, alpha, float(x), float(y), vx_, vy_)
        locked.append(out)
        # comparison: raw PAN (left) vs locked (right), half size, computed arc dashed on both
        a = Image.fromarray(frames[k]).resize((W // 2, H // 2)); b = Image.fromarray(out).resize((W // 2, H // 2))
        for img, label in ((a, 'PAN as generated'), (b, 'Physics-locked')):
            d = draw_arc(img, path, t_rel, t, t_end, 0.5)
            d.rectangle([0, 0, 290, 32], fill=(0, 0, 0))
            d.text((8, 4), label, fill=(255, 255, 255), font=font)
        both = Image.new('RGB', (W, H // 2)); both.paste(a, (0, 0)); both.paste(b, (W // 2, 0))
        compare.append(np.asarray(both))
    write_video(f'{OUT}/{name}/locked.mp4', locked)
    write_video(f'{OUT}/{name}/compare.mp4', compare, W, H // 2)


if __name__ == '__main__':
    results = []
    for name in sys.argv[1:]:
        r = lock(name)
        if isinstance(r, dict):
            print(r); continue
        info, data = r
        results.append((info, data))
        print({k: v for k, v in info.items()})
    if results:
        best = min(results, key=lambda r: r[0]['retimed_rms'])
        print('best seed:', best[0]['name'])
        for info, data in results:
            render(info, data)
            json.dump(info, open(f'{OUT}/{info["name"]}/lock.json', 'w'), indent=2)
        print('rendered', [i['name'] for i, _ in results])
