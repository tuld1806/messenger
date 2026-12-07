# Kaggle CPU baseline v2 — implementation plan

Approved design: two generator workers on one Kaggle CPU notebook, uniquely marked messages, a five-second response deadline and a thirty-second observation horizon. Change tracked files only inside `load/`. Do not implement application patterns, alter `src/`, schema, API, pool size or business semantics. Update approved on 2026-12-07: the user requested removal of v1. Version 2 is now the only/default execution and report format; version-1 artifacts remain untouched and are rejected by current readers.

## Task 1: Evidence protocol and offline reconciliation

Implement fixed-width markers, payloads of exactly 128 Unicode codepoints / 163 UTF-8 bytes, bounded buffered evidence writers, global user partitioning, and offline reconciliation of attempts, responses, deliveries and a final DB snapshot. Preserve timeout results when late ACKs or DB persistence supply later evidence. Expected delivery includes all globally frozen peers for DB-persisted attempts. Detect business duplicates separately from duplicate deliveries. Test cross-worker joins, no ACK, late ACK, warmup, boundaries, malformed/truncated evidence, duplicates, missing worker artifacts and exact payload sizes before declaring complete.

## Task 2: External monitoring

Add one independent process-tree sampler and one tagged PostgreSQL observer using existing dependencies. Measure CPU/RSS per owned component, actual sampling intervals, CPU allocation and availability. Account for PostgreSQL descendants and label RSS double counting. Observe DB state, lock waiters and deadlock deltas without calling them pool wait, lock latency, event-loop lag or app retries. Missing mandatory process evidence is incomplete, not zero. Add focused tests.

## Task 3: Two-worker capture

Implement a standard-library coordinator with two spawned worker processes running Locust. Preserve global fixture indices/RNG seeds, total five-users/second spawn schedule, common monotonic phases, frozen room map and one response statistic per attempt. Worker callbacks capture receive time before validation/writing, preserve late ACK evidence, and record disconnect reasons. Keep sockets connected through every attempt's thirty-second horizon. Emit a managed-lifecycle capture-ready barrier for pre-shutdown DB verification. Test coordination/quality gates and a real short smoke.

## Task 4: CLI, notebook, lifecycle and reports

Wire version 2 through guarded CLI/prepare/verify/report/bootstrap paths. Remove v1 behavior and retain old artifacts as historical files only; CLI and reports support version 2 exclusively. Before shutdown take a DB snapshot and up to five seconds of sampled quiescence; release workers, gracefully stop app, then take final DB snapshot and reconcile. Track forced termination, completeness, correctness and generator qualification independently. Notebook runs two-worker smoke and a 100-user hot-room qualification (15s warmup, 30s measurement) before the existing eighteen-run matrix (60s warmup, 180s measurement). All v2 sends retain 5s deadline / 30s horizon. Stop before matrix when worker CPU >=90% for 10 consecutive measured seconds or scheduler lag p99 >=50ms, or capture is incomplete. Application timeouts/delivery misses remain results. Support new-workspace subset retries, never overwrite an existing run. Add tests under `load/tests/` and Vietnamese documentation.

## Integration contracts

See `v2-contract.md` beside this file. Implement with test-first focused cycles, independent review, and final Python/Node tooling tests. Run only a bounded local smoke; no full benchmark or Kaggle claim. Do not stage or commit unrelated pre-existing edits. No push is requested.
