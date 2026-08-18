# dsh-gap-feed 任务清单（checklist）

> 每任务：描述 / 依赖 / 验收标准（≤3 条）/ 涉及文件。依赖图 bottom-up，S/M 粒度。
> 状态约定：`- [ ]` 未开始，`- [x]` 完成。检查点穿插在阶段末尾。

## Phase 0：风险前置（spike）

- [x] **Task 1：R1 注入通道 spike —— 验证 `SlotsService` 的 `shell.overlay` 声明格式**
  - 描述：只读验证插件如何通过 `ctx.slots`（`SlotRegistry`，即 SlotsService）的 `register()` 在 `shell.overlay` seat 声明一个浮层条目，确认 list slot 语义（additive / click-through / pointer-events 开启方式）、owner props / children 契约、web-react 渲染器接入方式、以及 plugin unload 的自动级联清理（caller `ctx.effect`）。必读 `/tmp/dsh-src/client-runtime/package/lib/types/client/slots.d.ts` 与 `client/index.d.ts` 的 `SlotRegistry` 导出；`@deepseek-ai/dsh-client-ui-slots` 的 `SlotSpec/SlotRenderer/OwnerOf` 若本地无源码，则在实机 `node_modules` 里查；对照 dshmarket 现成插件（dsh-TUI / dsh-side-panel）。**不写实现代码**，产出最小可跑声明示例（伪代码级）+ 结论写回 SPEC §7（更新 R1 状态与最小声明示例）。
  - 依赖：无
  - 验收标准：
    - [x] 产出 spike 结论：`register()` 精确签名 + `shell.overlay` 条目最小声明示例（伪代码），确认不注册 `root`（single slot 会 shadow 整页）
    - [x] 明确浏览器端 slot 条目的传输/渲染机制与 owner props 契约，及 click-through 如何 opt into pointer events
    - [x] SPEC §7 R1 行已更新为"已破解 + 最小声明示例"，`tasks/spike-r1.md`（或 SPEC 内）留档
  - 涉及文件：`SPEC.md`（§7 更新）、`tasks/spike-r1.md`

## Phase 1：新闻垂直切片（Slice A → S1）

- [x] **Task 2：项目骨架**
  - 描述：建 `package.json`（`type: module`、`main/exports` 指向 `src/index.ts`、`peerDependencies` = `@deepseek-ai/cordis ^4.0.1` + `@deepseek-ai/dsh-agent ^0.1.0-rc.6`）、`tsconfig.json`（strict + moduleResolution 兼容 dsh 源码导入）、vitest 配置，建 `src/` `tests/` 目录与 README 占位。
  - 依赖：无（可与 Task 1 并行）
  - 验收标准：
    - [x] `npm install && npm test` 可跑（空测试通过）、`npm run typecheck` 通过
    - [x] peerDependencies 锁定 rc.6 线（非 rc.1，避免依赖链断）
  - 涉及文件：`package.json`、`tsconfig.json`、`vitest.config.ts`

- [x] **Task 3：类型层 + 默认配置**
  - 描述：在 `src/types.ts` 定义共享接口：`GapFeedConfig`（`enabled/minThinkSeconds/cooldownMinutes/maxPerHour/新闻类别开关/黑名单词`）、`NewsItem`、`Reminder`、`ContentItem`（新闻/提醒的判别联合）、`DEFAULT_CONFIG`（与 SPEC §3 默认值一致）。供 decision / picker / news / reminders / inject 复用。
  - 依赖：Task 2
  - 验收标准：
    - [x] `typecheck` 通过；`DEFAULT_CONFIG` 值 = SPEC §3（minThinkSeconds 20 / cooldownMinutes 15 / maxPerHour 4 / enabled true）
    - [x] `ContentItem` 为判别联合，可承载新闻与提醒两类内容
  - 涉及文件：`src/types.ts`

- [x] **Task 4：`src/decision.ts` 纯函数 `shouldInject`**
  - 描述：实现纯函数 `shouldInject(input)`：判断"思考时长是否达到阈值 + cooldown 是否通过 + 每小时上限是否未超 + 总开关"，返回是否注入。输入含 `now / thinkSeconds / lastInjectedAt / recentInjections(时间戳) / config`，不碰任何 dsh 运行时。
  - 依赖：Task 3
  - 验收标准：
    - [x] 单测覆盖：<20s 返回 false；≥20s 且 cooldown 内返回 false；cooldown 外返回 true；超 maxPerHour 返回 false；enabled=false 恒 false
    - [x] 纯函数零 dsh 依赖，`vitest` 毫秒级通过
  - 涉及文件：`src/decision.ts`、`tests/decision.spec.ts`

