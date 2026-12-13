# Panacadabra

Throw a ball at your webcam and Panacadabra measures the throw. Then ask "what if I threw it on the Moon?" or "what if it were a bowling ball?" The physics engine computes the answer, and **PAN**, a world model, films that what-if in your own room.

PAN gets the story right but not the physics: on its own, its Moon ball lands 45–90 cm away from where real Moon gravity would put it. So we never show PAN's physics. A **physics lock** takes PAN's video, keeps everything PAN made (you, the room, the throw, the lighting), and pins the ball to the engine's trajectory. Then we re-measure the result: the locked video measures **exactly 1.62 m/s²** on the Moon.

> The engine decides what happens. PAN makes it look real. The lock makes PAN obey the engine.

## Three modes

| Mode | What you do | What you get |
|---|---|---|
| **Throw it** (`index.html`) | Throw a real ball. The app tracks it, fits the arc and measures speed, angle and gravity. The coach (Claude) explains it. Set a what-if with the ghost (planet, angle, speed), pick an object, and press **Render with PAN**. | Your room and your throw, filmed under the what-if, with the computed arc and numbers drawn on top. |
| **Imagine it** (`generate.html`) | No camera needed. Describe a place, pick an object, speed, angle and planet. The engine answers instantly. | PAN films the throw in that place, with the ball locked to the engine's answer. Then re-film the same scene with a new what-if. |
| **Crash lab** (`crash.html`) | Pick a full-size car, its speed and what it hits. Predict the car's speed after impact. | Momentum, impulse, average force, g-load and energy lost, computed instantly. PAN films the crash test, retimed so the car's speeds match the engine. |

## How a what-if is made (about 35 s)

1. **Photo.** The app keeps full-resolution frames during a throw and sends the one from 0.45 s before release, mapped to PAN's 1248×704 frame. For an object swap, it paints the new object into your hand first.
2. **Scene.** Claude describes the photo (person, ball, room, light), because PAN's timed caption must describe the first frame exactly.
3. **Physics.** `whatif-core.js` computes the trajectory from your measured release point, speed and angle under the new gravity, with bounces. Its timings (release, top of arc, landing) become a timed caption in PAN's raw format.
4. **Render.** FastPAN2 renders 3 versions in parallel (about 12 s).
5. **Lock** (`server/lock.py`). For each version: track PAN's ball and find the release, then pick the best version and playback speed. Then erase PAN's ball and its floor reflection using a ball-free background, and paste PAN's own ball back on the computed path with motion blur.
6. **Check.** Re-track the locked video, fit a parabola and report the gravity it measures.

## Run

```bash
npm install
pip install -r requirements.txt   # numpy, scipy, pillow (ffmpeg must be installed)
cp env.example .env.local          # add REACTOR_API_KEY and ANTHROPIC_API_KEY
npm start                          # http://127.0.0.1:5199 (landing; the app is /index.html)
```

Use Chrome for the camera. Without a camera, **Throw it** falls back to a simulator, and **Imagine it** needs no camera at all.

## Files

- `landing/`: the landing page, built as slides (arrow keys or Space), with real PAN clips in `landing/media/`
- `core.js`: ball detection and throw physics (unit-tested)
- `app.js`, `index.html`: camera, tracking, coach, ghost, and the PAN what-if panel
- `whatif-core.js`: trajectory engine and PAN caption builder, shared by browser and server
- `pan-ui.js`, `ui.css`: job progress, the result player, and the shared look
- `generate.html`, `generate.js`: Imagine it
- `crash-core.js`, `crash.html`, `crash.js`, `server/crash.mjs`, `server/crash_track.py`: Crash lab
- `server/pan.mjs`: Reactor FastPAN2 client
- `server/whatif.mjs`: what-if jobs
- `server/lock.py`: the physics lock
- `server/describe.mjs`: Claude scene description
- `dev-server.mjs`: static files, `/api/*` routes, and video with seeking
- `spike/`: the experiments that shaped the design (PAN accuracy measurements, the first lock)

## Measured

| | PAN alone | Locked |
|---|---|---|
| Moon throw, distance from the true path (RMS) | 46–91 cm | under 1 cm |
| Gravity measured in the video (target 1.62 m/s²) | 1.15–1.43 | 1.62 |
| Release time vs caption | within 0.1 s | (kept) |
| Crash, sedan into parked car at 45 km/h: car approach / car after / target after (engine 12.5 / 5.8 / 7.7 m/s) | 6.0 / 2.8 / 3.6 m/s | 12.5 / 6.0 / 7.6 m/s |

Built at the IFM PAN 2 World Model Build Day, 13 December 2026.
