import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { apply } from '../src/index';
import { ReminderStore } from '../src/reminders';
import { SeenStore } from '../src/seen';
import { DEFAULT_CONFIG } from '../src/types';
import type { NewsItem } from '../src/types';
import type { Source } from '../src/news';
import { makeFakeSettings } from './fake-settings';
import type { FakeSettings } from './fake-settings';

const BASE = 1_700_000_000_000;

interface Listener {
  name: string;
  fn: (...args: any[]) => any;
}

interface RegisterRecord {
  options: { name: string; id: string; order?: number; inject?: () => { hooks: Record<string, { getSnapshot(): unknown }> } };
  component: unknown;
}

interface ToolRecord {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: { schema: Record<string, unknown>; render(args: unknown, value: unknown): unknown };
  execute(args: Record<string, unknown>): Promise<{ ok: boolean; message: string }>;
}

function makeContext() {
  const listeners: Listener[] = [];
  const registers: RegisterRecord[] = [];
  const tools: ToolRecord[] = [];
  const webRoutes: { kind: string; path: string; handler: (req: unknown, res: unknown) => void }[] = [];
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const settings = makeFakeSettings();
  const slots = {
    inject(_key: string, callback: () => unknown) {
      // 模拟声明已上账本：同步执行注册回调（真实运行时也走同一条同步路径）
      return callback() as () => void;
    },
    register(options: RegisterRecord['options'], component: unknown) {
      registers.push({ options, component });
      return () => {};
    },
  };
  const agents = { running: false, session: null as unknown };
  const services = {
    slots,
    settings: settings.host,
    tools: {
      register(tool: ToolRecord) {
        tools.push(tool);
        return () => {};
      },
    },
    agents: {
      list: () => (agents.running ? [{ status: 'running', session: agents.session }] : []),
    },
    webServer: {
      register(route: { kind: string; path: string; handler: (req: unknown, res: unknown) => void }) {
        webRoutes.push(route);
        return () => {};
      },
    },
  };
  const base = {
    on(name: string, listener: (...args: any[]) => any) {
      listeners.push({ name, fn: listener });
      return () => true;
    },
    plugin: vi.fn(() => ({})),
    effect: (fn: () => unknown) => {
      const result = fn();
      // 同步执行并返回 disposer（测试环境模拟 Cordis effect 语义）
      return typeof result === 'function' ? result : () => true;
    },
    gapFeed: { setCard: vi.fn(), card: vi.fn(() => null) },
    inject(keys: string[], cb: (sub: Record<string, unknown>) => void) {
      // Cordis 注入语义：回调收到含真实服务的子 ctx，同步执行（服务已挂载场景）
      const sub: Record<string, unknown> = {};
      for (const k of keys) {
        if (k in services) sub[k] = (services as Record<string, unknown>)[k];
      }
      cb(sub);
      return () => {};
    },
    logger: () => logger,
  } as unknown as Record<string, unknown>;
  const ctx = { ...base, ...services } as unknown as Context;
  return { ctx, listeners, registers, tools, webRoutes, logger, settings, agents };
}

function listenerOf(listeners: Listener[], name: string) {
  const found = listeners.find((l) => l.name === name);
  if (!found) throw new Error(`未监听事件 ${name}`);
  return found.fn;
}

function newsItem(over: Partial<NewsItem> = {}): NewsItem {
  return { id: 'n1', title: '标题', hot: '100', url: 'https://example.com/1', source: 'toutiao', ...over };
}

function fakeSource(items: NewsItem[]): Source {
  return { fetch: vi.fn(async () => items) };
}

/** 纯内存空仓库：契约测试不碰文件系统 */
function emptyStore(): ReminderStore {
  return new ReminderStore();
}

/** 纯内存去重仓库：契约测试不碰文件系统 */
function memorySeen(): SeenStore {
  return new SeenStore();
}

function toolOf(tools: ToolRecord[], name: string): ToolRecord {
  const found = tools.find((t) => t.name === name);
  if (!found) throw new Error(`未注册工具 ${name}`);
  return found;
}

/** 读 register 捕获的卡片源快照（= 注入通道当前展示的内容） */
function snapshotOf(registers: RegisterRecord[]): unknown {
  const record = registers[0];
  const injected = record.options.inject!();
  return injected.hooks.card.getSnapshot();
}