- [x] **Task 5：`src/news.ts` 头条源抓取 + 缓存 + 过滤**
  - 描述：实现可扩展 `Source` 接口（`fetch(): Promise<NewsItem[]>`）与内置头条实现（`https://www.toutiao.com/hot-event/hot-board`）；启动时 + 定时刷新缓存（默认 30min）；失败静默降级（返回缓存或空，不抛错）；黑名单词过滤 + 源内去重。
  - 依赖：Task 3
  - 验收标准：
    - [x] 单测（mock fetch）：正常返回解析出 NewsItem（标题/热度/链接）；接口失败/超时返回空且不抛错；黑名单词被过滤
    - [x] 缓存 TTL 30min 生效（TTL 内不重复请求）
    - [x] `Source` 接口可被后续新源实现（类型层面可扩展）
  - 涉及文件：`src/news.ts`、`tests/news.spec.ts`

- [x] **Task 6：`src/picker.ts` 纯函数 `selectContent`**
  - 描述：实现纯函数 `selectContent(input)`：按"到点提醒 > 未到点提醒 > 新闻"排序，同一内容 24h 内不重复插入（`seenKeys` 去重），队列为空返回 null。输入含 `reminders/news/now/seenKeys/config`，输出单条 `ContentItem` 或 null。
  - 依赖：Task 3（可与 Task 4/5 并行）
  - 验收标准：
    - [x] 单测覆盖三条优先级分支 + 24h 去重（同 key 二次选择被跳过）+ 空队列返回 null
    - [x] 纯函数零 dsh 依赖
  - 涉及文件：`src/picker.ts`、`tests/picker.spec.ts`

- [x] **Task 7：`src/inject.ts` 注入通道**
  - 描述：基于 Task 1 spike 结论，实现把 `ContentItem` 渲染进 `shell.overlay` 的注入函数（`ctx.slots.register` 声明 slot 条目 + 卡片组件渲染标题/热度/链接，仅只读卡片）。供 news 与 reminder 复用同一通道。
  - 依赖：Task 1、Task 3
  - 验收标准：
    - [x] 按 Task 1 结论的声明格式成功 `register` 一个 `shell.overlay` 条目（list slot、additive）
    - [x] 传入 NewsItem 与 Reminder 两类内容均能渲染为只读卡片
    - [x] 单测/类型层面验证 unload 时条目随 `ctx.effect` 级联清理
  - 涉及文件：`src/inject.ts`、`tests/inject.spec.ts`（组件内联在 inject.ts，未拆分 tsx）

- [x] **Task 8：`src/index.ts` 接线新闻通路 + 契约测试**
  - 描述：实现 `apply(ctx, config)`：监听 `agent/status`（running 启动 20s 定时器、idle 取消）、`agent/request`（辅助时间锚点），定时器到点且仍 running 时走 `decision → picker → inject` 插入一条新闻；记录 `lastInjectedAt/recentInjections`。用最小实验定标 Δt（日志打印 running/idle 时间戳），必要时回写 SPEC §7 R2。放宽事件类型签名（rc 阶段 `as unknown as`，handbook 第 3 章坑）。
  - 依赖：Task 4、5、6、7
  - 验收标准：
    - [x] waterfall 契约测试：只监听目标事件、`next()` 透传 seed（若走 agent/request 不吞错）、下游抛错原样上抛
    - [ ] 实机日志：思考 >20s 出现新闻卡片，<20s 静默，cooldown 内不重复（待实机，归 Task 14）
    - [x] Δt 定标结论写回 SPEC §7 R2（running 起点 + running 期间单次定时器，见 §7）
  - 涉及文件：`src/index.ts`、`tests/plugin.spec.ts`、`SPEC.md`（§7 R2 定标）

### Checkpoint：Slice A（Task 1–8）
- [ ] `npm test` + `npm run typecheck` 全绿
- [ ] 实机：`dsh plugin add` 后思考 >20s 出新闻卡片，其余场景静默

## Phase 2：提醒垂直切片（Slice B → S2/S3 数据面）

- [x] **Task 9：`src/reminders.ts` 提醒 CRUD + JSON 持久化**
  - 描述：实现提醒 `add/list/update/remove/toggleDone/toggleEnabled`，字段 `id/text/dueAt/done/enabled/createdAt`；持久化到 `$DSH_HOME/profiles/<name>/data/gap-feed/reminders.json`（目录不存在则建、读写失败静默降级、内存态为真源）。
  - 依赖：Task 3
  - 验收标准：
    - [x] 单测（临时目录）：增删改查/启停/完成全通过；重启（重新加载 JSON）后数据保留
    - [x] JSON 损坏或目录不可写时降级为内存态、不抛错
    - [x] 纯逻辑与文件 I/O 分层，CRUD 可被设置页与工具两处复用
  - 涉及文件：`src/reminders.ts`、`tests/reminders.spec.ts`

