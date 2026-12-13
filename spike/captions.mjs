// Raw PAN 2 captions built from timings. Seven keys, in the order the prompt guide requires.
const S1 = '<|Subject1|>', S2 = '<|Subject2|>';
const cam = (range) => [{ time_range_sec: range, camera_motion: ['static'] }];
const quality = { video_quality: 'Sharp natural detail, the ball and objects stay crisp and clearly visible in every frame.', text_logos_overlays: null, artifacts: null };

const THROW_STYLE = 'Realistic footage from a locked-off tripod camera in one uninterrupted continuous shot, like a physics classroom recording.';
const THROW_LIGHT = 'Bright, even indoor light with soft shadows. A plain white wall and a light wooden floor. The only green thing in the scene is the ball.';
const THROW_VIEW = 'Fixed side-on wide view at waist height, perpendicular to the throw. The whole person on the left, the full floor and the wall up to the ceiling are in frame.';
const THROW_SUBJECTS = [
  { subject_id: S1, display_name: 'Thrower', subject_attribute: 'Adult in a dark navy sweater and black trousers, standing at the far left of the frame facing right.' },
  { subject_id: S2, display_name: 'Ball', subject_attribute: 'A bright neon green tennis-ball-sized ball, matte, the same size and colour throughout.' },
];
const THROW_INIT = 'A person in a dark navy sweater and black trousers stands at the far left of a bare room, side-on to the camera, facing right, holding a bright neon green ball in the right hand at waist height. Behind is a plain white wall; below is a light wooden floor that fills the lower fifth of the frame. The right three quarters of the frame are empty wall and floor.';

// release, apex, land in seconds; total clip length `seconds`.
export function throwCaption({ release, apex, land, seconds, world, apexWhere = 'near the top of the frame', landWhere = 'near the right edge of the frame' }) {
  const moon = world === 'moon';
  const flight = moon
    ? `Gravity here is one sixth of Earth's, as on the Moon. The ball leaves the hand at ${release} s and floats up very slowly in a tall, wide arc, reaching its highest point ${apexWhere} at ${apex} s, then drifts down just as slowly and touches the floor ${landWhere} at ${land} s.`
    : `The ball leaves the hand at ${release} s, rises quickly in a low arc to its highest point at about head height at ${apex} s, and drops to hit the floor right of centre at ${land} s.`;
  const after = moon
    ? 'The ball rebounds in one slow, low, floating bounce and is still in the air as the clip ends. The thrower stands still, watching.'
    : 'The ball bounces twice, each bounce lower, then rolls slowly to the right and stops. The thrower lowers the arm and stands still.';
  return {
    video_style: THROW_STYLE,
    lighting: THROW_LIGHT,
    perspective_view: THROW_VIEW,
    subjects_lifecycle: THROW_SUBJECTS,
    init_frame_visual_description: THROW_INIT,
    events: [
      { event_index: 0, time_range_sec: `0 to ${release}`, event_description: 'The thrower swings the arm back and then forward in one smooth underhand motion, the ball still in the hand.', camera_motion: cam(`0 to ${release}`),
        contained_actions: [{ time_range_sec: `0 to ${release}`, action: `${S1} swings the right arm back and forward underhand, holding the ball.` }] },
      { event_index: 1, time_range_sec: `${release} to ${land}`, event_description: flight, camera_motion: cam(`${release} to ${land}`),
        contained_actions: [
          { time_range_sec: `${release} to ${apex}`, action: `${S2} leaves the hand and travels up and to the right to the top of its arc.` },
          { time_range_sec: `${apex} to ${land}`, action: `${S2} comes down to the right and touches the floor.` },
        ] },
      { event_index: 2, time_range_sec: `${land} to ${seconds}`, event_description: after, camera_motion: cam(`${land} to ${seconds}`),
        contained_actions: [{ time_range_sec: `${land} to ${seconds}`, action: `${S2} rebounds from the floor.` }] },
    ],
    quality,
  };
}

// Car reaches the block at `impact`; car keeps `keep` of its speed; block stops sliding at `stop`.
export function crashCaption({ impact, stop, seconds }) {
  return {
    video_style: 'Realistic footage from a locked-off tripod camera in one uninterrupted continuous shot, like a physics classroom demonstration.',
    lighting: 'Bright, even indoor light with soft shadows. A plain white wall and a pale wooden tabletop. Nothing else red or blue is in the scene.',
    perspective_view: 'Fixed side-on close view level with a long tabletop, perpendicular to the motion. The whole length of the table runs left to right across the frame.',
    subjects_lifecycle: [
      { subject_id: S1, display_name: 'Toy car', subject_attribute: 'A small bright red die-cast toy car with black wheels, the same size and colour throughout.' },
      { subject_id: S2, display_name: 'Block', subject_attribute: 'A bright blue wooden cube about the height of the car, the same size and colour throughout.' },
    ],
    init_frame_visual_description: 'A long pale wooden tabletop runs across the frame in front of a plain white wall. A small bright red toy car sits at the far left end of the table, pointing right. A bright blue wooden cube rests on the table just right of centre. The rest of the table is empty.',
    events: [
      { event_index: 0, time_range_sec: `0 to ${impact}`, event_description: `The red car rolls steadily to the right along the table at a constant speed, with nothing pushing it, and reaches the blue cube at exactly ${impact} s. The cube does not move yet.`, camera_motion: cam(`0 to ${impact}`),
        contained_actions: [{ time_range_sec: `0 to ${impact}`, action: `${S1} rolls right at constant speed from the left end of the table to the cube.` }] },
      { event_index: 1, time_range_sec: `${impact} to ${stop}`, event_description: `The car hits the cube at ${impact} s. The cube is knocked away to the right and slides along the table, slowing down, while the car carries on to the right at about a third of its earlier speed. The cube comes to rest near the right end of the table at ${stop} s.`, camera_motion: cam(`${impact} to ${stop}`),
        contained_actions: [
          { time_range_sec: `${impact} to ${stop}`, action: `${S2} slides to the right and slows to a stop.` },
          { time_range_sec: `${impact} to ${stop}`, action: `${S1} rolls on to the right much more slowly.` },
        ] },
      { event_index: 2, time_range_sec: `${stop} to ${seconds}`, event_description: 'Both the car and the cube are at rest on the table. Nothing moves.', camera_motion: cam(`${stop} to ${seconds}`),
        contained_actions: [{ time_range_sec: `${stop} to ${seconds}`, action: `${S1} and the cube stay still.` }] },
    ],
    quality,
  };
}
