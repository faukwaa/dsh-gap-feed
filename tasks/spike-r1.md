# Spike R1：dsh Web UI 浮层注入通道（shell.overlay）

> 任务：Task 1（Phase 0）· 只读研究，不写实现代码
> 结论全部来自真实源码，未编造；找不到的标注「待实机 node_modules 验证」
> 源码快照：client-runtime rc.7 + ui-slots rc.7 + ui-layout rc.7 + web-react rc.7（`/tmp/dsh-src/npm-packs2/`，npm pack 解包）+ dshmarket 插件（`/tmp/dsh-src/plugins/`）

## 0. 一句话结论

插件在浏览器 cordis fiber 里调 `ctx.slots.register({ name: 'shell.overlay', id: 'xxx' }, 组件)`，就完成浮层注入。`shell.overlay` 是 ui-layout 的 AppFrame 声明在 `root` 条目 children 表里的 **list slot（scope: root，无 owner props）**，additive、浮在三栏之上、层本身 click-through。渲染是**浏览器同线程内存账本 + React 订阅（uSES）**，没有跨线程/网络传输。plugin unload 由 register 自动挂进调用方 `ctx.effect`，级联清理，插件不用手动存 disposer。

## 1. register() 精确签名

来源：`@deepseek-ai/dsh-client-ui-slots@0.1.0-rc.7` 的 `SlotCore.register`（client-runtime 的 `SlotRegistry.register` 直接复用 `SlotCore['register']`，类型面逐字一致，见 `client-runtime/.../client/slots.d.ts:74`）。

两个重载（`ui-slots/package/lib/types/index.d.ts:562` 与 `:575`）：

```ts
// 重载一：无 inject（业务 face 工厂）
register<K, const EntryKey, const D, H, M, N, C>(
  options: BaseOptions<K, EntryKey, D, H, M, N> & { inject?: undefined },
  component: C & SlotComponent<ComposedProps<...>> & RendersCheck<C, D>,
): () => void

// 重载二：带 inject
register<K, I, const EntryKey, const D, H, M, N, C>(
  options: BaseOptions<...> & { inject: (...args: InjectParams<K, H>) => I },
  component: C & SlotComponent<ComposedProps<..., I>> & RendersCheck<C, D>,
): () => void
```

`BaseOptions`（`index.d.ts:415`）+ list kind 的形状字段（`KindOptions`，`index.d.ts:382`）：

```ts
{
  name: K,                    // 必填：注册进哪个 slot key
  children?: D,               // 子 slot 声明表（声明=独占渲染权）
  store?: H,                  // store 座（共享 handle 或独占工厂）
  locale?: N,                 // 词典命名空间（声明后组件多一个 t seat）
  registrant?: string,        // 诊断用注册者标签
  // list kind 专属：
  id: string,                 // 必填：list 条目单元格 id（缺了抛错）
  order?: number,             // 显示排序（默认 0，升序）
  label?: string | (() => string), // 显示标签
  priority?: number,          // 单元格 shadowing rank（默认 0，见下）
}
```

`component`：`(props) => ReactNode` 的裸调用签名（`SlotComponent`），props 是四股交集（`ComposedProps`，见 §3）。

**load-time 校验（`index.d.ts:530-561` 注释，失败即抛，渲染热路径不复查）：**
- 注册进未声明的 slot → 抛 `slot "X" is not declared (a parent entry's children table must declare it)`（web-frontend 打包产物里确认了这条运行时原话）
- 声明已被声明过的子 key → 抛（一个 slot 只有一个 declarer）
- 同一个共享 store handle 挂到不同 scope → 抛
- 单槽（single）：重复注册（同 priority）→ 抛；keyed：缺 `key` 抛；**list：缺 `id` 抛**；chain：缺 `select` 抛
- shadowing：single/keyed/list 同单元格（single=槽本身，keyed=同 key，list=同 id）可按不同 priority 共存，升序取最小 live 者渲染；同单元格同 priority 二次注册 → 抛。所以 **`shell.overlay` 里每个插件要一个唯一 `id`**

## 2. shell.overlay 的 SlotMap 声明

来源：`@deepseek-ai/dsh-client-ui-layout@0.1.0-rc.7/package/lib/types/client/index.d.ts:67-80`，原话：

```ts
'shell.overlay': {
    kind: 'list';
    scope: 'root';
};
```

