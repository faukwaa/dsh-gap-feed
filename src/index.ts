import type { Context, Events } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent';
import type { AgentRegistry } from '@deepseek-ai/dsh-agent';
import type { AssistantMessage } from '@deepseek-ai/dsh-llm';
import { appendFileSync } from 'node:fs';
import { shouldInject } from './decision.js';
import { selectContent } from './picker.js';
import { BiliBiliSource, CachedSource, filterNews, GitHubSource, MultiSource, ToutiaoSource } from './news.js';
import type { Source } from './news.js';
import { cardOf, createCardSource, installOverlay } from './inject.js';
import type { OverlayHost } from './inject.js';
import { createReminderStore } from './reminders.js';
import type { ReminderStore } from './reminders.js';
import { installSettings, normalizeConfig } from './settings.js';
import type { GapFeedSettings, SettingsHost, SettingsScope } from './settings.js';
import { createSeenStore, SeenStore } from './seen.js';
import { DEFAULT_CONFIG } from './types.js';
import type { ContentItem, GapFeedConfig, NewsItem, Reminder } from './types.js';

const HOUR_MS = 60 * 60 * 1000;
const TAG = 'gap-feed';

/** 实机验证用：绕过 Cordis logger（输出通道不可见），事件直接落盘（Task 14 后移除） */
const EVENTS_LOG = '/tmp/gap-feed-events.log';
function trace(msg: string): void {
  try {
    appendFileSync(EVENTS_LOG, `${Date.now()} ${msg}\n`);
  } catch {
    /* 写失败忽略，不影响主流程 */
  }
}

// ---- 自定义 HTTP 路由（webServer）：浏览器读写配置/提醒的通道 ----
// dsh 对第三方插件的 settings 命名空间有硬白名单（settings-not-exposed），
// 走官方 settings RPC 需 patch 官方包。改走 pet 同款的自定义路由（不碰官方源码、升级不丢）。
const JSON_HEADER = { 'content-type': 'application/json; charset=utf-8' };

interface WebServerHost {
  register(route: { kind: string; path: string; handler: (req: unknown, res: unknown) => void }): () => void;
}

/** 只查 socket remoteAddress（dsh web 默认绑 127.0.0.1）；配置/提醒非敏感，未做 Host/Origin 的 DNS-rebinding 加固 */
function isLoopbackRequest(req: { socket?: { remoteAddress?: string } }): boolean {
  const a = req.socket?.remoteAddress ?? '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function readJsonBody(req: { on: (ev: string, cb: (d?: unknown) => void) => void }): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('invalid-json')); }
    });
    req.on('error', reject);
  });
}

/** agent/status 事件 payload（rc 阶段放宽 `this: Scoped<Agent>`，见下） */
interface StatusPayload {
  agent: unknown;
  status: AgentStatus;
}

function contentKey(item: ContentItem): string {
  return item.type === 'news' ? item.news.id : item.reminder.id;
}

// ---- 工具注册：gap_feed_reminder_add ----
// dsh-tools 真实契约（0.1.0-rc.6 源码确认）：
//   ToolSchema { name, description, parameters: JSON-Schema 对象 }
//   ToolDefinition extends ToolSchema { output: { schema, render(args, value): ContentBlock[] }, execute(args, exec): Promise<unknown> }
// `ctx.tools` 是 Cordis Service（服务名 "tools"），必须经 ctx.inject(['tools']) 声明后访问。

/** 工具注册所需的最小 ctx 面 */
interface ToolHost {
  tools: { register(tool: GapFeedTool): () => void };
}

interface GapFeedTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>;
  };
  execute(args: unknown): Promise<{ ok: boolean; message: string }>;
}

