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

## Opt-in production pilot

- Node 22.16+ independent worker, SQLite schema v2, explicit private persistent volume, content-addressed input manifests including pinned image, release SHA, contract and seed.
- Real existing packager and isolated verifier; private artifact writes followed by a fenced SQLite commit. Existing legacy mode remains default; durable-owned projects reject legacy mutations/approval.
- Local checks: typecheck and lint passed; 21/21 combined Node logic tests and 2/2 independent-worker real packager tests passed. The latter exercise live-input change and frozen-snapshot tamper rejection, and do not claim Docker verification.
- Deployment pilot requires the same absolute AI_GAME_DURABLE_ROOT (service-private, outside application tree, mode 0700), AI_GAME_DURABLE_VERIFY=1, AI_GAME_RELEASE_SHA (exact deployed commit), pinned AI_GAME_SANDBOX_IMAGE, and shared working directory for web and npm run forge:worker. Do not enable by default before acceptance.
- Extended production gate interrupts both processes at the same pre-container dispatch boundary; requires same run, build, deadline, zero model calls, one passed report, higher epoch, real approval endpoint identity checks, idempotence, and previous accepted preview/download during a subsequent queued run. CI execution, not local packager tests, is required to substantiate these assertions.
- Still partial: 100 full production recovery trials, interruption during running Docker and other durable boundaries, p95 recovery latency, shared quota across legacy/manual/agent modes, orphan reconciliation, migration/rollback, complete evidence integrity matrix, and paid-operation uncertainty handling remain unverified or unimplemented. No paid model call or product release authorized/executed.

## First real pilot recovery result — partial, gate failed

- Commit f735e098a4722af2531e7821e0a71319f7819fe2, [job 153813713274](https://github.com/1998x-stack/GameForge/actions/runs/49908184318/job/153813713274).
- UTC 2026-12-16 21:25:08.258 testing checkpoint; 21:25:08.278 SIGKILL web and independent worker before container dispatch; 21:25:09.265 same run after restart; 21:25:40.361 real pinned-Docker report passed and awaiting-approval, zero model calls. Elapsed interruption-to-recovery ~32.08 s (single observation, not p95). Same run 32ed669b-9489-4af8-b79f-de64364ffc33, build 9d7cbccc-1e31-4dfd-b88c-58a6f8927d96, report 8a93a9b8-3e87-46c6-9b71-d1616e0cb186. All original recovery assertions passed.
- Gate subsequently failed: legacy POST game-loop endpoint returned 403 instead of expected 409. Existing legacy strict origin comparison differs from Forge canonical host comparison. No security policy or approval assertion is relaxed: test switches to canonical localhost and requires 409 with the explicit durable ownership denial, plus a separate missing-capability 403. This adjustment is a hypothesis to verify in CI; prior failed gate remains failed.

## Corrected production recovery gate — PASS for one boundary, stage remains partial

- Commit [25903f2](https://github.com/1998x-stack/GameForge/commit/25903f2686f91351386588b2fe7fe1601995dd96); [successful recovery job 153817331679](https://github.com/1998x-stack/GameForge/actions/runs/49909178719/job/153817331679). Its ordinary Verify run 49909178621 also passed quality, browser-smoke and sandbox-isolation.
- UTC 2026-12-16 21:30:44.6258338 testing checkpoint; 21:30:44.6472971 actual SIGKILL of web and independent worker before container launch; 21:30:45.7789514 original run discovered after restart; 21:31:17.4014555 awaiting-approval with passing real isolated report, zero model calls. Elapsed interruption-to-recovery 32.7541584 s, not p95.
- Project af53fe39-2064-4272-8fb8-d819a38deba7, run d16df884-2362-4c7a-b988-c9447822f7f0, build ebb6a5e3-0a5f-4d7b-9cce-309282b0d326, report e50a3d49-a081-48fc-be16-5eddcf853acf; original deadline 2026-12-16T21:35:44.386Z; source digest unchanged.
- At 21:31:17.6259160 durable-approval-verified; incorrect candidate, old approval entry, unauthorized request and stale approval rejected, idempotent approval and preserved accepted preview/prior download validated, new run 3452587a-4375-4ce4-965c-586efb2d9573 queued. Approval exercised by the test, not a real product release decision.
- This is one passing full production gate (and an earlier successful recovery followed by a failed approval test). The 100 full randomized interruption trials, p95, interruption of a running container, global resource limits and rollback remain required before R1.1 acceptance. Do not enable the pilot globally or advance dependent R1.3.

## Running-container interruption — new real RED, scoped dispatch fix candidate

- [Commit d16ba1f](https://github.com/1998x-stack/GameForge/commit/d16ba1fa530336681ca65ac8effcaa36c9af9e56), [job 153931350995](https://github.com/1998x-stack/GameForge/actions/runs/49941759676/job/153931350995), UTC 2026-12-17. Project 7c454676-a6f2-4380-8db1-bce98a0494a1, run 290e9c9b-304d-402a-833a-c69f5b0ac24d. 00:31:35.893 genuine running Docker container paused and checkpoint recorded; 00:31:35.923 SIGKILL; 00:32:06.623 same run awaiting approval, zero model calls, real passing report 936d7203-bd06-4c58-acd1-5611eb17f6de; 00:32:06.639 orphanPresent=true, assertion INTERRUPTED_CONTAINER_NOT_RECONCILED failed. The gate cleanup runs after the assertion and does not count as production reconciliation.
- New pilot-wide real Docker dispatch path (all callers of defaultSandboxAdapter): SQLite FIFO admission, fixed named slots and process identity using Linux boot ID + PID + start ticks. The daemon enforces name exclusivity; stale owner is reclaimed preferentially, matching label and immutable container ID required for removal, absence checked before reuse and release. No TTL-only release, no async rm from old managed execution. Daemon failure leaves capacity reserved, failing closed. Requires same local daemon, Linux PID namespace, private volume and configured caps across web/workers; legacy deployment without private root stays on old behavior. This is not multi-host scheduling, and upstream manual/legacy admission queues still need unification; the global bound applies at actual shared Docker dispatch.
- Actual local tests: missing dispatch module RED; 4/4 cross-process tests GREEN (including SIGKILL and orphan slot preference), 28/28 combined Node tests including reference, 2/2 actual private build worker tests, typecheck/lint passed. Local Docker unavailable; real container recovery must be proven by independent CI.
- Do not declare R1.1 accepted before 100 real randomized trials, p95, additional fault windows, full queue admission, tamper matrix, migration and rollback. New tests do not weaken old assertions.