注释要点（原话翻译）：
- 「frame-wide 浮层，在所有三栏之上、各栏滚动容器之外；故意做成品类无关、不被任何功能独占：badge、toast 栈、status pill 都放这里，条目之间自行排序」
- 「层本身 click-through——条目自行 opt 回 pointer events——所以 occupant 永远不会挡住下面的 app」
- 「这是放你自定义 frame-wide 表面的 additive seat：新 `id` 是**加在**已发布条目旁边，而不是替换它们」

**关键属性：**
- `kind: 'list'` → additive（不是 single，不会 shadow 谁）
- `scope: 'root'` → 组件拿不到 session 套件（没有 useSession/sessionId），但有全局套件 `useSessions` / `useWorkspaces`（`client-runtime/.../client/index.d.ts:86-90` 的 `GlobalStandardProps`）
- **无 `owner` 字段** → `OwnerOf<'shell.overlay'> = object`，owner 分享就是空 `{}`（AppFrame 就是 `renderSlot("shell.overlay", {})` 调的，见 `client.js:237`）

## 3. shell.overlay 最小声明示例（伪代码级）

```ts
// 插件 apply(ctx) 里，浏览器端：
function apply(ctx: ClientContext): void {
  // 推荐写法：用 inject 包一层，等 ui-layout 的声明上账本再 register，
  // 避免「插件先于 AppFrame 加载」时撞上 "not declared" 竞态。
  // 依据：DSH-better-sidebar 对 settings.section / conversation.chat.turnTail
  // 的做法完全一致（intercept.tsx:75、index.tsx:262），注释里点名了这个竞态。
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'gap-feed-card',        // 唯一 id，list slot 必填
        order: 0,                   // 可选，默认 0
        // label 可选；registrant 可选（诊断用）
        // 本卡片不需要 store / children / inject / locale
      },
      (props) => <GapFeedCard />,   // 只读卡片组件；props 有 useSessions/useWorkspaces，
                                    // owner 分享是 {}（本示例不用，直接忽略 props）
    ),
  )
}
```

组件 props 契约（`ComposedProps`，`ui-slots/.../index.d.ts:358`）四股交集，对 `shell.overlay` 这个声明：
- `OwnerOf<'shell.overlay'>` = `{}`（AppFrame 传空对象）
- `GlobalStandardProps` = `{ useSessions, useWorkspaces }`（root scope，无 session 套件）
- 没声明 store → 无 `useStore/actions`；没声明 children → 无 `renderSlot`；没声明 inject → 无业务 face；没声明 locale → 无 `t`

所以本卡片组件的 props 只有 `useSessions` / `useWorkspaces` 两个钩子 + 空 owner，要展示的内容直接走 apply 闭包（或者用 `inject` 工厂把数据/回调注入组件，见 DSH-better-sidebar 的 `inject: () => ({ store, service })` 用法）。

**children 契约**：只有要再往下声明子 slot（嵌套 seat）才填 `children`，且一旦声明了 children，组件**必须**消费 `renderSlot`/`renderSlotChain`（`RendersCheck` 编译期强制，`index.d.ts:409`）。gap-feed 卡片不需要，别填。

## 4. 浏览器端传输 / 渲染机制

**结论：没有跨线程/网络传输。** 全是浏览器同线程内存操作 + React 订阅。链路：

