# Contributing

Thanks for your interest in sync-conflict-lab!

## Ground rules

- **Zero dependencies.** The library and its tests must run on a bare
  Node.js ≥ 18 install. Please don't add runtime or dev dependencies.
- **Determinism is a feature.** Anything that affects ordering or
  resolution must be a pure function of the operation set — never of
  arrival order, wall-clock time, or `Math.random()`. Use
  `createSeededRandom` / `seededShuffle` in tests and experiments.
- **Plain data in, plain data out.** Clocks, operations, and state stay
  JSON-serialisable so logs can be stored and shipped anywhere.

## Development

```sh
npm test          # node --test
npm run demo      # two offline devices edit a note, then sync
```

## Pull requests

1. Add or update tests for any behaviour change — especially a seeded
   shuffle/convergence test when touching ordering or resolution.
2. Keep the public API documented in the README in sync with
   `src/index.js`.
3. Make sure `npm test` and `npm run demo` pass on Node 18, 20, and 22
   (CI checks all three).

## Ideas welcome

New resolution strategies, tombstones/deletes, log compaction, and
visualisations of vector-clock history are all great first issues —
open one to discuss the design before building, so the determinism
guarantees stay intact.
