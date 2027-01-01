# Garden Defense — reference playtest (Stage 2.2 contract)

A lane-defense canvas game used to exercise the `game.test.json` contract,
`buildGame` packaging and `runIsolatedQuality` Docker isolation end to end.
It is a reference fixture, not a product feature.

## Files

| Path | Purpose |
|---|---|
| `workspace/reference-games/garden-defense/game.js` | Canvas game (900×800, 5 rows × 9 columns of 96 px tiles, seeded `20260101`) |
| `workspace/reference-games/garden-defense/game.test.json` | Two-scenario contract: `boot` and `place` |
| `workspace/reference-games/garden-defense/tools/verify.mjs` | Stages a throwaway workspace, builds the HTML and runs the isolated worker |
| `docs/evidence/garden-defense-a4d721ac-0f14-4514-9b3d-7f4724ec10c3.json` | Quality report from the last accepted run |

`scripts/utils.js` is not copied into the repository copy of the game; the
verify runner copies `workspace/lib/utils.js` into the throwaway staging root,
so the reference directory stays three small files.

## Contract constraints honoured

- `schemaVersion: 1`, `seed: 20260101`, `viewport` 900×1000, 2 scenarios,
  4 assertions each, 5 actions total.
- Actions are only `wait` and `click`; no `KeyP`, no expressions or selectors.
- Assertions are only `canvas-size`, `state-equals`, `state-changed`,
  `game-over`, `no-errors`.
- `_canvas` is injected by the runner, not by the game; the game exposes 13 flat
  scalars (strings, booleans, finite numbers) inside the 40-key / 64-character
  identifier rules, with no nested objects and no secrets.
- The game never uses `Math.random` for gameplay; all spawning flows through
  `SeededRandom(20260101)` so two runs with the same seed match.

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

## Verification

Run from the repository root with a locally cached immutable sandbox image:

```
AI_GAME_SANDBOX_IMAGE=sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b \
  node workspace/reference-games/garden-defense/tools/verify.mjs
```

Add `GARDEN_DEFENSE_EVIDENCE_DIR=docs/evidence` to keep a copy of the JSON
report outside the temporary workspace.

Last accepted run:

- run ID `a4d721ac-0f14-4514-9b3d-7f4724ec10c3`, status `passed`, `isolated=true`
- build: `success=true`, `htmlBytes=58200`, no build errors
- `boot`: 4/4 checks; canvas 900×800 visible, `level=1`, `gameOver=false`
- `place`: 4/4 checks; after clicking the Sunflower packet at (113, 805) and the
  lawn tile at (450, 480), `plants` changed 0 → 1, `plantsPlaced=1`, `sun` 150 → 100
- image `sha256:36f5f7fad6b9cc1e3cf5ab109af86d8c82f77f9f6026dbdd6da1595a652b509b`
  (`gameforge-skill:local`, verified with `docker image inspect`)
- no model/provider calls: the game is static source, `modelCalls = 0`,
  `tokensUsed = 0`

## Not verified / open

- No scenario drives a full wave: the contract covers boot and one placement.
  Zombie spawning, projectile collisions, lane contact and the game-over overlay
  are implemented but not asserted.
- `SoundManager` is constructed and `ensureAudio()` calls `audio.init()` on the
  first click/space, but audio output itself is not asserted (and `AudioContext`
  is usually suspended without a user gesture).
- The touch layout only appears under `(pointer:coarse)` / `(hover:none)`; the
  headless contract viewport is a desktop pointer, so the on-screen control bar
  is not exercised.
- Defeat/restart: `SPACE` restarts after game over, but no scenario covers it.
- `AI_GAME_DURABLE_ROOT` only covers the sandbox dispatch queue: the quality
  slot table is stored in `cwd/.gameforge/forge.sqlite` (see `lib/agent-loop/job-store.ts`),
  so running `verify.mjs` writes to the repository's `.gameforge/`. The slot store
  was not exercised on a long-lived service volume.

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
