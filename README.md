# Panacadabra (prototype)

Throw a bright ball across the camera. Panacadabra tracks it, predicts where it lands while it is still in the air, then compares your guess, the model's early call and the real landing. "Ghost" re-runs the same throw with a different angle, speed or gravity (Moon, Mars, Jupiter).

Everything runs in the browser on your Mac: no install, no upload, no AI in the math.

## Run

```bash
cd ~/IdeaProjects/panacadabra
python3 -m http.server 5199
```

Open http://127.0.0.1:5199 in Chrome.

## Use with the real ball

1. Source → **Camera**. Pick the iPhone (Continuity Camera) if you can, since 60 fps beats 30 fps.
2. Put the camera **side-on** to the throw, steady (tripod, books). The ball should fly **across** the frame, not toward the camera.
3. **P**: click the ball. This learns its color and locks onto it.
4. **F**: click the floor (or table edge) where it will land.
5. Optional: **I** with the ball out of view, to ignore anything else green in the room.
6. Optional: **C** while holding the ball still in the throw plane, so the size gives the scale and you get **measured g**. Without this, the first long throw learns the scale from gravity.
7. **G**: click where you think it lands.
8. Press the big **● Start** button (or Space) and throw. Recording stops by itself when the ball lands, and the result freezes on screen. Press **■ Stop** to end it yourself (if the ball flies out of frame, the landing is extrapolated). Press **↻ Next throw** to go again.
9. **M** shows what the color mask sees. Tune hue, saturation and brightness under "Tuning" if the ball flickers.

## Tested (simulator, 8 throws, 60 fps)

- About 2.4 ms per frame for detection at 640×360.
- Once the scale is known, the model's landing call 0.15–0.17 s after release was usually within 1–13 cm. It locked in 0.08–0.17 s after release.
- First throw, with only a rough scale from the ball's size: about 30 cm off. Calibrate (C) or do one warm-up throw.
- Launch speed was within about 0.2 m/s and angle within 2–4°. One throw in 8 was mis-tracked.

## Files

- `core.js`: detection and physics (pure functions, unit-tested with `npm test`)
- `app.js`: camera, simulator, tracking state machine, drawing
- `index.html`: UI

## White wall + webcam blur (simulator `?sim=white`: 30 fps, ball smeared over a 1/30 s exposure)

- Color only (plus a pale-blur pass), `?sim=white&diff=0`: 1 of 6 throws failed and one lost the ball early. Errors 0.6–6 cm on the rest.
- With the background model (default): 10 of 10 tracked. The background step found the ball in 5–7 frames per throw where color failed. Landing call within 0.3–5.9 cm.

How it works: while you're in READY, the app memorizes the empty scene. During a throw, if the color filter loses the ball, it looks at the full-resolution camera image around where the arc says the ball should be. Any pixel that differs from the memorized wall and leans green counts as the ball.
