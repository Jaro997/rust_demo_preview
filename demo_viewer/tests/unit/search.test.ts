import assert from 'node:assert/strict';
import test from 'node:test';
import { matchPlayer, parseSearch } from '../../src/state/search.ts';

const ID = '76561190001242167';
const match = (query: string, name = 'Mirelli'): string | null => matchPlayer(parseSearch(query), name, ID);

test('a player is found by name, Steam ID, a part of it, and the profile link', () => {
  assert.equal(match(' mire '), 'name');
  assert.equal(match(ID), 'id');
  assert.equal(match('42167'), 'id');
  for (const link of [`https://steamcommunity.com/profiles/${ID}`, `steamcommunity.com/profiles/${ID}/?l=german`]) assert.equal(match(link), 'id', link);
});

test('digits that every Steam ID has find names only', () => {
  for (const query of ['1', '76', '2167', '76561', '7656119']) assert.equal(match(query), null, query);
  assert.equal(match('76', 'Player 76'), 'name');
});

test('a link with a custom name holds no Steam ID', () => {
  assert.equal(match('https://steamcommunity.com/id/mirelli'), null);
  assert.equal(parseSearch('https://steamcommunity.com/id/mirelli').linkWithoutId, true);
  assert.equal(parseSearch(`https://steamcommunity.com/profiles/${ID}`).linkWithoutId, false);
});
