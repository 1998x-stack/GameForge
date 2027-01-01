# DEVELOPMENT.md

## Development Gotchas & Conventions

### Agent Pipeline Gotchas

#### Provider Name Casing
The frontend sends provider names capitalized (`DeepSeek`, `OpenAI`, `Claude`) but the factory expects lowercase (`deepseek`, `openai`, `claude`). The chat route normalizes casing. If adding a new provider, register it in both the factory switch and the normalization logic.

#### build_game Must Pass workspaceRoot
The agent's `build_game` tool calls `buildGame(this.workspaceRoot)`. If you restructure the DeepSeekAgent constructor, ensure `this.workspaceRoot` is always an absolute resolved path.

#### fromOpenAIToolCalls JSON.parse
Malformed JSON from the LLM in tool call arguments will NOT crash the entire agent loop — handled with try-catch returning empty args. Error is caught downstream in `executeToolCalls`.

#### System Prompt Size
Scaffold docs are truncated at 30,000 characters with gotchas always preserved. If adding new scaffold docs, test that the truncated prompt still includes enough context for quality game generation.

#### reasoning_content Must Be Echoed Back
DeepSeek reasoning/thinking models (including `deepseek-v4-pro`) return a `reasoning_content` field in assistant messages. This field **MUST** be preserved and passed back unchanged in all subsequent multi-turn API calls. Dropping it causes HTTP 400: `The reasoning_content in the thinking mode must be passed back to the API.`

Three places handle this:
1. `AgentMessage` type has optional `reasoning_content?: string`
2. `sendMessage()` captures it from the API response via `(responseMessage as unknown as Record<string, unknown>).reasoning_content`
3. `toOpenAIMessages()` emits it back in assistant messages via spread `...(msg.reasoning_content ? { reasoning_content: msg.reasoning_content } : {})`

iAgent's gateway returns the same trace under `reasoning` instead of `reasoning_content`; `lib/agent/deepseek.ts` normalizes either field into `AgentMessage.reasoning_content` and echoes it back. Echoing `reasoning_content` to other OpenAI-compatible gateways must be verified with a live two-turn tool call — do not assume the vLLM gateway accepts it.

If adding a new LLM provider, ensure reasoning/thinking content is preserved across turns.

#### Provider Validation Ordering
Provider name validation (`ALLOWED_PROVIDERS.has(...)`) **must lowercase BEFORE checking**, not after. The frontend sends capitalized names (`'DeepSeek'`) but the set contains lowercase (`'deepseek'`). The correct order is:
```typescript
// ✅ Correct — lowercase before validation
ALLOWED_PROVIDERS.has(config.provider.toLowerCase())

// ❌ Wrong — validates original casing, then lowercases for factory call
ALLOWED_PROVIDERS.has(config.provider)  // 'DeepSeek' ≠ 'deepseek'
```

#### Provider Settings Live in `lib/provider.ts`
DeepSeek and the iAgent gateway are both implemented providers. Default base URL, default model, label, host→provider inference and per-provider request fields belong in `lib/provider.ts` (`providerDefaults`, `providerLabel`, `providerForBaseUrl`, `providerForModel`, `withProviderExtras`). Do not hardcode a provider name, model or endpoint in a route, component or tool — read it from there so a third provider cannot silently regress one call site.

#### iAgent Needs `chat_template_kwargs.thinking = false`
iAgent (`https://iagent.iauto.com/v1`, OpenAI-compatible) serves vLLM reasoning models. Without `chat_template_kwargs: { thinking: false }`, the reasoning trace consumes the whole completion budget and the response comes back with empty `content`. `providerRequestExtras('iagent')` adds it; `withProviderExtras()` is what every chat/forge/tool request path must go through. DeepSeek must receive no such field.

