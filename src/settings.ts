import z from '@deepseek-ai/schemastery';
import { appendFileSync } from 'node:fs';
import type { ReminderStore } from './reminders.js';
import { DEFAULT_CONFIG } from './types.js';
import type { GapFeedConfig, Reminder } from './types.js';

/**
 * dsh settings 服务接入（spike R3 结论）：
 * - `ctx.settings` 是 @deepseek-ai/dsh-settings 的 SettingsProvider，注册一个命名空间
 *   `register(ns, schemasterySchema, { applies: 'live' })` 即让 dsh 设置页按 schema
 *   自动渲染表单（schema-form：boolean→开关、number→数字、string→文本、array→列表编辑器）。
 * - 返回的 scope `{ get, watch, update, replace }`：`get()` 读最新解析值（schema 默认 +
 *   组合层 + 用户层），`watch(cb)` 订阅变更（改动即时生效、重启后保留），`update` 写用户层。
 * - 权威模式是 `ctx.inject(['settings'], (sctx) => ...)`（服务未挂载时延迟激活）；本插件
 *   沿用既有 `ctx.slots`/`ctx.tools` 的直接结构面读法，服务缺失时静默跳过（裸 cordis 部署）。
 */

/** 设置页命名空间名（等价 @deepseek-ai/dsh-settings 的 settingsNamespace('gap-feed')） */
export const GAP_FEED_NS = 'gap-feed';

/** 提醒字段 schema：id/createdAt 是 store 内部字段，表单隐藏（不渲染） */
const ReminderSchema = z.object({
  id: z.string().default('').hidden(),
  text: z.string().default('').description('内容'),
  dueAt: z.number().step(1).default(0).description('到期时间（unix 毫秒）'),
  done: z.boolean().default(false).description('已完成'),
  enabled: z.boolean().default(true).description('启用'),
  createdAt: z.number().step(1).default(0).hidden(),
});

/** gap-feed 命名空间 schema：内容偏好 + 限频参数 + 提醒列表 */
export const ConfigSchema = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled).description('总开关'),
  minThinkSeconds: z.number().step(1).min(1).default(DEFAULT_CONFIG.minThinkSeconds).description('思考超过该秒数才插入'),
  cooldownMinutes: z.number().step(1).min(1).default(DEFAULT_CONFIG.cooldownMinutes).description('两次插入最小间隔（分钟）'),
  maxPerHour: z.number().step(1).min(1).default(DEFAULT_CONFIG.maxPerHour).description('每小时插入上限'),
  blacklist: z.array(z.string()).default(DEFAULT_CONFIG.blacklist).description('标题黑名单词（命中即过滤）'),
  reminders: z.array(ReminderSchema).default([]).description('提醒管理'),
});

/** register() 返回的 namespace scope（结构面，mirror SettingsProvider.register） */
export interface SettingsScope<T> {
  get(): T;
  watch(cb: (next: T, prev: T) => void | Promise<void>): () => void;
  update(patch: Partial<T>): Promise<void>;
  replace(section: T): Promise<void>;
}

/** ctx.settings 服务的最小结构面（mirror @deepseek-ai/dsh-settings SettingsProvider） */
export interface SettingsHost {
  register<T>(ns: string, schema: unknown, options?: { base?: Partial<T>; applies?: 'live' | 'restart' }): SettingsScope<T>;
}

/** 命名空间解析值（schema 字段可能缺省，normalizeConfig 逐字段回退；设置页新提醒可能无 id/createdAt） */
export interface GapFeedSettings {
  enabled?: boolean;
  minThinkSeconds?: number;
  cooldownMinutes?: number;
  maxPerHour?: number;
  blacklist?: string[];
  reminders?: Partial<Reminder>[];
}

/** 解析值 → 运行配置：非法/缺失字段回退 fallback，杜绝坏配置崩掉 decision */
export function normalizeConfig(value: unknown, fallback: GapFeedConfig = DEFAULT_CONFIG): GapFeedConfig {
  const v = (value ?? {}) as Partial<GapFeedConfig>;
  const num = (n: unknown, d: number): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : d);
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : fallback.enabled,
    minThinkSeconds: num(v.minThinkSeconds, fallback.minThinkSeconds),
    cooldownMinutes: num(v.cooldownMinutes, fallback.cooldownMinutes),
    maxPerHour: num(v.maxPerHour, fallback.maxPerHour),
    blacklist: Array.isArray(v.blacklist) ? v.blacklist.filter((w): w is string => typeof w === 'string') : fallback.blacklist,
  };
}

/** 提醒列表 settings ↔ store 双向同步：store 为权威，guard 防回环 */
function syncReminders(scope: SettingsScope<GapFeedSettings>, store: ReminderStore): () => void {
  let syncing = false;
  const push = (): void => {
    if (syncing) return;
    syncing = true;
    try {
      void scope.update({ reminders: store.list() }).catch(() => {});
    } finally {
      syncing = false;
    }
  };
  const pull = (next: GapFeedSettings): void => {
    if (syncing) return;
    syncing = true;
    try {
      store.replace(next.reminders ?? []);
    } finally {
      syncing = false;
    }
  };
  const offWatch = scope.watch((next) => pull(next));
  const offStore = store.subscribe(() => push());
  push(); // 初始：store 现状（reminders.json 为真源）灌进设置页
  return () => {
    offWatch();
    offStore();
  };
}

/**
 * 注册 gap-feed 命名空间并接线：配置变更 → onConfig，提醒列表与 store 双向同步。
 * 返回 disposer（实机宿主由 fiber 卸载时级联清理；本插件沿用直接结构面读法不手动持有）。
 */
export function installSettings(
  host: SettingsHost,
  opts: { config: GapFeedConfig; store: ReminderStore; onConfig: (cfg: GapFeedConfig) => void; onScope?: (scope: SettingsScope<GapFeedSettings>) => void },
): () => void {
  try {
    const scope = host.register<GapFeedSettings>(GAP_FEED_NS, ConfigSchema, { applies: 'live' });
    opts.onScope?.(scope);
    appendFileSync('/tmp/gap-feed-events.log', `${Date.now()} settings register ok\n`);
    try {
      const desc = (host as unknown as { describe?: () => { ns: string }[] }).describe?.() ?? [];
      appendFileSync('/tmp/gap-feed-events.log', `${Date.now()} register 后 describe: ${desc.map((d) => d.ns).join(',')}\n`);
    } catch (e) {
      appendFileSync('/tmp/gap-feed-events.log', `${Date.now()} describe 探测失败: ${String(e)}\n`);
    }
    opts.onConfig(normalizeConfig(scope.get(), opts.config));
    const offConfig = scope.watch((next) => opts.onConfig(normalizeConfig(next, opts.config)));
    const offReminders = syncReminders(scope, opts.store);
    return () => {
      offConfig();
      offReminders();
    };
  } catch (e) {
    appendFileSync('/tmp/gap-feed-events.log', `${Date.now()} settings register FAILED: ${String(e)}\n`);
    return () => {};
  }
}
