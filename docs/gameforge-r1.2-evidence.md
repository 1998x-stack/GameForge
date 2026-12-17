# R1.2 reference evidence checkpoint — candidate

Verified source commit: 5dcc0e78b3a8e9f2336cf6844eb5273daae06aa5.
- [Reference gate 49909793119, job 153819556051](https://github.com/1998x-stack/GameForge/actions/runs/49909793119/job/153819556051): 3/3 headless tests and 2/2 real Chromium tests passed. UTC 2026-12-16 21:36:12.4348241: browser-headless-parity, traces=100, checkpoints=2000, errors=0. At 21:36:13.0347044: real keyboard moved the player to (190,240), actual canvas pixel [98,217,174,255], original position pixel [28,43,61,255], screenshot 23593 bytes, errors=0. Pause and restart assertions passed.
- [Screenshot artifact 17051432784](https://github.com/1998x-stack/GameForge/actions/runs/49909793119/artifacts/17051432784), archived by CI, no manual gameplay review claimed.
- [Ordinary Verify run 49909792823](https://github.com/1998x-stack/GameForge/actions/runs/49909792823): quality, browser-smoke, sandbox-isolation all passed.
- 100 cases were the predeclared 20 seeds x 5 policies in scripts/roguelite-fixtures.mjs. Common logic parity is not independent validation of the entire ruleset or evidence of human enjoyment. Mission001 contract, independent mutation registry, trusted capability boundaries and actual human approval remain open. Charger not implemented. No paid model calls.

Status: executable reference and GEP v1 candidate with actual browser parity evidence; not a frozen or human-approved mission baseline.

## Independent V0 mutation pilot (local real execution)

Reference core SHA-256: 9175d31788f8b8e09172ff7847ec9c18958d1b3e0e06fd135847bcca85cf1263. Trusted oracle SHA-256: 55c0ae01f144f4e46a488c2cea44bcffccd263a02651a6b8d714c6b3e9149e45. Linux Node 22.16.0: 16/16 baseline behavioral checks; 16/16 predeclared non-equivalent synthetic mutants compiled and were killed by their specific independent behavioral assertion; 13/13 critical mutants killed; invalid=0, mutation score 100%. Separate subprocess per candidate, no compile or timeout kills counted. Exact reproduction: node scripts/roguelite-v0-mutation.mjs. Integrated into the reference CI with raw JSON artifact. This is a pilot for the existing V0 only, not The Charger, not hidden tests against an agent, not R1.5 completion and not proof of overall correctness or enjoyment. No changes to the trusted reference core.
