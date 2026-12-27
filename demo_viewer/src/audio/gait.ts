// The steps of the third-person movements of the game: which movement shows at a speed,
// and when its feet touch the ground. The numbers are those of the game's files: the
// `Walk`, `Swim`, and `Crouch` states of the player animator and the `LeftFoot` and
// `RightFoot` events of its clips.

export type Foot = 'left' | 'right';

/** Seconds of a clip and the moments at which a foot comes down. */
export interface FootTimes {
  readonly seconds: number;
  readonly downs: readonly (readonly [at: number, foot: Foot])[];
}

const times = (seconds: number, left: readonly number[], right: readonly number[]): FootTimes => ({
  seconds,
  downs: [...left.map(at => [at, 'left'] as const), ...right.map(at => [at, 'right'] as const)].sort((a, b) => a[0] - b[0]),
});

/** Foot-down times by the name of the clip. */
export const FOOT_TIMES = {
  '3p_jog_N': times(0.733, [0.2492], [0.6016]),
  '3p_jog_NE': times(0.733, [0.3061], [0.6479]),
  '3p_jog_E': times(0.733, [0.6693], [0.2314]),
  '3p_jog_SE': times(0.667, [0.2524], [0.5566]),
  '3p_jog_S': times(0.667, [0.2574], [0.585]),
  '3p_jog_SW': times(0.667, [0.2686], [0.5858]),
  '3p_jog_W': times(0.733, [0.2706], [0.6621]),
  '3p_jog_NW': times(0.733, [0.2563], [0.5838]),
  '3p_sprint': times(0.533, [0.1684], [0.4366]),
  '3p_walk_N': times(0.867, [0.2258], [0.7174]),
  '3p_walk_NE': times(0.867, [0.2986], [0.67]),
  '3p_walk_E': times(0.867, [0.4297], [0.0291]),
  '3p_walk_SE': times(0.867, [0.2039], [0.6591]),
  '3p_walk_S': times(0.867, [0.1711], [0.6737]),
  '3p_walk_SW': times(0.867, [0.2074], [0.7064]),
  '3p_walk_W': times(0.867, [0.1821], [0.6336]),
  '3p_walk_NW': times(0.867, [0.2331], [0.681]),
  '3p_swim_N': times(2, [0.0992], [0.6364, 1.1405]),
  '3p_swim_treadWater': times(1.267, [0.2565], [1.0573]),
  '3p_swim_treadWater_N': times(1.267, [0.649, 1.2667], [0.335, 0.9728]),
  '3p_swim_treadWater_E': times(1.267, [1.0388], [0.3193]),
  '3p_swim_treadWater_S': times(1.267, [0.4292, 1.0887], [0.1466, 0.6961]),
  '3p_swim_treadWater_W': times(1.267, [0.1518, 0.7171], [0.4606, 1.0364]),
} as const satisfies Record<string, FootTimes>;

export type StepClip = keyof typeof FOOT_TIMES;

interface Pose { readonly forward: number; readonly right: number; readonly speed: number; readonly clip: StepClip | null; readonly seconds: number }

const pose = (forward: number, right: number, speed: number, clip: StepClip | null): Pose =>
  ({ forward, right, speed, clip, seconds: (clip ? FOOT_TIMES[clip].seconds : 1) / speed });

/** Eight directions around the middle. */
function ring(clip: string, straight: number, slanted: number, speed: number): Pose[] {
  const at: [string, number, number][] = [
    ['N', straight, 0], ['NE', slanted, slanted], ['E', 0, straight], ['SE', -slanted, slanted],
    ['S', -straight, 0], ['SW', -slanted, -slanted], ['W', 0, -straight], ['NW', slanted, -slanted],
  ];
  return at.map(([name, forward, right]) => pose(forward, right, speed, `${clip}_${name}` as StepClip));
}

const JOG = [
  pose(0, 0, 1, null), ...ring('3p_jog', 2.7, 1.9, 1), ...ring('3p_jog', 1.7, 1.2, 0.75),
  pose(5, 0, 1, '3p_sprint'), pose(3.84, 0.03, 1.2, '3p_jog_N'),
];
const RELAXED = [pose(0, 0, 0.6, null), ...ring('3p_walk', 1, 1, 1)];
const SWIM = [
  pose(0, 0, 1, '3p_swim_treadWater'), pose(-0.75, 0, 1, '3p_swim_treadWater_S'), pose(0.75, 0, 1, '3p_swim_treadWater_N'),
  pose(0, -0.5, 1, '3p_swim_treadWater_W'), pose(0, 0.5, 1, '3p_swim_treadWater_E'), pose(1.4, 0, 1, '3p_swim_N'),
];

export type GaitName = 'jog' | 'relaxed' | 'swim';
const GAITS: Readonly<Record<GaitName, readonly Pose[]>> = { jog: JOG, relaxed: RELAXED, swim: SWIM };

/** Weight of a difference in direction next to one in length. */
const DIRECTION = 2;

/** Angle and length of each pair of poses, worked out once. */
interface Band { readonly along: number; readonly turn: number; readonly mean: number; readonly size: number }
const lengthOf = ({ forward, right }: Pose): number => Math.hypot(forward, right);
const BANDS = new Map<readonly Pose[], readonly Band[][]>(Object.values(GAITS).map(poses => [poses, poses.map(from => poses.map(to => {
  const own = lengthOf(from), other = lengthOf(to), mean = (own + other) / 2;
  const along = mean === 0 ? 0 : (other - own) / mean;
  const turn = own === 0 || other === 0 ? 0 : DIRECTION * Math.atan2(from.forward * to.right - from.right * to.forward, from.forward * to.forward + from.right * to.right);
  return { along, turn, mean, size: along * along + turn * turn };
}))]));

export interface Stride {
  /** Seconds of one full cycle with both feet. */
  seconds: number;
  /** The movement that shows most, or null for standing still. */
  clip: StepClip | null;
  /** How much of the movements show steps, from 0 to 1. */
  share: number;
}

/** The movement at a speed forwards and to the right, in metres per second. The engine
 * blends the clips in bands between each two of them, and plays the blend in the
 * weighted mean of their lengths. */
export function strideAt(gait: GaitName, forward: number, right: number, out: Stride): Stride {
  const poses = GAITS[gait], bands = BANDS.get(poses)!;
  const length = Math.hypot(forward, right);
  let sum = 0, seconds = 0, most = 0, share = 0;
  out.clip = null;
  for (let i = 0; i < poses.length; i++) {
    const own = poses[i], ownLength = lengthOf(own);
    const angle = length === 0 || ownLength === 0 ? 0 : DIRECTION * Math.atan2(own.forward * right - own.right * forward, own.forward * forward + own.right * right);
    let weight = 1;
    for (let j = 0; j < poses.length && weight > 0; j++) {
      const band = bands[i][j];
      if (j === i || band.mean === 0 || band.size === 0) continue;
      weight = Math.min(weight, 1 - ((length - ownLength) / band.mean * band.along + (band.turn === 0 ? 0 : angle * band.turn)) / band.size);
    }
    if (weight <= 0) continue;
    sum += weight;
    seconds += weight * own.seconds;
    if (!own.clip) continue;
    share += weight;
    if (weight > most) { most = weight; out.clip = own.clip; }
  }
  out.seconds = sum > 0 ? seconds / sum : 1;
  out.share = sum > 0 ? share / sum : 0;
  return out;
}
