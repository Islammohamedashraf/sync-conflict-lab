import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Replica,
  syncReplicas,
  checkConvergence,
  seededShuffle,
} from '../src/index.js';

test('field-merge: concurrent edits to different fields both survive', () => {
  const phone = new Replica('phone', { strategy: 'field-merge' });
  const laptop = new Replica('laptop', { strategy: 'field-merge' });
  phone.applyLocal('note-1', 'title', 'Trip plan');
  laptop.applyLocal('note-1', 'body', 'Book flights');

  syncReplicas(phone, laptop);
  const expected = { 'note-1': { body: 'Book flights', title: 'Trip plan' } };
  assert.deepEqual(phone.getState(), expected);
  assert.deepEqual(laptop.getState(), expected);
});

test('field-merge: concurrent array edits union instead of overwriting', () => {
  const phone = new Replica('phone', { strategy: 'field-merge' });
  const laptop = new Replica('laptop', { strategy: 'field-merge' });
  const tablet = new Replica('tablet', { strategy: 'field-merge' });
  const ops = [
    phone.applyLocal('note-1', 'tags', ['travel']),
    laptop.applyLocal('note-1', 'tags', ['family', 'travel']),
    tablet.applyLocal('note-1', 'tags', ['budget']),
  ];

  // Every arrival order accumulates the full union.
  for (let seed = 1; seed <= 10; seed += 1) {
    const replica = new Replica(`r-${seed}`, { strategy: 'field-merge' });
    replica.receiveAll(seededShuffle(ops, seed));
    assert.deepEqual(replica.get('note-1', 'tags'), ['budget', 'family', 'travel']);
  }
});

test('field-merge: concurrent plain objects merge key by key', () => {
  const phone = new Replica('phone', { strategy: 'field-merge' });
  const laptop = new Replica('laptop', { strategy: 'field-merge' });
  phone.applyLocal('note-1', 'meta', { colour: 'blue' });
  laptop.applyLocal('note-1', 'meta', { pinned: true });

  syncReplicas(phone, laptop);
  assert.deepEqual(phone.get('note-1', 'meta'), { colour: 'blue', pinned: true });
  assert.equal(checkConvergence(phone, laptop), true);
});

test('field-merge: unmergeable concurrent values fall back to LWW', () => {
  const phone = new Replica('phone', { strategy: 'field-merge' });
  const laptop = new Replica('laptop', { strategy: 'field-merge' });
  phone.applyLocal('note-1', 'title', 'From phone');
  laptop.applyLocal('note-1', 'title', 'From laptop');

  syncReplicas(phone, laptop);
  assert.equal(phone.get('note-1', 'title'), 'From phone'); // tiebreak winner
  assert.equal(checkConvergence(phone, laptop), true);
});

test('manual: concurrent edits are kept as a conflict for a human', () => {
  const phone = new Replica('phone', { strategy: 'manual' });
  const laptop = new Replica('laptop', { strategy: 'manual' });
  phone.applyLocal('note-1', 'title', 'From phone');
  laptop.applyLocal('note-1', 'title', 'From laptop');

  syncReplicas(phone, laptop);
  for (const replica of [phone, laptop]) {
    assert.equal(replica.conflicts.length, 1);
    assert.deepEqual(
      [...replica.conflicts[0].values].sort(),
      ['From laptop', 'From phone'],
    );
    // Provisional value is the deterministic winner on both sides.
    assert.equal(replica.get('note-1', 'title'), 'From phone');
  }
});

test('manual: resolving a conflict wins everywhere after sync', () => {
  const phone = new Replica('phone', { strategy: 'manual' });
  const laptop = new Replica('laptop', { strategy: 'manual' });
  phone.applyLocal('note-1', 'title', 'From phone');
  laptop.applyLocal('note-1', 'title', 'From laptop');
  syncReplicas(phone, laptop);

  // A human picks (or writes) the resolution on the laptop.
  laptop.resolveConflict('note-1', 'title', 'Agreed title');
  assert.equal(laptop.conflicts.length, 0);

  syncReplicas(phone, laptop);
  assert.equal(phone.get('note-1', 'title'), 'Agreed title');
  assert.equal(laptop.get('note-1', 'title'), 'Agreed title');
  assert.equal(checkConvergence(phone, laptop), true);
});

test('unknown strategies are rejected', () => {
  assert.throws(() => new Replica('phone', { strategy: 'yolo' }), TypeError);
});
