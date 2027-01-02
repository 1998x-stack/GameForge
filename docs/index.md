# GameForge 文档

## 快速导航

| 文档 | 内容 |
|------|------|
| [本地交付与验收](./local-delivery.md) | 阶段任务、复测依据、命令与截图 |
| [3D 关卡创作](./threejs-scene-studio.md) | 晶体接力、俯视图、路径检查、构建和版本恢复 |
| [系统架构](./architecture.md) | 整体架构、数据流、模块关系 |
| [Agent SDK](./agent-sdk.md) | Agent 工厂模式、DeepSeek 适配器、工具定义、流式输出 |
| [构建流程](./build-pipeline.md) | scripts + assets → 单文件 HTML、脚本排序、模块化处理 |
| [脚手架系统](./scaffold-system.md) | 知识库结构、Gotchas、模板、Utils 扩展 |
| [技能系统](./skills-system.md) | Skills 目录、YAML 元数据、load_skills 工具、经验飞轮 |
| [工具系统分析](./tool-analysis.md) | 10 个工具详解、子代理系统、路径安全、扩展指南 |
| [API 接口](./api-reference.md) | /api/chat、/api/build、/api/preview、/api/session |
| [前端设计](./frontend-design.md) | 组件架构、SSR 策略、设计系统、Markdown 渲染 |
| [Docker 隔离执行](./stage-4.0-isolated-execution.md) | 生产镜像、执行边界、独立测试队列 |
| [GameForge 工程交接](./gameforge-handoff.md) | 实现入口、验证基线、数据与故障排查 |
| [持久任务设计提案](./gameforge-next.md) | 持久调度、故障恢复、实施顺序与验收指标 |
| [GameForge 产品与研发计划](./gameforge.md) | 需求、自动研发、验证与人工审核 |
| [Projects 设计方案](./projects.md) | 草稿恢复、构建记录、可交互原型与验收标准 |
| [部署指南](./deployment.md) | 本地开发、生产部署、GitHub Pages、环境变量 |
| [累计知识索引](./knowledge/README.md) | GF-022 经验教训 → 回归测试 → 提交 → 证据的可校验索引 |
| [受控知识迁移实验](./experiments/knowledge-transfer.md) | GF-023 A/B/C 预注册、离线桩、BLOCKED 与统计校验机制 |
| [自主参考游戏（WP06）](./reference-games.md) | 三个 iagent/standard 自主游戏及其契约、重放与证据 |

## 快速开始

```bash
git clone https://github.com/1998x-stack/ai-game.git
cd ai-game
npm ci
npx playwright install chromium
npm run dev -- -H 127.0.0.1
# 打开 http://127.0.0.1:3000/，可直接试玩并创建草稿
```

## 项目定位

GameForge 是本地游戏创作和验证平台。试玩大厅、代码编辑、设计画布、素材、3D 场景和工作台共享同一项目。常规操作无需密钥。可选的 AI 助手可按用户提供的 DeepSeek 配置参与修改。

运行环境需要 Node.js 22.13 或更新版本、Git、npm 和 Chromium。生产验收使用固定摘要的本地 Docker 镜像。项目、SQLite 和访问签名密钥的保存方法见[部署指南](deployment.md)。
