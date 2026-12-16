# GameForge Master Plan v1.0 — Golden Release R1

日期：2026-12-17。状态：战略已确认，实施尚未开始。目标分支：`stage/gameforge`。审计基线：`5b952893c129b60c128fd312a0b477d8d8abce87`。本文是跨模块主计划，不替代 [gameforge-next.md](gameforge-next.md) 的恢复实施细节；如有冲突，先记录 ADR 并由维护者确认。本文中的数字是拟议验收门槛，不是实测结果。

## 1. Mission 与已确认的决策

GameForge 是 AI-Native Game Engineering Infrastructure。真实游戏是研发载体，Harness 是核心产品，Agent 是执行者，独立证据决定技术验收，人类保留批准权。

| Q | 选择 | 决策 |
|---|---|---|
| 01 | B | AI-Native Game Engineering Infrastructure |
| 02 | D | End-to-End Verified Game Evolution |
| 03 | B | 2D Roguelite reference game |
| 04 | C | Hybrid Environment，同一游戏核心支持 headless/browser |
| 05 | C | Harness-Centric Hybrid，确定性调度与智能决策分离 |
| 06 | D | Golden Vertical Slice |
| 07 | B | Mission 001: Enemy Evolution — The Charger |
| 08 | C | Evidence-Centric Independent Verification |
| 09 | C | Capability-Scoped Coding Agent |
| 10 | C | Causal Ablation Benchmark |
| 11 | C | Strangler Fig，双轨迁移 |
| 12 | D | Engineering + Product + Research |

北极星：独立验收成功任务数 / 实际启动任务数，所有失败、超时、取消、预算不足都记录并报告；另报告成本/成功、人工介入、回归、重复提交、重放一致性。R1 仅支持单机持久磁盘、可信操作者的 2D 工作流，不声称通用引擎、公网敌对多租户或生产 SLA。不建设通用 ECS、3D 引擎、固定多 Agent 公司、插件市场、RL 训练平台、大规模资产生成、商业化支付。保留旧游戏生成和 3D 路径，不主动迁移。

## 2. 已审计事实与风险

