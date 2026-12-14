# Arcadia: physics labs filmed by a world model, corrected by a physics engine

**Arcadia turns IFM's PAN 2 world model into a physics lab for schools.** Students can run experiments that are impossible in a classroom, like throwing a ball on the Moon, on Mars or on Jupiter, or crash-testing a real car. Each experiment comes back as a photorealistic video that obeys real physics. A physics engine computes what happens, **FastPAN2** (via Reactor) films it, and a computer-vision **physics lock** corrects the video so the motion is exactly right. Students then measure the video themselves.

> The engine decides what happens. PAN makes it look real. The lock makes PAN obey the engine.

**Why it matters:** AI video looks real but guesses its physics. On its own, PAN puts a ball **81 cm** (median) away from where real Moon gravity would put it. A lab video with wrong physics teaches wrong physics. Arcadia generates the video, measures how wrong it is, corrects it, and checks the result, every time.

Built in one day at the **IFM PAN 2 World Model Build Day** (San Francisco, 13 December 2026).

---

## At a glance

| | |
|---|---|
| **What** | AI-generated science lab videos with verified, physically correct motion: projectile motion under any gravity, and car crashes with momentum, impulse, force and energy |
| **Who for** | Students aged 12–17 and physics teachers: STEM education, EdTech, video-based labs |
| **World model** | PAN 2 / **FastPAN2** by IFM, served by **Reactor**: starting image + timed raw caption → 1248×704 video, 3 takes in parallel |
| **Key idea** | A **physics lock**: track PAN's object with computer vision, score each take against the engine, retime it, then erase and re-place the object on the true trajectory |
| **Verified** | 13 of 15 throw renders pass the gravity check (Moon 1.62, Mars 3.70, Earth 9.76 m/s²). The 2 that failed were labelled as failed, not shown as correct |
| **Speed** | About 25 s for a crash render and 30–40 s for a throw render, end to end |
| **Also uses** | Claude (Anthropic) to describe the scene for PAN's caption and to write physics problems from what is on screen |

---

## Three experiments

### 1. Throw it: your real throw, then the what-if
Throw a real ball at your webcam. The browser tracks it in real time, fits the parabola, and measures launch speed, angle, peak height, distance, flight time and gravity. Then ask **"what if I threw this on the Moon?"** or **"what if it were a bowling ball?"** The engine computes the answer from your own release point and speed. PAN films that what-if **in your own room, with you in it**, starting from a frame of your camera.

### 2. Imagine it: no camera needed
Pick a place (gym, living room, backyard, classroom), an object (tennis ball, basketball, bowling ball), a speed, an angle and a planet. The engine answers instantly (air time, distance, peak). PAN films the throw with the ball locked to the engine's arc. The app also plans the camera distance so the whole throw stays in frame.

### 3. Crash lab: real cars, real momentum
Pick a car (1,200–2,500 kg), a speed (10–80 km/h) and a target (concrete barrier, parked car, crash barrels, hay bales). Predict the speed after impact, then see the engine's numbers: **momentum** (conserved), **impulse**, average and peak **force**, **g-load**, contact time and **energy lost** to crumpling. PAN films the crash test. The video is retimed so the cars move at the engine's speeds, and every number is checked against what the video shows.

### In all three
- **Replay explorer:** scrub the result. Live tiles show time, speed, height, sideways and up/down velocity, force and energy. A graph shows the engine as lines and the video as measured dots.
- **Generate a problem:** Claude reads the screen and the measured numbers and writes one physics problem about this exact throw or crash. The on-screen answers are hidden until the student solves it ("you calculated 0.341 s; the video measured 0.342 s").
- **Honest video check:** each result says how far PAN alone was from the physics, and whether the corrected video passes.

---

## How it works

```
 Student input ──► Physics engine ──► Timed raw caption ──► FastPAN2 (3 takes) ──► Physics lock ──► Verify ──► Lab video
 (throw / scene     exact trajectory    release, apex,        starting frame +        track, score,     re-measure     + live numbers
  / crash setup)    or crash timeline   landing in seconds    caption → 1248×704      retime, re-place   gravity/speed  + problems
```

1. **Measure** (`core.js`, `app.js`): real-time ball detection in the browser (HSV colour plus full-resolution background differencing for motion-blurred frames), release detection, and a least-squares parabola fit. Gravity is fitted, not assumed, once the scale is calibrated.
2. **Compute** (`whatif-core.js`, `crash-core.js`): the trajectory under the chosen gravity, with bounces; or a 1 ms-step crash simulation with crumple stiffness, restitution and sliding friction.
3. **Caption** (`whatif-core.js`, `server/describe.mjs`): Claude describes the starting frame, and the engine's timings become PAN's timed **raw caption** (subjects, events, camera, time ranges in seconds).
4. **Render** (`server/pan.mjs`): Reactor's Generations API for FastPAN2. Three seeds run in parallel within the rate limit, and a failed create is never retried automatically.
5. **Lock** (`server/lock.py`, `server/crash_track.py`):
   - Track PAN's ball or cars frame by frame and find the release or the impact.
   - Score every take against the engine, searching playback speed (retime) for the best fit.
   - Throws: build a clean background plate, erase PAN's ball and its floor reflection, and paste PAN's own ball back on the engine's arc with motion blur. Everything else PAN made (person, room, light, arm swing) stays.
   - Crashes: pick the take whose post-impact motion matches momentum conservation best, then time-warp it so approach and post-impact speeds match the engine.
6. **Verify:** re-track the final video and fit gravity (throws) or speeds (crashes). If it doesn't pass, the app says so instead of hiding it.

---

## Measured results