describe('apply 接线契约', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('启动即注册 shell.overlay 条目（list slot、唯一 id）', () => {
    const { ctx, registers } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());
    expect(registers).toHaveLength(1);
    expect(registers[0].options.name).toBe('shell.overlay');
    expect(registers[0].options.id).toBe('gap-feed-card');
  });

  it('running 后达到 minThinkSeconds 触发注入', async () => {
    const { ctx, agents, listeners, registers } = makeContext();
    const news = newsItem();
    apply(ctx, DEFAULT_CONFIG, fakeSource([news]), emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toEqual({ type: 'news', news });
  });

  it('idle 取消定时器，不注入', async () => {
    const { ctx, agents, listeners, registers } = makeContext();
    const source = fakeSource([newsItem()]);
    apply(ctx, DEFAULT_CONFIG, source, emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    agents.running = false;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toBeNull();
    expect(source.fetch).toHaveBeenCalledTimes(1); // 仅 apply 启动预热一次，trigger 未触发
  });

  it('cooldown 内二次 running 不重复注入', async () => {
    const { ctx, agents, listeners, registers } = makeContext();
    const source = fakeSource([newsItem()]);
    apply(ctx, DEFAULT_CONFIG, source, emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(snapshotOf(registers)).toEqual({ type: 'news', news: newsItem() });

    agents.running = false;
    await vi.advanceTimersByTimeAsync(3_000);
    agents.running = true;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(source.fetch).toHaveBeenCalledTimes(2); // 预热 1 次 + 首次注入 1 次；二次被 cooldown 拦截，未再取内容
  });

  it('agent/request 透传 next() 且透传返回值', async () => {
    const { ctx, listeners } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());

    const onRequest = listenerOf(listeners, 'agent/request');
    const seed = { provider: 'x' };
    const next = vi.fn(async () => seed);
    await expect(onRequest({}, next)).resolves.toBe(seed);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('agent/request 下游抛错原样上抛', async () => {
    const { ctx, listeners } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());

    const onRequest = listenerOf(listeners, 'agent/request');
    const boom = new Error('downstream');
    const next = vi.fn(async () => {
      throw boom;
    });
    await expect(onRequest({}, next)).rejects.toBe(boom);
  });

  it('注册 gap_feed_reminder_add 工具', () => {
    const { ctx, tools } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());
    expect(tools.map((t) => t.name)).toContain('gap_feed_reminder_add');
  });

  it('工具回调写入 reminders 列表', async () => {
    const { ctx, tools } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());
    const result = await toolOf(tools, 'gap_feed_reminder_add').execute({ text: '18:00 开会', dueAt: BASE + 1000 });
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).toMatchObject({ text: '18:00 开会', dueAt: BASE + 1000, done: false, enabled: true });
    expect(result.message).toContain('已记录');
  });

  it('工具坏输入返回错误字符串、不崩溃、不写入', async () => {
    const { ctx, tools } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());
    const tool = toolOf(tools, 'gap_feed_reminder_add');
    expect((await tool.execute({})).message).toMatch(/不能为空/);
    expect((await tool.execute({ text: 'x', dueAt: 'bad' })).message).toMatch(/无法解析/);
    expect((await tool.execute({ text: 'x', dueAt: Number.NaN })).message).toMatch(/无法解析/);
    expect(store.list()).toEqual([]);
  });

  it('工具 dueAt 支持 ISO 字符串解析', async () => {
    const { ctx, tools } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());
    const tool = toolOf(tools, 'gap_feed_reminder_add');
    const result = await tool.execute({ text: '开会', dueAt: '2026-08-19T13:55:00' });
    expect(result.message).toContain('已记录');
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0].dueAt).toBe(new Date('2026-08-19T13:55:00').getTime());
  });

  it('相同文案提醒去重，不重复新增', async () => {
    const { ctx, tools } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());
    const tool = toolOf(tools, 'gap_feed_reminder_add');
    await tool.execute({ text: '开会', dueAt: BASE + 1000 });
    const second = await tool.execute({ text: '开会', dueAt: BASE + 2000 });
    expect(second.message).toMatch(/未重复添加/);
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0].dueAt).toBe(BASE + 2000);
  });

  it('到点提醒优先于新闻注入', async () => {
    const { ctx, agents, listeners, registers } = makeContext();
    const store = emptyStore();
    store.add('到点提醒', BASE - 1000);
    apply(ctx, DEFAULT_CONFIG, fakeSource([newsItem()]), store, memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toEqual({ type: 'reminder', reminder: store.list()[0] });
  });
});

