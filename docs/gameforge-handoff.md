# GameForge 工程交接 · 从单进程运行到可恢复的研发任务

> **历史记录**　以下内容保留提出方案时的实现状态与原始故障。单机 SQLite 任务恢复、版本快照、统一测试并发控制及当前验收结果见[本地交付记录](local-delivery.md)。现行启动与备份步骤见[部署指南](deployment.md)。

2026-12-17 · 分支 `stage/gameforge` · 起点 `4bdd9eb`

**接手后的第一件事**：在独立进程中复现一次本地验证中断。等检查点进入 testing 后终止执行进程，重新启动服务，观察项目仍然可见、任务却没有执行者。下一阶段的第一条验收标准是让这轮验证自动接续，最终只产生一个可审核结果，全程零模型调用。

[产品规格、界面与本地体验](gameforge.md) · [下一阶段实施规格](gameforge-next.md) · [早期 Projects 设计](projects.md)

## 交付边界

| 提交 | 交付内容 | 接手入口 |
|---|---|---|
| `f5d04ee` | 构建尝试、受限执行循环、测试与审批完整性 | [engine.ts](../lib/agent-loop/engine.ts)、[service.ts](../lib/agent-loop/service.ts) |
| `749940f` | 按浏览器授权发现项目，恢复没有聊天记录的草稿 | [projects.ts](../lib/workspace/projects.ts)、[会话读取](../app/api/session/[sessionId]/route.ts) |
| `7252850` | Projects、Forge 控制台、启动与审核接口 | [HomeContent](../app/HomeContent.tsx)、[ForgePanel](../components/ForgePanel.tsx)、[Forge API](../app/api/forge/[sessionId]/route.ts) |
| `8b371fb` | 生产重启、独立浏览器、关页后验收和历史测试 | [重启脚本](../scripts/projects-smoke.mjs)、[审核脚本](../scripts/forge-check.mjs)、[CI](../.github/workflows/ci.yml) |

四个提交一起验收。原型 projects.html 使用样本数据。实际应用从根路径加载 Projects。合入 main 会触发已有的 [Pages 工作流](../.github/workflows/deploy.yml)，它只发布 assets 目录。运行 GameForge 需要 Node、可写持久磁盘与 Chromium。

## PR #9 整合后的运行条件

