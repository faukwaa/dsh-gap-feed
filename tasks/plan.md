# 实现计划：dsh-gap-feed（思考间隙信息流插件）

> 依据：SPEC.md（Draft v0.1 已定稿）· agent-skills planning-and-task-breakdown 规范
> 本文只做规划，不写实现代码。任务清单见同目录 `todo.md`。

## Overview

为 dsh Web UI 写一个 host 插件：在 agent 思考超过 20 秒时，往界面浮层插入一条用户感兴趣的内容（新闻 / 提醒事项），频率极低、绝不打扰正常对话。核心是一条"间隙内容"通路——决策（该不该插）→ 选择（插哪条）→ 注入（渲染到 UI），外加提醒的 JSON 存储与设置页管理。

按 SPEC §6 的 6 文件架构（`decision.ts` / `picker.ts` / `news.ts` / `reminders.ts` / `inject.ts` / `index.ts`，纯函数 + 接线分离）落地，走**垂直切片**：先打通最小可用的"插入一条新闻"通路（S1），再做提醒（S2/S3），最后做设置页与偏好配置（S4/S5）。

## Architecture Decisions

1. **纯函数与接线分离（核心纪律）**
   `decision.ts`、`picker.ts` 零依赖、纯函数，业务规则与 dsh 运行时解耦；`news.ts`/`reminders.ts` 有副作用（网络 / 文件）但接口可 mock；`inject.ts` 与 `index.ts` 只做接线。依据 handbook 第 4 章：纯函数单测毫秒级覆盖全分支，实机只验证"注入是否真的发生"。

2. **事件接入：`agent/status` 测时 + running 期间定时触发（S1 是"思考中展示"，不是"结束后展示"）**
   已确认 dsh-agent rc.7 事件词汇表（`runtime-types.d.ts`）：**没有**独立的"响应完成"事件。故 Δt 用 `agent/status` 的 `running`→`idle` 作为单轮思考边界，`agent/request`（waterfall）作辅助时间锚点。触发机制是：收到 `running` 时启动 `minThinkSeconds` 定时器，定时器到点且 agent 仍 running、且限频通过 → 立即注入；收到 `idle` 时取消定时器。这样"干等期间"就能看到卡片。`agent/status`/`agent/request` 均为 emit/waterfall，监听即可，无需改动核心。

3. **注入通道：`ctx.slots.register()` → `shell.overlay` seat**
   已确认 client-runtime 的 `Context.slots` 是 `SlotRegistry`（SlotsService），单一注册 API `register()`（类型面 = `SlotCore['register']`）。`shell.overlay` 是 **list slot**（additive、默认 click-through，直到条目 opts into pointer events），官方注释点名"浮在 app 上的自定义表面"，由 `@deepseek-ai/dsh-client-ui-layout` 的 AppFrame 声明。**严禁**注册到 `root`（single slot，会 shadow 掉整个 frame）。plugin unload 通过 caller 的 `ctx.effect` 自动级联清理条目。渲染器为 web-react。**精确的 `register()` 声明签名 / owner props 契约 / 浏览器端传输机制是 R1 待验证点 → Task 1 spike 定标后写回 SPEC §7。**

4. **提醒存储：JSON 文件，不引入数据库**
   `$DSH_HOME/profiles/<name>/data/gap-feed/reminders.json`，字段 `id / text / dueAt / done / enabled / createdAt`。数据量小，JSON 足够；多用户 / 大数据量再上 sqlite（SPEC 明确非目标）。

5. **新闻源：今日头条 hot-board 公开接口 + 可扩展 Source 接口**
   `https://www.toutiao.com/hot-event/hot-board`（标题 + 热度 + 链接，无需登录）。`Source` 接口 `fetch(): Promise<NewsItem[]>`，启动时 + 定时刷新缓存（默认 30min），失败静默降级（返回空 / 缓存，绝不阻塞对话）。黑名单词过滤放 `news.ts`。

6. **24h 去重：MVP 进程内去重**
   同一内容 24h 内不重复插入，用进程内 `Map<contentKey, insertedAt>` 记录 + 超 24h 驱逐。跨重启持久化去重非 MVP 目标（SPEC 未要求存储方案），记入 Open Questions。

7. **设置页：`settings` 服务命名空间 + dsh 自动渲染**
   按 handbook FAQ Q5：用 `settings` 服务注册命名空间（`gap-feed`），声明配置项（`enabled` / `minThinkSeconds` / `cooldownMinutes` / `maxPerHour` / 新闻类别开关），dsh 设置页自动渲染表单，运行时通过 `ctx` 读取。提醒管理 UI（增删改查/启停/完成）的组件规范是 R3 待验证点 → Task 11 查证 dshmarket 现成插件（dsh-TUI / dsh-side-panel）后写回 SPEC §7。

8. **依赖版本线**
   `peerDependencies`：`@deepseek-ai/cordis ^4.0.1` + `@deepseek-ai/dsh-agent ^0.1.0-rc.6`。handbook 第 3/4 章踩坑：rc.1 线 npm 依赖链是断的，必须用 rc.6 线（本次类型确认读的是 rc.7 的 `runtime-types.d.ts`，事件名向后兼容，实现时以 rc.6 线安装为准）。

