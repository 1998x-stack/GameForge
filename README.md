# GameForge · AI-Native 游戏研发与测试平台

[本地分阶段验收记录](docs/local-delivery.md) · [3D 关卡指南](docs/threejs-scene-studio.md) · [启动和备份指南](docs/deployment.md) · [工作流说明](docs/gameforge.md) · [Docker 验证](docs/stage-4.0-isolated-execution.md)

**本地体验**　打开试玩大厅，任选一款游戏，点击「用此模板创作」生成独立草稿。修改代码后选择「保存并验证」，查看自动测试报告、试玩验证版、核对手动检查项，再决定是否验收。通过验证的 2D 构建可回看源码、载入旧代码或另存草稿。游戏可导出为 HTML 或 ZIP。以上操作无需模型密钥。项目访问权限与当前浏览器的 Cookie 绑定。

**3D 关卡**　启动本地服务后打开[晶体接力](http://127.0.0.1:3000/?play=crystal)。收齐三枚晶体，到达发光终点。点击「用此模板创作」后，可切到「俯视图」检查路径，编辑关卡、试玩并构建。浏览器需支持 WebGL 2 和导入映射。ZIP 内的 `scene3d.json` 可重新导入编辑。

**Local walkthrough**　Play a starter and choose **Use this template**. Edit the code, save and verify it in Chromium, then play the tested build and review the evidence before accepting. Verified 2D snapshots support code recovery and copying to an independent draft. The Three.js editor builds local, offline-playable levels. Only AI requests require provider credentials and may incur charges.

<p align="center">
  <img src="https://img.shields.io/github/stars/1998x-stack/ai-game?style=for-the-badge&color=e94560" alt="Stars">
  <img src="https://img.shields.io/github/license/1998x-stack/ai-game?style=for-the-badge&color=0f3460" alt="License">
  <img src="https://img.shields.io/badge/Next.js-14.2-black?style=for-the-badge&logo=next.js" alt="Next.js">
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178c6?style=for-the-badge&logo=typescript" alt="TypeScript">
  <img src="https://img.shields.io/badge/DeepSeek-API-4d6bfe?style=for-the-badge" alt="DeepSeek">
  <img src="https://img.shields.io/badge/Playwright-45ba4b?style=for-the-badge&logo=playwright" alt="Playwright">
</p>

<p align="center">
  <img src="docs/images/gameforge-projects.png" alt="GameForge Projects" width="100%" style="border-radius: 12px; box-shadow: 0 0 60px rgba(233, 69, 96, 0.15);" />
</p>

<p align="center">
  <img src="https://github.com/1998x-stack/ai-game/actions/workflows/ci.yml/badge.svg" alt="Tests">
  <img src="https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square" alt="PRs">
</p>

---

## Refactor v2.0 (merged)

The **`refactor/v2.0`** work — non-destructive workspace lifecycle management, append-only session persistence fixes, filesystem validation hardening, browser-pool concurrency safeguards, regression tests and a full CI gate — is merged into `main`. See [the architecture audit and phased roadmap](./docs/refactor-v2-roadmap.md). This remains a **single-node stability upgrade**; untrusted code must run in a dedicated container/VM before public multi-user deployment.

## ✨ Core Capabilities

<table>
<tr>
<td width="50%">

### 💬 Natural Language Driven
Describe your game in Chinese or English — *"Make a neon-styled snake game"*, *"Build a space shooter with particles"*. The agent reads scaffold documentation, studies templates, and generates optimized code.

### 🤖 Subagent Delegation
The agent spawns up to 3 research subagents for low-signal-to-noise tasks — reading documentation, searching code patterns, gathering context — freeing the main agent for high-level game design decisions.

### 🧪 Automated Testing
`game_runtime` loads the built game in a headless Chromium browser, uses the fallback model to play it at controlled FPS, and reports edge-case issues: boundary collisions, game-over triggers, canvas sizing, score stagnation.

</td>
<td width="50%">

### ⚡ Streaming Generation
Every tool call, reasoning chain, and code output streams in real-time. The entire development process is transparent — not a black box.

### 🛡️ Model Resilience
Built-in fallback mechanism: when the primary model (deepseek-v4-pro) is unavailable, the system automatically retries with the fallback (deepseek-v4-flash) — for both the main agent loop and subagent delegation.

### 📋 Todo Visualization
Game plans are extracted from `todo.md` and rendered as interactive progress cards in the chat — progress bar, checkbox list with completion status, and next-task indicator.

</td>
</tr>
</table>

### Additional Features

| Feature | Description |
|---|---|
| 🎮 **Instant Preview** | Sandboxed iframe runs your game immediately. Keyboard, mouse, touch support. Fullscreen. |
| 🔄 **Iterative Refinement** | Multi-turn conversations refine every aspect — speed, scoring, visuals, mechanics. |
| 🧠 **Knowledge Flywheel** | 4 game templates, 20+ gotcha rules, complete Canvas UI guide. Utils and gotchas are agent-extensible. |
| 📦 **Self-Contained Builds** | Package local scripts and known assets into one HTML file; third-party URLs in generated code may still require a network. |
| 🔌 **BYO-Key Architecture** | Bring your own DeepSeek API key. No persistent server-side key storage. |
| 🌐 **Session Persistence** | JSONL file-based persistence survives server restarts. `?session={id}` restores full conversation + game state. |

---

## 📥 Download Your Game

After a successful **Build**, open **Game Preview** and choose **HTML** or **ZIP**.
The same versioned game can be downloaded more than once without rebuilding:

- **HTML:** a single browser-playable game file.
- **ZIP:** the HTML game, a version manifest, and usage instructions.
- **Three.js 3D** embeds Three.js r180. Open the file locally in a browser with
  WebGL 2 and import maps. New ZIP versions include the editable scene and license.
- **2D Agent games:** scripts and registered assets are embedded, but custom
  runtime network requests are not automatically bundled.

Download requests are scoped to the current authorized session. Each successful
build receives an immutable ID; failed builds do not replace the latest artifact.
See [Game download architecture and API](docs/downloadable-game-builds.md).

---

## 🚀 Quick Start

Use Node.js 22.13 or newer, npm and Git. From a fresh checkout run

```bash
npm ci
npx playwright install chromium
npm run dev -- -H 127.0.0.1
```

Open [GameForge](http://127.0.0.1:3000/). Use trusted code in development. The standard verifier creates disposable projects and a separate Next build directory, so it can run alongside the development server.

```bash
npm run test:all
# Include the production approval, image isolation and takeover checks
docker build -f sandbox/Dockerfile -t gameforge-sandbox:local .
export AI_GAME_SANDBOX_IMAGE="$(docker image inspect --format '{{.Id}}' gameforge-sandbox:local)"
npm run test:all -- --require-docker
# Repeat production restarts and competing-worker recovery 100 times each
npm run test:all -- --stress
```

Production requires a persistent session signing secret, writable local storage and an immutable local Docker worker for verification. Back up both `user_space/` and `.gameforge/` with the service stopped. A browser cookie still controls access. See [deployment and recovery](docs/deployment.md).

---

## 🏗️ Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                        AI Game Studio                             │
├──────────────────────┬───────────────────────────────────────────┤
│   Chat Panel (left)  │          Game Preview (right)              │
│                      │                                            │
│  ┌────────────────┐  │  ┌─────────────────────────────────────┐  │
│  │ User: "Make a  │  │  │                                     │  │
│  │   snake game"  │──┼─▶│   ┌───────────────────────────┐    │  │
│  └────────────────┘  │  │   │  🐍 Snake Game             │    │  │
│                      │  │   │  (sandbox iframe)          │    │  │
│  ┌────────────────┐  │  │   └───────────────────────────┘    │  │
│  │ Agent:          │  │  │                                     │  │
│  │  📁 read_file  │◀─┼──│   Score: 42  Level: 3              │  │
│  │  ✏️ write_file │  │  │                                     │  │
│  │  🔍 grep_file  │  │  │   [Error Console]                  │  │
│  │  🤖 delegate   │  │  │                                     │  │
│  │  🔨 build_game │  │  │   [Todo Card: 3/5 done]            │  │
│  │  🧪 game_rt    │  │  └─────────────────────────────────────┘  │
│  │  ✅ Build OK!   │  │                                            │
│  └────────────────┘  │                                            │
├──────────────────────┴───────────────────────────────────────────┤
│                   Agent Pipeline (17 tools)                        │
│   System Prompt → Scaffold Docs → Gotchas → Templates → Tool Loop  │
│         ↓                     ↓                                    │
│   scripts/game.js      build_game → output/index.html              │
│         ↓                     ↓                                    │
│   /api/preview/{id} → iframe   game_runtime → Playwright → Test    │
└────────────────────────────────────────────────────────────────────┘
```

### Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router) |
| Language | TypeScript 5.x |
| Styling | Tailwind CSS 3.4 |
| Agent SDK | DeepSeek API (OpenAI-compatible) |
| Testing | Playwright (headless Chromium) |
| Game Engine | HTML5 Canvas + JavaScript and Three.js r180 |
| Sandbox | iframe `allow-scripts` and an isolated Docker test worker in production |
| Persistence | SQLite WAL for Forge jobs and snapshots, file-backed projects and JSONL chats |

### Agent Tool Registry (17 tools)

| Tool | Parameters | Purpose |
|---|---|---|
| `read_file` | `path`, `offset`, `limit` | Read files (2K-line default) |
| `write_file` | `path`, `content`, `overwrite` | Write files (overwrite-protected) |
| `edit_file` | `path`, `old_str`, `new_str` | Unique-match text replacement |
| `list_directory` | `path` | List with deterministic format |
| `grep_file` | `path`, `pattern`, `context` | ripgrep search (JS fallback) |
| `build_game` | — | Package scripts → HTML |
| `load_skills` | — | Discover workspace skills |
| `write_todo` | `tasks[]` | JSON tasks → checklist |
| `set_error` | `message` | Report unrecoverable errors |
| `delegate_subagent` | `instruction` | Spawn research subagents (max 3) |
| `game_design` | `action`, `genre`, `reportId` | Inspect/compile design and acceptance cases |
| `game_loop` | `action`, `goal`, budgets | Durable bounded development/repair run |
| `game_runtime` | `maxSteps`, `fps` | Automated edge-case testing |
| `git_log` | `count` | Inspect session commit history |
| `git_diff` | `staged` | Inspect workspace changes |
| `git_status` | — | Inspect workspace status |
| `github_push` | `repoName`, `private` | Publish a built game (token-gated) |

---

## 📂 Project Structure

```
ai-game/
├── app/                          # Next.js pages + API routes
│   ├── page.tsx                  # Dynamic import entry (SSR disabled)
│   ├── HomeContent.tsx           # Split-panel layout + state management
│   ├── layout.tsx                # Root layout
│   └── api/
│       ├── chat/route.ts         # Agent chat (POST, SSE streaming)
│       ├── build/route.ts        # Manual build (POST)
│       ├── preview/[id]/route.ts # Game preview (GET, iframe source)
│       └── session/[id]/route.ts # Session history (GET, JSONL reader)
├── components/                   # React components
│   ├── ChatPanel.tsx             # Chat panel + Markdown + TodoCard
│   ├── GamePreview.tsx           # Sandbox iframe + fullscreen
│   ├── SettingsModal.tsx         # API key configuration
│   └── ErrorConsole.tsx          # Runtime error display
├── lib/                          # Core libraries
│   ├── agent/                    # Agent SDK (factory + DeepSeek adapter)
│   │   ├── types.ts              # Type definitions + StreamEvent
│   │   ├── tools.ts              # 17 tool definitions + handlers
│   │   ├── factory.ts            # Provider factory
│   │   ├── deepseek.ts           # DeepSeek agent (fallback-aware)
│   │   └── index.ts              # Barrel export
│   ├── build/packager.ts         # scripts + assets → single HTML
│   ├── workspace/manager.ts      # Session isolation + scaffold copy
│   ├── scaffold/reader.ts        # Scaffold document loader
│   └── session-store.ts          # JSONL persistence
├── workspace/                    # Scaffold knowledge base
│   ├── agent.md / claude.md      # Agent system instructions
│   ├── docs/                     # 4 game development guides
│   ├── templates/                # 4 game templates (snake, breakout, tetris, 2048)
│   ├── lib/utils.js              # 19 reusable engine classes/functions
│   └── skills/                   # Extensible skill system
├── docs/                         # Project documentation
│   ├── architecture.md           # System architecture
│   ├── agent-sdk.md              # Agent SDK reference
│   ├── tool-analysis.md          # Comprehensive tool analysis
│   ├── scaffold-system.md        # Scaffold system design
│   ├── skills-system.md          # Skill system design
│   └── adr/                      # Architecture Decision Records
├── assets/                       # GitHub Pages landing page
├── __tests__/                    # 105 test cases (Vitest)
└── CONTEXT.md                    # Domain context glossary
```

---

## 🎯 Design Philosophy

| Principle | Practice |
|---|---|
| **Scaffold-First** | Agent reads authoritative docs + gotchas + templates before generating code |
| **Knowledge Flywheel** | Utils, gotchas, and skills are agent-extensible — every solved problem becomes reusable knowledge |
| **Pure Canvas** | Zero WebAssembly, zero game frameworks — generated games are standalone HTML files |
| **BYO-Key** | No server-side key storage — API key lives only in browser localStorage |
| **Defense in Depth** | Four-layer path validation: `..` rejection → `user_space/` check → boundary check → symlink resolution |
| **Model Resilience** | Automatic failover to fallback model on API errors — main loop and subagents |
| **Deterministic Tools** | `formatDirectoryListing()` function guarantees output format — not just prompt-constrained |

---

## 🤝 Contributing

1. Read [CONTEXT.md](./CONTEXT.md) — understand the domain model
2. Read [DEVELOPMENT.md](./DEVELOPMENT.md) — developer gotchas and conventions
3. Extend the scaffold — add new templates, gotchas, or skills under `workspace/`
4. Add a new LLM provider — implement `AgentSession` interface (see `lib/agent/deepseek.ts`)
5. Add a new tool — define + register in `lib/agent/tools.ts` (see `docs/tool-analysis.md`)

**30+ gotchas documented** — covering canvas sizing, module scoping, event handling, text rendering, collision detection, and more.

---

## 📄 License

MIT © 2024 AI Game Studio

---

<p align="center">
  <sub>Built with ❤️ using <a href="https://nextjs.org">Next.js</a> · <a href="https://platform.deepseek.com">DeepSeek</a> · <a href="https://tailwindcss.com">Tailwind CSS</a> · <a href="https://playwright.dev">Playwright</a></sub>
</p>


## Stage 2.1 — Contract-driven Game Quality (development branch)

This branch adds a bounded `game.test.json` specification for deterministic
Playwright tests. Run `build_game`, then `game_runtime` to save a structured
report in `output/playtests/`. Legacy game testing is preserved when no
contract exists. See [the developer guide](docs/game-quality-contract.md),
[stage architecture and acceptance gates](docs/staged-architecture-plan.md)
and [example contract](workspace/templates/snake/game.test.json).

The test state probe uses `window.__GAME_TEST__.getState()` and should expose
small, non-sensitive scalar values only. Seeded `Math.random` is not full
time-deterministic replay; this feature is not a security sandbox.

## Stage 2.2 — Versioned GDD and Domain Game Skills (review branch)

Create project-local `game.design.json` from the four starter designs in `workspace/templates/<genre>/design.json`,
then use the Agent `game_design` tool:

- `action=templates`: view pinned genre templates and skill paths.
- `action=inspect`: validate GDD, state reachability and acceptance coverage.
- `action=compile`: produce bounded `game.test.json` without overwriting existing tests.
- `action=diagnose`, `reportId=<UUID>`: explain failed playtests linked to GDD requirements.

The four genre skills are copied into each workspace. The template game code exposes
a small read-only scalar state hook for tests. Manual requirements are never
counted as automated test passes. See [Stage 2.2 guide](docs/stage-2.2-game-design.md).

## Stage 2.3: Durable Agent Repair (development branch)

The opt-in game_loop tool runs a persisted GDD -> scoped-code -> build ->
Playwright -> evidence-review -> repair process one stage at a time.
It has bounded model calls/tokens/time, source integrity checks and an
authenticated human approval gate. No automatic publishing.
See [Stage 2.3 workflow](docs/stage-2.3-agent-loop.md).

## Stage 3.0: File-native Game Design Canvas

The **Game Preview / Design Canvas** tabs add a workspace-backed visual board.
Create and connect scene/mechanic/note/asset nodes, drag them on a grid,
edit attributes, undo/redo, and explicitly save `design.board.json`.
GDD mechanics are linked by stable reference IDs. Stale saves return 409,
so Agent or another browser tab's changes cannot be silently overwritten.
The read-only Code diff view shows changes to scripts/game.js. See
[Stage 3.0 architecture](docs/stage-3.0-visual-workspace.md).

## Stage 3.1 — Game Asset Library and Sprite Atlas

Use the **Asset Library** tab in Design Canvas to import SHA-256-addressed
PNG/JPEG/WebP images and WAV/Ogg/MP3 sounds. Record copyright/provenance labels,
preview media, link it to asset nodes, and generate deterministic PNG
spritesheets with frame coordinates. Catalog and blobs remain file-native;
duplicates are reused and unsafe content is rejected. See
[Stage 3.1 developer guide](docs/stage-3.1-asset-pipeline.md).


## P3 · Generated-asset symlink boundary (2026-11-09)

The generated-game packager now uses `lstat` before reading scripts and assets, and explicitly refuses symbolic links for the top-level `scripts/` and `assets/` directories. Without that check, `readFileSync`/`statSync` could follow an imported symlink outside an individual game workspace and embed an external file into the assembled HTML, potentially exposing local information in the preview. Tests build temporary external targets, confirm refusal and ensure the resulting HTML does not contain marker data. The original build rules, size limits and atomic successful output remain in place.

```bash
npm ci
npm test -- __tests__/packager.test.ts
npm run typecheck
```

This is a targeted file-system boundary regression, **not** a complete security audit of the API, sessions, agents or generated code. The production deployment still requires a server and separate secret management.

## Stage 4.0 — Docker-isolated playtests and cancellable jobs

For production, set AI_GAME_SANDBOX_MODE=required and pin a locally built
AI_GAME_SANDBOX_IMAGE to an immutable SHA-256. The Stage 2.1 contract runs
inside a resource-limited, nonroot network-disabled Docker worker; verified
JSON evidence and cancellable queue receipts are persisted locally.
See [Stage 4.0 details](docs/stage-4.0-isolated-execution.md) and the
session-bound /api/sandbox-jobs/<sessionId> API. Host browser fallback is
**development-only** and never safe for arbitrary untrusted games.

Stage 4.0 Isolated Tests is also available inside the Design Canvas tab,
with Run, Cancel and status tracking; it never bypasses owner permissions.
