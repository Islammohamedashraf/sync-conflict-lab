/**
 * Demo: two devices edit the same note while offline, then sync.
 *
 * Run with:  node examples/demo.mjs
 */
import {
  Replica,
  syncReplicas,
  detectConflicts,
  checkConvergence,
  replay,
} from '../src/index.js';

const show = (label, value) =>
  console.log(`${label}\n${JSON.stringify(value, null, 2)}\n`);

// --- Both devices start from the same synced note -------------------
const phone = new Replica('phone', { strategy: 'manual' });
const laptop = new Replica('laptop', { strategy: 'manual' });

phone.applyLocal('note-1', 'title', 'Trip plan');
phone.applyLocal('note-1', 'body', 'Book flights');
syncReplicas(phone, laptop);
show('After initial sync, both devices hold:', phone.getState());

// --- They go offline and edit the same field ------------------------
console.log('--- Both devices go offline and edit the title ---');
phone.applyLocal('note-1', 'title', 'Trip plan (phone)');
laptop.applyLocal('note-1', 'title', 'Trip plan (laptop)');
laptop.applyLocal('note-1', 'pinned', true); // different field: no conflict

show('Phone (offline):', phone.getState());
show('Laptop (offline):', laptop.getState());

// --- Connectivity returns: exchange operation logs ------------------
const allOps = [...phone.log, ...laptop.log.filter(
  (op) => !phone.log.some((known) => known.id === op.id),
)];
show('Conflicts detected in the combined log:', detectConflicts(allOps).map(
  ({ entityId, field, values }) => ({ entityId, field, values }),
));

syncReplicas(phone, laptop);
show('Phone after sync (provisional value, conflict kept):', phone.getState());
show('Conflicts waiting for a human:', phone.conflicts.map(
  ({ entityId, field, values }) => ({ entityId, field, values }),
));
console.log(`Replicas converged: ${checkConvergence(phone, laptop)}\n`);

// --- A human resolves it; the resolution syncs like any other op ----
laptop.resolveConflict('note-1', 'title', 'Trip plan (agreed)');
syncReplicas(phone, laptop);

show('Phone after resolution sync:', phone.getState());
show('Laptop after resolution sync:', laptop.getState());
console.log(`Replicas converged: ${checkConvergence(phone, laptop)}`);
console.log(
  `Replay of the full log matches live state: ${
    JSON.stringify(replay(phone.log, { strategy: 'manual' })) ===
    JSON.stringify(phone.getState())
  }`,
);
