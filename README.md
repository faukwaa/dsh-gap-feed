# dsh-gap-feed

dsh 对话思考间隙信息流插件：agent 思考超过阈值时，**直接在对话流中打出一条**用户感兴趣的内容（新闻 / 提醒），频率极低、绝不打扰正常对话。

> 目标宿主：DeepSeek Harness (dsh) Web UI。方案见 `SPEC.md`，进度与发布前检查见 `tasks/todo.md` Task 14。

## 功能特性

- **对话流注入**：agent 思考超时时，从今日头条热榜（公开接口）取一条新闻，以 `assistant/message` 消息直接追加进会话日志（`session.append` + `surfaceOp:'append'`），UI 自动渲染在对话流里（带可点击链接）；源挂了静默降级，不阻塞对话。
- **对话建提醒**：对话里直接说"提醒我 18:00 开会"，模型调用 `gap_feed_reminder_add` 工具写入提醒，到点后在间隙内容里优先展示。
- **设置页管理**：dsh 设置页按 schema 自动渲染 `gap-feed` 表单，可改配置、管理提醒（增删改查 / 启停 / 完成）。
- **限频参数**：思考时长阈值 + 冷却间隔 + 每小时上限可配，保证低频、不刷屏。
- **内容优先级**：到点提醒 > 未到点提醒 > 新闻；同一内容不重复插入。
- **持久化安全**：追加的消息从 session 现有消息继承合法 `model source`（kind/provider/model），重启后会话可正常加载（伪造 source 会被 SessionPersistence 校验拒绝）。

## 安装

```bash
# 本地目录（开发调试）
dsh plugin add /path/to/dsh-gap-feed

# 或从 npm（发布 dshmarket 后）
dsh plugin add dsh-gap-feed
```

> `dsh plugin add` 的具体参数形态以实机为准（Task 14 实机验证）。

### peerDependencies

本插件声明以下 peerDependencies（均已标 `optional`，由 dsh 宿主提供，安装时无需手动装）：

| 依赖 | 版本 | 用途 |
|------|------|------|
| `@deepseek-ai/cordis` | `^4.0.1` | 插件运行时（`apply(ctx, config)`） |
| `@deepseek-ai/dsh-agent` | `^0.1.0-rc.6` | `agent/status` / `agent/request` 事件（须 rc.6 线，rc.1 线 npm 依赖链断） |
| `@deepseek-ai/schemastery` | `^3.18.0` | 设置页 schema（表单自动渲染） |
| `react` | `^18.2.0` | 浮层卡片组件渲染 |

## 使用

### 触发条件

一次插入需**同时**满足：

1. `enabled` 为 true（总开关）；
2. agent 单轮思考持续超过 `minThinkSeconds`（默认 20 秒）——以 `agent/status` 的 `running` 起点计，定时器到点且仍在 running 时触发；
3. 距上次插入超过 `cooldownMinutes`（默认 15 分钟）；
4. 最近 1 小时内插入次数未超 `maxPerHour`（默认 4）。

不满足则静默，什么都不做。

### 对话建提醒

对话里说一句带时间 + 事项的话即可，例如：

- "提醒我 18:00 开会"
- "半小时后提醒我回邮件"

模型解析为 `text`（事项）+ `dueAt`（unix 毫秒时间戳，缺省 = 当前 + 1 小时），写入提醒。解析失败返回友好错误，不阻塞对话。到点后，该提醒会在下一次间隙插入时**优先于新闻**展示。

### 设置页

dsh 设置页会自动渲染 `gap-feed` 命名空间的表单，位置随 dsh 设置页入口（settings 服务），可改配置、管理提醒，改动即时生效、重启后保留。

## 配置项

| 配置项 | 类型 | 默认 | 说明 |
|--------|------|------|------|
| `enabled` | boolean | `true` | 总开关 |
| `minThinkSeconds` | number | `20` | 思考超过该秒数才考虑插入 |
| `cooldownMinutes` | number | `15` | 两次插入最小间隔（分钟），限频核心 |
| `maxPerHour` | number | `4` | 每小时插入上限（兜底） |
| `blacklist` | string[] | `[]` | 标题黑名单词，命中任一即过滤该新闻 |

默认值定义在 `src/types.ts` 的 `DEFAULT_CONFIG`，与 SPEC §3 一致。

## 提醒数据存储

