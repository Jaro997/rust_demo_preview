// What the picture shows of the players, the camera, and the world.

import type { EyesNames, PlayerLabelToggles, ViewToggles } from '../../viewTypes.ts';
import { DISTANCE_DEFAULTS } from '../../utils.ts';
import type { ViewerSettings } from '../settings.ts';
import { inGraphics, inView, levels, NEEDS_RUST, own, STANDARD } from './make.ts';
import type { RowValue, SettingRow, SliderControl } from './types.ts';

const withView = (settings: ViewerSettings, change: Partial<ViewToggles>): ViewerSettings => ({ ...settings, view: { ...settings.view, ...change } });
const withLabels = (settings: ViewerSettings, change: Partial<PlayerLabelToggles>): ViewerSettings => ({ ...settings, labels: { ...settings.labels, ...change } });

// ---------------------- levels that write two values ----------------------

type Items = 'none' | 'belt' | 'clothing' | 'both';
const ITEMS: Readonly<Record<Items, Pick<PlayerLabelToggles, 'playerBelt' | 'playerGear'>>> = {
  none: { playerBelt: false, playerGear: false }, belt: { playerBelt: true, playerGear: false },
  clothing: { playerBelt: false, playerGear: true }, both: { playerBelt: true, playerGear: true },
};
const items = ({ labels: { playerBelt, playerGear } }: ViewerSettings): Items => playerBelt ? playerGear ? 'both' : 'belt' : playerGear ? 'clothing' : 'none';

type Walls = 'off' | 'names' | 'bodies';
const walls = ({ view, wallNames }: ViewerSettings): Walls => view.overlayPlayers ? 'bodies' : wallNames ? 'names' : 'off';

type Models = 'rust' | 'clan' | 'grey';
const models = ({ view: { realPlayers, clan } }: ViewerSettings): Models => realPlayers ? 'rust' : clan ? 'clan' : 'grey';

type Terrain = 'full' | 'grey' | 'off';
const terrain = ({ view: { terrainMesh, terrainTexture } }: ViewerSettings): Terrain => !terrainMesh ? 'off' : terrainTexture ? 'full' : 'grey';

/** The level of `Info in the picture` that the rows for names and items make together,
 * whether they show now or not. */
function infoMix(settings: ViewerSettings): 'names' | 'items' | 'own' {
  if (!settings.labels.showPlayerLabels) return 'own';
  const shown = items(settings);
  return shown === 'none' ? 'names' : shown === 'both' ? 'items' : 'own';
}

function setInfo(settings: ViewerSettings, value: RowValue): ViewerSettings {
  if (value !== 'names' && value !== 'items') return { ...settings, infoHidden: value === 'nothing' };
  return { ...withLabels(settings, { showPlayerLabels: true, ...ITEMS[value === 'items' ? 'both' : 'none'] }), infoHidden: false };
}

// ---------------------- why a row has no effect ----------------------

const HIDDEN = 'Player info is hidden. Press I to show it.';
const needsPlayers = ({ view, infoHidden }: ViewerSettings): string | null =>
  !view.showPlayers ? 'Turn on Players first.' : infoHidden ? HIDDEN : null;
const needsNames = (settings: ViewerSettings): string | null =>
  needsPlayers(settings) ?? (settings.labels.showPlayerLabels ? null : 'Turn on Player names first.');

const DISTANCE = { kind: 'slider', min: 0, max: DISTANCE_DEFAULTS.max, unit: ' m', scale: 'metres' } as const satisfies SliderControl;
const SWITCH = { kind: 'switch' } as const;