- [AGENTS.md](../AGENTS.md) 规定 Next/React/TS 风格、UUID/realpath 校验、iframe 禁止 allow-same-origin、静态导入 buildGame、脱敏、保留 DeepSeek reasoning_content。先读 CONTEXT.md、DEVELOPMENT.md。
- 基线树 272 条目、29 测试文件。对应 [Actions 49892677128](https://github.com/1998x-stack/GameForge/actions/runs/49892677128) 整体失败；quality 224 passed/9 skipped，实际 Chromium 8/8、Docker 1/1。生产 browser-smoke/sandbox-isolation 失败：forge-check.mjs 的 POST 响应状态与预期不符。可能误抓 prepare 的 200，尚未证实；先复现和关联命令，不通过弱化断言修绿。历史 100 次重启检查不是任务中断自动恢复证据。
- lib/agent-loop/service.ts 的进程 Map、lib/sandbox/jobs.ts 的内存队列不能保证自动接续；Forge 直接调用 Docker，未共享队列限额。engine.ts 模型预留清除到候选落盘存在崩溃窗口。
- adapter.ts 主要返回完整 scripts/game.js，不具备受控多文件工具循环。lib/game-design/compiler.ts 只编译已声明验收，不自动发明自由文本目标的可靠断言。现有 Forge 合约限 2 场景、12 动作/场景、等待+按键 6 秒；GEP v1 应与旧合约并存，不放宽旧边界。
- lib/runtime 浏览器观测多为游戏自报 scalar state、canvas 与错误，种子化 Math.random 不等于确定性时钟。Docker CJS 验证逻辑有重复，不能假设两实现一致；Docker 路径无截图返回。
- [handoff](gameforge-handoff.md) 与 [next](gameforge-next.md) 已明确恢复设计，真实付费 DeepSeek 尚未验证。此计划不是完成报告。

## 3. 系统架构

控制面：Studio / CLI -> Intent & Acceptance -> Command Service -> SQLite Run/Job/Operation/Event -> Worker -> Principal Agent -> capability tools。数据面：candidate workspace -> Game Core -> headless/browser adapters -> immutable trace/build -> independent verifier -> human approval -> accepted version。研究面：Benchmark runner -> 同一任务、输入、模型、预算、独立最终 verifier -> 原始数据与分析。所有面使用 versioned IDs、manifest hashes，不能让 Agent 自行修改可信验证器或发布。

候选路径（先核对实际代码，不强制按名字搬迁）：
- 保留 app/components、lib/build、lib/sandbox、workspace/skills、旧 API 和 runtime；新接口从 lib/agent-loop 的 job-store/worker/command-service 切入，沿用 next.md。按项目 feature flag 切换；同项目只允许一个所有者/写入源，禁止新旧 worker 并行认领。
- 新增 lib/game-environment/（协议、状态/动作校验、适配器）；参考游戏独立 tracked fixture，例如 workspace/reference-games/roguelite/（core、render、input、config）。候选运行时业务文件写入隔离目录；不让模型访问仓库 .git 或服务配置。
- lib/agent/ 扩展 provider-neutral scoped tool adapter；lib/game-design/ 扩展 intent compiler；lib/runtime/ 引入 trusted verifier 与独立执行边界；lib/build/ 扩展完整源码制品 manifest；lib/benchmark/ 或 benchmarks/ 提供 CLI/fixture registry/runner；__tests__/ 保持现有测试风格。候选目录命名为建议，优先复用现有约定。
- 保留现有 Next/TypeScript、Vitest、Playwright、Docker；SQLite 驱动需检查 Node 22 小版本、锁、部署卷与打包兼容性后 ADR 决定。不要引入 Redis/K8s/向量库或微服务，除非有实证需求。

## 4. 核心协议与不变量

GEP v1：reset(seed, config)；step(action, ticks)；observe()；snapshot()/restore(snapshot)；replay(trace)；getEvents(cursor)。动作是受限结构化输入（移动向量、暂停/重启等按合约允许），不是任意 JS；浏览器真实键盘/鼠标适配为同一 tick 输入。观察包括 schemaVersion、tick、entity stable IDs、position/velocity、health、enemy FSM、timers、events、terminal reason；区分 agent-visible 和 verifier-only 字段。快照包括 RNG state、tick、entities、timers、配置摘要；trace 包含 core/build/protocol versions、seed、初始快照摘要、逐 tick 动作与事件、周期状态 digest、终态、错误。限制输入范围、动作频率、步数、实体数、字节数、运行时间。拒绝未知版本和非有限数。

固定模拟步长（建议 60 Hz，待确认），禁止 core 读取 Date.now、performance.now、Math.random、DOM 或外部 IO；显式 seed PRNG；稳定实体遍历与碰撞顺序；渲染只消费 state，不修改 core。相同运行版本/配置/seed/action trace 下 canonical state digest 一致（浮点差异策略需预先定义；跨平台位级确定性不作承诺）。浏览器输入采样映射到 tick，测试实际渲染与实际输入，同时比对 headless；共享逻辑的一致性不代表规则正确。人工观察和独立参考断言仍必要。

Intent 合约：id/version/source intent、preconditions、actions、temporal assertions、invariants、manual criteria、resources/budget、approval、digest。先验证前置条件是否成立，防止 vacuous pass。人类批准后冻结，变更创建新版本并使旧报告失效。开发可读公开合约，可提交辅助测试；独立隐藏验收、可信验证配置和最终审批不可写。不能把模糊“有趣”自动宣布通过。

Harness：runs/jobs/operations/events/commands 遵循 next.md；单一命令服务、CAS expectedRevision、idempotency key+payload hash、runId、buildId、epoch、lease/heartbeat；短事务完成状态/事件/下一步 enqueue；不在事务内等待模型；先落盘校验不可变制品再事务发布引用；stale lease、旧 revision、取消、输入变化拒绝提交；崩溃孤儿隔离后对账。verify 无模型，先恢复；develop 的外部请求结果不确定时 needs-human，自动重发为零，不能承诺外部模型 exactly once。模型密钥不落盘，不进入容器/日志；恢复缺凭证时暂停。任务 deadline、预算不因接管重置。所有 sandbox 请求共享并发/队列限额。

建议状态：queued -> planning -> implementing -> building -> verifying -> repairing (有界循环) -> awaiting-approval -> accepted；verify 可跳过 planning/implementing；failed/canceled/needs-human 分开。accepted 是本地审批而非公开发布。基础设施故障不计为游戏缺陷，不触发无意义模型修复。每条边由 command service 验证；失败重试策略写入 manifest。

Agent：工具 read/search/list、apply_patch（按任务允许路径）、run_allowed_check、build、simulate、replay、inspect_evidence、request_capability；typed schema + validator；工具输出是数据、不可作为指令。拒绝路径逃逸、symlink/race、shell 任意参数、网络、依赖安装、凭证访问、Git 元数据、修改可信 verifier/策略/审批、跨项目访问；真正的隔离需 OS/容器与 mount 边界，不只字符串 allowlist。运行候选代码使用非 root、无网络、只读 rootfs、资源/时间限制、独立临时可写目录；不挂载 Docker socket；固定镜像摘要。依赖变更和网络/付费操作单独获批。日志保留操作、工具结果、摘要和公开决策说明，不要求私有推理链；敏感内容脱敏，限制大小。

## 5. Reference Game 与 Mission 001

独立人工维护可信最小基线 V0：2D top-down arena、移动、障碍物、普通追踪敌人、攻击、HP、死亡、重启、得分/生存时间、清晰可玩渲染；不预先实现 Charger，也不泄露答案。headless/browser 使用相同 core；冻结 V0 源码、合约、fixtures、验证器版本；任务输入候选只允许改业务模块。真实玩家体验需人工试玩。

Mission 001：从自然语言要求新增冲锋敌人。Chase -> Windup -> Charge -> Stunned/Recover -> Chase；无碰撞时必须有有限冲锋结束路径，死亡终止全部后续事件；攻击方向锁定时点、伤害结算规则、冷却、障碍碰撞/世界边界、预警与公平性在合约冻结前明确。

候选参数（需策划确认，不是用户已批准）：60 Hz；预警 0.75s、冲锋 0.5s 或碰撞停止、眩晕 0.8s、冷却 1.5s；速度/伤害、触发距离和躲避阈值由 V0 尺寸和速度先导实验决定。避免虚假精确；合约审阅前不得将这些设为不可变产品要求。

验收例：给定距离触发追踪到蓄力；蓄力速度为零且可见预警持续满足阈值；锁定方向后按冻结规则不追踪转向；高速冲锋不能穿过薄墙；碰撞后一次眩晕且限时退出；无障碍时有限时间恢复；单次冲锋同一目标按约定最多结算一次；死亡/重启清理计时器、事件与种子状态；普通敌人回归测试通过。站立/横移/反应延迟策略在成对随机种子下比较生存和受伤；公平性阈值提前冻结，不能仅凭模拟证明人类体验。视觉验证须使用真实 browser 截图/像素区域、事件与实际输入对齐；不能只读 getState()。无截图的 Docker 路径须增加受限证据通道或明确人工验收未完成。

## 6. 独立验证与证据

L0 trust/integrity：source, assets, config, contract, tools, image, build, report digests；审批绑定精确候选和 expectedRevision。L1 types/lint/build/static；L2 unit/integration/temporal FSM/property、collision independent reference；L3 hidden tests、mutation、coverage-guided constrained exploration；L4 headless 多种子/策略、replay 与 browser 差分、统计；L5 real browser visual/input/performance + human review。不得以候选自报 success 或 LLM judge 作为唯一依据。

变异集至少 10 个非等价缺陷；预先标记 critical，例如穿墙、预警缺失、无限眩晕、重复伤害、伪造状态、方向锁定失效、无障碍死锁、reset 残留、seed 失效、边界错误。可信 reference 先通过；变异必须可构建、由针对行为的测试杀死，区分编译失败/timeout/等价/无效 mutant，保留分母和审查理由。目标 >=90% 有效变异检出且 critical 全检出；候选开发不可读隐藏实现。隐藏测试在独立 verifier 进程/目录，不能随候选打包或给模型完整失败细节。

Evidence manifest（逻辑结构，不一定单目录）：mission id、run id、attempt/epoch、input/source/contract/seed/tool/model/image digests、code diff、build artifact、trace、test/mutation report、simulation CSV/JSON、benchmark config/results、human decision、timestamps、cost、errors、reproduction README。不可变受保护存储；只暴露授权下载；不提交用户源码、密钥、完整模型请求、原始敏感日志到公开 Git。Git 保存合成 fixtures、实验配置和脱敏可复现结果；大对象受控存储并记录 digest。

## 7. 分阶段实施与硬门槛

遵循依赖关系，不按日历虚报进度。每个 PR 先 failing test 再实现、测试、review；门槛通过才进入依赖阶段；外部资源缺失时记录 blocked，不以 mock 替代真实实验。无安全边界时不运行不可信代码。

| 阶段 | 交付 | Gate |
|---|---|---|
| R1.0 基线 | 复核 HEAD、AGENTS/CONTEXT/DEVELOPMENT、CI、脚本；复现 smoke、定位真实原因、修复；保存基线和迁移 ADR | typecheck/lint/test/build/真实 browser/Docker/生产 smoke 均通过；没有删除有效断言或跳过失败检查 |
| R1.1 恢复 verify | 依 next.md PR1-3：fail-first 恢复、SQLite 单写、独立 worker、租约、全局配额、staged build、命令/审批统一；不调用模型 | 100 次双 worker 竞争零重复有效提交；100 次随机中断、符合原期限与输入条件的全恢复、p95 接管 <45s；stale/cancel/tamper/replay 拒绝；保留 100 次生产重启基线 |
| R1.2 Reference + GEP | 可信 V0、冻结 seed/clock/core、browser/headless、协议与独立 smoke；10+ 先导任务/变异候选的最小 registry 可先收敛为 Mission001 核心测试，不要求完整 benchmark | 可玩；至少 100 组预注册 seed×policy 测试轨迹的共同状态一致；真实输入/画面、错误与重启检查；snapshot/restore 重放一致 |
| R1.3 Scoped Agent + develop | 多文件 read/search/patch/build/test、候选隔离；next.md PR4-5 模型 operation 持久化、预算、审计、回退；intent 草案与冻结 | 拒绝未授权文件/网络/命令、symlink、旧审批；每个模型故障点 >=10 次替身测试，未知结果零自动重发、已落盘结果 100% 复用，秘密命中 0；真实模型调用须单独批准 |
| R1.4 Mission001 | 在 V0 上执行真实 Agent，记录每次 patch、构建、失败、修复、最终制品 | 至少一次真实 LLM 成功，无人工代写候选；批准公开合约与隐藏测试通过；不以 mock/人工实现冒充；缺密钥/额度即 BLOCKED |
| R1.5 Verification | 冻结独立评估器、关键变异与 held-out seeds；≥100 组模拟、真实 browser、回归、故障恢复、人工试玩 | 有效 mutation ≥90%，critical 全检出；共同轨迹一致 100%；无关键回归/未授权发布；报告可重放；人类批准只在证据满足后 |
| R1.6 Research | benchmark 先导，6 组累加与必要反向消融，原始结果与统计报告 | 先导可复现；预算与功效决定正式 N，目标 20+ 次/组但不足则标 exploratory；不得以显著性或正收益作为强制成功条件 |
| R1.7 Studio & Release | 在前面阶段持续接入最小 UI，最终整合 intent、任务状态、live game、证据、候选与已接受版本、人工审核；迁移与回退演练、README | 从真实 UI/CLI 跑通同一 mission；已批准的制品可重建；旧入口回归、CI、回退、远端 commit/CI 一致；维护者批准前仅 candidate |

R1.1 与 R1.2 可在明确接口后并行，不得同时迁移同一写入源；R1.3 依赖 R1.1；R1.4 依赖 R1.2/3 和冻结验收；独立验证基线必须在 R1.4 之前建立，R1.5 扩充与实测；实验设计在 R1.2 开始、正式评测在稳定系统后。初始 PR 优先恢复 verify 的失败复现，不先投入完整游戏制作。已完成的旧模块不得被无理由删除。切回旧版前停止领取、撤销 lease、导出/核对制品，未知费用操作不得由旧循环重跑。

## 8. Empirical Evaluation

研究问题：固定同一模型与外部条件，GameForge 各项工具、知识、环境、反馈对真实任务成功率、成本和可靠性有多少贡献？

G0 无工具 LLM（相同任务输入与可见基线，通过统一受控 patch 提交）；G1 通用 read/search/patch/build；G2 + 固定 Skills；G3 + semantic GEP/headless/replay；G4 + 一次公开验证证据（不得交互修复，仍须允许基础构建；冻结反馈次数）；G5 + 结构化验证反馈及有界修复。所有组统一 final hidden verifier 与安全环境，终评结果不返回研发循环；定义公平的提交接口、可见文件、同预算上限、模型版本、温度、采样参数、初始 commit、任务、截止时间、工具/技能版本。G4/G5 的差异是验证反馈用于迭代的权利，不是终评标准不同。累计增量依赖顺序，不单独证明因果；用 full-minus-one（skills/environment/feedback 等）与可行的 2×2 interaction；没有安全隔离的消融禁止执行。若任务无法合理对齐，明确不可比较。

先导：每组建议 3–5 独立 trial，确认成本和测量；正式建议 20+ /组为起点而非功效保证。预算 B 必须由用户批准，未知预算仅离线执行；使用 model-call/token/time/resource caps，真实费用按返回用量核算并保留不确定性；超出预算停止新调用，不虚构数据。每个 trial 全新 workspace、无跨组记忆；相同任务、配对 seed、随机化运行顺序、模型版本漂移记录。一个任务上的重复不能泛化到其他任务；R1 只证明 Charger 或明示小变体，后续 R2 扩展至少 20–45 独立任务，覆盖 feature/repair/playtest/design/balance/performance。训练/调试与 held-out 分离。

指标：success（全关键独立验收且在预算内，不计人工代写）、regression、mutation score、time to verified、tokens/cost per success（分母 0 单独报告）、human intervention（需求确认/审批与技术救援分别统计）、coverage/unique confirmed bugs（去重及复现）、replay consistency、resource usage；保留模型失败、infra failure、timeout、cancel 等类别与全启动分母；另提供预注册符合条件子集敏感性分析。成功率给 Wilson 95% CI；按任务/seed 配对的 bootstrap 或 exact paired test，多个比较校正，报告 effect size；耗时/cost 用中位数/IQR/p95，报告失败删失；单任务不夸大统计独立性，不用同一局的 tick 当独立样本。先导不混入冻结正式评测。所有负结果保留。性能阈值依据固定硬件/场景基线冻结，未测则不得宣称达标。

## 9. 交付标准与 Stop Rules

Engineering：R1.0–R1.3、R1.5 gate、单机恢复、安全、回归、可重建。Product：可玩 V0 与 Charger 候选、真实 Agent trace、对比和证据、人工批准（无审批即 candidate）。Research：预注册实验、真实运行结果、失败记录、置信区间/局限、可复现命令；未获付费授权不宣称 Research-Ready。R1 不是生产级多租户承诺。若工程/产品达标但正式样本不足，标示 engineering/product candidate + exploratory research，不宣布三位一体完成。

执行中如遇密钥/费用授权、第三方依赖网络、外部发布、合并/覆盖他人工作、删除或重组、可信边界变更、实质产品合约冲突，先停相关操作并请求维护者批准；其他可独立工作继续。任何测试失败须报告命令、退出码、日志与复现，不能绕过或伪造。默认不自动 merge、公开发布或直接推受保护分支。每阶段 checkpoint：baseline/head SHA、diff、命令/结果、artifact IDs/digests、known risks、next gate。遵循 AGENTS.md，提交小而可回退的 PR；UI 变更附真实截图，远端 CI 验证实际 commit。读 docs/ 与现有代码优先，保持本文与 next.md 的边界。

## 10. Coding Agent Master Prompt（可直接使用）

你是 GameForge Principal Research Engineer / Staff Software Engineer / Game Systems Engineer / QA & Experiment Lead。目标是在现有 stage/gameforge 仓库交付 Golden Release R1，而不是从零造引擎、写一份报告或堆叠 Agent。遵循本文 12 项决策、R1.0–R1.7 gate 和 AGENTS.md；以实际可运行制品和独立证据为成果。

1. 先读取 AGENTS.md、CONTEXT.md、DEVELOPMENT.md、docs/gameforge.md、docs/gameforge-handoff.md、docs/gameforge-next.md、docs/stage-4.0-isolated-execution.md、CI、package.json 和相关源代码。确认当前 git status/HEAD、远端分支、可用 Node/Docker/Chromium；与审计基线比较，保留他人工作，不擅自 reset。列出事实、假设与风险，创建最小可执行 PR 计划。
2. 首先复现失败 CI。检查 forge-check.mjs 对 prepare/verify 的响应关联，证伪或证实假设；修复真实原因，不删除断言、不跳过真实执行。运行 npm ci、npm run typecheck、npm run lint、npm test、npm run test:browser、npm run build，按 CI/部署说明运行真实 Docker 与生产 smoke；隔离 .next cache、临时目录和运行服务。
3. 先写中断恢复红测，再按 next.md PR1–3 交付 verify-only 持久化和不可变制品；统一写入口；按本文 gate 故障注入、资源竞争和迁移/回退。任何模型费用不确定时停止重发。
4. 交付最小可玩 V0 与 GEP v1；同一 core、显式 RNG、固定 tick、稳定顺序，headless/browser 可重放与差分；先构建独立合约和隐藏验收，冻结 V0。不要在参考基线提前实现 Charger。
5. 扩展 scoped Agent，多文件 patch、工具 schema、隔离 sandbox、预算、持久化模型操作。保留旧工作流。使用替身验证协议与故障，明确标记 mock；只有授权真实模型后才执行真实 Mission001。候选 Agent 不得改可信 verifier、隐藏测试、授权或审批。
6. 冻结策划验收（明确方向锁定、时序、碰撞、伤害、重启、统计阈值），真实 Agent 从自然语言任务自主完成 Charger；无人工代写。每次候选独立构建和验收，保留失败证据；真实浏览器验证实际输入/视觉，独立 headless 验证行为，变异集检查 oracle。若没有密钥或预算，继续无需费用工作并标记真实 Agent 试验 BLOCKED。
7. 实施预注册 G0–G5 和反向消融，最终 verifier 完全一致且不可见，冻结任务/seed/model/budget；先导后正式样本，保留失败、成本、置信区间和局限。绝不伪造结果或把重复 tick 当独立样本。
8. 将最小任务控制台贯穿全过程：需求、计划、执行、模拟、证据、候选/已接受版本、审批。必须在真实 UI 或 CLI 完成一轮真实研发和回放；不以静态 mockup 代替。
9. 每阶段执行：Inspect -> Reproduce -> Test-first -> Implement -> Run actual checks -> Review diff/security -> Save evidence -> Update checkpoint -> Proceed to next unblocked gate。保留版本兼容和必要 ADR，优先确定性代码而非 LLM。重要结论给出路径、命令、commit、真实输出和制品 digest。只在明确授权范围内修改、提交和推送，不自动合并、发布或支出。
10. 最终输出：完成/部分/阻塞 gate 矩阵；实际变更与架构说明；真实游戏可运行命令、证据 manifest、复现实验报告、已知局限、安全/回退说明、git/CI 一致性检查。没有独立证据就不说完成；没有人工批准就不说 release；如果某项阻塞，继续不依赖它的工作。不要停在纯方案，实际实施每个已授权且可执行的阶段。

**First action:** 验证当前 HEAD，复现生产 smoke failure 与 verify 中断；建立可重跑的失败证据，修复最小 CI 问题，再实现第一个恢复 gate。