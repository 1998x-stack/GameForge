# Projects · Find the game you left

**Goal** — A creator can close the tab mid-experiment, return after a server restart and keep editing the right draft, even when the last build failed.

**Scope** — Design proposal for AI Game Studio at `4bdd9eb`. [Open the interactive concept](./projects.html) locally in a browser. Try **Resume draft**, compare **View build 07**, filter to **Drafts** and open **Sunset Circuit**. New game adds a sample draft until refresh. The dialogs show where each action leads. No live editor, API calls or saved changes.

## Why this comes first

| What a creator does | What happens today | Design decision |
|---|---|---|
| Returns to the root URL | [HomeContent](../app/HomeContent.tsx) requests a new workspace. New Game warns that the old one is lost, although [registry cleanup](../lib/workspace/manager.ts) leaves the files in place. | Open Projects at the root. Keep existing session links. Only an explicit creation action provisions a workspace. |
| Starts with design, skips chat, then returns | [Session GET](../app/api/session/[sessionId]/route.ts) checks memory or JSONL. [Design board](../app/api/design-board/[sessionId]/route.ts) can find an existing scaffold independently. | Resolve the same project before loading any panel. Allow an empty transcript. |
| Builds successfully, then breaks the next build | HomeContent assigns success to each historical build call when any current output exists. | Record an outcome per attempt. Preserve the earlier build as a separate read-only choice. |

**Reproduction** — A temporary Vitest probe created a fresh workspace, wrote a sentinel to scripts/draft.js without chat, called session GET, evicted the registry with cleanupStaleWorkspaces(-1000), read the sentinel and repeated GET. Observed **200 → 404**, with identical file contents. The test environment bypasses cookie checks. This isolates the lookup fault. A real process restart with saved board data still needs integration coverage.

## Ambition and method

**Altitude** raises the outcome from reopening a link to preserving creative progress.

1. Recover one known link after registry eviction, including a board with no messages.
2. Let someone find and resume any authorized game from the root, then distinguish the draft from its most recent working export. This is the release to build.
3. Continuously run the restart and failed-build scenarios in CI across releases. Capture fixture hashes, build IDs and request counts. Block regressions before a creator encounters them. Add editable branching only when a build references a complete source snapshot.

**Depth** addresses the gap between files surviving and work being usable. A reliability engineer would force eviction between writes and reads. Start with scaffold files, board revisions, JSONL, individual tool results and artifact digests. Use Vitest for controlled failures, Playwright with separate browser profiles for authorization, and SHA-256 comparisons for persistence. Target zero lost saves, false success labels or unauthorized disclosures in 100 restart cycles.

**Range** connects the actions *recognize, resume, compare and recover*. A UX reviewer walks through five similar games, counts choices and tests keyboard navigation. A release engineer pairs each attempt with an immutable artifact and replays success followed by failure. Both perspectives shape the two actions on the featured project. Speed adds no independent quality check here.

**Available** — Source, local Chromium, disposable workspaces, build manifests and test runners. **Missing** — Real creator observations for discoverability, production retention data and an identity system for cross-device recovery. The first release can work within one browser. Do not promise permanent access.

## Interaction contract

- **First visit** — Show “Start your first game” with a single creation action. Offer the existing prompt composer here so a first prompt can create and open a game in one submission. Keep a board-first option. Hold the prompt locally until creation succeeds. Retry creation on failure without inventing a UUID.
- **Return** — Feature the last actively edited game. Sort the library by saved changes, with a stable ID tie-break. Opening a preview does not change recency. Offer name search and mutually exclusive Drafts, Built and Needs attention filters. Keep the featured game in All. Use a saved static cover or deterministic fallback. Never execute project code to draw a card.
- **Resume** — Open the last saved surface, with a visible Projects link. For a board-only project open the board directly. Save pending edits before switching. On conflict or a failed save, keep the current view and offer retry. During generation require completion or explicit cancellation. Abort stale fetches and reject late events by active session and request generation.
- **Compare** — “Resume draft” always opens editable state. “View build 07” opens that exact artifact with its dated test evidence and download. An export contains the game. It cannot restore editable assets and history. If no matching test exists, say “Built · Untested”.
- **Recovery** — A network failure leaves the link intact with Retry. A missing capability shows “Open this project in the browser where you created it.” A valid capability with missing files shows “Project unavailable” and a return link. No error path creates a replacement. For an empty library say “No projects available in this browser” since expired cookies are indistinguishable from a first visit.

