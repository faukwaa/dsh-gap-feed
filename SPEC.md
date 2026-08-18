# dsh-gap-feed — 思考间隙信息流插件 · Spec

> 状态：Draft v0.1（待用户确认）
> 规范依据：addyosmani/agent-skills · spec-driven-development
> 目标宿主：DeepSeek Harness (dsh) Web UI，发布至 dshmarket 社区

---

## 1. 一句话定位

在 dsh 对话中，当 agent 思考超过 20 秒时，往界面插入一条用户感兴趣的内容（新闻 / 提醒事项），频率尽量低、绝不打扰正常对话。

## 2. 用户故事（按优先级）

| # | 故事 | 优先级 |
|---|------|--------|
| S1 | 作为 dsh 用户，当 agent 思考超过 20 秒且满足限频条件时，我看到一条新闻卡片，而不是干等 | P0 |
| S2 | 作为用户，我可以在 dsh 对话中直接说"提醒我 18:00 开会"，插件存下这条提醒并在触发间隙展示 | P0 |
| S3 | 作为用户，我可以在插件设置页管理所有提醒（增/删/改/查、启停、标记完成） | P0 |
| S4 | 作为用户，我可以在设置页配置内容偏好（新闻类别开关、限频参数） | P1 |
| S5 | 作为插件作者，内容源可扩展（内置热榜 API 之外可加自定义源） | P1 |
| S6 | 广告位：为将来预留内容类型扩展点，当前不做实现 | P2 |

## 3. 核心行为（能力地图）

```
dsh 对话循环
   │
   ▼
[agent/request 触发] ──► 记录请求时刻 t0
   │
   ▼
[agent 思考 / 模型生成中]
   │
   ▼
[响应完成事件] ──► Δt = t1 - t0
   │
   ├─ Δt < 20s ──► 什么都不做（静默）
   │
   └─ Δt ≥ 20s 且 限频通过（cooldown 内未插入过）
        │
        ▼
   [内容选择器：从"内容队列"取一条]
        │ 优先级：到点提醒 > 未读提醒 > 新闻
        ▼
   [注入通道：把内容渲染进 UI（见 §6 风险点）]
```

### 关键参数（默认值，可在设置页改）
| 参数 | 默认 | 说明 |
|------|------|------|
| `minThinkSeconds` | 20 | 思考超过该秒数才考虑插入 |
| `cooldownMinutes` | 15 | 两次插入最小间隔（限频核心，默认 15 分钟一条，一小时最多 4 条） |
| `maxPerHour` | 4 | 兜底上限（防 cooldown 失效） |
| `enabled` | true | 总开关 |

### 内容队列与优先级
1. **到点提醒**（due 且未完成）> **未到点提醒**（插播预告）> **新闻**
2. 同一内容 24h 内不重复插入
3. 队列为空 → 静默（绝不硬塞）

## 4. 提醒（S2 / S3）

- **创建**：对话内自然语言（模型通过工具调用 `gap_feed_reminder_add`）+ 设置页表单
- **字段**：id、文本、dueAt（时间点）、done、enabled、createdAt
- **存储**：插件目录下 JSON 文件（`$DSH_HOME/profiles/<name>/data/gap-feed/reminders.json`），MVP 不用数据库（数据量小，JSON 够用；`ponytail: 数据量大/多用户再上 sqlite`）
- **触发**：仅作为"间隙内容"展示；不做系统级通知/弹窗（那是另一个产品，非目标）

## 5. 新闻（S1 / S5）

- **内置源**：今日头条热榜公开接口 `https://www.toutiao.com/hot-event/hot-board`（无需登录，含标题+热度+链接），启动时/定时刷新缓存（默认 30 分钟），失败静默降级
- **可扩展**：Source 接口（`fetch(): Promise<NewsItem[]>`），后续加微博/知乎/B站
- **过滤**：去重、黑名单词过滤（默认空）

## 6. 技术架构