从 [PR #9](https://github.com/1998x-stack/ai-game/pull/9) 的 `5ff42c4` 移植隔离执行器、任务回执、Studio 面板和测试。旧验证数字保留作合并前基线。当前验收分成两条路径。

- **本地开发**。可信模板可用开发模式下的 Chromium。Design Canvas → Isolated Tests 始终需要 Docker。该面板优先读取 game.test.json，缺失时编译 game.design.json。Forge 自身继续使用本轮设计合约，两者结果不能相互代替。
- **生产服务**。在运行服务的同一台机器上按[隔离部署说明](stage-4.0-isolated-execution.md)构建镜像。设置 AI_GAME_SANDBOX_IMAGE 为本地不可变摘要。缺失或格式无效时，Forge 在启动前返回 503，不预留模型调用。镜像存在性与守护进程权限还需实际运行验证。Docker 路径返回 JSON 证据，未传回浏览器截图。HTML 上限为 1,000,000 字节，大型构建需先处理资源体积。
- **CI**。无镜像时，生产脚本验证拒绝启动。配置本地镜像摘要后，同一脚本走真实 Docker、人工验收与旧请求拒绝路径。容器测试仍需 RUN_REAL_DOCKER=1 单独开启。下列历史数字记录于整合之前。
- **调度**。Forge 直接调用隔离执行器。Design Canvas 的独立队列最多运行两个、等待十二个任务，其限额不覆盖 Forge。回执位于 output/sandbox-jobs/。进程重启后查到丢失所有权的运行中任务会标为 interrupted，需手动重试。不能把回执当作持久调度。

## 本地复现

使用 Node 22、npm 和 Git。建议在独立检出目录执行，避免与正在运行的开发服务共享 .next 或运行时数据。

```bash
npm ci
npx playwright install chromium
npm run typecheck
npm run lint
npm test
npm run test:browser
# 浏览器测试使用开发构建。切换前停止其他 dev 服务并移走缓存。
cache_dir="$(mktemp -d)"
if [ -d .next ]; then mv .next "$cache_dir/next-dev"; fi
npm run build
node scripts/projects-smoke.mjs 5
```

- 常规测试 213 项通过。另启真实浏览器模式的 7 项测试全部通过。开发替身只替换源码生成，构建、键盘输入、状态检查、失败截图和复测都实际执行。
- 生产重启压力测试用参数 100。上次本地运行每轮校验 5 个项目的 186 个非 Git 文件，100 轮摘要一致，无意外创建，另一浏览器携带错误签名看不到项目。文件数随脚手架变化，断言比较本轮基线。
- 关页测试另外验证了加载模板、提交本地验证、关闭标签页、重开预览、按空格进入游戏、接受首轮、启动下一轮、查找上一版和拒绝过期审批。测试中的人工确认由浏览器自动点击，仅验证审批机制。
- **目前没有证据证明执行进程崩溃后能自动续跑。** 重启压力测试覆盖已保存项目。关页测试期间服务保持在线。付费 DeepSeek、跨机器调度、真实用户体验均未验证。

## 追踪一次运行

1. [Projects](../components/Projects.tsx) 通过 GET /api/projects 获取已验证的 HttpOnly 凭证所对应的项目。根页只读。显式创建时 POST /api/session 写入工作区与标题。签名依赖稳定的 AI_GAME_SESSION_SECRET，凭证当前有效期 30 天。链接里的 UUID 单独使用没有访问权。
2. 进入 /?session=…&view=forge。prepare 从受控模板加载设计，仅在没有业务脚本时初始化源码。已有 design 文件会阻止重复初始化。[编译器](../lib/game-design/compiler.ts) 将明确的自动验收项转为场景，人工项留给用户。当前最多两个自动场景，每个最多 12 个动作，等待和按键总时长最多 6 秒。
3. verify 以零模型预算运行。develop 由用户发起，前端仅传所需模型配置。后台默认至多两次调用、五分钟、20,000 token 停止条件。响应后才知道用量，无法保证账单上限。processState.forgeJobs 只在当前 Node 进程内共享。
4. 每次 advanceLoop 推进一个阶段。生成前持久化调用预留。构建后读取对应的不可变 HTML，用受限 Chromium 执行带种子的输入。失败可进入 repairing，环境不完整、被外部编辑或超预算会进入 needs-human。通过进入 awaiting-approval。
5. POST /api/forge/{sessionId} 使用当前 runId，首次为 null。approve 另需 reviewed=true。审批时复查输入、当前构建 ID、归档、预览和报告。accepted 记录本地决定，不会发布。新一轮开始时归档上一轮终态，界面显示最近 12 轮。
6. 另外还有 [game_loop 工具](../lib/agent/tools.ts) 和 [旧审批路由](../app/api/game-loop/[sessionId]/route.ts)。旧路由没有新面板的 runId 和 reviewed 请求约束。下一阶段必须统一这几个写入口，避免只改 UI。

## 磁盘与信任边界

以下相对路径位于 user_space/{sessionId}/，标题例外。

| 文件 | 用途及恢复注意事项 |
|---|---|
| agent.md、session.jsonl | 脚手架标记与聊天事件。聊天可为空。必须保留 DeepSeek reasoning_content，禁止把整个聊天记录复制进队列。 |
| scripts/、assets/、game.design.json | 当前可编辑内容。设计与测试合约分别计算摘要。design.board.json 和 scene3d.json 走独立保存流程。 |
| output/agent-loop/state.json | 当前检查点。id 是研发轮次，reportId 是某次浏览器测试，buildId 是游戏制品，三者不可混用。 |
| output/agent-loop/baseline-game.js、runs/ | 当前轮开始前的单文件备份和历史状态。恢复只改 game.js。以前的 HTML 下载无法恢复全部可编辑素材。 |
| output/build-attempts/、output/latest.json | 前者记录尝试与结果，后者指向成功制品。新构建失败时，两者会指向不同事件。 |
| output/builds/{buildId}/、output/playtests/ | HTML、ZIP、清单及测试 JSON、失败截图。通过受保护接口下载。不要将 output 作为静态目录公开。 |
| user_space/.projects/{sessionId}.json | 工作区之外的标题元数据。迁移时连同项目文件及签名密钥的安全备份一起规划。密钥不放进项目目录或 Git。 |

## 值班排查

| 症状 | 先查 | 安全动作 |
|---|---|---|
| 项目突然消失 | 浏览器、访问主机、凭证到期、签名密钥是否改变 | 回到原浏览器和主机。检查持久卷，避免用空工作区覆盖原目录。 |
| running=false 且阶段未结束 | deadlineAt、generationReserved、运行日志 | 无预留且未过期时可显式恢复。预留状态不明时对账，禁止自动重发。 |
| 本地验证失败 | 报告的 checks、pageErrors、trace、截图及 Chromium 安装 | 先区分程序错误与环境不完整。环境失败不消耗修复调用。 |
| 审批被拒绝 | 请求 runId、最新制品、输入和报告摘要 | 刷新后对当前源码重新验证。不要手改状态文件绕过校验。 |
| 撤回后画面仍是候选版本 | 备份只覆盖 game.js，预览来自上次构建 | 重新执行本地构建与验证，再核对下载 ID。 |

上线前需保持 UUID 校验、路径真实边界与符号链接检查、静态导入 buildGame、预览 iframe 仅 allow-scripts、错误脱敏和 GitHub 工具令牌门控。现有浏览器沙箱仅处理浏览器层隔离。不要直接把当前单机工作区开放给互不信任的租户。
