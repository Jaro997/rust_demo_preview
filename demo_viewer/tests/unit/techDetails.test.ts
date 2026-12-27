import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainProblem, technicalDetails, technicalText } from '../../src/state/techDetails.ts';
import type { Manifest } from '../../src/replay/types.ts';

// The notes and gaps of a real converted demo.
const REAL_NOTES = [
  'Entity patches merge supplied component fields; a BasePlayer packet that omits inventory, metabolism, or model state clears it.',
  'PlayerTick observations are not bound to a player by the decoder; state binds them through the header local-client ID.',
  'Removal modes are raw; no death, destruction, or disconnect reason is inferred.',
  'Ownership property observations=1526216; repeats are retained.',
  'Inventory container RPC observations=31067; state binds container roles by UID.',
  'Unknown prefab observations=0; at most 4096 distinct IDs are retained.',
  'Vehicle and projectile components decode as full values from the pinned serializer. Explosion fuse timing, DieselEngine.startedByPlayerId identity, and BaseVehicle mount-point presence are unverified.',
  'Entity messages carry a reserved prefix word; its meaning is unverified.',
  'Unsupported field names exceed 128; further names are not retained.',
  'Coverage remains incomplete: required features are unverified (parent-local coordinate space, key lock code).',
  'Header checksum algorithm and map identity are unverified; raw hexadecimal checksum retained.',
];
const manifest = (coverage: Partial<Manifest['coverage']> = {}): Manifest => ({
  durationMs: 61_000,
  producer: { version: '0.1.0', schemaRevision: 'abc', prefabCatalogRevision: null, itemCatalogRevision: null },
  map: { name: 'Procedural Map', sizeMetres: 5000, seed: 7, checksum: 'unverified:8aff' },
  coverage: {
    packets: [{ rawType: 1, count: 1200, status: 'supported' }, { rawType: 2, count: 34, status: 'unknown' }],
    unknownPrefabIds: [], unsupportedFields: ['BaseEntity.field4'], warnings: REAL_NOTES,
    gaps: [{ kind: 'metabolism', fromMs: 2, toMs: 60_000, detail: 'domain rules are unverified' }],
    ...coverage,
  },
}) as unknown as Manifest;

test('an ordinary demo has no problems', () => {
  const { facts, format, problems } = technicalDetails(manifest(), [], false);
  assert.deepEqual(problems, []);
  assert.deepEqual(facts, [['Map checksum', '8aff'], ['Skipped records', 'None'], ['Unknown objects', 'None'], ['Made with', 'Version 0.1.0']]);
  assert.equal(format.length, REAL_NOTES.length + 3);
  assert.equal(format[0], 'Packets: 1,234 of 2 types, 1 of them not read.');
});

test('skipped records, unknown objects, new sentences, and the page itself are problems', () => {
  const broken = manifest({
    gaps: [{ kind: 'decodeFailure', fromMs: 5_000, toMs: 9_000, detail: 'skipped' }],
    unknownPrefabIds: [11, 12],
    warnings: [...REAL_NOTES, 'A sentence of a later version.', 'Approximate terrain: the map file was not found.'],
  });
  const { facts, problems } = technicalDetails(broken, ['proxy: No model. (3)', 'door-hinge: Not verified.'], false);
  assert.equal(problems.length, 4);
  assert.equal(problems[0], 'Some records between 0:05 and 0:09 could not be read: skipped');
  assert.deepEqual(problems.slice(2), ['A sentence of a later version.', 'proxy: No model. (3)']);
  assert.deepEqual(facts.at(-1), ['Terrain', 'The map file was not found.']);
  const text = technicalText(broken, 'a.dem', [], false);
  for (const part of ['File: a.dem', 'size 5000, seed 7', 'Unknown prefab IDs: 11, 12', REAL_NOTES[2]!]) assert.ok(text.includes(part), part);
});

test('the page explains wire boxes in plain words', () => {
  assert.equal(plainProblem('proxy: Unknown prefab metadata. (63)'), '63 objects are shown as a wire box: unknown object.');
  assert.equal(plainProblem('proxy: Prefab/grade/skin combination is unresolved.'), '1 object is shown as a wire box: no model for this skin or grade.');
  assert.equal(plainProblem('proxy: Something new. (2)'), 'proxy: Something new. (2)');
});

test('a demo that is still loading claims nothing yet', () => {
  assert.deepEqual(technicalDetails(manifest(), [], true).facts.slice(1, 3), [['Skipped records', 'Still loading'], ['Unknown objects', 'Still loading']]);
  const text = technicalText(manifest(), 'a.dem', [], true);
  assert.ok(text.includes('Still loading the demo.') && !text.includes('No problems found.'));
});

test('an uncertain recorder is a problem but no gap', () => {
  const { facts, problems } = technicalDetails(manifest({ gaps: [{ kind: 'recorderBinding', fromMs: 0, toMs: 9_000, detail: 'two recorders' }], unknownPrefabIds: [5] }), [], false);
  assert.deepEqual(facts[1], ['Skipped records', 'None']);
  assert.deepEqual(problems, ['two recorders (0:00 to 0:09)', '1 kind of object in this demo is unknown, without a name and a model.']);
});
