---
name: gameforge-e2e
description: 在 GameForge 仓库内用一句话完成游戏生成、指定模型实测、已有源码复验、模板构建或失败复盘。将玩法需求转成提示词和可执行验收，启动隔离的本地 Studio，调用 Forge，跑浏览器测试，交付 HTML、ZIP 和逐次日志。Use for GameForge end-to-end game builds, model evaluation and reproducible playtests. 普通代码阅读、单纯解释需求或只运行仓库单测无需触发。
---

# GameForge 游戏构建与验证

把请求转成一项可复核的实验。先用一句话说明要做的游戏、使用的模型、如何判定成功，然后直接执行已授权的步骤。遵循用户的语言和项目 AGENTS.md。

## 选择路径

- **指定模型开发**。用户要求用某个模型生成或改造游戏时，先读 [构建指南](references/workflow.md)，写本次目标文件，再调用下方的模型开发命令。使用用户指定的模型 ID。仅当用户授权使用项目默认选项时，从 lib/config.ts 读取默认值。真实请求可能产生费用。
- **只验现有游戏**。用模板名，或传入单文件源码与匹配的设计文档。一次验证不调用模型。如仅有一句创意且允许由当前 Agent 实现，可自行写源码再用此路径，标明作者和验证器。不能把这种做法算成指定外部模型实测。
- **测试生成与修复管线**。可用本地模拟服务故意让第一轮失败，验证第二轮是否真的收到了失败证据。只在测试管线或排查问题时使用。缺少真实模型授权时，报告阻塞点，不把模拟结果替代真实请求。
- **其他类型**。3D、非内置玩法、其他模型和公开部署先查 [适用范围与项目入口](references/workflow.md)。保留用户提出的机制和模型，不静默改成相似模板、默认模型或静态截图。

## 执行

在仓库根目录使用 Node 22.16+。检查 package.json、node_modules、Playwright Chromium。缺依赖时按需执行 `npm ci`、`npx playwright install chromium`。脚本在临时目录运行独立 Next 服务，只监听回环地址，不复用用户项目或端口。脚本依赖当前仓库的 __tests__/studio-server.ts。

```bash
runner=.agents/skills/gameforge-e2e/scripts/run.mjs
# 任选与请求匹配的一条
node --experimental-strip-types "$runner" --template breakout
node --experimental-strip-types "$runner" --template snake --fixture
node --experimental-strip-types "$runner" --template snake --model deepseek-v4-pro --goal .gameforge/briefs/moon.txt
node --experimental-strip-types "$runner" --design .gameforge/briefs/game.design.json --source .gameforge/briefs/game.js
```

模型示例中的 ID 和文件均按任务替换。真实开发通过环境变量授权：`--model deepseek-*` 使用 DEEPSEEK_API_KEY 并发送到 DeepSeek 默认端点；`--model iagent/*` 使用 IAUTO_API_KEY（可用 IAUTO_BASE_URL 覆盖默认的 https://iagent.iauto.com/v1）。无需打印、粘贴或持久化密钥。把每次的新文件放入独立的 .gameforge/briefs 子目录，避免覆盖旧任务。使用 `--design` 代替 `--template` 并省略 `--source` 可从空白代码开始模型开发。

模型输出和自带源码优先使用 AI_GAME_SANDBOX_IMAGE 指向的本地不可变 Docker 镜像。具体命令见指南。仅在可信开发环境且用户允许本机执行时加 `--allow-local-browser`。保留生产隔离要求。模板与模拟服务默认使用开发版 Chromium。

## 判定和交付

1. 记录脚本首行的 .gameforge/runs/UUID 路径。检查退出码及 summary.json。核对 mode、model、modelCalls、tests 和最后的 phase。真实请求异常或预算耗尽时，不自动开启另一轮付费任务。
2. 读 workflow.json、每次 report-*.json 的 actions/trace、checks 和 pageErrors。列清哪些行为被测试覆盖，哪些只写在目标里。如用户指定了新机制，要求能区分原版与新版的断言或额外试玩证据。只有基础测试通过时，明确说明新机制尚未验证。
3. 自动化通过后给出可点击的 index.html、game.zip、game.js、summary.json 及关键证据路径。报告模型调用次数、token 统计、失败与修复、人工待验项和下一步。失败时给出最早的有效错误、当前阶段、保留物及最短复现命令，不宣称已交付成品。
4. 脚本结束时关闭临时服务并清理临时项目。导出的文件可离线打开，不能继续访问已关闭的会话。awaiting-approval 表示候选版本通过自动化。人工验收、公开发布、推送仓库都是独立操作，不默认执行。