```
dsh-gap-feed/
├── package.json            # host 插件声明（peerDeps: cordis + dsh-agent）
├── tsconfig.json
├── src/
│   ├── index.ts            # apply(ctx, config)：注册事件 + 工具 + 设置页
│   ├── decision.ts         # 纯函数：shouldInject(Δt, lastInjectedAt, config)
│   ├── picker.ts           # 纯函数：内容选择（提醒/新闻优先级）
│   ├── news.ts             # 今日头条源抓取 + 缓存（可扩展 Source 接口）
│   ├── reminders.ts        # 提醒 CRUD + JSON 持久化
│   └── inject.ts           # 注入通道（UI 渲染，见风险点）
├── tests/                  # vitest：decision / picker / reminders 单测 + waterfall 契约测试
└── README.md               # 安装 / 使用 / 发布说明
```

### 事件接入（来自 dsh-handbook 第 4 章实战验证）
- `agent/request` waterfall：记录 t0（每次模型请求前必触发）
- 响应完成事件：计算 Δt（**事件名待 spike 确认**）
- 工具注册：模型可调用 `gap_feed_reminder_add`（对话内建提醒）
- 设置页：Cordis 插件配置 UI（dshmarket 插件标准入口）

## 7. 技术风险与 spike 结论（2026-08-18 实机验证完成）

| 风险 | 状态 | 最终结论 |
|------|------|----------|
| **R1：UI 注入通道** | ✅ 实机验证通过 | dsh Web UI 是 host/client 双 fiber：UI 渲染必须在 **client 侧**（浏览器）。插件需声明 `dsh.client` + `exports["./client"]` 指向浏览器 bundle（`window.__ModuleLoader__.load({id, factory})` 格式，exports.name/inject/apply）。client 侧 `ctx.slots.inject('shell.overlay', () => ctx.slots.register({name, id}, 组件))` 渲染浮动卡片，plugin unload 自动级联清理。**关键坑**：包版本不变时 pnpm remove+add 可能缓存旧包导致 client.js 不更新（rev hash 不变是信号，需确认 rev 变化） |
| R2：思考时长测量 | ✅ 实机验证通过 | client 侧轮询 `/api/session.list`（官方白名单 RPC，HTTP 可达）判断任一 session running → 启动 20s 定时器。**不用 host 事件**（跨 fiber 拿不到） |
| R3：设置页组件规范 | ⏳ 部分验证 | schemastery schema 注册（host 侧）可用；提醒管理 UI 的视觉验收未实机确认 |
| **R4：host→client 数据通道** | ✅ 绕开 | 自定义 Typert Service 不暴露给 HTTP 白名单（`@Remote` + `TypertRemoteService` 也不够，HTTP 层只路由官方方法）。**解决方案**：client 完全自包含——session.list（白名单）+ GitHub API（CORS 开放，`created:>本周` search 按 stars 排序）直接浏览器抓取，零 host 依赖。头条热榜弃用（浏览器跨域被 CORS 拦） |

**最终架构（v1.0，对话流注入）**：host 侧 `agent/status` 监听思考时长 → 20s 定时 → 头条/GitHub 抓取 → 选中 → **`agent.session.append('assistant/message', ..., {surfaceOp:'append'})` 直接把内容追加进会话日志**，ui-conversation 自动渲染成对话流消息（标准 assistant 消息样式，含链接）。agent 从 `ctx.agents` 注册表查（`list().find(a => a.status === 'running')`；**不能用事件回调的 this——Cordis 不绑定 carrier**）。overlay 浮层方案作废（用户确认要对话流而非悬浮卡片）。

**关键 API 事实**（实机验证 2026-08-18）：
- `session.append(type, data, opts)`：往会话追加事件；`assistant/message` + `{surfaceOp:'append', sourceEventSeqs:[]}` 渲染进对话流
- `agents` 服务（AgentRegistry.list()）拿 running agent 的 session
- 消息 id 自定义（`gap-feed-<ts>`）、source `{kind:'model'}` 通过运行时校验

**结论**：dsh 的设置页 = settings 服务的 schema-form。插件注册一个命名空间 + schemastery schema，表单自动渲染，改动走 `watch` 即时回调、重启后保留，无需手写 UI。