#### Model IDs and Endpoints Are Provider-Scoped
Allowed hosts are `api.deepseek.com` and `iagent.iauto.com` (`CONFIG.providers.allowedBaseHosts`, exact `parsed.host` match in `validateBaseUrl`). Model IDs follow the provider: iAgent IDs contain a slash (`iagent/standard`), DeepSeek IDs do not (`deepseek-v4-pro`). `modelAllowedForProvider(provider, model)` enforces this in `/api/chat`, `lib/agent-loop/commands.ts` and `SettingsModal`. When `baseUrl` is omitted, `commands.ts` picks the provider default from `providerForModel(model)`; if an explicit endpoint and the model disagree the request is rejected with HTTP 400 instead of sending one provider's key to the other's host.

#### Forge `max_tokens` Fits the Remaining Budget
`lib/agent-loop/adapter.ts` no longer hardcodes 4500 output tokens: it estimates the prompt (ASCII at ~3 chars/token, non-ASCII at 1 char/token) and shrinks the injected GDD/source context until the prompt plus a usable completion fits `remainingTokens`. If the remaining budget cannot hold 600 completion tokens it throws before calling the provider. Keep the estimator conservative: an underestimated prompt can make real usage exceed the run budget and make `engine.ts` discard a paid response.

### Security Gotchas

#### Iframe Sandbox — No allow-same-origin
**Never** add `allow-same-origin` back to the GamePreview iframe. Combined with `allow-scripts`, this lets generated game code access the parent origin's DOM, cookies, and localStorage (including the API key). `postMessage` works cross-origin — `allow-same-origin` is not needed.

#### postMessage Origin Validation
The `GamePreview` message handler must validate `event.source` against the iframe's `contentWindow`. Without this check, any cross-origin page can send spoofed `game-error` messages. The validation is:
```typescript
if (event.source !== iframeRef.current?.contentWindow) return;
```
After removing `allow-same-origin` from the iframe sandbox, the iframe has a `null` origin — `event.origin` checks won't work. Use `event.source` instead.

#### Path Validation
The `validatePath()` function in `deepseek.ts` has three layers of defense:
1. Reject `..` in path strings
2. Check resolved path is within workspace root (using `path.sep` boundary, not simple prefix)
3. Resolve symlinks via `realpathSync`

When modifying path validation, ensure all three layers are preserved.

#### Session ID Validation
Session IDs from the client are validated as UUID format (`/^[0-9a-f-]{36}$/i`) before use in `path.join()` for workspace creation. This prevents directory traversal via crafted session IDs. Non-UUID session IDs receive HTTP 400.

#### API Key in Error Messages
Error responses automatically redact the API key. When adding new error paths in chat route, ensure `config.apiKey` is redacted before returning error text to the client.

### Build Pipeline Gotchas

#### Script Ordering
The packager sorts scripts in this priority: `utils.js` first → `main.js`/`game.js` → alphabetical. If your game template needs a specific load order, name files accordingly.

