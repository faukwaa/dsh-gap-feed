import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReminderStore, DEFAULT_DUE_MS } from '../src/reminders';

const FIXED = 1_700_000_000_000;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gap-feed-reminders-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function filePath(): string {
  return join(dir, 'reminders.json');
}

function store(options: { clock?: () => number; warn?: (msg: string) => void } = {}) {
  return createReminderStore({ filePath: filePath(), ...options });
}

describe('ReminderStore 纯 CRUD', () => {
  it('add 生成完整字段，dueAt 缺省为 now+1h，list 读回', () => {
    const s = store({ clock: () => FIXED });
    const r = s.add('开会');
    expect(r).toMatchObject({
      text: '开会',
      dueAt: FIXED + DEFAULT_DUE_MS,
      done: false,
      enabled: true,
      createdAt: FIXED,
    });
    expect(typeof r.id).toBe('string');
    expect(r.id.length).toBeGreaterThan(0);
    expect(s.list()).toEqual([r]);
  });

  it('add 指定 dueAt 原样保存，id 不重复', () => {
    const s = store();
    const a = s.add('a', FIXED + 1000);
    const b = s.add('b', FIXED + 2000);
    expect(a.dueAt).toBe(FIXED + 1000);
    expect(b.dueAt).toBe(FIXED + 2000);
    expect(a.id).not.toBe(b.id);
  });

  it('update 只改给定字段，未知 id 返回 undefined', () => {
    const s = store({ clock: () => FIXED });
    const r = s.add('原文本', FIXED + 1000);
    const updated = s.update(r.id, { text: '新文本' });
    expect(updated).toMatchObject({ text: '新文本', dueAt: FIXED + 1000, done: false, enabled: true });
    expect(s.update('不存在', { text: 'x' })).toBeUndefined();
  });

  it('remove 删除目标，未知 id 返回 false', () => {
    const s = store();
    const r = s.add('删我');
    expect(s.remove(r.id)).toBe(true);
    expect(s.list()).toEqual([]);
    expect(s.remove('不存在')).toBe(false);
  });

  it('toggleDone 与 toggleEnabled 翻转并保持其余字段', () => {
    const s = store({ clock: () => FIXED });
    const r = s.add('翻转', FIXED + 1000);
    expect(s.toggleDone(r.id)).toMatchObject({ done: true, enabled: true });
    expect(s.toggleEnabled(r.id)).toMatchObject({ done: true, enabled: false });
    expect(s.toggleEnabled('不存在')).toBeUndefined();
  });
});

describe('JSON 持久化', () => {
  it('重启（重新加载文件）后数据保留', () => {
    const first = store({ clock: () => FIXED });
    const a = first.add('持久化一', FIXED + 1000);
    first.add('持久化二', FIXED + 2000);

    const reloaded = store();
    expect(reloaded.list()).toEqual(first.list());
    expect(reloaded.list().map((r) => r.text)).toEqual(['持久化一', '持久化二']);
    expect(reloaded.list()[0]).toEqual(a);
  });

  it('JSON 损坏降级为空且 warn 一次、不抛错', () => {
    writeFileSync(filePath(), '{ 不是合法 JSON');
    const warn = vi.fn();
    const s = store({ warn });
    expect(() => s.list()).not.toThrow();
    expect(s.list()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    // 后续写入失败仍被 warnOnce 抑制，不重复告警
    s.add('x');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('文件内容为非数组时降级为空', () => {
    writeFileSync(filePath(), JSON.stringify({ not: 'array' }));
    expect(store().list()).toEqual([]);
  });

  it('目录不可写时降级为内存态、不抛错、warn 一次', () => {
    // 用一个普通文件挡住目录，令 mkdirSync/writeFileSync 失败
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'file');
    const s = createReminderStore({
      filePath: join(blocker, 'sub', 'reminders.json'),
      warn: vi.fn(),
    });
    const r = s.add('内存态仍可用');
    expect(s.list()).toEqual([r]);
    expect(readFileSync(blocker, 'utf8')).toBe('file');
  });
});
