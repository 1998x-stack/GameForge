# Moon Miner — autonomous reference game (WP06)

A compact grid mining game (640×640, 20×20 grid, 32 px tiles) generated
first-try by GameForge's Forge develop loop with model `iagent/standard`
through the internal gateway (`https://iagent.iauto.com/v1`). The generated
source is preserved unchanged in `game.js`; it is not hand-edited.

## Play

- `Space` starts a run with oxygen 100, score 0 and the rover at grid (10,10).
- Arrow keys (or WASD) move one tile per key press; each move drains 1 oxygen.
  The move animation/step interval is 9 fixed ticks (0.15 s at 1/60).
- Crystals add 10 score and restore up to 8 oxygen (capped at 100).
- Moving into a seeded rock or outside the grid ends the game; oxygen reaching
  0 also ends the game.
- `Enter` after game over restarts a fresh seeded run (12 crystals, 14 rocks,
  a safe 3×3 zone around spawn excluded).

The game uses only canvas shapes and preloaded `utils.js`; no external assets,
imports or network requests.

## Architecture

`game.js` exports a DOM-free `MoonMinerCore`:

- `constructor(seed = 20260202)`, `reset(seed)`, `startGame()`
- fixed `1/60` simulation via `step(ticks = 1)`; movement occurs every 9 ticks
  after `queueDirection(dir)`; no `Math.random`, `Date.now`, DOM or IO in the
  core
- seeded `mulberry32` placement of 12 crystals and 14 rocks with a 3×3 safe
  zone around spawn
- `observe()` flat scalars: `phase`, `score`, `crystals`, `oxygen`, `playerX`,
  `playerY`, `rocks`, `gameOver`, `time`
- `snapshot()` / `restore(snapshot)` for replay and lockstep checks

`MoonMinerBrowser extends MoonMinerCore` adds `setupCanvas`/`GameLoop`/
`InputManager`/optional `SoundManager`, keyboard input and the `?fixed=1`
quantized 1/60 accumulator. `window.__GAME_TEST__` exposes `getState()` and
`step(ticks)`.

## Files

| Path | Purpose |
|---|---|
| `game.js` | Model-generated game (core + browser shell) |
| `game.test.json` | Five-scenario browser contract: boot, grid move/oxygen, crystal pickup, rock collision, restart |
| `game.design.json` | Preregistered Forge GDD used for generation |
| `tools/verify.mjs` | Stages a throwaway workspace, builds HTML and runs the Docker-isolated contract |
| `../../scripts/reference-games-core.test.mjs` | Deterministic Node core/replay tests (shared across WP06 games) |
| `../../docs/evidence/wp06-moon-miner.json` | Run log, model/call/token usage and hashes |
| `../../docs/evidence/moon-miner-*.json` | Docker-isolated quality report |

## Verification

```bash
node --test scripts/reference-games-core.test.mjs

AI_GAME_SANDBOX_IMAGE=sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b \
  node --experimental-strip-types workspace/reference-games/moon-miner/tools/verify.mjs
```

The browser contract runs all 5 scenarios in one isolated batch (~8 s).
Assertions prove seeded layout counts (14 rocks), one-tile movement plus
oxygen drain, the crystal at (10,5) giving score 10 / crystals 1 / oxygen
capped at 100, rock collision at (9,7) ending the game without moving the
rover, and Enter restarting at (10,10) with full oxygen. The core test adds
fixed-tick timing, seeded layout determinism, snapshot/restore equality and
replay equality.

## Provenance and budget

Run `37224105-90d8-467b-8f1b-d2cde7b3b649`: model `iagent/standard`, 1 model
call, 7,337 tokens, per-run cap 2 calls / 20,000 tokens, phase
`awaiting-approval`, compiled Forge contract passed. No failed/repair attempts
were needed for this game.

## Not verified / open

- Continuous held-key movement is not implemented by the generated core: one
  queued direction moves one tile per press. This is documented as the actual
  mechanic; a later human-approved candidate could extend it.
- Oxygen-zero game over, visual polish, audio output and touch controls remain
  manual review items.
- Human playtest/approval is separate; this reference game is a candidate
  fixture, not a published product.