- **服务**：`ctx.settings`（`@deepseek-ai/dsh-settings` 的 `SettingsProvider`）。结构面（mirror DSH-better-sidebar `context-types.ts` 的 `SidebarSettingsService`）：
  - `register<T>(ns, schema, options?: { base?; applies?: 'live'|'restart' }) → { get(); watch(cb); update(patch); replace(section) }`
  - `describe()` 列出命名空间（含 revision），`update(ns, patch, expectedRevision)` 服务级 revision 栅栏写。
- **权威注册写法**：`ctx.inject(['settings'], (sctx) => { const scope = sctx.settings.register(settingsNamespace('gap-feed'), Schema.object({...}), { applies: 'live' }); scope.get(); scope.watch(next => ...) })`。
- **schema**：schemastery（`@deepseek-ai/schemastery`，`import z from '@deepseek-ai/schemastery'`）。`z.boolean()/z.number().step().min()/z.string()/z.array()/z.object()`，`.default()` 默认值、`.description()` 表单标签、`.hidden()` 隐藏字段。schema-form 映射：boolean→开关、number→数字、string→文本、array→列表编辑器（增删项）、object→嵌套字段。
- **运行时读回**：`scope.get()` 返回解析值（schema 默认 + 组合层 + 用户层），`scope.watch(next => ...)` 订阅变更。本插件据此实现「live config」：apply 内持 `live = {...config}`，watch 时 `Object.assign(live, next)`，decision/news 读 `live` 而非固化的 apply 入参（Task 13）。
- **提醒管理（Task 12）**：提醒列表作为 `reminders: z.array(z.object({...}))` 字段进同一命名空间，schema-form 自动渲染列表编辑器（增删项 + 布尔开关切 done/enabled + 文本/数字改 text/dueAt）。与 `ReminderStore` 双向同步（store 为权威、guard 防回环），无两处状态。
- **实机遗留**：① 本插件沿用 `ctx.slots`/`ctx.tools` 的直接结构面读法（服务缺失静默跳过），未走 `ctx.inject(['settings'])` 延迟激活——若 settings 服务挂载晚于插件需补 `ctx.inject`（Task 14）；② web 前端 `settings.plugin.item` slot（「插件出货卡、宿主出 chrome」）未在本地源码中取证，当前提醒 UI 走 schema-form 列表编辑器，自定义卡片后续可换 slot 方案；③ schema-form 对 `array(object)` 的精确交互（新增项默认值填充、隐藏字段是否保留 id）待实机确认。

**已验证的官方 API**（agent/session-start 注释原话）：`agent.inject()` 可注入 model-facing context——但那是给模型看的，不是本插件 UI 展示通道，仅作参考不采用。

## 8. 非目标（明确不做）

- ❌ 不做系统级通知/弹窗（只做对话间隙展示）
- ❌ 不做广告系统（仅留内容类型扩展点）
- ❌ 不做移动端/多端同步
- ❌ 不做复杂数据库（JSON 够用）
- ❌ 不接入 Hermes/外部服务（插件自包含，只依赖公开热榜 API）

## 9. 验收标准（DoD）

1. 思考 <20s 时零插入；≥20s 且限频通过时恰好一条；cooldown 内不重复插入
2. 对话中说"提醒我 18:00 开会"→ 提醒出现在列表 + 到点后优先展示
3. 设置页可增删改查提醒，改动立即生效
4. 新闻源挂了 → 静默降级，不报错不阻塞对话
5. 纯函数单测 + waterfall 契约测试通过；`dsh plugin add` 装进真实 profile 实测一轮

---

## Open Questions（待确认）
1. ~~内容来源~~ → 已定：插件内置热榜 API
2. ~~提醒设置入口~~ → 已定：对话 + 设置页双入口，设置页可管理
3. ~~广告~~ → 已定：仅留扩展点，不做实现
4. ~~发布范围~~ → 已定：dshmarket 社区
5. ~~插入规则~~ → 已定：>20s + 限频（cooldown 15min / 每小时 ≤4 条，可配）
6. **插件命名**：dsh-gap-feed（"间隙信息流"）——有异议请说