## Smallest implementation that keeps the promise

1. **Unify reads first.** Add a read-only existing-workspace resolver shared by session and board reads. Check UUID and capability before disk access. Enforce workspace boundaries, symlink rejection and real paths including the workspace root. Verify a regular scaffold marker. Handle legacy JSONL explicitly. Avoid calling restoreWorkspace during lookup because it can create directories or initialize Git. Keep agent history and reasoning content intact on resume.
2. **Add discovery.** GET /api/projects reads only UUID candidates from server-visible capability cookie names and verifies each signature. Never enumerate user_space. Return private, no-store summaries only. Store title, savedAt, lastSurface and revision in server-owned metadata outside agent-editable files and exports. Serialize updates per project with revision checks and atomic replacement. Derive missing legacy summaries read-only with a neutral title and existing save timestamps. Skip untouched auto-created scaffolds. Include explicitly named drafts. Keep chat, prompts, tokens and paths out of list responses.
3. **Bound the access promise.** [Session creation](../app/api/session/route.ts) gives each project a separate HttpOnly cookie for 30 days. Cookie loss, expiry or request header limits can hide older work. Test actual deployment limits before expanding beyond small libraries. For larger libraries migrate verified memberships into a server-side index keyed by one opaque browser credential. Require authenticated ownership before cross-device sync.
4. **Persist build evidence.** Allocate an attempt ID before packaging and record turn ID, source revision, start and terminal outcome. Link a successful [manifest](../lib/build/artifacts.ts) by build ID and digest. Attach tests to that exact digest. Missing evidence stays unknown. A failed or interrupted attempt takes priority in Needs attention. A newer unbuilt edit is Draft, otherwise a matching successful artifact is Built. Preserve earlier valid downloads. If an artifact fails integrity checks, disable that action. Keep previews sandboxed with allow-scripts only and validate the message source.
5. **Ship gradually.** Keep deep links working throughout. Land the cold-read regression test and fix together, then discovery, then attempt history. Until attempt records exist, use “Export available” for legacy output. Roll back the Projects entry point independently of stored data.

## Rewritten prompt

```text
Design Projects for AI Game Studio so I can close a tab after a failed build and return to the right game without a bookmark. Trace session discovery, draft recovery and build evidence from the actual code. Reproduce the most serious failure. Prototype the return journey with a board-only draft, an untested export and a failed edit after a tested build. Keep existing session links and browser access boundaries. Give me the smallest implementation sequence that makes the UI truthful.

Judge the release with Playwright against a production-mode server and independent file hashes. Across 100 restart cycles, resume any of five authorized games in at most two selections, create zero surprise workspaces, preserve every saved file, expose zero foreign projects and never label a failed build successful.
```

## Next decision and release checks

The concept covers rung 2 with sample data. Start implementation at rung 1. The following checks apply to the live feature.

| Fixture | Independent pass condition |
|---|---|
| Five projects, two isolated profiles, expired and tampered cookies | Each profile sees only its own authorized IDs. Direct unauthorized reads reveal no title, cover or build. Run outside test mode. |
| Board-only, chat-only, 3D scene, asset edit and failed build | Restart the server with the same signing secret. Call session GET before other routes. Compare saved source, board, scene, asset and transcript hashes before and after A → B → A. No POST on return. |
| Build 07 passes jump test, 08 fails, 09 interrupted | 07 downloads with its original digest. Neither later turn shows success. Opening 07 leaves the draft hash unchanged. |
| Delayed response from A after switching to B, save conflict, offline retry | No A content appears in B. Conflicted edits stay visible. Retrying does not create a duplicate. |
| Five unfamiliar creators with similarly named games | At least four find the intended draft and identify the last tested build within 15 seconds unaided. Record wrong opens and revise the labels if missed. |
