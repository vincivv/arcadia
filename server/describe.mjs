// Describe the starting photo for PAN's caption. PAN's raw caption must describe the first frame exactly
// (who is where, what they hold, the room, the light), so Claude looks at the photo and fills those fields.
import Anthropic from '@anthropic-ai/sdk';

let client = null;

const PROMPT = `This photo is the first frame of a short video. In the video, the person in the photo throws the ball they are holding.
Describe the photo for a video model. Reply with ONLY a JSON object (no markdown) with these string fields:
- "video_style": one sentence, e.g. "Realistic handheld-free footage from a fixed webcam in one continuous shot."
- "lighting": one sentence about the light in the photo.
- "perspective_view": one sentence: camera height, side-on or angled, how much of the room is visible. Say the camera never moves.
- "thrower": one sentence: the person's visible clothing, build and position in the frame (left/right/centre) and which way they face. No names, no guesses about identity.
- "ballLook": a short noun phrase for the ball or object in their hand, e.g. "a bright neon green tennis ball".
- "room": one sentence: the background, walls, floor and notable objects.
- "init_frame": two or three sentences describing exactly what is visible in this frame, including where the ball is and how it is held.
- "throwToward": "right" or "left": the open side of the frame the person would throw toward.`;

export const FALLBACK_SCENE = {
  video_style: 'Realistic footage from a fixed webcam in one uninterrupted continuous shot.',
  lighting: 'Ordinary indoor light.',
  perspective_view: 'Fixed side-on view at about waist height; the camera never moves.',
  thrower: 'A person standing side-on to the camera, facing the open side of the room.',
  ballLook: 'the ball',
  room: 'An ordinary room with a wall behind and a floor below.',
  init_frame: 'A person stands side-on to the camera holding a ball in one hand, ready to throw it across the room.',
  throwToward: 'right',
};

export async function describeFrame(jpegBytes) {
  if (!process.env.ANTHROPIC_API_KEY) return { ...FALLBACK_SCENE, source: 'fallback (no ANTHROPIC_API_KEY)' };
  try {
    client ||= new Anthropic();
    const r = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 1500,
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(jpegBytes).toString('base64') } },
        { type: 'text', text: PROMPT },
      ] }],
    });
    const text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const scene = { ...FALLBACK_SCENE };
    for (const k of Object.keys(FALLBACK_SCENE)) if (typeof json[k] === 'string' && json[k].trim()) scene[k] = json[k].trim().slice(0, 400);
    return { ...scene, source: 'claude' };
  } catch (e) {
    return { ...FALLBACK_SCENE, source: `fallback (${String(e.message || e).slice(0, 80)})` };
  }
}
