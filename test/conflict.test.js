import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Replica, detectConflicts, syncReplicas } from '../src/index.js';

test('concurrent edits to the same field are detected as a conflict', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  // Both offline: neither has seen the other's edit.
  const a = phone.applyLocal('note-1', 'title', 'From phone');
  const b = laptop.applyLocal('note-1', 'title', 'From laptop');

  const conflicts = detectConflicts([a, b]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].entityId, 'note-1');
  assert.equal(conflicts[0].field, 'title');
  assert.deepEqual(conflicts[0].values.sort(), ['From laptop', 'From phone']);
});

test('concurrent edits to different fields are not a conflict', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const a = phone.applyLocal('note-1', 'title', 'Trip plan');
  const b = laptop.applyLocal('note-1', 'body', 'Book flights');
  assert.deepEqual(detectConflicts([a, b]), []);
});

test('causally ordered edits to the same field are not a conflict', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const a = phone.applyLocal('note-1', 'title', 'Draft');
  laptop.receive(a); // laptop sees the draft before editing
  const b = laptop.applyLocal('note-1', 'title', 'Final');
  assert.deepEqual(detectConflicts([a, b]), []);
});

test('concurrent writes of the same value are not a conflict', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const a = phone.applyLocal('note-1', 'pinned', true);
  const b = laptop.applyLocal('note-1', 'pinned', true);
  assert.deepEqual(detectConflicts([a, b]), []);
});

test('edits to different entities never conflict', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const a = phone.applyLocal('note-1', 'title', 'One');
  const b = laptop.applyLocal('note-2', 'title', 'Two');
  assert.deepEqual(detectConflicts([a, b]), []);
});

test('syncReplicas exchanges logs both ways and is idempotent', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  phone.applyLocal('note-1', 'title', 'Trip plan');
  laptop.applyLocal('note-1', 'body', 'Book flights');

  assert.deepEqual(syncReplicas(phone, laptop), { aReceived: 1, bReceived: 1 });
  assert.deepEqual(phone.getState(), laptop.getState());
  assert.deepEqual(phone.getState(), {
    'note-1': { body: 'Book flights', title: 'Trip plan' },
  });

  // A second sync transfers nothing new.
  assert.deepEqual(syncReplicas(phone, laptop), { aReceived: 0, bReceived: 0 });
  assert.equal(phone.log.length, 2);
  assert.equal(laptop.log.length, 2);
});

test('receiving the same op twice is a no-op', () => {
  const phone = new Replica('phone');
  const laptop = new Replica('laptop');
  const op = phone.applyLocal('note-1', 'title', 'Once');
  assert.equal(laptop.receive(op), true);
  assert.equal(laptop.receive(op), false);
  assert.equal(laptop.log.length, 1);
});
