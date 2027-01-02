# GameForge 本地启动与单机部署

## 本地启动

在项目根目录使用 Node.js 22.13 或更高版本、npm 和 Git。本轮在 Node.js 22 上验证。首次安装需要下载依赖和 Chromium，已安装的环境可直接启动。

```bash
npm ci
npx playwright install chromium
npm run dev -- -H 127.0.0.1
```

打开[本地大厅](http://127.0.0.1:3000/)。可直接试玩四款 2D 游戏和[晶体接力 3D](http://127.0.0.1:3000/?play=crystal)。2D 模板点击「用此模板创作」，给草稿命名，再在「工作台」里点击「本地构建并验证」。等待报告后试玩、检查手动项目，最后决定是否验收。3D 草稿在[场景工作室](threejs-scene-studio.md)中检查路线、试玩并构建。

- 开发模式的 Chromium 只适合可信代码。测试用户提交的未知脚本前，应配置专门的隔离执行环境。「设计画布 → 隔离测试」始终要求 Docker。
- 本地试玩、代码编辑、验证和下载均无需模型密钥。调用 DeepSeek 才需要在「设置」里输入密钥，并可能产生费用。默认仅当前标签页保存凭证。发布到 GitHub 还需单独配置令牌和明确操作。
- 项目权限依赖浏览器中的 HttpOnly Cookie。请沿用同一浏览器配置和主机名。换用 localhost、隐私窗口或清除 Cookie 后，原列表可能不可见。凭证有效期为 30 天。当前没有跨设备账号找回功能。
- 旧项目沿用自己的脚本和工具库。新模板的修复会出现在新建的项目中，已有游戏代码不会被自动覆盖。

## 本地回归

```bash
npm run test:all
```

该命令在单独的临时目录里运行，使用独立的测试项目、签名密钥和编译目录，可以与开发服务并存。无镜像时会明确标记容器测试跳过。需要容器覆盖时执行下节的命令。[验收记录](local-delivery.md)给出了覆盖范围和失败条件。

长时间回归请保持主机唤醒。合盖或系统睡眠会中断浏览器输入，使个别用例超时。恢复后应在正常运行的主机上重跑受影响的测试。

手动切换 `next dev` 和 `next build` 前应停止使用该目录的服务。二者共享的 `.next` 缓存不兼容。推荐分别使用独立工作副本，或先把旧缓存移动到备份目录。请勿清理 `user_space/` 或 `.gameforge/`。

## 生产模式与容器验收

当前目标为一台持久磁盘主机上的常驻 Node 服务。需可写的项目目录、支持 SQLite WAL 和文件锁的本机文件系统、同一主机可用的 Docker 服务，以及可供 Docker 只读挂载的临时目录。GitHub Pages 工作流仅发布 `assets/` 下的静态介绍页。静态托管、无状态函数和跨主机共享数据库不适用于这些后台任务。

先构建隔离执行镜像，再固定本地镜像 ID。执行器不会在验证时自动拉取镜像。请从仓库根目录运行。

```bash
docker build -f sandbox/Dockerfile -t gameforge-sandbox:local .
export AI_GAME_SANDBOX_IMAGE="$(docker image inspect --format '{{.Id}}' gameforge-sandbox:local)"
npm run test:all -- --require-docker
# 也可另跑 100 次恢复和 100 次双进程接管
npm run test:all -- --stress
```

生产服务须通过服务管理平台的密钥配置提供独立、随机、长期稳定的 `AI_GAME_SESSION_SECRET`。不要复制测试用密钥。签名密钥变化会使原浏览器凭证失效。外部访问需 HTTPS，同源代理应保留原始 Host。所有服务实例需使用同一份签名密钥、数据目录和镜像 ID。

```bash
export AI_GAME_SANDBOX_MODE=required
: "${AI_GAME_SESSION_SECRET:?Configure a persistent session secret}"
: "${AI_GAME_SANDBOX_IMAGE:?Pin the worker image ID}"
npm run build
npm start -- -H 127.0.0.1
```

生产模式拒绝使用宿主浏览器进行 Forge 测试。缺少镜像摘要时启动验证返回 503，镜像不存在、Docker 服务不可用或输入超过限制也会阻止验收。查看[容器配置](stage-4.0-isolated-execution.md)了解挂载、运行资源和独立测试的限制。浏览器预览仍使用仅允许脚本的受限 iframe。向不可信公众开放前还需独立评估身份管理、资源配额和宿主隔离。

## 备份、恢复与故障处理

| 对象 | 作用 | 处理方式 |
| --- | --- | --- |
| `user_space/` | 每个项目的脚本、设计、素材、场景、聊天、构建、报告及内部 Git 记录 | 连同隐藏文件完整备份 |
| `.gameforge/` 或 `AI_GAME_STATE_ROOT` | SQLite 任务、状态、版本快照和命令记录 | 连同 WAL 等伴随文件一起备份。`AI_GAME_STATE_ROOT` 必须是绝对路径且目录权限为 0700，否则相关读写会直接失败而不是静默忽略 |
| `AI_GAME_SESSION_SECRET` | 浏览器访问签名 | 在密钥管理系统单独保留，避免写入代码、项目和日志 |
| `workspace/`、`vendor/`、依赖锁文件、执行镜像 ID | 复现构建和验证环境 | 同步保留对应应用版本和镜像 |

1. 备份前停止所有写入和服务进程，保留同一时间点的两个数据目录。磁盘快照中包含源码和聊天内容，请限制访问。
2. 恢复时先用隔离副本核对目录权限、密钥和运行环境，再启动同一版本的服务。已有浏览器凭证仍需有效。只恢复导出的游戏 HTML 或 ZIP 无法恢复创作历史。
3. Forge 在服务启动后自动接续可安全重做的任务。遇到模型请求结果不明时，检查运行记录与费用后再决定下一步。手动隔离测试的中断回执需要用户重新发起。
4. 保存出现 409 表示其他编辑已先提交。先复制当前修改，再刷新和合并。423 表示项目正在运行或等待验收，应先回工作台完成本轮。缺失或发生变化的报告需要重新验证。
5. 只给服务账户授予必需的目录权限。定期检查磁盘占用，尤其是历史构建、图像证据和源码快照。避免直接清除仍被版本引用的文件。
6. 服务在构建期间中断时保留 `output/.publishing`。下一次读取项目时会核验摘要，并依据 `output/latest.json` 的切换状态完成提交或回退。遇到备份损坏或额外文件时先保存完整副本再排查。3D 关卡的单独恢复方法见[关卡文件与恢复](threejs-scene-studio.md#文件恢复和隔离)。
7. 重启时沿用原有 `TMPDIR`。已配置执行镜像时，后台工作进程会对照私有数据库中的任务记录，回收创建后未启动的孤立容器和对应临时输入。运行中的容器及没有新标签的历史容器不会被自动删除。详见[容器中断恢复](stage-4.0-isolated-execution.md#interrupted-container-creation)。
