import type * as THREE from 'three';

/** Building parts overlap in the same plane, and the last surface drawn wins. The
 * renderer's own order follows object ids, so the picture would depend on which
 * model happened to load first. These orders follow what is drawn instead. */

/** A number that depends only on the text (32-bit FNV-1a). */
export function contentOrder(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

/** Give a material or geometry its place in the draw order. */
export function setDrawOrder(target: { userData: Record<string, unknown> }, content: string): void {
  target.userData.drawOrder = contentOrder(content);
}

const orderOf = (target: { userData: Record<string, unknown> } | null): number => (target?.userData.drawOrder as number | undefined) ?? -1;

/** Every material has an id; the type declarations leave it out. */
const idOf = (material: THREE.Material): number => (material as THREE.Material & { id: number }).id;

const shaderOrders = new WeakMap<THREE.Material, number>();

/** A number for the shader of a material. Changing the shader is the dearest step
 * between two draws, because it sets every uniform again. The number stays as it is
 * when a texture arrives, so that no surface changes its place. */
function shaderOrder(material: THREE.Material): number {
  let order = shaderOrders.get(material);
  if (order === undefined) shaderOrders.set(material, order = contentOrder(shaderText(material)));
  return order;
}

/** Text that is equal for materials that use the same shader. */
export function shaderText(material: THREE.Material): string {
  const maps = Object.entries(material).filter(([, value]) => (value as THREE.Texture | null)?.isTexture).map(([name]) => name);
  const { side, alphaTest, alphaToCoverage, transparent, vertexColors, defines, normalMap } = material as THREE.Material & { defines?: unknown; normalMap?: THREE.Texture | null };
  return JSON.stringify([
    material.type, maps, side, alphaTest > 0, alphaToCoverage, transparent, vertexColors, defines, material.customProgramCacheKey(),
    // A normal map of two channels gets a shader of its own.
    normalMap?.format,
  ]);
}

export const sameShader = (a: THREE.Material, b: THREE.Material): boolean => a === b || shaderOrder(a) === shaderOrder(b);

/** By shader, and then by what the material shows. */
function compareMaterials(a: THREE.Material, b: THREE.Material): number {
  return a === b ? 0 : shaderOrder(a) - shaderOrder(b) || orderOf(a) - orderOf(b) || idOf(a) - idOf(b);
}

/** The order of `compareOpaque` for meshes at the same place. */
export function compareSurfaces(a: THREE.Mesh, b: THREE.Mesh): number {
  return a.renderOrder - b.renderOrder || compareMaterials(a.material as THREE.Material, b.material as THREE.Material) || orderOf(a.geometry) - orderOf(b.geometry) || a.id - b.id;
}

type Item = Pick<THREE.RenderItem, 'groupOrder' | 'renderOrder' | 'z' | 'id' | 'material' | 'geometry'>;

/** Opaque surfaces: grouped by shader and material, then from front to back. */
export function compareOpaque(a: Item, b: Item): number {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder ||
    compareMaterials(a.material, b.material) ||
    a.z - b.z || orderOf(a.geometry) - orderOf(b.geometry) || a.id - b.id;
}

/** Blended surfaces: from back to front. */
export function compareBlended(a: Item, b: Item): number {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || b.z - a.z || orderOf(a.geometry) - orderOf(b.geometry) || a.id - b.id;
}
