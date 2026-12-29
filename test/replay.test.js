import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Replica,
  replay,
  seededShuffle,
  syncReplicas,
} from '../src/index.js';

function buildLog() {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  phone.applyLocal('note-1', 'title', 'Trip plan');
  laptop.applyLocal('note-1', 'title', 'Holiday plan');
  phone.applyLocal('note-1', 'body', 'Book flights');
  syncReplicas(phone, laptop);
  laptop.applyLocal('note-1', 'body', 'Book flights and hotel');
  phone.applyLocal('note-2', 'title', 'Groceries');

  const ops = new Map();
  for (const op of [...phone.log, ...laptop.log]) ops.set(op.id, op);
  return { ops: [...ops.values()], phone, laptop };
}

test('replay reproduces the live state of a synced replica', () => {
  const { ops, phone, laptop } = buildLog();
  syncReplicas(phone, laptop);
  assert.deepEqual(replay(ops), phone.getState());
  assert.deepEqual(replay(ops), laptop.getState());
});

test('replay is deterministic: input order does not matter', () => {
  const { ops } = buildLog();
  const expected = replay(ops);
  for (let seed = 1; seed <= 20; seed += 1) {
    assert.deepEqual(replay(seededShuffle(ops, seed)), expected, `seed ${seed}`);
  }
  // Byte-identical, not just deep-equal: key order is canonical too.
  assert.equal(
    JSON.stringify(replay(seededShuffle(ops, 42))),
    JSON.stringify(expected),
  );
});

test('replay of an empty log is an empty state', () => {
  assert.deepEqual(replay([]), {});
});

test('replay honours the chosen strategy', () => {
  const phone = new Replica('phone', { strategy: 'field-merge' });
  const laptop = new Replica('laptop', { strategy: 'field-merge' });
  const ops = [
    phone.applyLocal('note-1', 'tags', ['travel']),
    laptop.applyLocal('note-1', 'tags', ['family']),
  ];
  assert.deepEqual(replay(ops, { strategy: 'field-merge' }), {
    'note-1': { tags: ['family', 'travel'] },
  });
  // Under LWW one side wins outright (phone, by tiebreak).
  assert.deepEqual(replay(ops, { strategy: 'lww' }), {
    'note-1': { tags: ['travel'] },
  });
});

test('ops survive a JSON round-trip (log can be stored / shipped as JSON)', () => {
  const { ops } = buildLog();
  const revived = JSON.parse(JSON.stringify(ops));
  assert.deepEqual(replay(revived), replay(ops));
});
