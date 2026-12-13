// Problem generator: Claude looks at what is on the student's screen (a frame of their throw, the
// PAN video or the crash) plus the measured numbers, and writes one physics problem about it.
// The answer is a single number, so the app can check it without another call.
// POST /api/problem { mode: 'throw'|'imagine'|'crash', facts: {...}, image?: base64 jpeg, previous?: [questions],
//                     checks?: [{ key, label, unit }] (what the video measured; Claude names the one matching its answer) }
import Anthropic from '@anthropic-ai/sdk';

let client = null; // created on first request; reads ANTHROPIC_API_KEY from the environment

const SYSTEM = `You write physics problems for a lab app used by students aged 12 to 17.
The student just did something on screen: threw a real ball at a camera (mode "throw"), watched a world model film an imagined throw on another planet (mode "imagine"), or watched a car crash into an object (mode "crash").
You get a picture of what is on their screen right now and the numbers the app measured or computed.

Write ONE problem about exactly this scene:
- Point at something visible in the picture ("the ball at the top of its arc", "the bowling ball on the Moon", "the SUV hitting the barrels").
- Use only the numbers you are given. Put every number the student needs in "given", with units. Round given numbers sensibly (2 or 3 significant figures) and solve with the rounded values.
- Ask for exactly one number. Work the answer out carefully from the given values and double-check it.
- Make it a real calculation, one or two steps: components of velocity, time to the top, peak height, range, how the result changes with a different gravity, momentum, impulse, average force, deceleration in g, kinetic energy. Not a lookup of a number already shown.
- Plain words, short sentences. The question is at most 3 sentences.
- "hints": three hints, each a bit more specific than the last. The last hint names the formula but does not give the final number.
- "solution": the worked steps in 2 to 4 short lines, ending with the answer and unit.
- "takeaway": one sentence on the physics idea the problem shows.
- "tolerance_pct": how close counts as right, usually 3 (5 if rounding can drift).
- Do not repeat any of the previous questions you are shown; pick a different quantity.

The app hides every other number on the screen while the student works (stats, live readouts, labels on the video), so "given" must hold everything they need.
- "moment": where in the video the question is about, so the app can jump there and mark it: "top" (top of the arc), "landing", "release", "time" (moment_s seconds after release), "impact", "before_impact", "after_impact", "time_after_impact" (moment_s seconds after impact), or "none". Use 0 for moment_s unless the kind needs it.
- "check_key": you also get a list of checks, quantities the video itself measured, each with a key and unit. If one is the same quantity in the same unit as your answer, put its key here, so the student can compare their result with the video. Otherwise "none".`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'question', 'given', 'answer', 'unit', 'tolerance_pct', 'hints', 'solution', 'takeaway', 'moment', 'moment_s', 'check_key'],
  properties: {
    title: { type: 'string', description: 'A 2 to 5 word title' },
    question: { type: 'string' },
    given: { type: 'array', items: { type: 'string' }, description: 'Each item like "launch speed = 2.3 m/s"' },
    answer: { type: 'number' },
    unit: { type: 'string', description: 'Unit of the answer, e.g. m/s, m, s, N, kg·m/s, g' },
    tolerance_pct: { type: 'number' },
    hints: { type: 'array', items: { type: 'string' } },
    solution: { type: 'string' },
    takeaway: { type: 'string' },
    moment: { type: 'string', enum: ['top', 'landing', 'release', 'time', 'impact', 'before_impact', 'after_impact', 'time_after_impact', 'none'] },
    moment_s: { type: 'number' },
    check_key: { type: 'string' },
  },
};

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const { mode = 'throw', facts, image, previous = [], checks = [] } = req.body || {};
  if (!facts || typeof facts !== 'object') { res.status(400).json({ error: 'missing facts' }); return; }

  const lines = Object.entries(facts).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).slice(0, 40);
  const text = `Mode: ${mode}\nWhat the app knows:\n${lines.join('\n')}`
    + (checks.length ? `\n\nChecks the video measured (key: what, unit):\n${checks.slice(0, 20).map((c) => `- ${String(c.key).slice(0, 40)}: ${String(c.label).slice(0, 120)}, ${String(c.unit).slice(0, 20)}`).join('\n')}` : '\n\nChecks: none')
    + (previous.length ? `\n\nPrevious questions (do not repeat):\n${previous.slice(-5).map((q) => `- ${String(q).slice(0, 300)}`).join('\n')}` : '');
  const content = [{ type: 'text', text }];
  if (image) content.unshift({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } });

  try {
    client ||= new Anthropic();
    const r = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content }],
    });
    if (r.stop_reason === 'refusal') { res.status(200).json({ error: 'Claude declined to write a problem for this one' }); return; }
    if (r.stop_reason === 'max_tokens') { res.status(502).json({ error: 'Claude ran out of room, try again' }); return; }
    const raw = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const p = JSON.parse(raw);
    if (!Number.isFinite(p.answer) || !p.question) throw new Error('bad problem');
    res.status(200).json({ problem: p });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) res.status(500).json({ error: 'No valid ANTHROPIC_API_KEY on the server' });
    else if (e instanceof Anthropic.RateLimitError) res.status(429).json({ error: 'Rate limited, try again' });
    else if (e instanceof Anthropic.APIError) res.status(502).json({ error: `Claude API ${e.status}: ${e.message}` });
    else res.status(500).json({ error: String(e?.message || e) });
  }
}