All numbers come from the renders made during the event (`jobs/`, not committed).

**Throws: PAN alone vs locked**

| | PAN alone | After the physics lock |
|---|---|---|
| Distance of the ball from the true trajectory | 46–433 cm, median 81 cm | ball re-placed on the engine's arc in every frame |
| Gravity measured in the final video | 1.15–1.43 m/s² on the Moon (first tests) | **1.62** Moon (11 renders) · **3.70** Mars · **9.76** Earth (bowling ball) |
| Renders passing the check (within 10% of target gravity) | n/a | **13 / 15**; the 2 failures were flagged in the UI |

The same tennis ball and bowling ball both measure 1.62 m/s² on the Moon: Galileo's experiment, filmed.

**Crashes: PAN alone vs time-locked** (km/h)

| Crash | PAN alone (approach) | Locked: approach / car after / target after | Engine |
|---|---|---|---|
| SUV 80 km/h → parked car | 54 | 80 / 46 / 58 | 80 / 46 / 58 |
| Sedan 57 km/h → parked car | 52 | 57 / 27 / 35 | 57 / 27 / 35 |
| Sedan 45 km/h → parked car | 21 | 45 / 22 / 28 | 45 / 21 / 28 |
| SUV 60 km/h → crash barrels | 34 | 60 / 36 / 41 | 60 / 38 / 41 |
| Pickup 78 km/h → parked car | 44 | 78 / 39 / 59 | 78 / 47 / 59 |

On its own, PAN drove the car at 26–91% of the requested speed. After the lock, the approach matches in all 13 crash renders, and the pushed car's speed matches the engine in all 12 renders that had one.

---

## Judging criteria, mapped

| Criterion | In Arcadia |
|---|---|
| **Innovation** | A world model used as a correctable lab instrument: generate → measure → correct → verify, not "generate and hope" |
| **Use of PAN 2** | FastPAN2 starting-frame conditioning (your real room), timed raw captions driven by physics, multi-seed takes, object swaps, and chaining new what-ifs in the same scene. The physics lock doubles as an automatic physics benchmark for PAN |
| **Technical implementation** | Real-time browser computer vision, a physics engine, a crash simulator, video inpainting and compositing, time-warping, gravity re-measurement, and unit tests (27 passing) |
| **Real-world impact** | Impossible experiments (other planets, crash tests) for any classroom with a laptop and a webcam; students measure the video themselves, the way real physics labs do |
| **Demo** | Three modes, an interactive replay with live graphs, Claude-generated problems with hidden answers, and a slide-style landing page with real PAN clips |

---

## Run it

```bash
npm install
pip install -r requirements.txt   # numpy, scipy, pillow; ffmpeg must be on PATH
cp env.example .env.local          # add REACTOR_API_KEY and ANTHROPIC_API_KEY
npm start                          # http://127.0.0.1:5199 (landing page; the app is /index.html)
npm test                           # 27 unit tests: detection, physics, colour tracking, crash engine, what-if engine
```

Use Chrome for the camera. Without a camera, **Throw it** falls back to a simulated thrower, and **Imagine it** and **Crash lab** need no camera at all. API keys are read only by the server, from the environment, and never reach the browser.

## Project structure

| Path | What it is |
|---|---|
| `landing/` | Landing page with real PAN clips and measured data |
| `index.html`, `app.js`, `core.js` | Throw it: camera, ball tracking, parabola fit, replay explorer, PAN what-if |
| `generate.html`, `generate.js` | Imagine it: scene builder and camera-distance planner |
| `crash.html`, `crash.js`, `crash-core.js` | Crash lab: crash simulator, predictions, replay with force, momentum and energy |
| `whatif-core.js` | Trajectory engine and PAN raw-caption builder, shared by browser and server |
| `pan-ui.js`, `problem-ui.js`, `ui.css` | Result player, quiz mode, shared design |
| `server/pan.mjs` | Reactor FastPAN2 client (Generations API) |
| `server/whatif.mjs`, `server/crash.mjs` | Render jobs: caption, takes, lock, verify |
| `server/lock.py` | Physics lock for throws (tracking, scoring, plate, erase, re-place, verify) |
| `server/crash_track.py` | Car tracking, take scoring and time-warp for crashes |
| `server/describe.mjs`, `api/problem.js` | Claude: scene description, physics problems |
| `dev-server.mjs` | Static files, API routes, video seeking, rate limits for a public demo |
| `spike/` | First experiments: PAN timing accuracy, first lock prototype |
| `tests/` | Unit tests (`node --test`) |

## Limitations (being honest)

- **The gravity check is a consistency check, not proof.** The ball is placed on the engine's arc, so measuring 1.62 back mostly shows the lock worked. The independent number is the "PAN alone" error.
- Anything touching the ball after it is moved (shadow, hand at release, bounce contact) can mismatch slightly.
- Crashes are retimed, not repainted: one time-warp can't fix two cars that are wrong in different ways, so the video check reports any remaining gap.
- Single-object throws and two-body straight-line crashes for now.

## Tech stack

FastPAN2 (PAN 2, IFM) · Reactor Generations API · Claude (Anthropic SDK) · JavaScript (ES modules, Canvas 2D, getUserMedia) · Node.js · Python (NumPy, SciPy, Pillow) · FFmpeg

**Keywords:** world model, PAN 2, FastPAN2, IFM, MBZUAI, Reactor, generative video, AI video generation, physics-grounded video, physics engine, physics simulation, computer vision, object tracking, video inpainting, compositing, projectile motion, gravity, momentum, impulse, kinetic energy, crash test, STEM education, EdTech, virtual lab, science education, Claude, Anthropic, hackathon.
