import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHEET_WIDTH, Shelves, type Cell } from '../../src/scene/labelSheet.ts';

const overlap = (a: Cell, b: Cell): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('pictures of labels never overlap, and stay inside the sheet', () => {
  const shelves = new Shelves(512, 1024), cells: Cell[] = [];
  const sizes = [[10, 10], [130, 48], [512, 204], [300, 50], [SHEET_WIDTH, 48], [64, 48], [65, 47]];
  for (let i = 0; i < 40; i++) {
    const cell = shelves.take(sizes[i % sizes.length][0], sizes[i % sizes.length][1]);
    if (cell) cells.push(cell);
    // Some leave again, and others take their place.
    if (i % 5 === 4) shelves.give(cells.splice(i % cells.length, 1)[0]);
  }
  assert.ok(cells.length > 15);
  for (const cell of cells) assert.ok(cell.x >= 0 && cell.x + cell.width <= SHEET_WIDTH && cell.y + cell.height <= 512);
  for (let i = 0; i < cells.length; i++) for (let j = 0; j < i; j++) assert.ok(!overlap(cells[i], cells[j]));
});

test('a full sheet begins anew with twice the height, up to its limit', () => {
  const shelves = new Shelves(64, 128);
  assert.ok(shelves.take(SHEET_WIDTH, 60));
  assert.equal(shelves.take(10, 60), undefined);
  assert.equal(shelves.take(SHEET_WIDTH + 1, 10), undefined, 'wider than the sheet');
  shelves.restart();
  assert.equal(shelves.height, 128);
  assert.ok(shelves.take(SHEET_WIDTH, 60) && shelves.take(10, 60));
  shelves.restart();
  assert.equal(shelves.height, 128);
});

test('a place that was given back is used again', () => {
  const shelves = new Shelves(64, 64);
  const first = shelves.take(SHEET_WIDTH, 64)!;
  assert.equal(shelves.take(64, 64), undefined);
  shelves.give(first);
  assert.equal(shelves.take(64, 64)!.x, 0);
  assert.equal(shelves.take(64, 64)!.x, 64);
});
