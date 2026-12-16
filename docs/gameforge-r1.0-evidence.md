# R1.0 engineering evidence checkpoint — candidate, not accepted

2026-12-17 (Asia/Tokyo). Source of truth: [Master Plan](gameforge-master-plan.md). No paid model calls or external game release.

- Original HEAD: 894c126771f4c8f03b9520e5941610998c498a7b.
- Original CI [49898203542](https://github.com/1998x-stack/GameForge/actions/runs/49898203542): quality passed; production browser-smoke 200 != 503 and sandbox-isolation 200 != 202.
- Diagnostic commit: [61e1a21](https://github.com/1998x-stack/GameForge/commit/61e1a21f43ae06d73259e9228315d6b06c34a6d1). Diagnostic [run 49900438222](https://github.com/1998x-stack/GameForge/actions/runs/49900438222) leaves original predicate and assertions intact.
- Real production [browser job 153786685233](https://github.com/1998x-stack/GameForge/actions/runs/49900438222/job/153786685233), UTC 2026-12-16: five production restarts, five projects, 191 files, zero unintended creates. Project 84f2c24d-df36-4d39-b8ce-c7f8b751f0dc: 20:48:04.0802979 prepare 200 (sequence 1), 20:48:04.1186464 selected prepare 200, 20:48:04.1308881 verify 503 (sequence 2), original assertion failed at 20:48:04.1957254. Actual refusal is correct; selection is wrong.
- Diagnostic quality: 224 Vitest tests passed, 9 skipped, typecheck/lint/build passed. Real Docker isolation step passed; diagnostic pinned production job was still in progress when preparing the candidate. Its immutable run must be checked independently.
- Local logic regression: exact original script blob 9ad66e30b59f08967a93603a4e173473021ab68f, 2/11 passed, 9/11 failed with original predicate; candidate 11/11, plus unexpected-query case 12/12; candidate patch applied cleanly to exact source blobs and reran 12/12. These are constructed-response logic tests, not production evidence.
- Local real Chromium started but HTTP navigation was blocked by environment policy; no local Docker or full repository dependencies. The new real Chromium fixture tests must run in CI. Fixtures use synthetic backend responses and are not substitutes for production smoke.

Candidate changes: exact origin/project path/POST/action matching, explicit successful prepare before verify, original 503/202 and other assertions unchanged, safe trace, logic and Chromium regression tests integrated without removing existing checks. Verify candidate CI and record immutable commit/run before marking R1.0 accepted. R1.1 and later dependent gates remain unaccepted.

## Final R1.0 gate — accepted engineering baseline

Verified commit: [09e6c2f](https://github.com/1998x-stack/GameForge/commit/09e6c2fd208abf8624e3b0a39c3e93889f44a962). [Run 49901787044](https://github.com/1998x-stack/GameForge/actions/runs/49901787044): all three jobs completed successfully.
- [Quality](https://github.com/1998x-stack/GameForge/actions/runs/49901787044/job/153790542892): npm ci, typecheck, lint, 224 Vitest passed / 9 skipped, 12 new Node tests passed, production build passed.
- [Browser](https://github.com/1998x-stack/GameForge/actions/runs/49901787044/job/153791208966): 8 existing real browser and 5 new Chromium fixture tests passed. Production project 2303b8dc-f364-41df-ba6e-50b9ddc93afd: prepare 200, verify 503, selected verify 503. Five restarts, five projects, 191 files, zero unintended creations.
- [Docker](https://github.com/1998x-stack/GameForge/actions/runs/49901787044/job/153791209045): real isolation test passed. Production project f388769f-124c-4eb6-a32e-822a0ff2f40d: prepare 200, verify 202, selected verify 202; sandbox verification, first acceptance, history and stale approval rejection passed.
- Second diagnostic red: [job 153786685385](https://github.com/1998x-stack/GameForge/actions/runs/49900438222/job/153786685385), project 546e47c2-ac1f-46a9-9dfc-86d77aadadab, UTC 20:49:58.3017708 prepare 200, 20:49:58.3567679 selected prepare 200, 20:49:58.4073931 verify 202, original assertion 200 != 202. Both root causes confirmed.
- Uploaded source archive was clean at 5b95289, macOS ARM64 dependencies. Local exact four candidate blob checks, typecheck, lint and 12 Node tests passed; local Vitest blocked by missing Linux native bindings. Independent Linux CI supplies full evidence.

R1.1 starts with a separate fail-first production recovery target. It intentionally interrupts at the persisted testing dispatch boundary before launching the first container, then restarts without resume. No fake report or production fault endpoint is added. A passing recovery gate and the additional required experiments remain outstanding.