9. **测试三层法（验收基线）**
   纯函数单测（decision / picker / reminders 规则）→ waterfall 契约测试（`index.ts` 接线：`next()` 透传、只监听目标事件、不吞错）→ 实机验证（`dsh plugin add` 进真实 profile，观察思考 >20s 出卡片）。

## Task List

> 完整 checklist 在 `todo.md`。此处为有序索引 + 阶段检查点。

### Phase 0：风险前置（spike，fail fast）
- [x] **Task 1**：R1 注入通道 spike —— 验证 `SlotsService`（`ctx.slots`）`shell.overlay` 的声明格式与 unload 级联，结论写回 SPEC §7。（S）

### Phase 1：新闻垂直切片（Slice A → 交付 S1）
- [ ] **Task 2**：项目骨架（package.json / tsconfig / vitest）。（S）
- [ ] **Task 3**：类型层 + 默认配置 `src/types.ts`。（S）
- [ ] **Task 4**：`src/decision.ts` 纯函数 `shouldInject`。（S）
- [ ] **Task 5**：`src/news.ts` 头条源抓取 + 缓存 + 过滤。（M）
- [ ] **Task 6**：`src/picker.ts` 纯函数 `selectContent`（优先级 + 24h 去重）。（M）
- [ ] **Task 7**：`src/inject.ts` 注入通道（基于 Task 1 结论渲染卡片）。（M）
- [ ] **Task 8**：`src/index.ts` 接线新闻通路（事件监听 + 触发注入）+ 契约测试。（M）

### Checkpoint：Slice A（Task 1–8 完成后）
- [ ] 纯函数单测 + waterfall 契约测试全绿；`typecheck` 通过
- [ ] 实机：`dsh plugin add` 后，agent 思考 >20s 出新闻卡片，<20s 静默，cooldown 内不重复
- [ ] SPEC §7 R1 已更新为"已破解 + 最小声明示例"

### Phase 2：提醒垂直切片（Slice B → 交付 S2/S3 数据面）
- [ ] **Task 9**：`src/reminders.ts` 提醒 CRUD + JSON 持久化。（M）
- [ ] **Task 10**：注册 `gap_feed_reminder_add` 工具 + 提醒接入 `index.ts`。（S）

### Checkpoint：Slice B（Task 9–10 完成后）
- [ ] 对话"提醒我 18:00 开会"→ 写入 reminders.json 并在列表出现
- [ ] 到点提醒 / 未到点提醒在间隙内容里优先于新闻

### Phase 3：设置页 + 收尾（Slice C → 交付 S3/S4/S5）
- [ ] **Task 11**：R3 设置页 spike + `settings` 命名空间注册。（S）
- [ ] **Task 12**：设置页提醒管理 UI（增删改查 / 启停 / 完成）。（M）
- [ ] **Task 13**：内容偏好（新闻类别开关）+ 限频参数配置 UI。（S）
- [ ] **Task 14**：端到端实机验证 + README / 发布说明。（M）

### Checkpoint：Complete（Task 14 完成后）
- [ ] SPEC §9 全部 5 条 DoD 满足
- [ ] `dsh plugin add` 实机一轮全流程走通；SPEC §7 R3 更新为已破解
- [ ] 计划交人工 review 后进入 /build

## Risks and Mitigations

| 风险 | 影响 | 缓解 |
|------|------|------|
| **R1：注入通道声明格式**（`register()` 精确签名、owner props、浏览器端传输机制）| 高 | 前置为 Task 1 spike：读 `slots.d.ts` + `@deepseek-ai/dsh-client-ui-slots` 类型（本地无源码则实机 node_modules 查），并对照 dshmarket 现成插件；结论写回 SPEC §7 再动 inject.ts |
| **R2：思考时长定标**（无"响应完成"事件，running→idle 含多轮 tool call）| 中 | 用 `agent/status` running 起点 + 20s 定时器；Task 8 用最小实验定标（日志打印 running/idle 时间戳），必要时以 `agent/request` 最近一次为锚点修正 |
| **R3：设置页组件规范** | 中 | Task 11 查证 dshmarket 现成插件（dsh-TUI / dsh-side-panel）的 Cordis 配置 UI 做法；若自动渲染不满足提醒 CRUD，则用 `shell.overlay` 自绘面板 |
| **新闻源不稳定 / 被墙 / 结构变更** | 中 | 静默降级（返回缓存或空），失败不抛错、不阻塞对话；Source 接口隔离，后续可加微博/知乎/B站 |
| **浏览器端跨线程/连接传输 slot 条目** | 中 | 属于 R1 spike 覆盖项，Task 1 明确"浏览器端传输机制"结论；若需要 connection 通道则参考 client-runtime 的 connection 服务 |
| **peerDeps 版本漂移（rc.1 线依赖链断）** | 低 | 锁定 `^0.1.0-rc.6` 线（handbook 第 3 章坑）；类型以 rc.7 为准、安装以 rc.6 为准 |
| **限频状态（lastInjectedAt / 去重集）不持久化** | 低 | MVP 进程内即可；跨重启去重记入 Open Questions，非 P0 目标 |

## Open Questions

- 插件命名 `dsh-gap-feed` 待用户最终确认（SPEC Open Questions #6）。
- 24h 去重是否需要跨重启持久化（当前 MVP 为进程内，SPEC 未指定存储方案）。
- `shell.overlay` 卡片是否需要"点击展开详情 / 跳转原文链接"交互（SPEC S1 未明确，Task 7 先做只读卡片）。