/** 解析 dueAt：支持 unix 毫秒数字 或 ISO 8601 字符串；undefined=缺省（1 小时后），非法=null */
function parseDueAt(v: unknown): number | undefined | null {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/** 工具入参 → 写入提醒 + 友好回执；解析失败返回错误字符串，绝不抛错（不阻塞对话） */
function addReminderFromArgs(store: ReminderStore, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const text = typeof a.text === 'string' ? a.text.trim() : '';
  if (!text) return '提醒内容 text 不能为空';
  const due = parseDueAt(a.dueAt);
  if (due === null) return 'dueAt 无法解析：请用 ISO 时间字符串（如 2026-08-19T13:55:00）或 unix 毫秒数字';
  // 相同内容去重：已有未完成的同文案提醒 → 更新触发时间而非重复新增（防 LLM 一次拆两条）
  const dup = store.list().find((r) => !r.done && r.text === text);
  if (dup) {
    if (due !== undefined) store.update(dup.id, { dueAt: due });
    return `已有提醒「${text}」，未重复添加${due !== undefined ? '（已更新触发时间）' : ''}`;
  }
  const reminder = store.add(text, due as number | undefined);
  return `已记录提醒「${reminder.text}」，触发时间 ${new Date(reminder.dueAt).toLocaleString('zh-CN')}`;
}

function registerReminderTool(host: ToolHost, store: ReminderStore): void {
  host.tools.register({
    name: 'gap_feed_reminder_add',
    description: '记一条提醒。text 为提醒内容。dueAt 为触发时间：用户提到具体时间（如「13:55」「明天下午3点」）时必须换算成 ISO 8601 字符串（如 2026-08-19T13:55:00，本地时区）或 unix 毫秒时间戳传入，不要省略；只有用户完全没提时间时才缺省。同一件事只记一条，不要重复调用。到点后会在对话思考间隙展示。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '提醒事项内容' },
        dueAt: { type: ['string', 'number'], description: '触发时间：ISO 8601 字符串或 unix 毫秒时间戳；用户提了时间必须传' },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, message: { type: 'string' } },
        required: ['ok', 'message'],
      },
      render(_args, value) {
        const v = value as { message?: string } | null;
        return [{ type: 'text', text: v?.message ?? '已记录提醒' }];
      },
    },
    async execute(args) {
      return { ok: true, message: addReminderFromArgs(store, args) };
    },
  });
}

/** host→client 通道：gap-feed Service 暴露当前卡片，client 经 /api/gap-feed.card RPC 读取
 *  继承 TypertRemoteService 以携带 typertRemote binding（gateway 依赖它解析 namespace） */
export class GapFeedService extends TypertRemoteService<{ card: () => CardViewData | null }> {
  private cardData: CardViewData | null = null;

  constructor(ctx: Context) {
    super(ctx, 'gap-feed');
  }

  setCard(card: CardViewData | null): void {
    this.cardData = card;
  }

  @Remote('card')
  card(): CardViewData | null {
    return this.cardData;
  }
}

interface CardViewData {
  title: string;
  sub: string;
  url: string | null;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    gapFeed: GapFeedService;
  }
}

/**
 * 接入 dsh 运行时：监听 `agent/status`（running 启动定时器、idle 取消）与
 * `agent/request`（辅助锚点 + waterfall 透传），定时器到点走
 * decision → picker → inject 插入一条内容。
 *
 * 服务访问纪律（Cordis）：slots/settings/tools 都是 Cordis Service，
 * 必须经 `ctx.inject([...], cb)` 声明后在回调 ctx 里访问，直接读 `ctx.slots`
 * 会抛 "cannot get property without inject"。服务未挂载时回调不触发，静默跳过。
 *
 * @param ctx    - cordis 上下文（浏览器 fiber）
 * @param config - 配置，默认 DEFAULT_CONFIG
 * @param source - 内容源（测试注入口；默认头条热榜 + 30min TTL 缓存）
 * @param store  - 提醒仓库（测试注入口；默认按 DSH_HOME 持久化）
 */
/** 模块级 apply 去重：dsh 可能对同一 bundle 多次 apply（实测 tools/agents 注入出现两次），
 *  按 ctx 去重——同一上下文只初始化一次，不同 ctx（测试/多 fiber）各自生效 */
const appliedCtxs = new WeakSet<Context>();

