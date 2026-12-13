"""Crash lab: measure a PAN crash-test clip and lock its timing to the physics engine.

  python3 crash_track.py measure <video.mp4> <spec.json> <measure.json>
  python3 crash_track.py warp <video.mp4> <spec.json> <measure.json> <locked.mp4> <tracks.json>

measure: tracks the car (colour mask, largest blob) and the target (its colour, or nothing for the fixed
barrier), finds the impact, estimates pixels per metre from the car's length, and measures PAN's speeds
before and after the impact. All speeds are in metres per clip-second; spec.slowMo turns them into real m/s.

warp: piecewise-linear retime. Before the impact, playback speed is scaled so the car approaches at the engine's
speed (shown at an integer slow-motion factor). The impact frame lands on the engine's impact time when the clip
allows it. After the impact the playback speed moves toward the engine's post-impact speeds. Writes the video
and per-frame tracked boxes (video pixel coords, warped timeline) for the page overlays.

The last stdout line is a JSON summary; lines starting with @ are progress.
"""
import json, subprocess, sys
import numpy as np
from scipy import ndimage

SCALE = 2  # measure at half resolution


def log(msg):
    print('@ ' + msg, flush=True)


def probe_size(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                          '-of', 'csv=p=0', path], capture_output=True, text=True, check=True).stdout.strip()
    w, h = out.split(',')[:2]
    return int(w), int(h)


def read_frames(path, w, h):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-vf', f'scale={w}:{h}', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


