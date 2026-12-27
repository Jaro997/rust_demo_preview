import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GAME_GRADES, GRADES, SATURATION, WHITE_LIGHT, type BiomeName } from '../../src/scene/world/grade.ts';

type Vec = readonly [number, number, number];
interface Profile {
  readonly temperature: number; readonly tint: number; readonly contrast: number; readonly saturation: number;
  /** Red, green, blue, and the offset of all. */
  readonly lift: readonly number[]; readonly gamma: readonly number[];
  readonly toeStrength: number; readonly shoulderStrength: number; readonly shoulderLength: number;
}
const POST_EXPOSURE = 0.5, TOE_LENGTH = 0.2, SHOULDER_ANGLE = 1;

/** Assets/Content/Image Effects/postfx_volumes/<biome>_RRP.asset, read on 2026-12-26. */
const PROFILES: Record<BiomeName, Profile> = {
  temperate: { temperature: 9, tint: 0, contrast: 2, saturation: 6, lift: [0.998771, 0.993623, 1, 0.008893], gamma: [1, 0.895422, 0.881872, 0], toeStrength: 0.01, shoulderStrength: 0.4, shoulderLength: 1.5 },
  arid: { temperature: 1, tint: 0, contrast: 4, saturation: 10, lift: [1, 1, 1, 0.009074], gamma: [1, 0.920169, 0.906371, -0.009074], toeStrength: 0.01, shoulderStrength: 0.3, shoulderLength: 1.4 },
  tundra: { temperature: -2, tint: 0, contrast: 4, saturation: 8, lift: [1, 1, 1, 0.009074], gamma: [0.979824, 0.943885, 1, 0], toeStrength: 0.01, shoulderStrength: 0.4, shoulderLength: 1.8 },
  arctic: { temperature: -10, tint: 4, contrast: 4, saturation: 10, lift: [1, 1, 1, 0.008893], gamma: [0.898854, 1, 0.992293, 0.053357], toeStrength: 0.01, shoulderStrength: 0.4, shoulderLength: 2 },
  jungle: { temperature: 0, tint: 0, contrast: 4, saturation: 10, lift: [1, 1, 1, 0.009074], gamma: [1, 0.996708, 0.857904, -0.054446], toeStrength: 0, shoulderStrength: 0.4, shoulderLength: 1.5 },
};

const encode = (x: number): number => x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
const luma = ([r, g, b]: readonly number[]): number => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
const map3 = (work: (channel: number) => number): Vec => [work(0), work(1), work(2)];

const TO_LMS = [[0.390405, 0.549941, 0.00892632], [0.0708416, 0.963172, 0.00135775], [0.0231082, 0.128021, 0.936245]] as const;
const FROM_LMS = [[2.85847, -1.62879, -0.024891], [-0.210182, 1.1582, 0.000324281], [-0.041812, -0.118169, 1.06867]] as const;
const times = (matrix: readonly (readonly number[])[], v: readonly number[]): Vec => map3(k => matrix[k]!.reduce((sum, value, i) => sum + value * v[i]!, 0));

function whiteBalance(color: Vec, { temperature, tint }: Profile): Vec {
  const warm = temperature / 60, x = 0.31271 - warm * (warm < 0 ? 0.1 : 0.05), y = 2.87 * x - 3 * x * x - 0.27509507 + tint / 60 * 0.05;
  const X = x / y, Z = (1 - x - y) / y;
  const white = [0.7328 * X + 0.4296 - 0.1624 * Z, -0.7036 * X + 1.6975 + 0.0061 * Z, 0.003 * X + 0.0136 + 0.9834 * Z];
  const lms = times(TO_LMS, color);
  return times(FROM_LMS, map3(k => lms[k]! * [0.949237, 1.03542, 1.08728][k]! / white[k]!));
}

