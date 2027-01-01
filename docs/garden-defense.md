# Garden Defense — reference playtest (Stage 2.2 contract)

A lane-defense canvas game used to exercise the `game.test.json` contract,
`buildGame` packaging and `runIsolatedQuality` Docker isolation end to end.
It is a reference fixture, not a product feature.

## Files

| Path | Purpose |
|---|---|
| `workspace/reference-games/garden-defense/game.js` | Canvas game (900×800, 5 rows × 9 columns of 96 px tiles, seeded `20260101`); exports the DOM-free `GardenCore` for Node harnesses |
| `workspace/reference-games/garden-defense/game.test.json` | Eight-scenario contract: boot, card select, two placements, duplicate and insufficient-sun rejection, sunflower yield, zombie spawn |
| `workspace/reference-games/garden-defense/tools/verify.mjs` | Stages a throwaway workspace, builds the HTML and runs the isolated worker |
| `scripts/garden-defense-oracle.mjs` | Trusted behavior oracle: 24 Golden check families against the exported `GardenCore` |
| `scripts/garden-defense-mutation.mjs` | Predeclared semantic mutation gate (37 mutants, ≥90% and all criticals killed) |
| `scripts/garden-defense-replay.mjs` | 100 trajectories × 20 checkpoints determinism and snapshot-restore gate |
| `.github/workflows/garden-defense-reference.yml` | CI job running oracle, mutation, replay and Docker-isolated contract verification |
| `docs/evidence/garden-defense-71c8bb95-6e57-45f1-a7ff-5e41d3cb7b77.json` | Quality report from the last accepted run |

`scripts/utils.js` is not copied into the repository copy of the game; the
verify runner copies `workspace/lib/utils.js` into the throwaway staging root,
so the reference directory stays three small files.

## Contract constraints honoured

- `schemaVersion: 1`, `seed: 20260101`, `viewport` 900×1000, 8 scenarios,
  35 assertions and 30 actions total.
- Actions are only `wait` and `click`; no `KeyP`, no expressions or selectors.
- Assertions are only `canvas-size`, `state-equals`, `state-changed`,
  `game-over`, `no-errors`.
- `_canvas` is injected by the runner, not by the game; the game exposes 13 flat
  scalars (strings, booleans, finite numbers) inside the 40-key / 64-character
  identifier rules, with no nested objects and no secrets.
- The game never uses `Math.random` for gameplay; all spawning flows through
  the seeded RNG exported with `GardenCore` so two runs with the same seed match.

## Design decisions

- **Canvas stays 900×800 intrinsic.** `setupCanvas('gameCanvas', 900, 800)`
  keeps the backing store fixed; `installGameControls` only scales CSS size, so
  `canvas-size` measures the intrinsic size and stays deterministic across
  viewports.
- **Custom click queue.** `mousedown` on the canvas is converted with
  `canvas.width / rect.width` and pushed to `pendingClicks`; `update()` drains it.
  This keeps input and simulation in the same frame and avoids the synthetic
  `MouseEvent` dispatch differences between Chromium builds.
- **Idempotent bootstrap.** The module ends with `window.__GAME_TEST__ = …`,
  which makes `renderGameHtml` append `if (typeof startGame === 'function')
  startGame();`. `startGame()` therefore guards with `current` and returns the
  existing instance, so the game boots exactly once.
- **No Forge genre.** The Forge pipeline only accepts the four starter
  templates, so this game uses `buildGame` + `runIsolatedQuality` directly.
- **Seed injection still applies.** The runner overrides `Math.random` from the
  contract seed before the first script; the game does not depend on it.
- **DOM-free core for Node harnesses.** `game.js` wraps the simulation in
  `GardenCore` (fixed `1/60` tick via `step(ticks)`, `snapshot()`/`restore()`,
  seeded RNG) and exports it; `GardenDefense extends GardenCore` only adds
  rendering, input, audio and the frame loop. A browser guard keeps
  `window`/`document` access inside the shell, so a Node import executes no
  DOM code. `?fixed=1` opts into a fixed-timestep accumulator in the browser;
  `window.__GAME_TEST__` also exposes `fixedStep` and `step(ticks)`.

## Verification

Run from the repository root with a locally cached immutable sandbox image:

