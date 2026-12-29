import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Replica,
  checkConvergence,
  seededShuffle,
  replay,
} from '../src/index.js';

/**
 * Build a log with genuine concurrency: three replicas edit shared
 * entities while offline, syncing only occasionally, so the log holds
 * a mix of causal and concurrent writes to the same fields.
 */
function buildBusyLog() {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const tablet = new Replica('tablet');
  const replicas = [phone, laptop, tablet];

  phone.applyLocal('note-1', 'title', 'Trip plan');
  laptop.applyLocal('note-1', 'title', 'Holiday plan'); // concurrent with phone
  tablet.applyLocal('note-1', 'title', 'Vacation'); // concurrent with both
  phone.applyLocal('note-1', 'body', 'Book flights');
  laptop.applyLocal('note-2', 'title', 'Groceries');
  tablet.applyLocal('note-2', 'title', 'Shopping'); // concurrent
  phone.applyLocal('note-2', 'pinned', true);
  laptop.applyLocal('note-1', 'pinned', false);

  // Partial sync, then more edits that causally follow what was seen.
  laptop.receiveAll(phone.log);
  laptop.applyLocal('note-1', 'body', 'Book flights and hotel');
  tablet.receiveAll(laptop.log);
  tablet.applyLocal('note-1', 'title', 'Final plan');
  phone.applyLocal('note-1', 'title', 'Phone final'); // still concurrent

  const ops = new Map();
  for (const replica of replicas) {
    for (const op of replica.log) ops.set(op.id, op);
  }
  return [...ops.values()];
}

test('LWW: replicas converge under many seeded shuffles of the same ops', () => {
  const ops = buildBusyLog();
  const expected = replay(ops, { strategy: 'lww' });

  for (let seed = 1; seed <= 25; seed += 1) {
    const a = new Replica(`a-${seed}`);
    const b = new Replica(`b-${seed}`);
    a.receiveAll(seededShuffle(ops, seed));
    b.receiveAll(seededShuffle(ops, seed + 1000));
    assert.equal(checkConvergence(a, b), true, `seed ${seed}: replicas diverged`);
    assert.deepEqual(a.getState(), expected, `seed ${seed}: differs from replay`);
  }
});

test('LWW tiebreak is deterministic: same winner regardless of arrival order', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  // Same logical timestamp (clock sum 1): replicaId breaks the tie,
  // so 'phone' > 'laptop' wins on every replica.
  const a = phone.applyLocal('note-1', 'title', 'From phone');
  const b = laptop.applyLocal('note-1', 'title', 'From laptop');

  const first = new Replica('first');
  first.receiveAll([a, b]);
  const second = new Replica('second');
  second.receiveAll([b, a]);

  assert.equal(first.get('note-1', 'title'), 'From phone');
  assert.equal(second.get('note-1', 'title'), 'From phone');
  assert.equal(checkConvergence(first, second), true);
});

test('LWW respects causality: a later edit beats the edit it saw', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const draft = phone.applyLocal('note-1', 'title', 'Draft');
  laptop.receive(draft);
  // 'laptop' loses the alphabetical tiebreak, but its edit causally
  // follows the draft, so it must win everywhere.
  const final = laptop.applyLocal('note-1', 'title', 'Final');

  const replica = new Replica('observer');
  replica.receiveAll([final, draft]); // newest first
  assert.equal(replica.get('note-1', 'title'), 'Final');
});

test('an older op arriving late never overwrites a newer value', () => {
  const phone = new Replica('phone');
  const v1 = phone.applyLocal('note-1', 'title', 'v1');
  const v2 = phone.applyLocal('note-1', 'title', 'v2');
  const v3 = phone.applyLocal('note-1', 'title', 'v3');

  const replica = new Replica('observer');
  replica.receiveAll([v3, v1, v2]);
  assert.equal(replica.get('note-1', 'title'), 'v3');
});
