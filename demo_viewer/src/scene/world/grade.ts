/** The colour grade of the game for each biome, as numbers for a shader.
 *
 * The game grades with a volume profile per biome, `postfx_volumes/<biome>_RRP.asset`:
 * exposure of half a stop, white balance, saturation, contrast, a film curve with toe and
 * shoulder, and lift and gamma. With one saturation for all biomes the rest works on
 * each channel alone, where a fraction of two parabolas comes close: on average half of
 * one of 255 steps, and four at most. tests/unit/grade.test.ts has the values of the
 * game and its formulas, and compares. */

type Row = readonly [number, number, number];
/** a, b, c, d, e of (axx + bx + c) / (dxx + ex + 1), each for red, green, and blue. */
export type Grade = readonly [Row, Row, Row, Row, Row];
/** As the game has them, in the order of `BiomeBlend`. */
export const GAME_GRADES = {
  temperate: [[0.0475, 0.5844, 0.4615], [1.1934, 0.8185, 0.763], [0.0012, 0.0003, 0.0007], [0.2049, 0.6251, 0.5141], [0.317, 0.1963, 0.133]],
  arid: [[0.2651, 0.5083, 0.5548], [1.0344, 0.8184, 0.7692], [0.0007, 0.0003, 0.0003], [0.4332, 0.666, 0.6863], [0.1192, -0.06, -0.0655]],
  tundra: [[0.4857, 0.7475, 0.3866], [0.8316, 0.7583, 0.9356], [0.0005, 0.0004, 0.0006], [0.5213, 0.709, 0.4781], [0.2783, 0.3427, 0.2559]],
  arctic: [[0.7133, 0.2205, 0.4265], [0.6246, 0.928, 1.1161], [0.0004, 0.0007, 0.0007], [0.629, 0.3089, 0.5399], [0.416, 0.2959, 0.3817]],
  jungle: [[0.9029, 0.9248, 1.4428], [0.7554, 0.7477, 0.4219], [0.0004, 0.0003, 0.0001], [0.8502, 0.865, 1.117], [0.2499, 0.2538, 0.3564]],
} as const satisfies Record<string, Grade>;
export type BiomeName = keyof typeof GAME_GRADES;

/** The same brightness with only a share of the tint. */
const softer = (grade: Grade, share: number): Grade => grade.map(row => {
  const middle = (row[0] + row[1] + row[2]) / 3;
  return row.map(value => middle + (value - middle) * share);
}) as unknown as Grade;

/** The grades of the viewer. That of the temperate biome is made for grass that is greener
 * than the ground here: with all of its warm tint, meadows turn brown and the sky violet. */
export const GRADES: Readonly<Record<BiomeName, Grade>> = { ...GAME_GRADES, temperate: softer(GAME_GRADES.temperate, 0.25) };

export const SATURATION = 1.08;
/** From here on every biome is white. */
export const WHITE_LIGHT = 4;

const rows = Object.values(GRADES).flat();

/** `biomeGrade( light, blend )` is what the screen shows of a light, before the sRGB
 * step. For the blend see `BiomeBlend`. */
export const GRADE_GLSL = /* glsl */`
const vec3 GRADES[ ${rows.length} ] = vec3[ ${rows.length} ]( ${rows.map(row => `vec3( ${row.map(value => value.toFixed(4)).join(', ')} )`).join(', ')} );
vec3 biomeGrade( vec3 light, vec3 blend ) {
  vec3 x = clamp( mix( vec3( dot( light, vec3( 0.2126, 0.7152, 0.0722 ) ) ), light, ${SATURATION.toFixed(2)} ), 0.0, ${WHITE_LIGHT.toFixed(1)} );
  int one = 5 * int( blend.x + 0.5 ), two = 5 * int( blend.y + 0.5 );
  vec3 over = x * ( mix( GRADES[ one ], GRADES[ two ], blend.z ) * x + mix( GRADES[ one + 1 ], GRADES[ two + 1 ], blend.z ) ) + mix( GRADES[ one + 2 ], GRADES[ two + 2 ], blend.z );
  vec3 under = x * ( mix( GRADES[ one + 3 ], GRADES[ two + 3 ], blend.z ) * x + mix( GRADES[ one + 4 ], GRADES[ two + 4 ], blend.z ) ) + 1.0;
  return clamp( over / under, 0.0, 1.0 );
}
`;