1. 插件 `apply` 在浏览器 cordis fiber 里跑，`ctx.slots.register` → `SlotRegistry.register`（client-runtime 的 cordis Service 层）= `SlotCore['register']`（ui-slots 纯核心，零 cordis 依赖）。
2. 核心把 `{ component, options, inject, children, store, locale, registrant }` 写进内存账本 `records`，版本 +1（`getVersion`），同步触发 `onMutate`，`subscribe` 通知微任务批处理。
3. **渲染器**：web 前端 shell 在 boot 时 `ctx.slots.install(createSlotRenderer())`（`@deepseek-ai/dsh-client-web-react`）。install 走 shell 的 `ctx.effect`，boot-once，二次 install 抛错。安装调用点在 `@deepseek-ai/dsh-web-frontend@0.1.0-rc.7` 打包产物里（minified，确认含 `createSlotRenderer` + `.install(` + `renderRoot`；**具体文件行号因 minified 未定位，待实机 node_modules 验证**）。
4. shell 用 `ctx.slots.renderSlot('root', {})` 渲染整棵树（`renderSlot` 只在 ctx 级渲染 'root'，`slots.d.ts:114`）。web-react 的 `renderRoot` 用 `HostContext.Provider` 把 `SlotRendererHost`（runtime service 的 host face：`subscribe/getVersion/entriesOf/specOf/isLive/storeOf/sessions/workspaces/locale`）注入整棵树（`web-react/.../index.js:750-757`）。
5. AppFrame（ui-layout 注册进 'root' 的条目）在 children 表声明了 `shell.overlay`，组件里 `<div class="overlayLayer">{renderSlot("shell.overlay", {})}</div>`（`client.js:235-237`）。
6. 每个 slot outlet（`SlotOutlet`，`web-react/index.js:607-616`）用 uSES（`useSyncExternalStore`）订阅 `host.subscribe(key)` + `host.getVersion(key)`，版本一变重渲染。list kind 走 `entriesOfSlot(key)`（按 id 单元格取 shadowing winner）→ 按 `order` 排序 → 逐条包 `SlotErrorBoundary` 渲染（`index.js:695-713`）。
7. 条目组件 props = 四股交集（见 §3）。每个条目一个 error boundary，单个条目崩不影响兄弟（assembly 错误 rethrow，fail-loud）。

## 5. click-through 如何 opt into pointer events

**不是 register() 选项，是 ui-layout 的纯 CSS。** 来源 `ui-layout/.../lib/client.js:56`：

```css
.pI_x6G_overlayLayer{ z-index:20; pointer-events:none; position:absolute; inset:0 }
.pI_x6G_overlayLayer>*{ pointer-events:auto }
```

配合 `client.js:235-237`：`<div class="overlayLayer" data-shell-overlay>{renderSlot("shell.overlay", {})}</div>`。

- 层 div 铺满全屏（`inset:0`）、`z-index:20`、`pointer-events:none` → 空区域点击穿透到下面 app，不挡。
- `>*` 规则给层的直接子元素 `pointer-events:auto`；`pointer-events` 是可继承属性，所以**条目只要渲染出真实 DOM，子树默认就是可交互的（= opt into pointer events）**，不用调任何 API。
- 想让卡片继续穿透（不挡下面）：在**自己组件根元素**上写 `pointer-events:none` 覆盖即可——这是插件侧 CSS 决定，不是 slot API 开关。

（注：`SlotOutlet` 的锚点 div 是 `display:contents`，`web-react/index.js:606`，不产生盒，不会隔断层与条目的继承关系。）

## 6. plugin unload 级联清理确认

来源 `client-runtime/.../client/slots.d.ts:55-73`（`register` 字段注释）：

- `SlotRegistry.register` 是**原型方法**（非实例箭头函数），cordis service 代理在调用时把 `this.ctx` 绑到**调用方 context**，从而把 effect（和 unload 级联）路由进**调用方 fiber**。
- 「disposal through the caller's `ctx.effect` (fiber unload = cascade)」→ **插件卸载 = fiber 卸载 = `ctx.effect` 清理 = 条目移除 + 声明的子 slot 级联 collapse**，插件不需要手动保存/调用 disposer。
- 核心侧（`SlotCore.register` 注释，`index.d.ts:550`）：「disposer 移除 contribution 并 collapse 所有声明的子 slot（子条目递归清空；它们的 stale disposer 变 no-op）——一条生命周期轴，无悬挂状态」。disposer 幂等。
- 实机对照：DSH-better-sidebar 在 `ctx.effect` 里做 DOM/observer 清理（那是它自己直连 DOM 的部分）；slot 注册部分它只是 `ctx.slots.register(...)` 拿返回值，卸载靠 slot 系统自动级联。

## 7. 对照插件实例（dshmarket 真实用法）

**诚实结论：dsh-TUI 和 dsh-side-panel 都没有用 `shell.overlay`，甚至没用 slot 系统；真正用了 `ctx.slots.register` 的现成插件是它们的后继 DSH-better-sidebar。** 逐个说：

