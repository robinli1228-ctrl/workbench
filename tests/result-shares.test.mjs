// Several roles' results share one continuation budget: short ones lend their room to long ones, nobody loses its equal share.
import test from 'node:test';
import assert from 'node:assert/strict';
import { packCoordinationResults, resultShares } from '../src/role-calls.mjs';

const child = (name, result, rest = {}) => ({ id: `c-${name}`, status: 'succeeded', runStatus: 'succeeded', outcome: 'passed', targetSnapshot: { name }, result, ...rest });

test('what short texts leave unused goes to the long ones, in equal parts', () => {
  assert.deepEqual(resultShares([8000, 300, 500, 200], 11000), [8000, 300, 500, 200], 'everything fits: nothing is cut');
  assert.deepEqual(resultShares([8000, 300, 8000], 6300), [3000, 300, 3000]);
  assert.deepEqual(resultShares([9000, 9000, 9000], 10), [3, 3, 4], 'all long: equal shares, the whole budget used');
  assert.deepEqual(resultShares([5, 5], 0), [0, 0]);
  assert.deepEqual(resultShares([5, 5], -40), [0, 0]);
  assert.deepEqual(resultShares([], 100), []);
});

test('no text ever gets less than its equal share, and the budget holds', () => {
  let seed = 7; const next = max => { seed = (seed * 48271) % 2147483647; return seed % max; };
  for (let round = 0; round < 500; round++) {
    const lengths = Array.from({ length: 1 + next(8) }, () => next(9000)), budget = next(20000), shares = resultShares(lengths, budget);
    assert.ok(shares.reduce((sum, share) => sum + share, 0) <= budget);
    shares.forEach((share, index) => assert.ok(share >= Math.min(lengths[index], Math.floor(budget / lengths.length)) && share <= lengths[index]));
    if (lengths.reduce((sum, length) => sum + length, 0) <= budget) assert.deepEqual(shares, lengths);
    else assert.equal(shares.reduce((sum, share) => sum + share, 0), budget, 'no room is left empty while a text is cut');
  }
});

test('one long report beside three short answers reaches the caller whole', () => {
  const report = `${'a'.repeat(4000)}MIDDLE${'b'.repeat(4000)}`;
  const text = packCoordinationResults([child('B', report), child('C', 'c'.repeat(300)), child('D', 'd'.repeat(500)), child('E', '')], 12000);
  assert.ok(text.includes(report), 'nothing is cut out of its middle');
  assert.ok(text.includes('c'.repeat(300)) && text.includes('d'.repeat(500)) && text.length <= 12000);

  const both = packCoordinationResults([child('B', 'x'.repeat(30000)), child('C', 'short'), child('D', 'y'.repeat(30000))], 12000);
  assert.ok(both.length <= 12000 && both.includes('short') && both.includes('c-D'), 'several long ones are still cut, and each keeps its heading');
  const kept = [...both].filter(c => c === 'x').length, other = [...both].filter(c => c === 'y').length;
  assert.ok(Math.abs(kept - other) <= 1 && kept > 5000);
});
