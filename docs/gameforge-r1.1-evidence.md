# R1.1 Durable Verify evidence — partial

## Production fail-first result

- Immutable baseline [3b24ab0](https://github.com/1998x-stack/GameForge/commit/3b24ab09384dbdcdfd69ee82e3b746ba9857577c).
- [Real production recovery job 153795266055](https://github.com/1998x-stack/GameForge/actions/runs/49903070655/job/153795266055), UTC 2026-12-16.
- Project 4144e250-9636-4c86-a17d-11af5b3a2568, run 161437e0-9950-4de3-ae5c-8d5e7b04f50c, build ce3cc99e-6f0c-42ad-8c2c-e48297c56099.
- Source SHA-256 f9a38d91d98864fbea14b35a7b2e84a2b6f773af02420867bed99795b8a1b56a; original deadline 2026-12-16T21:04:20.757Z.
- 20:59:20.9002575 persisted testing dispatch; 20:59:20.9159974 actual SIGKILL before container launch; 20:59:21.5885609 restart testing, running=false, zero model calls; 21:00:51.8241326 same run still testing, running=false; 21:00:51.9042060 assertion DURABLE_VERIFY_NOT_RECOVERED, exit 1.
- This is real production service and browser evidence at the dispatch boundary, not a killed running Docker container. The test remains a failing independent gate until automatic recovery succeeds.

## Local SQLite scheduling slice

- Node v22.16.0 (Linux x64), SQLite 3.49.1 through node:sqlite. Experimental API: deployment Node version and persistent-volume locking still require validation.
- Test-first new module import failure (missing implementation), then 8/8 store tests passed. Combined R1.0 and R1.1 Node tests 20/20 passed, typecheck and lint passed.
- 100 iterations with two real child processes claiming the same project: one winner and one committed planning transition each, duplicate stale commit rejected. This is a store-level test with synthetic evidence identifiers, **not** 100 production game verification runs.
- Actual killed claim worker, same job and deadline recovered after lease expiry, epoch increment and stale completion rejection. Also command replay/payload conflict, active-run uniqueness, cancellation fencing, shared cap consistency, strict transitions and rollback on invalid evidence.
- SQLite is not wired into the existing production Forge yet. Independent production Worker, service-private snapshots/artifacts, trusted API command integration, unified approvals, shared sandbox resource limits, 100 full recovery trials and rollback remain open. No paid model call, no accepted product release.

Reproduction: `node --test scripts/forge-job-store.test.mjs`, `npm test` (Linux dependencies). Do not treat the store unit tests as the production gate.
