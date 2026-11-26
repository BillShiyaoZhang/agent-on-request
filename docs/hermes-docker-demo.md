# Docker 双 Hermes 演示

把 `.env.example` 复制为项目根目录的 `.env`，填入现有 MiniMax 中国区 Token Plan 的 `MINIMAX_CN_API_KEY`。首次构建时 Docker 会下载 `compose.yaml` 锁定版本的 KG-plugin。开发时可在 `.env` 设置 `KG_PLUGIN_SOURCE`，指向本地检出。从项目根目录启动。

```sh
docker compose up -d --build --wait
```

观众从[演示说明](http://127.0.0.1:4327/)进入，选择真实运行回放，或在[演示页](http://127.0.0.1:4327/demo)向 Alice 发消息。预设按钮填入可编辑的示例，和自由输入共用 Hermes 对话。可以说「问下 Bob 它能配合你什么事情」，Alice 发送能力询问，Bob 回复后对话显示获准共享的能力及回执，这次询问随即结束。也可以说「跟 Bob 约下这周一个小时的 meeting」，由 Alice 选择做法，根据双方获准共享的虚构日程确定结果。排期按上海时区计算。每个角色的对话、本体、图谱、skills 和授权可随时查看。

Hermes 未配置时，演示页仍能播放真实运行回放。现场协作需要两方 Hermes 和协作服务均已配置。

演示用 Hermes 提供当前角色的 workspace 技能和受控工具。问「我现在都有哪些日程？」时，可以用本方 `coordinate-calendar/read-calendar` 读取虚构周历。双方一起排期时，可通过 Agent Comm 交换各自获准分享的忙闲信息。Hermes 按用户偏好选择时段，平台按实际送达的忙闲、日期和时长核验。普通权限问答直接读取本方授权账本。`agent-collaboration` 和 `authorization-memory` 都在各自角色的 workspace 中维护。升级已有 Docker profile 时，移出演示技能目录的内容会归档在对应数据卷的 `demo-inactive-skills/`。

协作界面会标注来自对方 Agent 的请求。需要主人决定时，Alice 主人可在演示页审批，操作员可从 **Bob 主人视角**查看并批准、收窄或拒绝 Bob 的请求。接收方图谱根据交付回执更新。结束演示后回到说明页，下一位观众从独立工作区开始。

Compose 为 Alice、Bob 各运行独立的对话和协作 Hermes，并启动双方 KG-plugin 工作台、Neo4j 和演示应用。模型初始设置为 `MiniMax-M3.1-Flash`（MiniMax 中国区）。Compose 从 `.env` 读取模型密钥作为 secret，各 Hermes 生成独立的 gateway 密钥。对话 Hermes 通过 `collaboration_request` 联络对方。单独询问能力时，工具参数 `outcome` 为 `capabilities`，回复送达后即结束询问。控制器核验角色和当前运行，再通过 Agent Comm 投递。主人原话和未获准的私有内容留在本方上下文。现场运行会把用于任务的虚构数据发送给模型供应商。

首次进入 Bob 主人视角时需要操作员 PIN。可在本机 `.env` 设置 `AGENT_DEMO_ADMIN_PIN`。使用默认 Docker 配置时，演示数据卷会生成一个持久 PIN，可用下列命令在自己的终端读取。

```sh
docker compose exec -T demo cat /app/.data/demo-hermes/operator-pin
```

Alice 和 Bob 各有独立的 profile 数据卷、gateway 密钥、KG namespace、工作台凭证、私有通信网络和出网网络。每个 KG 工作台与对应 Hermes provider 使用相同的 profile 和 Neo4j namespace。演示容器经各自的私有网络访问两端 gateway，并在自身回环上运行 agent-comm 的两个签名对等端口。管理网页端口发布到宿主回环。首次构建需要下载镜像、Go 依赖、KG-plugin 的锁定 Python 依赖并构建其原生网页。

## Optional Codex Luna fallback

Keep the MiniMax key in `.env`. Sign in to the Codex CLI with ChatGPT using file-backed credentials, then run the launcher with Node.js 26.

```sh
node scripts/start-codex-luna.mjs --check
node scripts/start-codex-luna.mjs
```

MiniMax M3.1 Flash stays the default. Hermes offers GPT-6 Luna as a selectable model and uses it as the first fallback. The launcher checks expiry and mounts the current Codex access token into the four Hermes containers. The refresh token stays with Codex CLI. After renewing the local Codex sign-in, run `node scripts/start-codex-luna.mjs --force-recreate` between demos to remount the renewed token. Use the standard Compose command to start without this overlay.

## 原生管理界面

从演示控制台的原生管理入口打开对应角色的页面。KG 工作台的链接携带该角色的本机认证信息，页面连接后即可使用图谱和本体管理。复制这些链接时应保留在本机操作员环境中。

| 入口 | 默认本机端口 | 管理内容 |
| --- | --- | --- |
| 演示说明 | 4327 的 `/` | 总览、进入现场演示、观看回放 |
| 观众演示 | 4327 的 `/demo` | Alice 对话、实时协作、双方知识与实际回执 |
| Bob 主人视角 | 从 `/demo` 打开 | 同一场对话中的 Bob 聊天与授权审批 |
| 演示控制台 | 4327 的 `/console` | 原生管理入口、Agent Comm、原日程演示的审批和研究回顾 |
| Alice KG-plugin | 8765 | Alice 的初始知识、日历与实际收到的信息 |
| Bob KG-plugin | 8766 | Bob 的初始知识、可用时间、简报与实际收到的信息 |
| Alice Hermes Dashboard | 9119 | Alice 的模型、技能、工具、profile 和会话 |
| Bob Hermes Dashboard | 9121 | Bob 的模型、技能、工具、profile 和会话 |

首次启动会在缺少演示初始记录时写入虚构数据。观众演示 `/demo` 的新一场从仓库里的角色种子初始化，已开始的场次保留自己的快照。原生日程演示 `/calendar` 可读取本地 KG 初始记录和 Hermes 技能的调整。需要跨电脑沿用的初始配置写回对应角色的种子或 Docker 配置。接收端确认后，实际交付的字段和回执才会进入本轮接收记录。总结页从同一份 KG 轮次快照读取结果与协作过程。[角色种子](../workspaces/README.md)

KG 保存本场业务快照和已确认回执。观众的可选研究记录开关控制研究回顾与导出，KG 的业务持久化独立于该开关。所有示例数据均为虚构。

发布的回放位于 `demo/replays/`，包含实际 Hermes 运行、种子版本、事件和交付证明。播放支持逐步查看、暂停和拖动；「现场试试」会打开任务提示。角色的研究技能和本体来自各自的 `workspaces/<role>/`，自由对话技能和工具清单来自实际运行的 Hermes。修改种子后，更新该角色的 manifest 并更新 Docker 服务，以供下一场使用。

## 管理

```sh
docker compose ps
docker compose logs -f demo hermes-alice hermes-bob
docker compose stop
```

重新运行启动命令即可恢复。`stop` 会保留独立的 profile 卷和演示数据。若 `4327` 被占用，在 `.env` 设置 `DEMO_DOCKER_PORT=4337`。更换 MiniMax 密钥后，运行 `docker compose up -d --force-recreate --wait` 让容器读取新的 secret。

后续可分别通过对应 Hermes Dashboard 或 `docker compose exec hermes-alice hermes config`、`docker compose exec hermes-bob hermes config` 管理角色。双方启用真实 KG memory provider。演示 API 规划由适配器使用本轮显式快照，关闭该调用的历史自动召回、自动记忆写入与后台抽取，避免旧轮次信息进入当前任务。普通 Hermes 原生聊天继续使用其 KG provider。演示的 API 工具集保持受控配置，实际信息交付仍经过当前轮次的明确共享选择和 Bob 审批。

## 本机验收

`node scripts/kg-native-smoke.mjs` 使用 Controlled 模式运行真实 KG、原生更正和完整审批路径。它会暂时更正一条虚构初始日历记录，验证下一轮读取该值，结束后恢复原值。验证还覆盖只读的已冻结轮次、预览不写入对端、缩小到主题的实际回执，以及同操作重试与冲突。该脚本不调用外部模型。

脚本报告默认保存在 Git 忽略的 `artifacts/kg-native-smoke/report.json`。重启 `kg-alice`、`kg-bob` 后，再运行 `node scripts/kg-native-smoke.mjs --verify-persisted`，可核对双方已保存的结果与精确回执。

`node scripts/kg-native-ui-smoke.mjs` 使用已有 Playwright 与浏览器检查双方原生图谱、Hermes 技能和配置页面。可用 `DEMO_PLAYWRIGHT_MODULE`、`DEMO_BROWSER_EXECUTABLE` 指定本机安装位置。

`node scripts/kg-native-skill-smoke.mjs` 通过 Hermes 原生技能接口临时停用 Alice 的发送技能，验证下一轮确实拒绝发送，然后恢复原状态并结束验证轮次。它使用相同的 Playwright/浏览器设置与 Controlled 模式。
