/**
 * sync-conflict-lab
 *
 * A zero-dependency laboratory for offline-first sync conflicts:
 * vector clocks, per-replica operation logs, conflict detection, and
 * three resolution strategies (last-writer-wins, field-merge, and
 * keep-both/manual), plus deterministic replay and convergence checks.
 *
 * Design notes
 * ------------
 * - A vector clock is a plain object: `{ [replicaId]: counter }`.
 * - An operation is a plain, JSON-serialisable object, so a log can be
 *   stored, shipped over any transport, and replayed anywhere.
 * - LWW ordering uses a *logical* timestamp (the sum of the op's vector
 *   clock) with a deterministic tiebreak (replicaId, then seq, then id).
 *   Because the winner is the maximum under a total order that does not
 *   depend on arrival order, replicas that have seen the same ops
 *   converge to the same state no matter what order the ops arrived in.
 *   A causally later op always has a larger clock sum than the op it
 *   follows, so causality is respected without trusting wall clocks.
 * - This is a teaching / prototyping tool, not a production CRDT:
 *   there are no tombstones, no compaction, and no schema migrations.
 */

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

function assertNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
}

/** Deep-clone a JSON-shaped value. */
export function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/** Deterministic JSON stringify (object keys sorted recursively). */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(',')}}`;
}

/** Structural equality for JSON-shaped values. */
export function deepEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

/**
 * mulberry32: a tiny seeded PRNG, handy for reproducible shuffles in
 * experiments and tests. Not suitable for cryptography.
 */
export function createSeededRandom(seed = 1) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Return a shuffled copy of `items` using a seeded PRNG. */
export function seededShuffle(items, seed = 1) {
  const random = createSeededRandom(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* ------------------------------------------------------------------ */
/* Vector clocks                                                       */
/* ------------------------------------------------------------------ */

/** Create an empty vector clock. */
export function createClock() {
  return {};
}

/** Return a new clock with `replicaId`'s counter incremented by one. */
export function incrementClock(clock, replicaId) {
  assertNonEmptyString(replicaId, 'replicaId');
  return { ...clock, [replicaId]: (clock[replicaId] ?? 0) + 1 };
}

/** Return the element-wise maximum of two clocks (their least upper bound). */
export function mergeClocks(a, b) {
  const merged = { ...a };
  for (const [replicaId, counter] of Object.entries(b)) {
    merged[replicaId] = Math.max(merged[replicaId] ?? 0, counter);
  }
  return merged;
}

/**
 * Compare two vector clocks.
 *
 * @returns {'before'|'after'|'concurrent'|'equal'}
 *   - 'before'     every counter in `a` is <= `b`, and at least one is <
 *   - 'after'      the mirror image
 *   - 'equal'      identical counters (missing entries count as 0)
 *   - 'concurrent' each clock is ahead of the other somewhere: neither
 *                  happened-before the other, i.e. a potential conflict
 */
export function compareClocks(a, b) {
  let aLess = false;
  let bLess = false;
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const id of ids) {
    const av = a[id] ?? 0;
    const bv = b[id] ?? 0;
    if (av < bv) aLess = true;
    if (bv < av) bLess = true;
  }
  if (aLess && bLess) return 'concurrent';
  if (aLess) return 'before';
  if (bLess) return 'after';
  return 'equal';
}

/** True when the two clocks are concurrent (neither happened first). */
export function areConcurrent(a, b) {
  return compareClocks(a, b) === 'concurrent';
}

/** Sum of all counters — used as a logical (Lamport-style) timestamp. */
export function clockSum(clock) {
  return Object.values(clock).reduce((total, n) => total + n, 0);
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

/**
 * Create an operation: one field assignment on one entity, stamped with
 * the writer's vector clock *after* incrementing it.
 *
 * `seq` is the writer's own counter, so `id` (`replicaId:seq`) is
 * globally unique as long as replica ids are unique.
 */
export function createOperation({ replicaId, seq, clock, entityId, field, value }) {
  assertNonEmptyString(replicaId, 'replicaId');
  assertNonEmptyString(entityId, 'entityId');
  assertNonEmptyString(field, 'field');
  if (!Number.isInteger(seq) || seq < 1) {
    throw new TypeError('seq must be a positive integer');
  }
  return {
    id: `${replicaId}:${seq}`,
    replicaId,
    seq,
    clock: { ...clock },
    entityId,
    field,
    value: clone(value),
  };
}

/**
 * The total order used for last-writer-wins and canonical replay:
 * logical timestamp first, then replicaId, seq, and id as deterministic
 * tiebreaks. Returns a negative number when `a` orders before `b`.
 */
export function compareOperations(a, b) {
  const byTime = clockSum(a.clock) - clockSum(b.clock);
  if (byTime !== 0) return byTime;
  if (a.replicaId !== b.replicaId) return a.replicaId < b.replicaId ? -1 : 1;
  if (a.seq !== b.seq) return a.seq - b.seq;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Return a copy of `ops` in canonical (deterministic) order. */
export function sortOperations(ops) {
  return [...ops].sort(compareOperations);
}

/* ------------------------------------------------------------------ */
/* Conflict detection                                                  */
/* ------------------------------------------------------------------ */

/**
 * Find conflicts in an op log: pairs of operations that write different
 * values to the same field of the same entity with concurrent clocks.
 * Concurrent writes of the *same* value are not conflicts — the
 * replicas already agree.
 *
 * @returns {Array<{entityId: string, field: string, ops: object[], values: any[]}>}
 */
export function detectConflicts(ops) {
  const byField = new Map();
  for (const op of ops) {
    const key = `${op.entityId}\u0000${op.field}`;
    if (!byField.has(key)) byField.set(key, []);
    byField.get(key).push(op);
  }

  const conflicts = [];
  for (const group of byField.values()) {
    const ordered = sortOperations(group);
    for (let i = 0; i < ordered.length; i += 1) {
      for (let j = i + 1; j < ordered.length; j += 1) {
        const a = ordered[i];
        const b = ordered[j];
        if (areConcurrent(a.clock, b.clock) && !deepEqual(a.value, b.value)) {
          conflicts.push({
            entityId: a.entityId,
            field: a.field,
            ops: [a, b],
            values: [clone(a.value), clone(b.value)],
          });
        }
      }
    }
  }
  return conflicts;
}

/* ------------------------------------------------------------------ */
/* Resolution strategies                                               */
/* ------------------------------------------------------------------ */

export const STRATEGIES = Object.freeze(['lww', 'field-merge', 'manual']);

function assertStrategy(strategy) {
  if (!STRATEGIES.includes(strategy)) {
    throw new TypeError(
      `strategy must be one of: ${STRATEGIES.join(', ')} (got ${JSON.stringify(strategy)})`,
    );
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Merge two concurrent values for the field-merge strategy.
 * Returns `{ merged: true, value }` when the values can be combined,
 * or `{ merged: false }` when they cannot (caller falls back to LWW).
 *
 * Rules:
 * - equal values            -> that value
 * - arrays                  -> union, de-duplicated, canonically sorted
 *                              (order-independent: replicas converge)
 * - plain objects           -> shallow merge; on a shared key with
 *                              different values, the value from the op
 *                              that wins LWW ordering is kept
 * - numbers                 -> the maximum (e.g. a high-water mark,
 *                              order-independent)
 * - anything else           -> not mergeable
 *
 * `current` is `{ value, op }`: the field's current (possibly already
 * merged) value plus the op that stamps it. Merging against the
 * current value — not the stamp op's original value — is what makes
 * repeated array/number merges accumulate instead of losing data.
 */
export function mergeValues(current, incomingOp) {
  const a = current.value;
  const b = incomingOp.value;

  if (deepEqual(a, b)) return { merged: true, value: clone(a) };

  if (Array.isArray(a) && Array.isArray(b)) {
    const seen = new Map();
    for (const item of [...a, ...b]) seen.set(stableStringify(item), item);
    const value = [...seen.entries()]
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([, item]) => clone(item));
    return { merged: true, value };
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    const winner = compareOperations(current.op, incomingOp) >= 0 ? a : b;
    const loser = winner === a ? b : a;
    const value = {};
    for (const key of [...Object.keys(loser), ...Object.keys(winner)].sort()) {
      value[key] = clone(key in winner ? winner[key] : loser[key]);
    }
    return { merged: true, value };
  }

  if (typeof a === 'number' && typeof b === 'number') {
    return { merged: true, value: Math.max(a, b) };
  }

  return { merged: false };
}

/* ------------------------------------------------------------------ */
/* Replica                                                             */
/* ------------------------------------------------------------------ */

/**
 * One replica (a device, a browser tab, a server node...). It owns a
 * vector clock, an append-only operation log, and the materialised
 * state derived from that log under a resolution strategy.
 */
export class Replica {
  /**
   * @param {string} id unique replica id, e.g. 'phone' or 'laptop'
   * @param {{strategy?: 'lww'|'field-merge'|'manual'}} [options]
   */
  constructor(id, { strategy = 'lww' } = {}) {
    assertNonEmptyString(id, 'replica id');
    assertStrategy(strategy);
    this.id = id;
    this.strategy = strategy;
    this.clock = createClock();
    /** @type {object[]} append-only operation log, in arrival order */
    this.log = [];
    /** Conflicts kept for manual resolution (strategy: 'manual'). */
    this.conflicts = [];
    this._seen = new Set();
    // entityId -> Map(field -> { value, op }) where `op` is the winning
    // (or, after a merge, the later-ordered) operation for that field.
    this._fields = new Map();
  }

  /**
   * Write a field locally. Stamps a new operation, appends it to the
   * log, applies it, and returns it so it can be sent to peers.
   */
  applyLocal(entityId, field, value) {
    this.clock = incrementClock(this.clock, this.id);
    const op = createOperation({
      replicaId: this.id,
      seq: this.clock[this.id],
      clock: this.clock,
      entityId,
      field,
      value,
    });
    this._ingest(op);
    return op;
  }

  /**
   * Apply an operation received from a peer. Idempotent: receiving the
   * same op twice is a no-op. Returns true when the op was new.
   */
  receive(op) {
    if (this._seen.has(op.id)) return false;
    this.clock = mergeClocks(this.clock, op.clock);
    this._ingest(op);
    return true;
  }

  /** Receive many ops; returns how many were new. */
  receiveAll(ops) {
    let accepted = 0;
    for (const op of ops) if (this.receive(op)) accepted += 1;
    return accepted;
  }

  /** Current value of one field, or undefined when unset. */
  get(entityId, field) {
    const entry = this._fields.get(entityId)?.get(field);
    return entry ? clone(entry.value) : undefined;
  }

  /**
   * The materialised state as a plain nested object:
   * `{ [entityId]: { [field]: value } }`, keys in sorted order so two
   * converged replicas produce byte-identical JSON.
   */
  getState() {
    const state = {};
    for (const entityId of [...this._fields.keys()].sort()) {
      state[entityId] = {};
      const fields = this._fields.get(entityId);
      for (const field of [...fields.keys()].sort()) {
        state[entityId][field] = clone(fields.get(field).value);
      }
    }
    return state;
  }

  /**
   * Resolve a kept-both conflict by writing the chosen value as a new
   * local operation. Because the local clock has merged both sides,
   * the resolution causally follows the conflicting ops and wins
   * everywhere it syncs. Returns the resolution operation.
   */
  resolveConflict(entityId, field, value) {
    this.conflicts = this.conflicts.filter(
      (c) => !(c.entityId === entityId && c.field === field),
    );
    return this.applyLocal(entityId, field, value);
  }

  _ingest(op) {
    this._seen.add(op.id);
    this.log.push(op);

    if (!this._fields.has(op.entityId)) this._fields.set(op.entityId, new Map());
    const fields = this._fields.get(op.entityId);
    const current = fields.get(op.field);

    if (!current) {
      fields.set(op.field, { value: clone(op.value), op });
      return;
    }

    const relation = compareClocks(op.clock, current.op.clock);

    // Causally older (or a re-delivery of an equal-clock write): the
    // current value already reflects newer information. Under LWW
    // ordering an equal-clock op can still win the tiebreak, which is
    // handled by the concurrent branch below.
    if (relation === 'before') return;

    if (relation === 'after') {
      fields.set(op.field, { value: clone(op.value), op });
      return;
    }

    // Concurrent (or equal-clock) writes to the same field.
    if (deepEqual(current.value, op.value)) {
      // Replicas agree; keep the later-ordered op as the field's stamp.
      if (compareOperations(op, current.op) > 0) {
        fields.set(op.field, { value: clone(op.value), op });
      }
      return;
    }

    if (this.strategy === 'field-merge') {
      const result = mergeValues(current, op);
      if (result.merged) {
        const stamp = compareOperations(op, current.op) > 0 ? op : current.op;
        fields.set(op.field, { value: result.value, op: stamp });
        return;
      }
      // Not mergeable: fall through to deterministic LWW.
    }

    if (this.strategy === 'manual') {
      // Keep both candidates for a human. The provisional value is the
      // deterministic LWW winner so every replica shows the same thing
      // while waiting; `conflicts` records what needs a decision.
      const already = this.conflicts.some(
        (c) =>
          c.entityId === op.entityId &&
          c.field === op.field &&
          c.ops.some((o) => o.id === op.id) &&
          c.ops.some((o) => o.id === current.op.id),
      );
      if (!already) {
        const ops = sortOperations([current.op, op]);
        this.conflicts.push({
          entityId: op.entityId,
          field: op.field,
          ops,
          values: ops.map((o) => clone(o.value)),
        });
      }
    }

    // 'lww', 'manual' (provisional), and unmergeable 'field-merge':
    // the maximum under the total order wins, regardless of arrival.
    if (compareOperations(op, current.op) > 0) {
      fields.set(op.field, { value: clone(op.value), op });
    }
  }
}

/**
 * Exchange operation logs between two replicas (both directions).
 * Returns how many new ops each side accepted.
 */
export function syncReplicas(a, b) {
  const aLog = [...a.log];
  const bLog = [...b.log];
  return { aReceived: a.receiveAll(bLog), bReceived: b.receiveAll(aLog) };
}

/* ------------------------------------------------------------------ */
/* Replay & convergence                                                */
/* ------------------------------------------------------------------ */

/**
 * Deterministically replay an op log to its final state. Ops are
 * applied in canonical order, so the result depends only on the set of
 * ops — never on the order they were stored or delivered in.
 *
 * @param {object[]} ops
 * @param {{strategy?: 'lww'|'field-merge'|'manual'}} [options]
 * @returns {object} materialised state, same shape as Replica#getState
 */
export function replay(ops, { strategy = 'lww' } = {}) {
  const replica = new Replica('__replay__', { strategy });
  replica.receiveAll(sortOperations(ops));
  return replica.getState();
}

/** True when two materialised states are structurally identical. */
export function statesEqual(a, b) {
  return deepEqual(a, b);
}

/**
 * Convergence check: true when both replicas materialise the same
 * state. (Their logs may differ in arrival order — that is the point.)
 */
export function checkConvergence(a, b) {
  return statesEqual(a.getState(), b.getState());
}