describe('apply 设置页接线（Task 13：配置改动即时生效）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('设置页加黑名单词后，命中新闻不再注入', async () => {
    const { ctx, agents, listeners, registers, settings } = makeContext();
    const news = newsItem({ title: '股市大涨' });
    apply(ctx, DEFAULT_CONFIG, fakeSource([news]), emptyStore(), memorySeen());

    settings.set({ blacklist: ['股市'] });

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toBeNull();
  });

  it('设置页关总开关后不再注入', async () => {
    const { ctx, agents, listeners, registers, settings } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([newsItem()]), emptyStore(), memorySeen());

    settings.set({ enabled: false });

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toBeNull();
  });

  it('设置页改小 cooldown 后，原冷却期内可再次注入', async () => {
    const { ctx, agents, listeners, registers, settings } = makeContext();
    const source = fakeSource([newsItem({ id: 'n1' }), newsItem({ id: 'n2', title: '第二条' })]);
    apply(ctx, DEFAULT_CONFIG, source, emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(snapshotOf(registers)).toEqual({ type: 'news', news: newsItem({ id: 'n1' }) });

    settings.set({ cooldownMinutes: 1 });
    agents.running = false;
    await vi.advanceTimersByTimeAsync(3_000);

    // 距上次注入 2 分钟：默认 cooldown 15min 会拦，改成 1min 后放行
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toEqual({ type: 'news', news: newsItem({ id: 'n2', title: '第二条' }) });
  });

  it('对话建提醒与设置页共享同一 store（工具写入后设置值同步）', () => {
    const { ctx, tools, settings } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());

    toolOf(tools, 'gap_feed_reminder_add').execute({ text: '18:00 开会', dueAt: BASE + 1000 });

    expect(settings.value.reminders).toHaveLength(1);
    expect(settings.value.reminders![0]).toMatchObject({ text: '18:00 开会', dueAt: BASE + 1000 });
  });
});

describe('apply 去重持久化（seen）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('推过的热点不重复推（seen 跨 apply 共享，模拟重启/新会话）', async () => {
    const seen = memorySeen();

    // 第一次注入：热点 A
    const first = makeContext();
    apply(first.ctx, DEFAULT_CONFIG, fakeSource([newsItem({ id: 'hot-1', title: '热点A' })]), emptyStore(), seen);
    first.agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(snapshotOf(first.registers)).toEqual({ type: 'news', news: newsItem({ id: 'hot-1', title: '热点A' }) });
    expect(seen.has('hot-1')).toBe(true);

    // 模拟重启：新 ctx、同一 seen，热点 A 还在榜上 → 应选 B 而不是重复 A
    const second = makeContext();
    const items = [newsItem({ id: 'hot-1', title: '热点A' }), newsItem({ id: 'hot-2', title: '热点B' })];
    apply(second.ctx, DEFAULT_CONFIG, fakeSource(items), emptyStore(), seen);
    second.agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(snapshotOf(second.registers)).toEqual({ type: 'news', news: newsItem({ id: 'hot-2', title: '热点B' }) });
  });
});

