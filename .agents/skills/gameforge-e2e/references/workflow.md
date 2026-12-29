# GameForge 构建指南

## 从自然语言到可执行的目标

从请求中提取玩法循环、玩家输入、胜负条件、重开方式、视觉反馈、平台、指定模型、限制和交付目的。优先沿用仓库约定。缺少可逆的小细节时设合理默认并记录。用户要比较模型时固定起始设计、源码、种子和验收条件，每个模型使用独立的新运行。

生成一个 8–2000 字符的 goal 文件，只描述游戏需求和可测结果。适配器会附加设计、旧源码、失败证据和轮次信息。不要把凭据、完整工程、历史对话、外部工具授权写入提示词。例子如下。

> 为桌面键盘玩家制作原创的月面采矿游戏。保留现有方向控制和碰撞逻辑。深蓝色月面上以琥珀色显示矿石，顶部显示积分与连击。空格开始，向上键改变方向。连续采集两枚矿石后奖励双倍积分，碰撞结束，回车重置。暴露 phase、direction、headY、score、combo、gameOver。状态来自实际游戏逻辑。保留 gameCanvas，使用预载工具，不依赖网络。只返回完整 game.js。

配套检查应说明怎样稳定触发连击及期望分数。若现有种子和动作不能稳定触发，就把连击保留为人工验收项，报告覆盖缺口。不要为了通过而删除断言或硬编码状态。纯造型目标需要截图或人工对照。

## 项目入口

| 问题 | 查阅位置 |
|---|---|
| 项目术语、浏览器约束 | AGENTS.md、CONTEXT.md、DEVELOPMENT.md。以当前运行代码和测试校对旧文档 |
| 项目和权限 | app/api/session/route.ts 创建独立 UUID 与能力 Cookie，项目写入使用同源 Origin。app/api/source 验证语法和最新 revision |
| 设计与验收 | workspace/templates 下的 design.json 和 game.js，lib/game-design/gdd.ts、compiler.ts、lib/agent-loop/versions.ts 的 loadDesign |
| 模型与自动修复 | app/api/forge、lib/agent-loop/commands.ts、service.ts、engine.ts、adapter.ts。开发流程只请求完整单文件，不给模型工具或审批权限 |
| 打包与运行 | lib/build/packager.ts、artifacts.ts、lib/runtime/game-contract.ts、quality-runner.ts、lib/sandbox/runner.ts |
| 证据与交付 | app/api/preview、app/api/builds、scripts/check-downloads.mjs、__tests__/studio-browser.test.ts 和 provider-browser.test.ts |

Forge 开发与聊天工具链分开。lib/agent/factory.ts 和 app/api/chat 用于交互式工具调用。聊天的回退策略不适用于 Forge。独立的 Pi、mission 和 durable verify 实验也不代表通用模型支持。要求其他模型时先核实已有授权适配器。若无，明确指出接入缺口和仍能完成的验证部分。

## 设计与测试边界

- 当前 Forge 设计只接受 snake、breakout、2048、tetris 四个 genre。相同核心玩法可换主题并修改机制。复制相符的 design.json 后编辑 mechanics、controls、stateMachine 和 acceptance。保留结构校验和可重复的 seed。自定义设计不超过 64,000 字节，主源码不超过 120,000 字节。只提交单个模块，工具已预载，避免重定义。
- 写 1–2 个自动场景，每个最多 12 个动作，所有等待与按键保持累计不超过 6000 ms。使用 key、click、wait。通过 window.__GAME_TEST__.getState() 暴露可观察状态。先测启动与无错误，再测关键输入引起的状态变化。使用 canvas-size、state-equals、state-changed、game-over、no-errors。手工项需写 rationale。
- 完全不同的玩法可另走仓库的自定义 Canvas 路径。先检查 workspace/agent.md、lib/agent/tools.ts 与 lib/runtime/game-contract.ts。新建独立项目，使用用户授权的聊天或当前 Agent 生成 scripts/game.js 和 game.test.json，调用 buildGame、runIsolatedQuality 并比对 HTML 摘要。该路径没有本脚本的自动修复和验收，需另存证据。不能冒称走通了 Forge。
- 3D 请求参考 app/api/scene3d、lib/scene3d/model.ts 和 scripts/check-scene.mjs。创建带 level 的会话，读取场景与 revision，修改后调用场景保存、构建、下载和试玩。用 npm run test:3d 验证编辑器本身。不要把编辑器回归套件计作用户关卡的验收。

## 运行与证据

按需在具备 Docker 的机器上构建仓库沙箱。使用本地镜像 ID，保持同一终端环境。

```bash
docker build -f sandbox/Dockerfile -t gameforge-skill:local .
export AI_GAME_SANDBOX_IMAGE="$(docker image inspect --format='{{.Id}}' gameforge-skill:local)"
```

脚本启动可销毁的本地 Studio，创建会话、准备设计、用同一 Cookie 提交命令并跟踪返回的 runId。开发最多两次模型调用，含可能的一次修复。当前预算 20000 token，单次输出上限 4500 token，默认工作流期限 5 分钟。统计可能是估算或预留，不能作为账单。不要因超时或未知状态重复提交。

运行目录保存在 Git 忽略的 .gameforge/runs/ 下。summary.json 记录代码提交、工作区是否有改动、运行模式、模型、各轮 ID、用量及摘要。events.jsonl 保存轮询采样，完整阶段变更以 workflow.json 为准。报告保留动作轨迹、断言、异常和可用的失败截图。goal.txt 是任务目标，完整系统提示词由对应版本 adapter.ts 组装。不要归档原始请求、Cookie、环境、模型隐式推理或含密钥的控制台输出。

脚本比对最终源码、合同、报告、预览、HTML 与 ZIP 中的 index.html。需要复验交付时使用已保存的 game.design.json 和 game.js 作为 --design 与 --source。相同 seed 有助复现游戏行为，模型输出和构建标识不保证相同。需要验证整个应用发布链路时另跑 npm run test:all，具备固定镜像时可加 -- --require-docker。
