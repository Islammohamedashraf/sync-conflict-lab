# sync-conflict-lab

[![CI](https://github.com/Islammohamedashraf/sync-conflict-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/Islammohamedashraf/sync-conflict-lab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An offline-first sync conflict **simulator and resolver** in plain
JavaScript: vector clocks, per-replica operation logs, conflict
detection, three resolution strategies, deterministic replay, and
convergence checks. Zero dependencies, ES modules, Node ≥ 18 (and any
modern browser).

Built as a laboratory: small enough to read in one sitting, strict
enough that its guarantees are covered by tests — including LWW
convergence under seeded shuffles of the same operation log.

## Why

Two devices edit the same note while offline. When they reconnect,
*something* has to decide what the note says now. That decision needs
to be the same on every device, no matter what order operations
arrive in — otherwise replicas silently diverge. This project
implements the classic machinery for that decision:

- **Vector clocks** tell you whether one edit happened *before*
  another, or whether they are **concurrent** (neither device had seen
  the other's edit — the only case that can truly conflict).
- An **operation log** per replica makes sync just "exchange logs";
  operations are plain JSON, so they can be stored or shipped anywhere.
- **Resolution strategies** decide concurrent writes to the same
  field, deterministically.

## Quick start

```sh
npm test        # run the test suite (node:test)
npm run demo    # two offline devices edit a note, then sync
```

```js
import { Replica, syncReplicas, checkConvergence } from 'sync-conflict-lab';

const phone = new Replica('phone');
const laptop = new Replica('laptop');

// Both offline, both edit the same field:
phone.applyLocal('note-1', 'title', 'From phone');
laptop.applyLocal('note-1', 'title', 'From laptop');

// Reconnect: exchange operation logs.
syncReplicas(phone, laptop);

phone.get('note-1', 'title');        // 'From phone' (deterministic winner)
checkConvergence(phone, laptop);     // true
```

## Concepts

### Vector clocks

A clock is a plain object, `{ [replicaId]: counter }`.

```js
import { createClock, incrementClock, mergeClocks, compareClocks } from 'sync-conflict-lab';

const a = incrementClock(createClock(), 'phone');   // { phone: 1 }
const b = incrementClock(createClock(), 'laptop');  // { laptop: 1 }

compareClocks(a, b);            // 'concurrent' — potential conflict
compareClocks(a, mergeClocks(a, b)); // 'before'
```

`compareClocks` returns `'before' | 'after' | 'concurrent' | 'equal'`.

### Operations and replicas

Each `applyLocal(entityId, field, value)` stamps an operation with the
replica's clock, appends it to the replica's log, and returns it for
transport. `receive(op)` applies a peer's operation idempotently —
duplicates are ignored — and merges the sender's clock, so the next
local edit causally follows everything seen so far.

### Resolution strategies

Chosen per replica: `new Replica('phone', { strategy: 'manual' })`.

| Strategy      | Concurrent writes to the same field |
|---------------|-------------------------------------|
| `lww` (default) | **Last-writer-wins**: the op with the larger logical timestamp (vector-clock sum) wins; ties break deterministically by replica id, then sequence. Causally later edits always beat the edits they saw, and the winner never depends on arrival order — so replicas holding the same ops converge. |
| `field-merge` | Different fields always both survive. Same-field values merge when possible: arrays union, plain objects merge key-by-key, numbers take the maximum. Unmergeable values (e.g. two different strings) fall back to LWW. |
| `manual` (keep-both) | Both candidates are recorded in `replica.conflicts` for a human; the provisional value is the deterministic LWW winner so every replica displays the same thing meanwhile. `resolveConflict(entityId, field, value)` writes the decision as a new op that causally follows both sides and wins everywhere it syncs. |

### Conflict detection, replay, convergence

```js
import { detectConflicts, replay, checkConvergence } from 'sync-conflict-lab';

detectConflicts(ops);   // [{ entityId, field, ops, values }, ...]
replay(ops);            // final state; input order does not matter
checkConvergence(a, b); // true when both replicas materialise equal state
```

`replay` applies ops in canonical order, so the same op *set* always
produces byte-identical state — handy for rebuilding state from a
stored log, debugging, and tests.

## API

| Export | Description |
|--------|-------------|
| `createClock()`, `incrementClock(clock, id)`, `mergeClocks(a, b)` | Vector-clock construction |
| `compareClocks(a, b)`, `areConcurrent(a, b)`, `clockSum(clock)` | Clock ordering |
| `createOperation({...})`, `compareOperations(a, b)`, `sortOperations(ops)` | Operations and their total (LWW) order |
| `detectConflicts(ops)` | Concurrent, differing writes to the same field |
| `mergeValues(current, op)` | Field-merge value combiner |
| `Replica` | `applyLocal`, `receive`, `receiveAll`, `get`, `getState`, `resolveConflict`, `log`, `clock`, `conflicts` |
| `syncReplicas(a, b)` | Exchange logs both ways; returns new-op counts |
| `replay(ops, { strategy })` | Deterministic replay of a log to final state |
| `checkConvergence(a, b)`, `statesEqual(a, b)` | Convergence checks |
| `createSeededRandom(seed)`, `seededShuffle(items, seed)` | Reproducible shuffles for experiments/tests |
| `STRATEGIES` | `['lww', 'field-merge', 'manual']` |

## Guarantees and limits

Guaranteed (and tested):

- Under **LWW**, any two replicas that have received the same set of
  operations hold identical state, regardless of delivery order.
- A causally later edit always wins over the edits it had seen.
- Receiving the same operation twice changes nothing.
- Replay of a log is deterministic and order-independent.

Deliberately out of scope (it's a lab, not a production CRDT): no
tombstones/deletes, no log compaction or garbage collection, no
schema migrations, no transport or persistence layer, and replica ids
must be unique. Field-merge object merging is shallow.

## Development

```sh
npm test       # node --test — clocks, conflicts, convergence, strategies, replay
npm run demo   # examples/demo.mjs
```

CI runs the tests and the demo on Node 18, 20, and 22. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## ملخص بالعربية

**sync-conflict-lab** مكتبة جافاسكريبت صغيرة بدون أي اعتماديات،
تحاكي وتحلّ تعارضات المزامنة في التطبيقات التي تعمل دون اتصال
(offline-first). عندما يعدّل جهازان نفس الحقل أثناء انقطاع الاتصال،
لا بد من قرار حتمي واحد يصل إليه كل جهاز مهما اختلف ترتيب وصول
العمليات، وإلا تباعدت النسخ بصمت.

توفّر المكتبة: **ساعات متجهة** (vector clocks) لتمييز التعديلات
المتزامنة فعلًا عن المتتابعة سببيًا، و**سجل عمليات** لكل نسخة
(replica) بصيغة JSON بسيطة، و**كشف التعارضات**، وثلاث استراتيجيات
للحل: «الأخير يفوز» (LWW) بكسر تعادل حتمي، و**دمج الحقول**
(field-merge) لاتحاد المصفوفات ودمج الكائنات، و**الاحتفاظ بالنسختين**
للحل اليدوي. كما توفّر **إعادة تشغيل حتمية** لسجل العمليات
و**فحص تقارب** النسخ، مع اختبارات تتحقق من التقارب تحت خلط عشوائي
مُبذَّر (seeded) لترتيب العمليات. جرّب: `npm test` و`npm run demo`.

## License

[MIT](LICENSE) © Islam Shaaban