| 插件 | 注入通道 | 是否用 shell.overlay / slots |
|------|---------|------------------------------|
| **dsh-side-panel**（`ccq1`，README 声明已归档） | host 侧 `ctx.webServer.register` 注册 HTTP 路由做文件/Git/终端 API；client 侧 `createPanel` 直接 `document.body.append` 一个 `<aside>`，靠 `MutationObserver` 找 tablist 塞 tab，手动改 grid 布局 | 否。直连 DOM，脆弱，已归档 |
| **dsh-TUI**（`ccch1mneyyy`） | 终端 UI，用 commands/settings/scenes 等 registry | 否，整个是另一套终端前端 |
| **DSH-better-sidebar**（`omdsh-dev`，dsh-side-panel README 推荐的后继） | `ctx.slots.register` + `ctx.slots.inject` | 用 slot 系统，但注册的是 `settings.section`（list）和 `conversation.chat.turnTail`（chain），**不是 shell.overlay** |

DSH-better-sidebar 的 `register` 真实调用（直接验证 §1/§3 的签名与用法）：

```ts
// src/client/index.tsx:262 —— settings.section（list slot，root scope）
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'better-sidebar',
  order: 100,
  label: () => t('settingsNav'),
  inject: () => ({ store: sidebarStore, service }),
}, SideCardSection))

// src/client/intercept.tsx:75 —— conversation.chat.turnTail（chain，session scope）
ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
  name: 'conversation.chat.turnTail',
  select: (owner) => { ...; return selectProducedFiles(owner) },  // chain selector
  priority: -1,
  registrant: 'dsh-better-sidebar',
  inject: (sessionId: string) => ({ openInSidebar: (path) => {...} }), // session scope → 收 sessionId
}, SidebarProducedFiles))
```

它对第三方的 `ctx.slots` 结构镜像（`src/context-types.ts:105-131`）也确认了 `register(options, component): () => void` 和 `inject(key, callback): () => void` 两个面。

**对照结论对我们的意义：**
- `shell.overlay` 的 `register` 形状与 `settings.section`（同为 list、root scope）完全同构——`{ name, id, order?, label? }`，本插件照着写即可。
- 用 `ctx.slots.inject('shell.overlay', () => ctx.slots.register(...))` 包一层，是社区验证过的「等声明上账本」防竞态写法，直接采用。
- 目前 dshmarket 里没有现成的 `shell.overlay` 实例可抄，本插件的浮层卡片可能是第一个公开用它的（不编造，这条是事实）。

## 8. 待实机 node_modules 验证清单

1. **渲染器安装调用点**：确认 `ctx.slots.install(createSlotRenderer())` 与 `ctx.slots.renderSlot('root', {})` 在 `@deepseek-ai/dsh-web-frontend` 里的具体文件（打包 minified，只确认到符号存在）。
2. **rc.6 线签名漂移**：plan 决定安装用 rc.6，本次类型读的是 rc.7。`register` 两重载文本 rc.1→rc.7 逐字一致（diff 过），`name`+`id` 最小声明稳定；但 **list 的 `priority`（单元格 shadowing）是 rc.7 新增**（rc.1 的 KindOptions 没有）。gap-feed 卡片不用 `priority`，不影响，但 rc.6 是否有该字段待实机确认。
3. **`shell.overlay` 声明是否先于第三方插件上账本**：理论是（ui-layout 走 `dsh.client.inject` 立即可用 tier），但保险起见统一用 `slots.inject` 包一层，实际以实机为准。
4. 是否要在卡片根元素上显式写 `pointer-events:none` 来保持「绝不挡对话」：默认条目是可点的，gap-feed 卡片若要纯展示不抢点击，落地时自己加（见 §5）。

## 附：源码快照位置（复现入口）

- `@deepseek-ai/dsh-client-ui-layout@0.1.0-rc.7/package/lib/types/client/index.d.ts` —— shell.overlay 声明（:67-80）
- `@deepseek-ai/dsh-client-ui-layout@0.1.0-rc.7/package/lib/client.js` —— overlay CSS（:56）+ 渲染（:235-237）
- `@deepseek-ai/dsh-client-ui-slots@0.1.0-rc.7/package/lib/types/index.d.ts` —— register/BaseOptions/KindOptions/ComposedProps/OwnerOf
- `@deepseek-ai/dsh-client-web-react@0.1.0-rc.7/package/lib/index.js` —— SlotOutlet（:607）、list 渲染（:695）、renderRoot（:750）
- `@deepseek-ai/dsh-client-runtime@0.1.0-rc.7/.../client/slots.d.ts` —— SlotRegistry（register 复用 + unload 级联）
- `/tmp/dsh-src/plugins/DSH-better-sidebar` —— 真实 register/inject 用法
- `/tmp/dsh-src/plugins/dsh-side-panel` —— 反例（直连 DOM，已归档）