export function apply(ctx: Context, config: GapFeedConfig = DEFAULT_CONFIG, source: Source = new CachedSource(new MultiSource([new ToutiaoSource(), new GitHubSource(), new BiliBiliSource()])), store: ReminderStore = createReminderStore(), seen: SeenStore = createSeenStore()): void {
  if (appliedCtxs.has(ctx)) return;
  appliedCtxs.add(ctx);
  try {
    const scopeInfo = (ctx as unknown as { scope?: { name?: string } }).scope?.name ?? 'root';
    trace(`apply ctx scope=${scopeInfo}`);
  } catch { /* ignore */ }
  const log = ctx.logger(TAG);
  const card = createCardSource();
  ctx.plugin(GapFeedService);
  let gapFeedSvc: GapFeedService | null = null;
  ctx.inject(['gapFeed'], (gctx) => {
    gapFeedSvc = gctx.gapFeed;
  });

  ctx.inject(['slots'], (sctx) => {
    trace('slots service available, installing overlay');
    installOverlay(sctx as unknown as OverlayHost, card);
  });
  ctx.inject(['tools'], (tctx) => {
    trace('tools service available');
    registerReminderTool(tctx as unknown as ToolHost, store);
  });

  // 运行时读最新配置（不固化 apply 入参）：settings 服务存在时注册 gap-feed 命名空间，
  // scope.get()/watch() 把设置页改动即时灌进 live；裸 cordis 部署无 settings 服务则沿用入参。
  const live: GapFeedConfig = { ...config };
  let settingsScope: SettingsScope<GapFeedSettings> | null = null;
  ctx.inject(['settings'], (sctx) => {
    trace('settings service available');
    installSettings((sctx as unknown as { settings: SettingsHost }).settings, {
      config,
      store,
      onConfig: (next) => Object.assign(live, next),
      onScope: (scope) => { settingsScope = scope; },
    });
  });

  // 浏览器读写通道：自定义 HTTP 路由（绕开 settings 白名单）。get 读配置+提醒，set 写。
  ctx.inject(['webServer'], (wctx) => {
    const webServer = (wctx as unknown as { webServer: WebServerHost }).webServer;
    trace('webServer service available');
    ctx.effect(() => {
      const routes = [
        webServer.register({
          kind: 'exact',
          path: '/api/gap-feed/get',
          handler: (req, res) => {
            const r = res as { writeHead: (c: number, h: object) => void; end: (s: string) => void };
            if (!isLoopbackRequest(req as { socket?: { remoteAddress?: string } })) { r.writeHead(403, JSON_HEADER); r.end('{"ok":false,"error":"loopback-only"}'); return; }
            r.writeHead(200, JSON_HEADER);
            r.end(JSON.stringify({ config: { ...live }, reminders: store.list() }));
          },
        }),
        webServer.register({
          kind: 'exact',
          path: '/api/gap-feed/set',
          handler: (req, res) => {
            const r = res as { writeHead: (c: number, h: object) => void; end: (s: string) => void };
            if (!isLoopbackRequest(req as { socket?: { remoteAddress?: string } })) { r.writeHead(403, JSON_HEADER); r.end('{"ok":false,"error":"loopback-only"}'); return; }
            if ((req as { method?: string }).method !== 'POST') { r.writeHead(405, JSON_HEADER); r.end('{"ok":false,"error":"method-not-allowed"}'); return; }
            readJsonBody(req as { on: (ev: string, cb: (d?: unknown) => void) => void })
              .then(async (body) => {
                if (body && typeof body.config === 'object' && body.config !== null) {
                  const next = normalizeConfig(body.config, live);
                  Object.assign(live, next);
                  if (settingsScope) { try { await settingsScope.update(next); } catch { /* 持久化失败不阻塞 */ } }
                }
                if (body && Array.isArray(body.reminders)) {
                  store.replace(body.reminders as unknown as readonly Partial<Reminder>[]);
                }
                r.writeHead(200, JSON_HEADER);
                r.end(JSON.stringify({ config: { ...live }, reminders: store.list() }));
              })
              .catch(() => { r.writeHead(400, JSON_HEADER); r.end('{"ok":false,"error":"bad-request"}'); });
          },
        }),
      ];
      return () => { for (const d of routes) d(); };
    });
  });

  let thinkStartAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastInjectedAt: number | null = null;
  let recentInjections: number[] = [];
  /** 当前 running 的 agent（从 agents 注册表查），用于往它的 session 追加对话流消息 */
  let agentsRegistry: AgentRegistry | null = null;
  ctx.inject(['agents'], (actx) => {
    agentsRegistry = actx.agents as AgentRegistry;
    trace('agents service available');
  });

  const runningAgent = (): Agent | null => {
    try {
      return agentsRegistry?.list().find((a) => a.status === 'running') ?? null;
    } catch {
      return null;
    }
  };

  /** 会话流里是否有未配对的 tool-call（assistant 已发 tool_calls、工具结果未落盘）。
   *  此时不能注入 assistant 消息——会插在 tool_calls 与 tool result 之间，
   *  触发 DeepSeek「assistant with tool_calls must be followed by tool messages」。 */
  function hasPendingToolCalls(events: readonly unknown[] | null | undefined): boolean {
    if (!events || events.length === 0) return false;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i] as { type?: string; data?: { message?: { content?: { type?: string }[] } } };
      if (e.type === 'tool/result') return false;
      if (e.type === 'assistant/message') {
        const blocks = e.data?.message?.content ?? [];
        return blocks.some((b) => b.type === 'tool-call');
      }
    }
    return false;
  }

  /** 对话流打出来：往 agent 的 session 追加一条 assistant 消息（surface append，ui 自动渲染）
   *  持久化校验要求 message.source 是完整 model source（kind/provider/model），
   *  从该 session 最近一条真实 assistant 消息继承（伪造会被 SessionPersistence 拒绝）。 */
  const appendToStream = (agent: Agent, text: string): void => {
    try {
      const events = agent.session.events;
      let source: { kind: string; provider?: string; model?: string } = { kind: 'model', provider: 'gap-feed', model: 'gap-feed' };
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        const s = (e as { type?: string; data?: { message?: { source?: { kind?: string; provider?: string; model?: string } } } }).data?.message?.source;
        if (s?.kind === 'model' && s.provider && s.model) {
          source = { kind: 'model', provider: s.provider, model: s.model };
          break;
        }
      }
      agent.session.append('assistant/message', {
        turn: 0,
        step: 0,
        message: {
          id: 'gap-feed-' + Date.now(),
          role: 'assistant',
          // ⚠️ 必须带 reasoning block：dsh-llm-deepseek 适配器只对含 reasoning
          // block 的 assistant 消息生成 reasoning_content（reasoning.length>0 才带），
          // 缺了它下一轮请求报 DeepSeek「reasoning_content must be passed back」
          // （thinking 模式要求每条 assistant 消息都有推理内容回传）。
          content: [
            { type: 'reasoning', text: '（热点速递注入）' },
            { type: 'text', text },
          ],
          source,
        },
      } as never, { surfaceOp: 'append', sourceEventSeqs: [] } as never);
      trace(`append ok session=${agent.session.id} src=${source.provider}/${source.model}`);
    } catch (e) {
      trace(`append FAILED: ${String(e)}`);
      log.warn('[%s] append to stream failed %o', TAG, e);
    }
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const injectContent = async () => {
    const startedAt = thinkStartAt;
    if (startedAt === null) return;
    const now = Date.now();
    const thinkSeconds = (now - startedAt) / 1000;
    trace(`inject check think=${Math.round(thinkSeconds)}s`);
    if (!shouldInject({ now, thinkSeconds, lastInjectedAt, recentInjections, config: live })) return;
    const agent = runningAgent();
    if (agent && agent.session && hasPendingToolCalls(agent.session.events)) {
      trace('pending tool-calls, defer 30s');
      clearTimer();
      timer = setTimeout(() => void injectContent(), 30_000);
      return;
    }
    let news: NewsItem[] = [];
    try {
      news = await source.fetch();
    } catch {
      news = []; // 内容源挂了静默降级，不阻塞对话
    }
    trace(`inject fetch got ${news.length} news`);
    if (thinkStartAt !== startedAt) return; // 取内容期间已 idle，放弃本次
    const item = selectContent({ reminders: store.list(), news: filterNews(news, live), now, seenKeys: seen.list(), config: live });
    if (!item) return;
    trace(`inject item ${item.type}`);
    const cardView = cardOf(item);
    card.show(item);
    gapFeedSvc?.setCard(cardView);
    lastInjectedAt = now;
    recentInjections = [now, ...recentInjections].filter((t) => t >= now - HOUR_MS);
    seen.add(contentKey(item));
    log.info('[%s] inject %s', TAG, contentKey(item));
    // 对话流打出来：以 assistant 消息追加进会话流（surface append，UI 自动渲染）。
    // 文本用 markdown 引用块排版成卡片（dsh 消息渲染器基于 mdast，blockquote 带边框背景）。
    if (agent) {
      const md = [
        '> 📌 **热点速递**',
        `> ${cardView.title}`,
        cardView.sub ? `> ${cardView.sub}` : '',
        cardView.url ? `> [查看详情](${cardView.url})` : '',
      ].filter((l) => l !== '').join('\n');
      appendToStream(agent, md);
    }
  };

  // 轮询 agents 注册表检测思考状态（不依赖事件时序——插件 apply 可能晚于首个
  // running 事件，轮询对持续状态鲁棒；idle 清理定时器；ctx 销毁时随 effect 清理）
  ctx.effect(() => {
    const pollTimer = setInterval(() => {
      const agent = runningAgent();
      if (agent) {
        if (thinkStartAt === null) {
          thinkStartAt = Date.now();
          trace(`poll running start=${thinkStartAt}`);
          clearTimer();
          timer = setTimeout(() => void injectContent(), live.minThinkSeconds * 1000);
        }
      } else {
        clearTimer();
        thinkStartAt = null;
      }
    }, 3000);
    return () => clearInterval(pollTimer);
  });

  // `agent/request` 是 waterfall：必须透传 next() 且不吞下游抛错。
  ctx.on('agent/request', ((_payload: unknown, next: () => unknown) => {
    log.debug('[%s] request %d', TAG, Date.now());
    return next();
  }) as unknown as Events['agent/request']);

  // 预热新闻缓存（失败静默，不产生未处理 rejection）
  void source.fetch().catch(() => {});
}