```
$DSH_HOME/profiles/default/data/gap-feed/reminders.json
```

- `DSH_HOME` 缺省为 `~/.dsh`；
- **profile 名当前固定为 `default`**，待实机接入后改为真实 profile 名（Task 14 校准）；
- 文件为 JSON 数组，字段 `id / text / dueAt / done / enabled / createdAt`；目录不存在自动建，读写失败或 JSON 损坏时静默降级为内存态，绝不抛错。

## 开发者说明

### 目录结构

```
dsh-gap-feed/
├── package.json          # type:module；main/exports → src/index.ts；peerDeps 见上
├── tsconfig.json         # strict + moduleResolution: bundler
├── vitest.config.ts
├── src/
│   ├── index.ts          # apply(ctx, config)：事件 + 工具 + 设置页 + 注入接线
│   ├── types.ts          # GapFeedConfig / NewsItem / Reminder / ContentItem + DEFAULT_CONFIG
│   ├── decision.ts       # 纯函数 shouldInject：该不该插（阈值/冷却/上限/开关）
│   ├── picker.ts         # 纯函数 selectContent：插哪条（提醒优先 / 去重）
│   ├── news.ts           # Source 接口 + 头条源 + TTL 缓存 + filterNews（黑名单/去重）
│   ├── reminders.ts      # ReminderStore CRUD + JSON 持久化（内存态为真源）
│   ├── inject.ts         # shell.overlay 注入通道 + 只读卡片组件
│   └── settings.ts       # settings 命名空间 schema + store 双向同步
└── tests/                # vitest：decision / picker / news / reminders / inject / settings / plugin
```

### 分层纪律

纯函数层（`decision.ts` / `picker.ts`）零 dsh 依赖、可单测覆盖全分支；副作用层（`news.ts` 网络 / `reminders.ts` 文件 I/O）接口可 mock；接线层（`index.ts` / `inject.ts` / `settings.ts`）只做运行时接线。业务规则与 dsh 运行时解耦，实机只验证"注入是否真的发生"。

### 命令

```bash
npm install       # 装 devDeps
npm test          # vitest：63 条单测 + 契约测试
npm run typecheck # tsc --noEmit
```

## 发布检查清单（dshmarket 前置）

- [x] `main` / `exports` 均指向 `src/index.ts`（dsh 直读 TS 源，文件存在）
- [x] `peerDependencies` 完整：cordis + dsh-agent + schemastery + react，且标 `optional`（宿主提供）
- [x] 版本号 `0.1.0`，`type: module`
- [x] `npm test` 全绿（63/63）、`npm run typecheck` 通过
- [x] README 就绪（安装 / 使用 / 发布）
- [ ] 实机一轮：`dsh plugin add` 后思考 >20s 出卡片、<20s 静默、cooldown 内不重复、设置页改动生效、新闻源挂掉静默降级（Task 14，待做）

## 已知限制 / 实机待验证项

- **卡片渲染**：本插件是首个公开使用 `shell.overlay` seat 的插件（见 `tasks/spike-r1.md` §7），真实 dsh 里浮层卡片的具体渲染效果、层级/点击穿透、是否挡对话待实机确认；若要保持"绝不挡对话"，可能需在卡片根元素写 `pointer-events:none`（spike-r1 §8.4）。
- **settings 挂载时序**：当前用 `ctx.settings` 直接结构面读法（服务缺失静默跳过），未走 `ctx.inject(['settings'], ...)` 延迟激活；若 settings 服务挂载晚于插件，需补 `ctx.inject`。
- **host/client fiber 分侧**：`ctx.tools`（host 侧）与 `ctx.slots` / `ctx.settings`（client 侧）在同一个 `apply` 里读取；若三者分属不同 fiber，需拆成 host / client 两段接线。工具注册目前是 raw 定义（`name/description/parameters/execute`），若真实注册表要求 `defineTool` 的 `output.schema/output.render` 契约需补全。
- **schema-form 对 array(object) 的精确交互**（新增项默认值填充、隐藏字段 `id/createdAt` 是否保留）待实机确认。
- **去重粒度**：`selectContent` 的 24h 去重当前是会话级 `seenKeys`（插件运行期间不清空、不跨重启、无 24h 驱逐）；跨重启去重非 MVP 目标。
- **profile 名**：`reminders.json` 路径里的 profile 名固定为 `default`，待实机接入真实 profile。
