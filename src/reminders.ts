import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Reminder } from './types.js';

/** dueAt 缺省偏移：当前时间 + 1 小时 */
export const DEFAULT_DUE_MS = 60 * 60 * 1000;
/** 未接入运行时 profile 名前，先用固定名（Task 14 校准） */
const DEFAULT_PROFILE = 'default';

export type ReminderPatch = Partial<Pick<Reminder, 'text' | 'dueAt' | 'done' | 'enabled'>>;

export interface ReminderStoreOptions {
  /** 持久化文件路径；缺省按 DSH_HOME 推导 */
  filePath?: string;
  clock?: () => number;
  warn?: (msg: string) => void;
}

/** $DSH_HOME/profiles/<name>/data/gap-feed/reminders.json（DSH_HOME 缺省 ~/.dsh） */
export function defaultRemindersPath(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(home, 'profiles', DEFAULT_PROFILE, 'data', 'gap-feed', 'reminders.json');
}

function isReminder(value: unknown): value is Reminder {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'string'
    && typeof r.text === 'string'
    && typeof r.dueAt === 'number'
    && typeof r.done === 'boolean'
    && typeof r.enabled === 'boolean'
    && typeof r.createdAt === 'number';
}

/** 读文件 → 内存列表：文件不存在静默，损坏/格式非法 warn 一次，绝不抛错 */
function loadReminders(filePath: string, warn: (msg: string) => void): Reminder[] {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    warn(`[gap-feed] 提醒文件 JSON 损坏，已降级为内存态：${filePath}`);
    return [];
  }
  if (!Array.isArray(data)) {
    warn(`[gap-feed] 提醒文件格式非法，已降级为内存态：${filePath}`);
    return [];
  }
  return data.filter(isReminder);
}

/** 写文件（目录不存在则建）：失败 warn 一次，不抛错，内存态仍为真源 */
function saveReminders(filePath: string, items: Reminder[], warn: (msg: string) => void): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(items, null, 2));
  } catch (err) {
    warn(`[gap-feed] 提醒持久化失败，降级为内存态：${(err as Error).message}`);
  }
}

/**
 * 内存态提醒仓库：CRUD 纯逻辑，与文件 I/O 解耦（持久化通过注入的 persist 回调）。
 * 设置页与对话建提醒工具复用同一实例，共享一份真源。
 */
export class ReminderStore {
  private items: Reminder[];
  private readonly listeners = new Set<() => void>();

  constructor(
    initial: Reminder[] = [],
    private readonly persist: (items: Reminder[]) => void = () => {},
    private readonly clock: () => number = Date.now,
  ) {
    this.items = [...initial];
  }

  /** 订阅任意变更（增删改/启停/完成/替换）；返回取消函数 */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  add(text: string, dueAt?: number): Reminder {
    const now = this.clock();
    const reminder: Reminder = {
      id: randomUUID(),
      text,
      dueAt: dueAt ?? now + DEFAULT_DUE_MS,
      done: false,
      enabled: true,
      createdAt: now,
    };
    this.items.push(reminder);
    this.commit();
    return reminder;
  }

  list(): Reminder[] {
    return [...this.items];
  }

  update(id: string, patch: ReminderPatch): Reminder | undefined {
    const item = this.find(id);
    if (!item) return undefined;
    if (patch.text !== undefined) item.text = patch.text;
    if (patch.dueAt !== undefined) item.dueAt = patch.dueAt;
    if (patch.done !== undefined) item.done = patch.done;
    if (patch.enabled !== undefined) item.enabled = patch.enabled;
    this.commit();
    return item;
  }

  remove(id: string): boolean {
    const index = this.items.findIndex((r) => r.id === id);
    if (index === -1) return false;
    this.items.splice(index, 1);
    this.commit();
    return true;
  }

  toggleDone(id: string): Reminder | undefined {
    const item = this.find(id);
    if (!item) return undefined;
    item.done = !item.done;
    this.commit();
    return item;
  }

  toggleEnabled(id: string): Reminder | undefined {
    const item = this.find(id);
    if (!item) return undefined;
    item.enabled = !item.enabled;
    this.commit();
    return item;
  }

  private find(id: string): Reminder | undefined {
    return this.items.find((r) => r.id === id);
  }

  private commit(): void {
    this.persist([...this.items]);
    this.listeners.forEach((fn) => fn());
  }

  /** 整体替换列表（设置页数组编辑器同步过来）：逐条清洗，缺省字段补全 */
  replace(items: readonly Partial<Reminder>[]): void {
    const now = this.clock();
    this.items = items.map((r) => ({
      id: typeof r.id === 'string' && r.id !== '' ? r.id : randomUUID(),
      text: typeof r.text === 'string' ? r.text : '',
      dueAt: typeof r.dueAt === 'number' && Number.isFinite(r.dueAt) ? r.dueAt : now + DEFAULT_DUE_MS,
      done: r.done === true,
      enabled: r.enabled !== false,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    }));
    this.commit();
  }
}

/** 组装：读文件 → 内存态（真源），后续每次变更写回；读写失败各 warn 一次 */
export function createReminderStore(options: ReminderStoreOptions = {}): ReminderStore {
  const filePath = options.filePath ?? defaultRemindersPath();
  const clock = options.clock ?? Date.now;
  const warn = options.warn ?? ((msg: string) => console.warn(msg));
  let warned = false;
  const warnOnce = (msg: string) => {
    if (warned) return;
    warned = true;
    warn(msg);
  };
  const initial = loadReminders(filePath, warnOnce);
  const persist = (items: Reminder[]) => saveReminders(filePath, items, warnOnce);
  return new ReminderStore(initial, persist, clock);
}