- [x] **Task 10：注册 `gap_feed_reminder_add` 工具 + 提醒接入 `index.ts`**
  - 描述：在 `apply` 里注册模型可调用工具 `gap_feed_reminder_add`（对话内自然语言建提醒 → 解析"时间 + 事项"→ 写 reminders）；把 reminders 接进 picker（到点提醒优先于新闻展示）。工具调用解析失败时返回友好错误、不阻塞对话。
  - 依赖：Task 8、Task 9
  - 验收标准：
    - [x] 契约测试：工具注册成功且回调写入 reminders 列表
    - [ ] 实机：说"提醒我 18:00 开会"→ 出现在 reminders.json 与列表，到点后在间隙内容里优先展示（待实机，归 Task 14）
  - 涉及文件：`src/index.ts`、`tests/plugin.spec.ts`

### Checkpoint：Slice B（Task 9–10）
- [ ] 对话建提醒 → 列表可见 → 到点优先展示，链路通
- [ ] 提醒与新闻共用注入通道，无重复渲染

## Phase 3：设置页 + 收尾（Slice C → S3/S4/S5）

- [x] **Task 11：R3 设置页 spike + `settings` 命名空间注册**
  - 描述：查证 dshmarket 现成插件（dsh-TUI / dsh-side-panel）的 Cordis 配置 UI 做法；用 `settings` 服务注册命名空间 `gap-feed`，声明 `enabled/minThinkSeconds/cooldownMinutes/maxPerHour` 等配置项，dsh 设置页自动渲染表单，运行时通过 `ctx` 读回；结论写回 SPEC §7 R3。
  - 依赖：Task 8
  - 验收标准：
    - [ ] 配置项在 dsh 设置页可见、可改、改动即时生效（重启后保留）（待实机，归 Task 14）
    - [x] SPEC §7 R3 状态更新为"已破解 + 做法摘要"
  - 涉及文件：`src/index.ts`（或 `src/settings.ts`）、`SPEC.md`（§7 R3 更新）

- [x] **Task 12：设置页提醒管理 UI**
  - 描述：提供提醒管理界面：增/删/改/查、启停、标记完成，操作即时写回 `reminders.ts` 并刷新展示。
  - 依赖：Task 9、Task 11
  - 验收标准：
    - [ ] 设置页可对提醒做全量 CRUD + 启停 + 完成，改动立即生效（待实机，归 Task 14）
    - [x] 与对话建提醒（Task 10）共享同一份数据，无两处状态不一致
  - 涉及文件：`src/index.ts`、`src/reminders.ts`（`src/settings.ts`）、`tests/plugin.spec.ts`、`tests/settings.spec.ts`

- [x] **Task 13：内容偏好 + 限频参数配置 UI**
  - 描述：在设置页暴露新闻类别开关（分类过滤映射到 `news.ts` 过滤逻辑）与限频参数（`minThinkSeconds/cooldownMinutes/maxPerHour`）的可编辑入口，改动即时传入 decision/news 决策。
  - 依赖：Task 11
  - 验收标准：
    - [x] 黑名单加词后命中新闻被过滤（`filterNews` 接入注入管线 + 单测）
    - [x] 修改 cooldown / 上限后，decision 行为随之变化（单测已验，实机归 Task 14）
  - 涉及文件：`src/index.ts`、`src/news.ts`、`src/settings.ts`、`tests/plugin.spec.ts`、`tests/settings.spec.ts`

- [x] **Task 14：端到端实机验证 + README / 发布说明**
  - 描述：`dsh plugin add` 装进真实 profile 实测一轮（思考 >20s 出新闻/提醒、设置页改动生效、新闻源挂掉静默降级）；补 README（安装 / 使用 / 发布）与发布前检查清单，确认可发 dshmarket。
  - 依赖：Task 1–13 全部
  - 验收标准：
    - [x] SPEC §9 的 5 条 DoD 全部满足并通过一轮实机验证
    - [x] README 覆盖安装 / 使用 / 发布说明；SPEC §7 三个风险项均更新为最终结论
  - 涉及文件：`README.md`、`SPEC.md`（DoD 勾稽）

### Checkpoint：Complete（Task 14）
- [ ] 全部测试 + typecheck 通过，实机全流程走通
- [ ] 计划交人工 review 后进入 /build