def hsv(f):
    f = f.astype(np.float32) / 255.0
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    mx, mn = f.max(-1), f.min(-1)
    d = mx - mn + 1e-6
    h = np.where(mx == r, (g - b) / d % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60.0
    s = np.where(mx > 0, (mx - mn) / (mx + 1e-6), 0)
    return h, s, mx


def hue_mask(H, S, V, hue, s_min=0.45, v_min=0.22):
    lo, hi = hue
    inside = (H >= lo) & (H <= hi) if lo <= hi else (H >= lo) | (H <= hi)
    return inside & (S >= s_min) & (V >= v_min)


def blobs(mask, min_area):
    lab, n = ndimage.label(mask)
    if not n:
        return lab, []
    sizes = ndimage.sum(mask, lab, range(1, n + 1))
    objs = ndimage.find_objects(lab)
    out = [(int(sizes[i]), i + 1, objs[i]) for i in range(n) if sizes[i] >= min_area]
    out.sort(reverse=True)
    return lab, out


def box_of(sl):
    ys, xs = sl
    return [xs.start, ys.start, xs.stop, ys.stop]  # x0, y0, x1, y1 (exclusive)


def track(frames, spec):
    n, h, w, _ = frames.shape
    car_hue, tgt_hue = spec['car']['hue'], spec['target'].get('hue')
    min_area = max(40, int(w * h * 0.002))
    car, tgt = [], []
    st = ndimage.generate_binary_structure(2, 1)
    for f in frames:
        H, S, V = hsv(f)
        m = hue_mask(H, S, V, car_hue)
        m = ndimage.binary_opening(m, st, iterations=1)
        m = ndimage.binary_closing(m, np.ones((3, 7), bool), iterations=2)
        lab, bl = blobs(m, min_area)
        cb = None
        if bl:
            area, k, sl = bl[0]
            b = box_of(sl)
            # the colour mask can include the car's reflection on the glossy floor: cap the height by the car's shape
            aspect = spec['car'].get('heightM', 1.5) / spec['car']['lengthM']
            bw = b[2] - b[0]
            b[3] = min(b[3], int(b[1] + bw * aspect * 1.1) + 1)
            cb = dict(box=b, area=area)
        car.append(cb)
        tb = None
        if tgt_hue:
            tm = hue_mask(H, S, V, tgt_hue, s_min=0.35, v_min=0.25)
            if cb:  # never count the car itself
                x0, y0, x1, y1 = cb['box']
                tm[max(0, y0 - 4):y1 + 4, max(0, x0 - 4):x1 + 4] &= ~ndimage.binary_dilation(lab[max(0, y0 - 4):y1 + 4, max(0, x0 - 4):x1 + 4] == bl[0][1], iterations=3)
            tm = ndimage.binary_opening(tm, st, iterations=1)
            tm = ndimage.binary_closing(tm, np.ones((5, 5), bool), iterations=2)
            _, tbl = blobs(tm, min_area // 2)
            if tbl:
                big = tbl[0][0]
                parts = [box_of(sl) for a, _, sl in tbl if a >= 0.2 * big]
                cy = (parts[0][1] + parts[0][3]) / 2
                hh = parts[0][3] - parts[0][1]
                parts = [p for p in parts if abs((p[1] + p[3]) / 2 - cy) < 1.2 * hh + 10]
                b = [min(p[0] for p in parts), min(p[1] for p in parts), max(p[2] for p in parts), max(p[3] for p in parts)]
                aspect = spec['target'].get('heightM', 1.5) / max(0.5, spec['target']['lengthM'])
                tb = dict(box=b, area=int(sum(a for a, _, _ in tbl if a >= 0.2 * big)))
        tgt.append(tb)
    return car, tgt


def fill_series(vals, max_gap=8):
    """Linear interpolation over short gaps (None) in a list of floats; long gaps stay None."""
    v = np.array([np.nan if x is None else x for x in vals], float)
    idx = np.arange(len(v))
    good = ~np.isnan(v)
    if good.sum() < 2:
        return v
    filled = np.interp(idx, idx[good], v[good])
    # keep NaN where the gap is long or outside the observed range
    out = v.copy()
    gi = idx[good]
    for i in idx[~good]:
        prev = gi[gi < i]
        nxt = gi[gi > i]
        if len(prev) and len(nxt) and nxt[0] - prev[-1] <= max_gap:
            out[i] = filled[i]
    return out


def linfit(t, x):
    t, x = np.asarray(t, float), np.asarray(x, float)
    ok = ~np.isnan(x)
    t, x = t[ok], x[ok]
    if len(t) < 3:
        return None, None
    A = np.vstack([t, np.ones_like(t)]).T
    (s, c), *_ = np.linalg.lstsq(A, x, rcond=None)
    # one pass of outlier rejection
    r = x - (s * t + c)
    keep = np.abs(r) <= max(1.5, 2.5 * np.std(r))
    if keep.sum() >= 3 and keep.sum() < len(t):
        (s, c), *_ = np.linalg.lstsq(A[keep], x[keep], rcond=None)
    return float(s), float(c)


def hinge_fit(t, x, t_lo, t_hi):
    """Two joined lines with a break at tb: returns tb minimising the squared error (search tb in [t_lo, t_hi])."""
    t, x = np.asarray(t, float), np.asarray(x, float)
    ok = ~np.isnan(x)
    t, x = t[ok], x[ok]
    best = None
    for tb in np.arange(t_lo, t_hi, 1 / 96):
        A = np.vstack([np.ones_like(t), np.minimum(t, tb), np.maximum(t - tb, 0)]).T
        coef, *_ = np.linalg.lstsq(A, x, rcond=None)
        err = float(np.sum((A @ coef - x) ** 2))
        if best is None or err < best[0]:
            best = (err, float(tb), coef)
    return best


def measure(video, spec):
    fps = spec['fps']
    W, Hh = probe_size(video)
    w, h = W // SCALE, Hh // SCALE
    frames = read_frames(video, w, h)
    n = len(frames)
    log(f'tracking {n} frames')
    car, tgt = track(frames, spec)
    t = np.arange(n) / fps
    seen = np.array([c is not None for c in car])
    if seen.sum() < n * 0.4:
        return dict(ok=False, error=f'car found in only {int(seen.sum())}/{n} frames', score=99)
    edge = 8
    x0 = fill_series([c['box'][0] if c else None for c in car])
    x1 = fill_series([c['box'][2] if c else None for c in car])
    full = np.array([bool(c) and c['box'][0] > edge and c['box'][2] < w - edge for c in car])
    # the car's length in pixels, from frames where it is fully in view and not yet crashing
    pre_full = np.where(full & (t < spec['impactPanS'] - 0.3))[0]
    if len(pre_full) < 3:
        pre_full = np.where(full)[0]
    len_px0 = float(np.median([car[k]['box'][2] - car[k]['box'][0] for k in pre_full])) if len(pre_full) \
        else float(max(c['box'][2] - c['box'][0] for c in car if c))
    # rear bumper position (not crushed in a frontal crash); if the rear is cut by the left edge, front minus length
    rear = np.where(~np.isnan(x0) & (x0 > edge), x0, np.where(~np.isnan(x1) & (x1 < w - edge), x1 - len_px0, np.nan))

    # impact, from the car alone: the rear's x(t) bends from fast to slow (hinge)
    plan = spec['impactPanS']
    t_lo, t_hi = max(0.3, plan - 1.6), min(n / fps - 0.4, plan + 1.6)
    win = t < min(n / fps, t_hi + 1.2)
    hf = hinge_fit(t[win], rear[win], t_lo, t_hi)
    t_hinge = hf[1] if hf else None

    # impact, from the target: its near side starts to move
    t_move, tgt_x0, tgt_cx = None, None, None
    if spec['target'].get('movable') and spec['target'].get('hue'):
        tgt_x0 = fill_series([b['box'][0] if b else None for b in tgt])
        tgt_cx = fill_series([(b['box'][0] + b['box'][2]) / 2 if b else None for b in tgt])
        pre = tgt_cx[: max(6, int((plan - 0.6) * fps))]
        if np.sum(~np.isnan(pre)) >= 4:
            rest = np.nanmedian(pre)
            moved = np.where(~np.isnan(tgt_cx) & (tgt_cx - rest > max(3.0, w * 0.006)))[0]
            moved = [k for k in moved if k + 2 < n and np.all(tgt_cx[k:k + 3] - rest > max(3.0, w * 0.006)) and t[k] > 0.2]
            if moved:
                t_move = max(0.0, t[moved[0]] - 1.5 / fps)  # it needs a frame or two to show a measurable shift
    if t_move is not None and t_hinge is not None:
        t_imp, method = (t_move, 'target starts moving') if abs(t_move - t_hinge) < 0.6 else (t_hinge, 'car decelerates (target onset disagreed)')
    elif t_hinge is not None:
        t_imp, method = t_hinge, 'car decelerates'
    elif t_move is not None:
        t_imp, method = t_move, 'target starts moving'
    else:
        return dict(ok=False, error='no impact found', score=99)

    # scale: the car's length in pixels before the impact vs the preset length
    pre_idx = np.where(full & (t < t_imp - 0.1))[0]
    widths = np.array([car[k]['box'][2] - car[k]['box'][0] for k in pre_idx], float)
    car_len_px = float(np.median(widths)) if len(widths) >= 3 else len_px0
    ppm = car_len_px / spec['car']['lengthM']  # half-res px per metre

    # speeds (metres per clip second)
    pre = (t >= max(0, t_imp - 1.6)) & (t < t_imp - 0.06)
    s_app, _ = linfit(t[pre], rear[pre])
    h1 = pre & (t < (t_imp - 0.06 + max(0, t_imp - 1.6)) / 2)
    h2 = pre & ~h1
    s1, _ = linfit(t[h1], rear[h1])
    s2, _ = linfit(t[h2], rear[h2])
    post = (t > t_imp + 2.5 / fps) & (t < t_imp + 0.75)
    s_car_after, _ = linfit(t[post], rear[post])
    s_tgt_after = None
    if tgt_cx is not None:
        tpost = post & ~np.isnan(tgt_cx)
        s_tgt_after, _ = linfit(t[tpost], tgt_cx[tpost])
    mps = lambda v: None if v is None or not np.isfinite(ppm) or ppm <= 0 else v / ppm

    k = spec['slowMo']
    e = spec['engine']
    app = mps(s_app)
    res = dict(ok=True, frames=n, fps=fps, carSeenFrac=round(float(seen.mean()), 3),
               targetSeenFrac=round(float(np.mean([b is not None for b in tgt])), 3) if spec['target'].get('hue') else None,
               pxPerM=round(ppm * SCALE, 2), carLengthPx=round(car_len_px * SCALE, 1),
               impactS=round(float(t_imp), 3), impactMethod=method, impactPlannedS=plan,
               impactFromCarS=None if t_hinge is None else round(t_hinge, 3), impactFromTargetS=None if t_move is None else round(t_move, 3),
               approachMps=None if app is None else round(app, 3),
               approachHalvesMps=[None if mps(s1) is None else round(mps(s1), 3), None if mps(s2) is None else round(mps(s2), 3)],
               carAfterMps=None if mps(s_car_after) is None else round(mps(s_car_after), 3),
               targetAfterMps=None if mps(s_tgt_after) is None else round(mps(s_tgt_after), 3))
    # PAN's speeds as real-world speeds, if the clip really is k-times slow motion
    res['asRealKmh'] = {key: (None if res[src] is None else round(res[src] * k * 3.6, 1))
                        for key, src in (('approach', 'approachMps'), ('carAfter', 'carAfterMps'), ('targetAfter', 'targetAfterMps'))}
    res['carVisibleAtStart'] = bool(full[0] or (car[0] is not None and car[0]['box'][0] > edge))
    after = t > t_imp
    res['carLeftFrame'] = bool(np.any([c is not None and (c['box'][2] >= w - edge) for c, a in zip(car, after) if a]))
    res['targetLeftFrame'] = bool(np.any([b is not None and (b['box'][2] >= w - edge) for b, a in zip(tgt, after) if a]))
    res['targetCutAtStart'] = bool(tgt[0] is not None and (tgt[0]['box'][2] >= w - edge or tgt[0]['box'][0] <= edge))

    # score: lower is better. Timing error (s) + how far PAN's speed ratios are from the engine's + penalties
    sc = abs(t_imp - plan)
    parts = {'impact_s': round(abs(t_imp - plan), 3)}
    if app is not None and app > 0.05:
        keep_pan = (res['carAfterMps'] or 0) / app
        keep_eng = e['v1AfterMs'] / e['v1Ms']
        parts['carKeep'] = round(abs(keep_pan - keep_eng), 3)
        sc += 0.6 * parts['carKeep']
        if spec['target'].get('movable'):
            tk_pan = (res['targetAfterMps'] or 0) / app
            tk_eng = e['v2AfterMs'] / e['v1Ms']
            parts['targetKeep'] = round(abs(tk_pan - tk_eng), 3)
            sc += 0.6 * parts['targetKeep']
        if s1 and s2 and s1 > 0:
            parts['approachDrift'] = round(abs(s2 / s1 - 1), 3)
            sc += 0.5 * parts['approachDrift']
    else:
        sc += 2
    if not res['carVisibleAtStart']:
        sc += 0.5; parts['carEnteredLate'] = 0.5
    if res['carLeftFrame']:
        sc += 0.5; parts['carLeftFrame'] = 0.5
    if res['targetLeftFrame']:
        sc += 0.3; parts['targetLeftFrame'] = 0.3
    if res['targetCutAtStart']:
        sc += 0.3; parts['targetCutAtStart'] = 0.3
    if spec['target'].get('movable') and (res['targetAfterMps'] is None or res['targetAfterMps'] <= 0):
        sc += 1.0; parts['targetDidNotMoveForward'] = 1.0
    if res['carSeenFrac'] < 0.9:
        sc += 1 - res['carSeenFrac']
    res['score'] = round(float(sc), 3)
    res['scoreParts'] = parts

    # per-frame boxes at full resolution, gaps filled, lightly smoothed
    def series(objs):
        cols = [fill_series([o['box'][i] * SCALE if o else None for o in objs], 6) for i in range(4)]
        cols = [ndimage.median_filter(np.nan_to_num(c, nan=-1), 3) if np.any(~np.isnan(c)) else c for c in cols]
        out = []
        for j in range(n):
            b = [float(c[j]) for c in cols]
            out.append(None if any((not np.isfinite(v)) or v < 0 for v in b) else [round(v) for v in b])
        return out
    res['tracks'] = dict(car=series(car), target=series(tgt) if spec['target'].get('hue') else [None] * n)
    return res


def warp(video, spec, m, out_video, out_tracks):
    fps = spec['fps']
    e = spec['engine']
    n = m['frames']
    T_src_end = (n - 1) / fps
    v1 = e['v1Ms']
    s_pan = m['approachMps']
    if not s_pan or s_pan <= 0:
        raise SystemExit('no approach speed measured')
    # output slow-motion factor: integer, as close as possible to what PAN rendered
    k = int(max(1, min(8, round(v1 / s_pan))))
    a = (v1 / k) / s_pan  # source seconds per output second before the impact
    T_imp = m['impactS']
    T_out_imp = min(e['tImpactS'] * k, T_imp / a)  # trim the start so the impact lands on the engine's time if possible

    # after the impact: move playback toward the engine's post-impact speeds (target counts double, it carries the
    # momentum), at most a factor 2 away from the approach factor so the crumple itself still plays smoothly.
    # Against the fixed barrier the only post-impact motion is a small rebound that PAN rarely shows: keep b = a.
    ratios = []
    ca = m.get('carAfterMps')
    if spec['target'].get('movable'):
        if m.get('targetAfterMps') and m['targetAfterMps'] > 0.02 and e['v2AfterMs'] > 0.1:
            ratios += [((e['v2AfterMs'] / k) / m['targetAfterMps'], 2.0)]
        if ca and abs(ca) > 0.02 and abs(e['v1AfterMs']) > 0.3 and np.sign(ca) == np.sign(e['v1AfterMs']):
            ratios += [((e['v1AfterMs'] / k) / ca, 1.0)]
    if ratios:
        b_ideal = float(np.exp(sum(np.log(r) * wt for r, wt in ratios) / sum(wt for _, wt in ratios)))
        b = float(np.clip(b_ideal, max(0.25, a / 2), min(4.0, a * 2)))
    else:
        b_ideal, b = None, a
    T_out_end = min(T_out_imp + (T_src_end - T_imp) / b, 14.0)
    n_out = int(np.floor(T_out_end * fps)) + 1

    def src_time(to):
        return T_imp - (T_out_imp - to) * a if to <= T_out_imp else T_imp + (to - T_out_imp) * b
    src_idx = [int(min(n - 1, max(0, round(src_time(j / fps) * fps)))) for j in range(n_out)]

    # stream: decode the source once, write the selected frames
    W, H = probe_size(video)
    dec = subprocess.Popen(['ffmpeg', '-v', 'quiet', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(fps), '-i', '-',
                            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out_video],
                           stdin=subprocess.PIPE)
    size = W * H * 3
    cur, frame = -1, None
    for j, si in enumerate(src_idx):
        while cur < si:
            buf = dec.stdout.read(size)
            if len(buf) < size:
                break
            frame, cur = buf, cur + 1
        enc.stdin.write(frame)
        if j % 24 == 0:
            log(f'locking time: frame {j + 1}/{n_out}')
    enc.stdin.close(); enc.wait(); dec.kill(); dec.stdout.close(); dec.wait()
    if enc.returncode != 0:
        raise SystemExit('ffmpeg encode failed')

    tr = m['tracks']
    tracks = dict(fps=fps, width=W, height=H, slowMo=k, impactOutS=round(T_out_imp, 4), impactRawS=T_imp,
                  engineImpactS=e['tImpactS'], a=round(a, 4), b=round(b, 4),
                  frames=[[si, tr['car'][si], tr['target'][si]] for si in src_idx],
                  raw=[[i, tr['car'][i], tr['target'][i]] for i in range(n)])
    json.dump(tracks, open(out_tracks, 'w'))
    after = lambda v: None if v is None else round(v * b * k, 3)
    return dict(ok=True, slowMo=k, plannedSlowMo=spec['slowMo'], preFactor=round(a, 4), postFactor=round(b, 4),
                postFactorIdeal=None if b_ideal is None else round(b_ideal, 4),
                framesOut=n_out, secondsOut=round(n_out / fps, 3), impactOutS=round(T_out_imp, 3),
                impactEngineInVideoS=round(e['tImpactS'] * k, 3), impactRawS=T_imp,
                trimmedStartS=round(max(0, T_imp - T_out_imp * a), 3),
                # speeds in real m/s: raw PAN (assuming the planned slow motion) and after the lock (output slow motion k)
                raw={'approachMs': round(s_pan * spec['slowMo'], 3),
                     'carAfterMs': None if ca is None else round(ca * spec['slowMo'], 3),
                     'targetAfterMs': None if m.get('targetAfterMps') is None else round(m['targetAfterMps'] * spec['slowMo'], 3)},
                locked={'approachMs': round(s_pan * a * k, 3), 'carAfterMs': after(ca), 'targetAfterMs': after(m.get('targetAfterMps'))},
                engine={'approachMs': round(v1, 3), 'carAfterMs': round(e['v1AfterMs'], 3), 'targetAfterMs': round(e['v2AfterMs'], 3)})


def main():
    mode = sys.argv[1]
    if mode == 'measure':
        video, spec_path, out = sys.argv[2:5]
        spec = json.load(open(spec_path))
        m = measure(video, spec)
        json.dump(m, open(out, 'w'))
        m.pop('tracks', None)
        print(json.dumps(m))
    elif mode == 'warp':
        video, spec_path, mpath, out_video, out_tracks = sys.argv[2:7]
        spec = json.load(open(spec_path))
        m = json.load(open(mpath))
        print(json.dumps(warp(video, spec, m, out_video, out_tracks)))
    else:
        raise SystemExit('mode must be measure or warp')


if __name__ == '__main__':
    main()