#### Module Scripts (not IIFE)
Generated game code uses `<script type="module">` instead of IIFE wrapping. ES modules have their own scope (no global pollution) and support `export`/`import` natively. The packager:
- Inlines all scripts into a single `<script type="module">` tag
- Never wraps in IIFE (would cause `SyntaxError: export` inside IIFE)
- Adds `startGame()` call if code assigns to `window.*` (module scope doesn't leak)
- Uses `<script type="module">` for `game-ready` postMessage too (ensures it runs after game code — modules are deferred, execute in order)

The error handler runs in a plain `<script>` (before modules) so it catches module runtime errors. The asset map (`window.__ASSETS__`) runs in a plain `<script>` (before modules) so it's available when the game module executes.

#### Canvas ID Convention
The packager generates `<canvas id="gameCanvas">`. ALL scaffold docs, gotchas, templates, and agent instructions must use this exact ID. Any reference to `id="game"`, `#game`, or `getElementById('game')` in scaffold material will cause the agent to generate broken code.

The agent instructions (both `agent.md` and system prompt) explicitly state: "The canvas is already created with id='gameCanvas' — use `document.getElementById('gameCanvas')`. Do NOT create a new canvas element."

#### Scaffold Utilities Are Pre-Loaded
`utils.js` is concatenated BEFORE `game.js` in the same `<script type="module">` tag. All its exports are available in scope. The agent MUST NOT redeclare any of these:
- Classes: `GameLoop`, `InputManager`, `CollisionDetector`, `SpriteManager`, `Animation`, `SoundManager`, `ObjectPool`
- Functions: `randomInt`, `clamp`, `lerp`, `distance`, `angleBetween`, `setupCanvas`

Redeclaring any of them causes `"Identifier has already been declared"` at runtime. The agent instructions list all utilities by name to prevent this.

#### Assets
Assets are embedded as base64 data URIs in `window.__ASSETS__`. Large assets (>10MB) will bloat the output HTML and may cause memory issues. Keep game assets small.

#### Local verification
Use Node.js 22.13+ and install Chromium with `npx playwright install chromium`. Run `npm run test:all` for isolated verification in a temporary checkout. With the local Docker worker pinned by digest, `npm run test:all -- --require-docker` also exercises production approval and two-worker takeover. See [the local test record](docs/local-delivery.md).

#### `.gameforge/forge.sqlite` Is Fixed to the Repo CWD
`store()` in `lib/agent-loop/job-store.ts` hardcodes `path.join(process.cwd(), '.gameforge', 'forge.sqlite')`. `AI_GAME_DURABLE_ROOT` only moves the sandbox dispatch queue (`lib/sandbox/runner.ts`); the quality run queue still writes the repo-local database. Scripts such as `workspace/reference-games/garden-defense/tools/verify.mjs` therefore mutate `.gameforge/` in the checkout — check `git status` after running them, and use a temporary directory when reviewing or reproducing without touching the working tree.

#### Development CSS updates
The Next 14.2.35 CSS loader can remove a detached stylesheet twice in either the load or error handler. The client-only development rule in `next.config.js` replaces that one bundled HMR helper with the pinned upstream runtime. The production extractor and server modules stay unchanged. Recheck the exact helper path and run `npm run test:hmr` when upgrading Next or webpack. The test edits CSS inside its own temporary studio and checks both the unsaved source and 3D scene.

#### 3D verification
Run `npm run test:3d` for geometry, reachability, the top view, save conflicts, interrupted writes and browser play. A separate production checkout with `npm run build` can run `npm run test:scene-recovery`. This starts disposable children, stops them at six file renames and verifies the public APIs after each restart. The isolated `test:all` command includes this check.

#### .next Cache Compatibility
The `.next/` directory is **not compatible** between `npm run build` (production) and `npm run dev` (development). Switching between them causes `MODULE_NOT_FOUND` errors for stale webpack chunks. Always run:
```bash
rm -rf .next && npm run dev   # after npm run build
rm -rf .next && npm run build # after npm run dev
```

#### .gitignore Pattern Scoping
The pattern `build/` in `.gitignore` matches ANY directory named `build` (including `app/api/build/` and `lib/build/`). Use `/build/` to scope to root-level only. Same applies to `output/`, `dist/`, and similar patterns.

#### Packager Must Use Static Import
The `buildGameHandler` in `tools.ts` imports the packager. **Always use static import** (`import { buildGame } from '@/lib/build/packager'`) — never `await import('@/lib/build/packager')`. Dynamic imports route through Next.js webpack bundling and fail with `Cannot find module './_rsc_lib_build_packager_ts.js'` when the `.next` cache is stale. The packager is pure Node.js (only `fs` + `path`) — no webpack needed.

#### Build Error Messages Must Be Actionable
When the build tool returns errors, the message must tell the agent WHAT TO DO, not just what happened:
```typescript
// ✅ Correct — clear action instruction
return `Build failed: ${result.errors.join('; ')}. Fix the errors in scripts/ and call build_game again.`;

// ❌ Wrong — agent doesn't know next step
return `Build completed with warnings: ${result.errors.join('; ')}`;
```
Use "Build failed" not "Build completed with warnings" for actual errors. Always include a recovery instruction.

### Frontend Gotchas

#### Settings Initialization
The Projects page offers read-only quick play without credentials. Settings open on request or when an AI action needs credentials. New credentials use sessionStorage by default. Saving secrets in localStorage requires an explicit choice. Never send a GitHub token on a regular chat or verification request.

#### GameError Type
`GameError` is exported from `ErrorConsole.tsx` as the canonical type (`{ message, source, lineno, colno }`). Import from there — do not redefine locally.

#### isGenerating Guard
`handleSendMessage` uses `isGenerating` as a dependency in `useCallback`. Between React's batch state updates and re-render, concurrent sends are possible in edge cases. The server serializes chat turns for the same session in one process. Forge separately checks the run, revision and owner in SQLite.

#### Errors Array Limit
Game runtime errors are capped at 50 entries to prevent unbounded growth from buggy game loops.

#### SSR + dynamic import pattern
The main page uses browser APIs (`crypto.randomUUID()`, `localStorage`, `window.innerWidth`) that cannot SSR. The correct pattern is a thin `page.tsx` wrapper with `dynamic` import, NOT `Promise.resolve`:

```typescript
// page.tsx — thin wrapper (this file)
import dynamic from 'next/dynamic';
const HomeContent = dynamic(() => import('./HomeContent'), { ssr: false });
export default HomeContent;

// HomeContent.tsx — actual component
'use client';
export default function HomeContent() { /* browser APIs here */ }
```

**Do NOT** use `dynamic(() => Promise.resolve(Component), { ssr: false })` — this causes module resolution errors during build. **Do NOT** use the `mounted`/`return null` pattern — React 18 strict mode can still produce hydration mismatches.

#### Dark Reader Hydration
The `<html>` tag in `layout.tsx` must have `suppressHydrationWarning` to handle browser extensions (Dark Reader, Grammarly, etc.) that inject `data-*` attributes into the DOM after SSR. Without it, every page load logs a hydration warning.

#### Error Response Body Read Order
When handling API errors, **read `res.json()` BEFORE checking `!res.ok`**. The server's error message is in the JSON body; checking status first and throwing loses it:

```typescript
// ✅ Correct — capture error body before status check
const data = await res.json();
if (!res.ok) throw new Error(data.error || `Server error: ${res.status}`);

// ❌ Wrong — error body is lost
if (!res.ok) throw new Error(`Server error: ${res.status}`);
const data = await res.json(); // never reached
```

#### buildResult Success Check
The `buildResult` field on chat API responses has a `success` boolean. Check it directly — don't rely on truthiness of `data.buildResult` (which is always truthy when the object exists, even if `success: false`):

```typescript
// ✅ Correct
if (data.buildResult?.success && data.buildResult?.previewUrl) {
  setGameUrl(data.buildResult.previewUrl);
}

// ❌ Wrong — shows "Game ready!" badge even when build failed
buildResult: !!data.buildResult
```

### Workspace Manager Gotchas

#### In-Memory Sessions + HMR
Sessions are stored in an in-memory `Map` in `manager.ts`. Next.js HMR **wipes all module-level state** on any code change during dev. This means `getWorkspace()` returns `null` even though files exist on disk.

The preview route (`/api/preview/[sessionId]`) handles this with a two-tier lookup:
```typescript
// 1. Fast path: in-memory Map (works when no HMR reset)
const workspace = getWorkspace(sessionId);
// 2. Fallback: construct path directly from disk (survives HMR resets)
const outputPath = workspace
  ? path.join(workspace.workspacePath, 'output', 'index.html')
  : path.join(process.cwd(), 'user_space', sessionId, 'output', 'index.html');
```

If adding another API route that needs workspace access, include the filesystem fallback. Session cleanup runs automatically (max 100 active, LRU eviction on overflow, 1-hour stale eviction).

#### Scaffold Copying
On session creation, `copyScaffoldToWorkspace` copies the ENTIRE `workspace/` structure into `user_space/{sessionId}/`:
- `workspace/docs/` → `user_space/{id}/docs/` (game-dev-guide, patterns, gotchas, ui-design)
- `workspace/templates/` → `user_space/{id}/templates/` (snake, breakout, tetris, 2048)
- `workspace/lib/` → `user_space/{id}/lib/` (utils.js source, index.md API reference)
- `workspace/lib/utils.js` → `user_space/{id}/scripts/utils.js` (build pipeline requires it here)
- `workspace/agent.md` + `workspace/claude.md` → `user_space/{id}/` (agent instructions)

The canonical `agent.md` and `claude.md` are static files at `workspace/`. The `generateAgentMd()` function has been removed — the static files are the source of truth. Silent skip on missing files (`.catch(() => {})`).

#### Agent.md Injection
The chat route reads `workspace/agent.md` and appends it to the system prompt after scaffold docs. This ensures the agent always gets the full instruction set even if the agent.md file isn't read separately. Missing agent.md is silently skipped.

#### Stale Cleanup
`cleanupStaleWorkspaces` uses `Promise.allSettled` to ensure one failed deletion doesn't block others.

### Git / GitHub Integration Gotchas

#### restoreWorkspace vs createWorkspace
When re-creating an agent for an existing session (HMR, restart), use `restoreWorkspace()` — not `createWorkspace()`. The former detects an existing `scripts/game.js` on disk and skips scaffold recopy, preserving agent additions to `utils.js`, `gotchas.md`, and the git history. The latter would overwrite these with `cp --force`.

```typescript
// chat/route.ts — correct pattern
const isRestoring = jsonlExists(sessionId);
const workspace = isRestoring
  ? await restoreWorkspace(sessionId)  // preserves existing files
  : await createWorkspace(sessionId);  // fresh scaffold for new sessions
```

#### Tool Gating via Config
`github_push` is conditionally exposed to the agent based on `config.githubToken`. `getOpenAITools(config)` filters it out when no token is configured. New conditional tools should follow this pattern:

```typescript
// tools.ts
export function getOpenAITools(config?: AgentConfig) {
  return getOpenAIToolsFiltered('master', config);
}
export function getOpenAIToolsFiltered(role, config?) {
  return toolRegistry
    .filter((t) => allowed.includes(t.definition.name))
    .filter((t) => {
      if (t.definition.name === 'github_push' && !config?.githubToken) return false;
      return true;
    })
    .map(...)
}
```

#### GitHub Token Flow
The GitHub PAT flows: `SettingsModal (localStorage)` → `HomeContent (state)` → `POST /api/chat config.githubToken` → `AgentConfig.githubToken` → `githubPushHandler(root, config)`. The token is never stored server-side — matches existing BYO-Key architecture.

#### `gh` CLI Auto-detection
`lib/github.ts` checks `gh --version` before attempting CLI operations. If not installed, falls back to GitHub REST API via `fetch`. The `GH_TOKEN` env var is set per-process (not globally) for security.

#### Git Auto-commit After Build
In `app/api/chat/route.ts`, after a successful `build_game` tool result, `gitCommit(workspacePath, 'Build: game update')` is called. This is fire-and-forget — commit failures are silently ignored (the game still builds). The agent sees commits via `git_log`.

### Session Recovery Patterns

#### Workspace State Summary Injection
When restoring a session (`jsonlExists` returns true), the system prompt is extended with a "Session Restoration" block. This tells the agent about existing `game.js`, build status, `todo.md`, and recent git history — preventing the agent from restarting from scratch.

```typescript
// chat/route.ts — after system prompt assembly, before createAgent
if (isRestoring) {
  const gitLog = execSync('git log --oneline -5', { cwd: workspacePath });
  const hasGameJs = await fs.access(path.join(workspacePath, 'scripts', 'game.js')).then(() => true).catch(() => false);
  const hasBuild = /* check output/index.html */;
  const hasTodo = /* check todo.md */;
  parts.push(`\n=== Session Restoration ===\n...${{ gitLog, hasGameJs, hasBuild, hasTodo }}\nDo NOT restart from scratch...`);
}
```

#### UI State Reconstruction from Session API
`GET /api/session/{id}` now returns `hasBuild`, `hasTodo`, `todoContent`, and `gitPagesUrl` in addition to `messages` and `gameUrl`. HomeContent reconstructs ephemeral UI state (`buildResult` badge, `todoUpdate` card, `githubRepoUrl`) from these fields. New state-dependent UI features must add their reconstruction to this effect.

#### New Game from URL Guard
The session restoration effect in HomeContent now compares `urlSessionId !== sessionId` instead of just checking param existence. This prevents the "New Game" button from triggering a 404 when `?session=` is in the URL.

```typescript
// HomeContent.tsx — correct guard
const urlSessionId = params.get('session');
if (!urlSessionId || urlSessionId !== sessionId) return; // skip if IDs don't match
```

### Adding New Features

#### New LLM Provider
1. Add defaults, label and request extras in `lib/provider.ts` and `CONFIG.providers` (allow-list + `allowedBaseHosts`)
2. Implement `AgentSession` or reuse `DeepSeekAgent` (see `lib/agent/deepseek.ts` for reference), and add the provider to `factory.ts`
3. Let `SettingsModal.tsx` derive the provider from the endpoint host; put any model-id rule in `provider.ts` so `/api/chat` and `lib/agent-loop/commands.ts` enforce it too
4. Send every request through `withProviderExtras()`; update `lib/config.ts` (`allowedBaseHosts`) and the `DEEPSEEK_API_KEY`/`IAUTO_API_KEY` mapping in `.agents/skills/gameforge-e2e/scripts/run.mjs`

#### New Game Template
1. Add `game.js` to `workspace/templates/{name}/`
2. Game code must reference `document.getElementById('gameCanvas')` for the canvas
3. If using scaffold utilities, import pattern: the packager concatenates `utils.js` first
4. Reference `DEVELOPMENT.md` for gotcha patterns to avoid

#### New Tool
1. Define in `lib/agent/tools.ts` (JSON Schema parameters)
2. Add case to `invokeTool()` in `deepseek.ts`
3. Add path validation if tool accepts file paths

#### New Scaffold Doc
1. Add `.md` file to `workspace/docs/`
2. It will be auto-loaded into the system prompt (subject to 30K char truncation)
3. Gotchas are always preserved in truncated prompts — put critical rules in `gotchas.md`

## Repository synchronization and Durable Verify maintenance

GitHub `stage/gameforge` is the authoritative source. Obtain the exact remote commit and tree SHA independently (e.g. `git fetch` and `git rev-parse origin/stage/gameforge^{tree}`, or an authenticated GitHub tree lookup). Run `npm run repo:verify -- <expected-tree-sha>` before work and after syncing each candidate. The verifier uses a temporary Git index and object directory and checks raw bytes and modes, not just a few edited files. Ignored runtime files/dependencies are not included; never export `.git`, keys, runtime projects, or caches in a source snapshot. An exact reconstructed source tree is not proof of identical commit history. Do not replace user changes to make a gate pass.

Durable Verify is opt-in on Node 22.16+ with the same service-private volume, pinned Docker image and release SHA for web/worker. The queue v4 admission limit is `CONFIG.sandbox.maxConcurrent + CONFIG.sandbox.maxQueued` outstanding execution runs. `npm run forge:maintenance -- status|pause|resume` is a trusted local operator command (not a model tool). `pause` rejects new Verify mutations, fences active leases, and keeps original jobs/deadlines for possible resume; it does not terminate operating-system processes itself. For offline backup, first disable new entry, pause the queue, stop all web and worker processes, verify isolated containers have terminated, then copy the entire private volume and verify its SQLite integrity and accepted artifact digests. Never start an older executable against a newer schema or let old/new writers run simultaneously; keep durable-owned projects read-only and preserve original links until an explicit, verified rollback is available. Resume only on the intended restored volume and compatible release. No deadline reset and no automatic uncertain model retry.