/** The film curve with toe, straight part, and shoulder. */
function filmCurve({ toeStrength, shoulderStrength, shoulderLength }: Profile): (x: number) => number {
  const toe = TOE_LENGTH ** 2.2 / 2, toeY = (1 - toeStrength) * toe, left = 1 - toeY, line = (1 - shoulderStrength) * left;
  const white = toe + left + 2 ** shoulderLength - 1;
  const x0 = toe / white, x1 = (toe + line) / white, y1 = toeY + line, slope = line / (x1 - x0);
  const overX = 2 * SHOULDER_ANGLE * shoulderLength, overY = 0.5 * SHOULDER_ANGLE * shoulderLength;
  const power = (px: number, py: number): (x: number) => number => {
    const b = slope * px / py, a = Math.log(py) - b * Math.log(px);
    return x => x > 0 ? Math.exp(a + b * Math.log(x)) : 0;
  };
  const low = power(x0, toeY), high = power(1 + overX - x1, 1 + overY - y1);
  const curve = (x: number): number => x < x0 ? low(x) : x < x1 ? toeY + (x - x0) * slope : 1 + overY - high(1 + overX - x);
  return x => Math.min(1, curve(x / white) / curve(1));
}

/** What the game shows of a light, from 0 to 1 on the screen, in its order. */
function game(light: Vec, profile: Profile): Vec {
  const balanced = whiteBalance(map3(k => light[k]! * 2 ** POST_EXPOSURE), profile), gray = luma(balanced), film = filmCurve(profile);
  const wheel = (values: readonly number[], base: number, k: number): number => values[k]! - luma(values) + values[3]! + base;
  return map3(k => {
    const vivid = Math.max(1e-8, gray + (balanced[k]! - gray) * (1 + profile.saturation / 100));
    const contrasted = (vivid / 0.18) ** (1 + profile.contrast / 100) * 0.18;
    return Math.min(1, Math.max(0, encode(film(contrasted)) + wheel(profile.lift, 0, k)) ** (1 / wheel(profile.gamma, 1, k)));
  });
}

/** The same steps as GRADE_GLSL, and the sRGB step after it. */
function viewer(light: Vec, name: BiomeName): Vec {
  const [a, b, c, d, e] = GAME_GRADES[name], gray = luma(light);
  return map3(k => {
    const v = Math.min(WHITE_LIGHT, Math.max(0, gray + (light[k]! - gray) * SATURATION));
    return encode(Math.min(1, Math.max(0, (v * (a[k]! * v + b[k]!) + c[k]!) / (v * (d[k]! * v + e[k]!) + 1))));
  });
}

test('every biome is graded as the game does it', () => {
  // Gray, wood, sky, grass, and snow.
  const hues: readonly Vec[] = [[1, 1, 1], [1, 0.6, 0.35], [0.3, 0.45, 0.9], [0.5, 0.8, 0.25], [0.8, 0.85, 1]];
  for (const name of Object.keys(PROFILES) as BiomeName[]) {
    let sum = 0, count = 0;
    for (const hue of hues) for (let light = 0; light < 40; light = light * 1.3 + 0.002) {
      const color = map3(k => hue[k]! * light), want = game(color, PROFILES[name]), got = viewer(color, name);
      for (let k = 0; k < 3; k++) {
        const apart = 255 * Math.abs(want[k]! - got[k]!);
        assert.ok(apart < 4.5, `${name} ${color.join()} channel ${k}: ${want[k]!} and ${got[k]!}`);
        sum += apart;
        count++;
      }
    }
    assert.ok(sum / count < 0.6, `${name} is ${sum / count} steps apart`);
  }
});

test('the temperate biome keeps the brightness of the game with less of its tint', () => {
  const spread = (row: Vec): number => Math.max(...row) - Math.min(...row), sum = (row: Vec): number => row[0] + row[1] + row[2];
  GRADES.temperate.forEach((row, i) => {
    const own = GAME_GRADES.temperate[i]!;
    assert.ok(Math.abs(sum(row) - sum(own)) < 1e-9);
    assert.ok(spread(row) < spread(own) / 2);
  });
  assert.equal(GRADES.arctic, GAME_GRADES.arctic);
});