const ROWS: readonly Omit<SettingRow, 'tab'>[] = [
  {
    id: 'info', label: 'Player info', help: 'How much the picture tells you about players. I switches to Nothing and back.', words: 'info in the picture, hud, overlay, hide names', quick: 6, command: 'info',
    control: { kind: 'levels', levels: [['nothing', 'Nothing'], ['names', 'Names'], ['items', 'Names and items', 'Items']] },
    stores: ['infoHidden'],
    get: settings => settings.infoHidden ? 'nothing' : infoMix(settings),
    set: setInfo,
    base: () => null,
    off: { get: settings => settings.infoHidden, set: (settings, infoHidden) => ({ ...settings, infoHidden }) },
  },
  {
    id: 'names', group: 'Players', label: 'Player names', help: 'Names over players. Farther players show as small squares.', words: 'names, nametags, labels, hud',
    control: SWITCH, needs: needsPlayers,
    stores: ['labels.showPlayerLabels'],
    get: ({ labels }) => labels.showPlayerLabels,
    set: (settings, value) => withLabels(settings, { showPlayerLabels: value === true }),
    base: () => STANDARD.labels.showPlayerLabels,
  },
  {
    id: 'eyesNames', label: 'Names in player view', help: 'Whose names and squares you see in player view. In Rust you see only your team.', words: 'team, clan, enemies, spectate', quick: 7,
    control: levels<EyesNames>(['group', 'all', 'none'], { group: ['His clan or team', 'Clan'], all: ['Everybody', 'All'], none: ['Nobody', 'None'] }),
    needs: needsNames, ...own('eyesNames'),
  },
  {
    id: 'nameItems', label: 'Items next to names', help: 'What each player carries, next to the name.', words: 'inventory, gear, weapon, belt, clothing',
    control: levels<Items>(['none', 'belt', 'clothing', 'both'], { none: 'None', belt: 'Belt', clothing: 'Clothing', both: ['Belt and clothing', 'Both'] }),
    needs: needsNames,
    stores: ['labels.playerBelt', 'labels.playerGear'],
    get: items,
    set: (settings, value) => withLabels(settings, ITEMS[value as Items]),
    base: () => items(STANDARD),
  },
  {
    id: 'nameDistance', label: 'Names up to', help: 'Farther players show as a square in the colour of their clan.', words: 'name distance, label distance', preview: true,
    control: DISTANCE, needs: needsNames, ...own('nameDistance'),
    // A name is never cut off by the distance of the small squares.
    set: (settings, value) => ({ ...settings, nameDistance: Number(value), dotDistance: Math.max(settings.dotDistance, Number(value)) }),
  },
  {
    id: 'dotDistance', label: 'Squares up to', help: 'Never less than "Names up to". One moves the other.', words: 'player dots, markers, dot distance', preview: true,
    control: DISTANCE, needs: needsNames, ...own('dotDistance'),
    set: (settings, value) => ({ ...settings, dotDistance: Number(value), nameDistance: Math.min(settings.nameDistance, Number(value)) }),
  },
  {
    id: 'walls', label: 'Through walls', help: 'What you see of players behind walls.', words: 'see players through walls, xray, esp, wallhack', quick: 8, command: 'walls',
    control: levels<Walls>(['off', 'names', 'bodies'], { off: 'Off', names: 'Names', bodies: ['Names and bodies', 'Bodies'] }),
    needs: needsPlayers,
    stores: ['view.overlayPlayers', 'wallNames'],
    get: walls,
    set: (settings, value) => ({ ...withView(settings, { overlayPlayers: value === 'bodies' }), wallNames: value !== 'off' }),
    base: () => walls(STANDARD),
  },
  {
    id: 'lookLines', label: 'View directions', help: 'A straight line from the eyes to the wall that a player looks at.', words: 'where players look, view lines, aim, xray', command: 'look-lines',
    control: SWITCH, needs: needsPlayers, ...inView('lookLines'),
  },
  {
    id: 'playerModels', label: 'Player models', help: 'Rust shows clothes, weapons, and movements. Simple is faster.', words: 'realistic players, bodies, clan colours, skins',
    control: levels<Models>(['rust', 'clan', 'grey'], { rust: 'Rust', clan: ['Simple, clan colours', 'Colour'], grey: ['Simple, grey', 'Grey'] }),
    needs: ({ view }, { gameFiles }) => !view.showPlayers ? 'Turn on Players first.' : view.realPlayers && !gameFiles ? NEEDS_RUST : null,
    stores: ['view.realPlayers', 'view.clan'],
    get: models,
    set: (settings, value) => withView(settings, { realPlayers: value === 'rust', clan: value !== 'grey' }),
    base: () => models(STANDARD),
  },
  {
    id: 'fov', group: 'Camera', label: 'Field of view', help: 'How wide the camera sees.', words: 'fov, zoom, graphics.fov', quick: 5, preview: true,
    control: { kind: 'slider', min: 30, max: 120, unit: '°', scale: 'linear' }, ...own('fov'),
  },
  {
    id: 'hands', label: 'Weapon in player view', help: 'Hands, weapon, and sight when you look through the eyes of a player.', words: 'viewmodel, hands, scope',
    control: SWITCH, cost: 'graphics card low',
    needs: ({ view }, { gameFiles }) => !gameFiles ? NEEDS_RUST : view.realPlayers ? null : 'Set Player models to Rust first.',
    ...inGraphics('hands'),
  },
  {
    id: 'players', group: 'Shown in the scene', label: 'Players', help: 'Off hides all players and their names.', words: 'hide, show',
    control: SWITCH, ...inView('showPlayers'),
  },
  {
    id: 'smoothMovement', label: 'Smooth movement', help: 'Off: everything jumps from one recorded place to the next.', words: 'interpolation, tick',
    control: SWITCH, ...inView('smoothMovement'),
  },
  {
    id: 'buildings', label: 'Buildings', help: 'Walls, floors, and roofs of bases.', words: 'base, hide, show',
    control: SWITCH, ...inView('showBuildings'),
  },
  {
    id: 'doors', label: 'Doors and locks', help: 'Also hatches, gates, and locks.', words: 'hatch, code lock, gate, hide, show',
    control: SWITCH, ...inView('showDoors'),
  },
  {
    id: 'deployables', label: 'Deployables', help: 'Boxes, furnaces, beds, turrets, and more.', words: 'box, turret, hide, show',
    control: SWITCH, ...inView('showDeployables'),
  },
  {
    id: 'vehicles', label: 'Vehicles and loot', help: 'Cars, helicopters, boats, loot, and other objects.', words: 'car, heli, prefabs, hide, show',
    control: SWITCH, ...inView('showPrefabs'),
  },
  {
    id: 'wires', label: 'Wires and pipes', help: 'Electricity, water, and industrial pipes.', words: 'electric, industrial, hide, show',
    control: SWITCH, ...inView('showWiresPipes'),
  },
  {
    id: 'objectNames', label: 'Names of objects', help: 'A name on every object. Only for a close look.', words: 'names of all objects, prefab names, debug',
    control: SWITCH, needs: ({ infoHidden }) => infoHidden ? HIDDEN : null, ...inView('labels'),
  },
  {
    id: 'earlyBases', label: 'Whole bases at once', help: 'A server sends a base in pieces over the first seconds. On shows it complete at once.', words: 'bases from the start, early',
    control: SWITCH, ...inView('earlyBases'),
  },
  {
    id: 'terrain', label: 'Terrain', help: 'Grey has no grass and no water.', words: 'ground, map, terrain colours',
    control: levels<Terrain>(['full', 'grey', 'off'], { full: 'Full', grey: ['Plain grey', 'Grey'], off: 'Off' }),
    stores: ['view.terrainMesh', 'view.terrainTexture'],
    get: terrain,
    set: (settings, value) => withView(settings, { terrainMesh: value !== 'off', terrainTexture: value !== 'grey' }),
    base: () => terrain(STANDARD),
  },
  {
    id: 'terrainGrid', label: 'Terrain grid', help: 'Lines of the ground. Needs Terrain.', words: 'wireframe, mesh',
    control: SWITCH, needs: ({ view }) => view.terrainMesh ? null : 'Turn on Terrain first.', ...inView('terrainWireframe'),
  },
];

export const VIEW_ROWS: readonly SettingRow[] = ROWS.map(row => ({ ...row, tab: 'view' }));
