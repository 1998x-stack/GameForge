# Autonomous Reference Games (WP06)

Three playable reference games generated through GameForge's own Forge develop
loop with the internal `iagent/standard` gateway and a pinned Docker test
image. Each lives under `workspace/reference-games/<game>/` with a model-written
`game.js`, a verifier-authored `game.test.json`, the preregistered Forge GDD,
a playability README, and a `tools/verify.mjs` runner.

| Game | Genre / size | Core export | Contract scenarios | Evidence |
|---|---|---|---|---|
| [Neon Breaker](../workspace/reference-games/neon-breaker/README.md) | breakout, 600×750 | `NeonBreakerCore` | 5 (2 isolated batches) | `docs/evidence/wp06-neon-breaker.json`, `docs/evidence/neon-breaker-*.json` |
| [Moon Miner](../workspace/reference-games/moon-miner/README.md) | snake, 640×640 | `MoonMinerCore` | 5 (1 batch) | `docs/evidence/wp06-moon-miner.json`, `docs/evidence/moon-miner-*.json` |
| [Orbital Stack](../workspace/reference-games/orbital-stack/README.md) | tetris, 460×600 | `OrbitalStackCore` | 6 (1 batch) | `docs/evidence/wp06-orbital-stack.json`, `docs/evidence/orbital-stack-*.json` |

## Shared properties

- **Core/render separation:** each `game.js` exports a DOM-free core with a
  fixed `1/60` step, seeded RNG, `observe()`, `snapshot()` and `restore()`.
  The browser shell extends the core and adds rendering, keyboard input,
  optional `SoundManager` audio and a `?fixed=1` quantized accumulator.
  Node can import the module without DOM; no `Math.random`, `Date.now`,
  `performance.now`, DOM or IO in the simulation core.
- **Behavior contracts:** `game.test.json` covers canvas boot/menu, core
  interaction, failure (game over) and restart, plus game-specific mechanics.
  `scripts/reference-game-verify.mjs` builds HTML and runs the contract in the
  pinned Docker image, batching long scenarios to stay under the 40 s worker
  timeout.
- **Determinism/replay:** `scripts/reference-games-core.test.mjs` checks fixed
  tick timing, seeded layouts/bags, snapshot/restore and same-seed replay for
  all three games (7 tests including batch scheduling).
- **Autonomy and budget:** all source files are byte-for-byte Forge run outputs
  (no hand edits). Every run, failure, repair, call count and token count is
  retained in `docs/evidence/wp06-games.json` and per-game run logs. Per run the
  Forge loop caps at 2 calls / 20,000 tokens; across WP06 actual usage was 11
  reserved calls / 82,386 known tokens (within the recorded aggregate cap of 12
  calls / 100,000 tokens), plus one unknown-usage call caused by a missing `/v1`
  ambient base URL.

## Known limitations (disclosed, not hidden)

- **Neon Breaker:** brick scoring (35-tick paddle catch) is verified in the
  Node core test, not the browser contract; the browser contract covers boot,
  start/launch, paddle, game over and restart.
- **Moon Miner:** one queued direction moves one tile per key press (no
  continuous held movement); oxygen-zero game over is not in the browser
  contract.
- **Orbital Stack:** snapshot/restore reproduces immediate state and
  same-seed replay is identical, but the generated core does not persist the
  advancing PRNG state, so a restored instance can diverge after the next
  7-bag refill (a bounded repair run attempted this and is recorded in the run
  log). Complete-row clearing/level speed-up are verified in the Node core test.
- Human playtest/visual/audio/touch review remains separate; these are
  candidate reference fixtures, not published products.

## Reproduce

```bash
node --test scripts/reference-games-core.test.mjs

for game in neon-breaker moon-miner orbital-stack; do
  AI_GAME_SANDBOX_IMAGE=sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b \
    node --experimental-strip-types "workspace/reference-games/$game/tools/verify.mjs"
done
```