```
AI_GAME_SANDBOX_IMAGE=sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b \
  node workspace/reference-games/garden-defense/tools/verify.mjs
```

Add `GARDEN_DEFENSE_EVIDENCE_DIR=docs/evidence` to keep a copy of the JSON
report outside the temporary workspace.

Core-level gates run in plain Node (no browser, no Docker):

```
node scripts/garden-defense-oracle.mjs
node scripts/garden-defense-mutation.mjs garden-defense-mutation.json
node scripts/garden-defense-replay.mjs garden-defense-replay.json
```

- oracle: 24 Golden families pass (initial state, card select, placement,
  insufficient sun, sunflower yield, sky sun, spawn timing, seed determinism,
  spawn rows, zombie stats, blocking/eating, peashooter fire, pea travel,
  collision damage, pea row isolation, kill scoring, wave/level, leak game
  over, restart, snapshot restore, plant lifecycle, blocking row isolation,
  multi-row defense)
- mutation: 37/37 declared mutants valid and killed, `mutationScore = 1`,
  `criticalMisses = []`
- replay: 100 trajectories (20 seeds × 5 policies), 2100 checkpoints,
  0 mismatches, including fresh-rerun and snapshot-restore equality

Last accepted Docker-isolated contract run:

- run ID `71c8bb95-6e57-45f1-a7ff-5e41d3cb7b77`, status `passed`, `isolated=true`
- contract `4b047ee2b4092259…`, game HTML `db927f46972a3a56…`, seed `20260101`,
  duration 19.9 s
- build: `success=true`, `htmlBytes=64025`, no build errors
- 8/8 scenarios, 35/35 checks: `boot`, `select-card`, `place-sunflower`,
  `place-peashooter`, `reject-duplicate`, `reject-insufficient-sun`,
  `sunflower-yield`, `spawn-zombie`
- `place-sunflower`: after clicking the Sunflower packet at (113, 805) and the
  lawn tile at (450, 480), `plants` changed 0 → 1, `plantsPlaced=1`, `sun` 150 → 100
- `sunflower-yield`: first sunflower payout at `time≈5.6 s`, `sun` 100 → 125
- `spawn-zombie`: first enemy appears by `time≈9.1 s`, sky sun 150 → 175 before it
- image `sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b`
  (`gameforge-skill:local`, verified with `docker image inspect`)
- no model/provider calls: the game is static source, `modelCalls = 0`,
  `tokensUsed = 0`

## Not verified / open

- The browser contract stops at first zombie spawn: no scenario drives a full
  wave, projectile collisions, lane contact or the game-over overlay in the
  browser. Those semantics are asserted only at the `GardenCore` level by the
  oracle and replay gates.
- `SoundManager` is constructed and `ensureAudio()` calls `audio.init()` on the
  first click/space, but audio output itself is not asserted (and `AudioContext`
  is usually suspended without a user gesture).
- The touch layout only appears under `(pointer:coarse)` / `(hover:none)`; the
  headless contract viewport is a desktop pointer, so the on-screen control bar
  is not exercised.
- Defeat/restart: restart is asserted on `GardenCore` (`restart` check), while
  the browser `SPACE` restart path has no contract scenario.
- `AI_GAME_DURABLE_ROOT` only covers the sandbox dispatch queue. The quality
  slot table lives in the Forge state directory (`cwd/.gameforge/forge.sqlite`
  by default, see `lib/agent-loop/job-store.ts`). `verify.mjs` now points
  `AI_GAME_STATE_ROOT` at its own private temp directory, so the checkout is not
  mutated; the long-lived service volume path is still not exercised here.

## Manual checklist

1. Open the built HTML (or run `npm run dev` and preview the workspace) and
   confirm the Sunflower, Peashooter and Wall-nut packets render and are
   selectable.
2. Place one of each plant; confirm the sun counter deducts 50/100/50 and that a
   tile rejects a second plant.
3. Let the first zombie walk to a Peashooter; confirm peas fire, health bars
   drain and a kill adds 20 score.
4. Let a zombie cross the left edge; confirm the game-over overlay and that
   `SPACE` resets sun, plants, waves and score.
5. Enable a touch-emulating viewport and confirm the bottom control bar appears
   without covering the seed packets.