describe('注入消息 reasoning block（DeepSeek thinking 校验）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('注入的 assistant 消息带 reasoning block（缺它 DeepSeek 报 thinking 校验错）', async () => {
    const { ctx, agents, registers } = makeContext();
    const append = vi.fn();
    agents.session = { append, events: [] };
    apply(ctx, DEFAULT_CONFIG, fakeSource([newsItem()]), emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toEqual({ type: 'news', news: newsItem() });
    expect(append).toHaveBeenCalledTimes(1);
    const [type, data] = append.mock.calls[0] as [string, { message: { content: { type: string }[] } }];
    expect(type).toBe('assistant/message');
    const blocks = data.message.content;
    expect(blocks.some((b) => b.type === 'reasoning')).toBe(true);
    expect(blocks.some((b) => b.type === 'text')).toBe(true);
  });

  it('有未配对 tool-call 时不注入（避免插进 tool_calls/tool result 之间）', async () => {
    const { ctx, agents, registers } = makeContext();
    const append = vi.fn();
    agents.session = {
      append,
      events: [
        { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'tool-call', toolCallId: 't1' }] } } },
      ],
    };
    apply(ctx, DEFAULT_CONFIG, fakeSource([newsItem()]), emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toBeNull();
    expect(append).not.toHaveBeenCalled();
  });

  it('tool-call 已有配对 tool/result 时正常注入', async () => {
    const { ctx, agents, registers } = makeContext();
    const append = vi.fn();
    agents.session = {
      append,
      events: [
        { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'tool-call', toolCallId: 't1' }] } } },
        { type: 'tool/result', seq: 2, data: { message: { content: [{ type: 'tool-result', toolCallId: 't1' }] } } },
      ],
    };
    apply(ctx, DEFAULT_CONFIG, fakeSource([newsItem()]), emptyStore(), memorySeen());

    agents.running = true;
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(snapshotOf(registers)).toEqual({ type: 'news', news: newsItem() });
    expect(append).toHaveBeenCalledTimes(1);
  });
});

describe('apply 自定义路由接线（/api/gap-feed/get,set）', () => {
  function fakeRes() {
    const out: { status: number; body: string } = { status: 0, body: '' };
    return {
      writeHead: (c: number) => { out.status = c; },
      end: (s: string) => { out.body = s; },
      out,
    };
  }
  function fakeReq(method: string, body?: unknown) {
    const handlers: Record<string, (d?: unknown) => void> = {};
    return {
      method,
      socket: { remoteAddress: '127.0.0.1' },
      on: (ev: string, cb: (d?: unknown) => void) => { handlers[ev] = cb; },
      feed: () => {
        if (body !== undefined) handlers.data?.(Buffer.from(JSON.stringify(body)));
        handlers.end?.();
      },
    };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('注册 get/set 两条路由，get 返回配置与提醒', () => {
    const { ctx, webRoutes } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());
    const get = webRoutes.find((r) => r.path === '/api/gap-feed/get');
    expect(get).toBeTruthy();

    const res = fakeRes();
    (get!.handler as (req: unknown, res: unknown) => void)(fakeReq('GET'), res);
    const got = JSON.parse(res.out.body);
    expect(got.config.enabled).toBe(true);
    expect(got.config.minThinkSeconds).toBe(20);
    expect(got.reminders).toEqual([]);
  });

  it('set 更新配置（关总开关）与提醒（新增一条）', async () => {
    const { ctx, webRoutes } = makeContext();
    const store = emptyStore();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), store, memorySeen());
    const set = webRoutes.find((r) => r.path === '/api/gap-feed/set');
    expect(set).toBeTruthy();

    const res = fakeRes();
    const req = fakeReq('POST', {
      config: { enabled: false, minThinkSeconds: 20, cooldownMinutes: 15, maxPerHour: 4, blacklist: [] },
      reminders: [{ text: '开会', dueAt: BASE + 1000, done: false, enabled: true }],
    });
    (set!.handler as (req: unknown, res: unknown) => void)(req, res);
    req.feed();
    await flush();

    const got = JSON.parse(res.out.body);
    expect(got.config.enabled).toBe(false);
    expect(got.reminders).toHaveLength(1);
    expect(got.reminders[0].text).toBe('开会');
    expect(store.list()).toHaveLength(1);
  });

  it('set 非 loopback 拒绝（403）', async () => {
    const { ctx, webRoutes } = makeContext();
    apply(ctx, DEFAULT_CONFIG, fakeSource([]), emptyStore(), memorySeen());
    const set = webRoutes.find((r) => r.path === '/api/gap-feed/set')!;

    const res = fakeRes();
    const req = fakeReq('POST', {});
    req.socket.remoteAddress = '192.168.1.5';
    (set.handler as (req: unknown, res: unknown) => void)(req, res);
    expect(res.out.status).toBe(403);
  });
});
