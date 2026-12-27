/** Milliseconds after the break at which the first piece lands. The game lets them fall by
 * its physics, so this is an estimate: a fall from 1 m. One is enough, because the game
 * keeps 1 s between two of these sounds within 15 m. */
export const LANDS_MS = 450;

const FOLDER = 'assets/bundled/prefabs/fx/building/';
const BY_GRADE = ['thatch', 'wood', 'stone', 'metal_sheet', 'fort_metal'] as const;
const BY_MATERIAL: Readonly<Record<string, string>> = { wood: 'wood', metal: 'metal_sheet', rock: 'stone', stones: 'stone', concrete: 'stone' };
/** These end with an effect of their own that the demo has. */
const OWN_END = /(^|\/)(rocket|mlrs|grenade|explosive|survey|fireball|debris|player|bee|drone|40mm|[^/]*(copter|corpse))[^/]*$/;

/** Short names of the building blocks. */
const BLOCK = /^(foundation(\.triangle|\.steps)?|floor(\.triangle)?(\.frame)?|wall(\.half|\.low|\.doorway|\.window|\.frame)?|roof(\.triangle)?|ramp|block\.stair\.[a-z.]+)$/;

/** The effect of a block that gets a better grade. */
export function upgradeEffect(grade: number): string | null {
  const kind = [null, 'wood', 'stone', 'metal', 'toptier'][grade];
  return kind ? `assets/bundled/prefabs/fx/build/promote_${kind}.prefab` : null;
}

/** The effect that the game plays where a piece of an entity lands: by the grade of a
 * building block, or by what the entity is made of. Takes the short name of the prefab. */
export function pieceEffect(prefab: string, grade: number | null, materials: readonly string[]): string | null {
  if (OWN_END.test(prefab)) return null;
  // The game leaves out a grade of 0, which is twigs.
  const kind = grade !== null || BLOCK.test(prefab) ? BY_GRADE[grade ?? 0] : BY_MATERIAL[materials.find(material => material in BY_MATERIAL) ?? ''];
  return kind ? `${FOLDER}${kind}_gib.prefab` : null;
}
