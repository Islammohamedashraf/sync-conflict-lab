import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createClock,
  incrementClock,
  mergeClocks,
  compareClocks,
  areConcurrent,
  clockSum,
  Replica,
} from '../src/index.js';

test('incrementClock bumps only the named replica and does not mutate', () => {
  const start = createClock();
  const next = incrementClock(start, 'phone');
  assert.deepEqual(start, {});
  assert.deepEqual(next, { phone: 1 });
  assert.deepEqual(incrementClock(next, 'phone'), { phone: 2 });
  assert.deepEqual(incrementClock(next, 'laptop'), { phone: 1, laptop: 1 });
});

test('mergeClocks takes the element-wise maximum', () => {
  assert.deepEqual(
    mergeClocks({ phone: 3, laptop: 1 }, { phone: 1, tablet: 2 }),
    { phone: 3, laptop: 1, tablet: 2 },
  );
  assert.deepEqual(mergeClocks({}, {}), {});
});

test('compareClocks: equal clocks (missing entries count as zero)', () => {
  assert.equal(compareClocks({}, {}), 'equal');
  assert.equal(compareClocks({ phone: 2 }, { phone: 2, laptop: 0 }), 'equal');
});

test('compareClocks: before / after follow causality', () => {
  const a = { phone: 1 };
  const b = { phone: 2 };
  const c = { phone: 2, laptop: 1 };
  assert.equal(compareClocks(a, b), 'before');
  assert.equal(compareClocks(b, a), 'after');
  assert.equal(compareClocks(a, c), 'before');
  assert.equal(compareClocks(c, a), 'after');
});

test('compareClocks: independent increments are concurrent', () => {
  const phone = incrementClock(createClock(), 'phone');
  const laptop = incrementClock(createClock(), 'laptop');
  assert.equal(compareClocks(phone, laptop), 'concurrent');
  assert.equal(compareClocks(laptop, phone), 'concurrent');
  assert.equal(areConcurrent(phone, laptop), true);
  // Each side ahead somewhere, even with shared history.
  assert.equal(compareClocks({ phone: 2, laptop: 1 }, { phone: 1, laptop: 2 }), 'concurrent');
});

test('a clock merged from a peer is after both parents', () => {
  const a = { phone: 2, laptop: 1 };
  const b = { phone: 1, laptop: 3 };
  const merged = mergeClocks(a, b);
  assert.equal(compareClocks(a, merged), 'before');
  assert.equal(compareClocks(b, merged), 'before');
});

test('clockSum adds all counters', () => {
  assert.equal(clockSum({}), 0);
  assert.equal(clockSum({ phone: 2, laptop: 3 }), 5);
});

test('receiving an op merges the sender clock into the replica', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const op = phone.applyLocal('note-1', 'title', 'Shopping');
  laptop.receive(op);
  assert.deepEqual(laptop.clock, { phone: 1 });
  const reply = laptop.applyLocal('note-1', 'title', 'Shopping list');
  // The reply causally follows the phone's op.
  assert.equal(compareClocks(op.clock, reply.clock), 'before');
});
