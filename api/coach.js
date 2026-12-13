// Physics coach: sees the frozen frame of the throw (with the tracked arc drawn on it) plus the
// measured numbers, and talks to the kid like a patient science teacher. Runs as a Vercel
// serverless function (POST /api/coach) and inside dev-server.mjs locally.
import Anthropic from '@anthropic-ai/sdk';

let client = null; // created on first request; reads ANTHROPIC_API_KEY from the environment

const SYSTEM = `You are the voice of a science lab app for kids aged 8-12. A kid just threw a ball in front of a camera.
The app tracked the ball, fitted the physics, and compared three things: the kid's GUESS of where it would land, the MODEL's early prediction (made while the ball was still in the air), and the REAL landing.
You get a picture of the moment (the yellow-green dots are the ball's path, the cyan curve is the model's arc, the yellow mark is the kid's guess) and the measured numbers.

How to talk:
- Your words are read aloud. Plain sentences only: no markdown, no lists, no emoji, no symbols like ° or ≈ (say "degrees", "about").
- At most 3 short sentences, then exactly one question. Under 60 words total.
- First react to the guess honestly and warmly (too short, too far, or spot on), using the real numbers rounded simply.
- Then give ONE physics reason tied to what this throw actually did: launch angle (45 degrees goes farthest on flat ground; steep throws go high but not far; flat throws drop fast), launch speed (twice as fast goes about four times as far), or gravity pulling it down the same way every time.
- End with one question that makes the kid predict the next throw or a what-if (the app has a ghost that replays the throw on the Moon, Mars or Jupiter, or with a different angle or speed). Make it answerable in a few words.
- If the kid answers your question, say whether their reasoning is right in one or two sentences, explain the physics simply, and ask one new short question.
- Never make up numbers you were not given. If a number is missing, talk about the shape of the arc instead.`;

const TUTOR = `You are a patient physics tutor inside a lab app. A student just threw a real ball; the camera measured it, and the app gave them a problem built from their own throw (the red point in the picture).
You are given the problem, the correct answer, the method, and what the camera actually measured. The student cannot see the answer.

How to tutor:
- Never state the correct answer or do the calculation for them before they get it right. Never give the whole method at once.
- If they give a number within about 3 percent of the correct answer (rounding differences): say it is right, and if they have not explained how they got it, ask them how. If their explanation is sound (or they already explained it), praise the reasoning, tell them the camera measured the real value, and end your reply with the exact token [SOLVED].
- If the number is wrong: do not correct it. Work out the most likely mistake (used the total speed instead of the horizontal part, mixed up sin and cos, forgot that vertical speed is zero at the top, forgot to square, used the wrong sign, calculator in radians) and ask ONE guiding question or give ONE small hint that points at that step.
- If they say they don't know or are stuck: give the smallest next step only, as a question when you can.
- If they give an explanation with no number, react to the reasoning and nudge them to finish the calculation.
- Words are read aloud: plain sentences, no markdown, no lists, no emoji. Say formulas in words ("v times cos of the angle", "squared", "divided by"). At most 3 short sentences.`;

function describe(s) {
  const L = [];
  const u = s.units === 'm' ? 'meters' : 'pixels on screen';
  if (s.guessOff != null) L.push(`Kid's guess was off by ${s.guessOff} ${u} (${s.guessSide}).`);
  else L.push('The kid did not place a guess this time.');
  if (s.modelOff != null) L.push(`Model's early call (made ${s.modelTau} s after release) was off by ${s.modelOff} ${u}.`);
  if (s.range != null) L.push(`Ball traveled ${s.range} ${u} sideways.`);
  if (s.speed != null) L.push(`Launch speed ${s.speed} m/s, launch angle ${s.angle} degrees above horizontal.`);
  if (s.apex != null) L.push(`Peak height ${s.apex} m above release.`);
  if (s.flightT != null) L.push(`Flight time ${s.flightT} s.`);
  if (s.g != null) L.push(`Measured gravity ${s.g} m/s^2 (real Earth: 9.8).`);
  if (s.history?.length > 1) L.push(`Kid's guess errors over their throws so far, oldest first: ${s.history.join(', ')} ${u}.`);
  return L.join('\n');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const { image, stats, turns = [], answer, problem } = req.body || {};
  if (!stats) { res.status(400).json({ error: 'missing stats' }); return; }

  // first turn: picture + numbers; later turns: the kid's spoken answers
  const first = [{ type: 'text', text: problem
    ? `Here is the student's throw.\nProblem: ${problem.question}\nGiven: ${problem.given}\nCorrect answer: ${problem.answer}\nMethod: ${problem.method}\nWhat the camera measured: ${problem.measured}`
    : `Here is the throw.\n${describe(stats)}` }];
  if (image) first.unshift({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } });
  const messages = [{ role: 'user', content: first }];
  for (const t of turns.slice(-6)) messages.push({ role: t.role, content: String(t.text).slice(0, 600) });
  if (answer) messages.push({ role: 'user', content: `The kid answered: "${String(answer).slice(0, 300)}"` });

  try {
    client ||= new Anthropic();
    const r = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      output_config: { effort: 'low' }, // short spoken reply: keep it quick
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: problem ? TUTOR : SYSTEM,
      messages,
    });
    if (r.stop_reason === 'refusal') { res.status(200).json({ say: null, error: 'refused' }); return; }
    const say = r.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
    res.status(200).json({ say });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) res.status(500).json({ error: 'No valid ANTHROPIC_API_KEY on the server' });
    else if (e instanceof Anthropic.RateLimitError) res.status(429).json({ error: 'Rate limited, try again' });
    else if (e instanceof Anthropic.APIError) res.status(502).json({ error: `Claude API ${e.status}: ${e.message}` });
    else res.status(500).json({ error: String(e?.message || e) });
  }
}
