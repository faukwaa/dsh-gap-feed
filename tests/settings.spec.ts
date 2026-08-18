import { describe, expect, it } from 'vitest';
import { GAP_FEED_NS, installSettings, normalizeConfig } from '../src/settings';
import { ReminderStore } from '../src/reminders';
import { DEFAULT_CONFIG } from '../src/types';
import type { GapFeedConfig } from '../src/types';
import { makeFakeSettings } from './fake-settings';

const FIXED = 1_700_000_000_000;

function clock() {
  return FIXED;
}

describe('normalizeConfig', () => {
  it('空值回退到 fallback', () => {
    expect(normalizeConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig({})).toEqual(DEFAULT_CONFIG);
  });

  it('合法字段覆盖、缺省字段回退', () => {
    const out = normalizeConfig({ minThinkSeconds: 60, blacklist: ['股市'] });
    expect(out.minThinkSeconds).toBe(60);
    expect(out.blacklist).toEqual(['股市']);
    expect(out.cooldownMinutes).toBe(DEFAULT_CONFIG.cooldownMinutes);
  });

  it('非法字段（非正数/类型错）回退，不崩', () => {
    const out = normalizeConfig({ minThinkSeconds: -1, cooldownMinutes: 'x', maxPerHour: 0, enabled: 'yes' });
    expect(out.minThinkSeconds).toBe(DEFAULT_CONFIG.minThinkSeconds);
    expect(out.cooldownMinutes).toBe(DEFAULT_CONFIG.cooldownMinutes);
    expect(out.maxPerHour).toBe(DEFAULT_CONFIG.maxPerHour);
    expect(out.enabled).toBe(DEFAULT_CONFIG.enabled);
  });

  it('blacklist 非数组或含非字符串时回退/清洗', () => {
    expect(normalizeConfig({ blacklist: 'not-array' }).blacklist).toEqual(DEFAULT_CONFIG.blacklist);
    expect(normalizeConfig({ blacklist: ['a', 1, 'b'] }).blacklist).toEqual(['a', 'b']);
  });
});

describe('installSettings', () => {
  it('注册 gap-feed 命名空间（applies=live），初始 onConfig 用解析值', () => {
    const fake = makeFakeSettings({ minThinkSeconds: 42 });
    const onConfig = (() => {
      const calls: GapFeedConfig[] = [];
      return { fn: (c: GapFeedConfig) => calls.push(c), calls };
    })();
    installSettings(fake.host, { config: DEFAULT_CONFIG, store: new ReminderStore([], () => {}, clock), onConfig: onConfig.fn });

    expect(fake.registers).toHaveLength(1);
    expect(fake.registers[0].ns).toBe(GAP_FEED_NS);
    expect(fake.registers[0].options).toEqual({ applies: 'live' });
    expect(onConfig.calls[0].minThinkSeconds).toBe(42);
  });

  it('设置页改配置 → watch 触发 onConfig 最新值', () => {
    const fake = makeFakeSettings();
    const calls: GapFeedConfig[] = [];
    installSettings(fake.host, { config: DEFAULT_CONFIG, store: new ReminderStore(), onConfig: (c) => calls.push(c) });

    fake.set({ cooldownMinutes: 3, blacklist: ['广告'] });
    const last = calls[calls.length - 1];
    expect(last.cooldownMinutes).toBe(3);
    expect(last.blacklist).toEqual(['广告']);
  });

  it('store 新增提醒 → 同步进设置页（共享同一 store，无两处状态）', () => {
    const fake = makeFakeSettings();
    const store = new ReminderStore([], () => {}, clock);
    installSettings(fake.host, { config: DEFAULT_CONFIG, store, onConfig: () => {} });

    store.add('18:00 开会', FIXED + 1000);
    expect(fake.value.reminders).toHaveLength(1);
    expect(fake.value.reminders![0]).toMatchObject({ text: '18:00 开会', dueAt: FIXED + 1000, done: false, enabled: true });
  });

  it('设置页改提醒 → 同步进 store（补全 id/createdAt）', () => {
    const fake = makeFakeSettings();
    const store = new ReminderStore([], () => {}, clock);
    installSettings(fake.host, { config: DEFAULT_CONFIG, store, onConfig: () => {} });

    fake.set({ reminders: [{ text: '开会', dueAt: FIXED + 2000, done: false, enabled: true }] });
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).toMatchObject({ text: '开会', dueAt: FIXED + 2000, done: false, enabled: true });
    expect(typeof store.list()[0].id).toBe('string');
    expect(store.list()[0].createdAt).toBe(FIXED);
  });

  it('设置页切换完成/启停 → store 同步，且保留 id', () => {
    const fake = makeFakeSettings();
    const store = new ReminderStore([], () => {}, clock);
    installSettings(fake.host, { config: DEFAULT_CONFIG, store, onConfig: () => {} });
    store.add('开会', FIXED + 2000);
    const id = store.list()[0].id;

    // 模拟设置页在保留 id 的前提下切换完成（真实 schema-form 保留隐藏字段）
    const edited = fake.value.reminders!.map((r) => ({ ...r, done: true }));
    fake.set({ reminders: edited });

    expect(store.list()).toHaveLength(1);
    expect(store.list()[0].id).toBe(id);
    expect(store.list()[0].done).toBe(true);
  });

  it('双向同步不产生回环（一次变更只触发一次落库）', () => {
    const fake = makeFakeSettings();
    let persists = 0;
    const store = new ReminderStore([], () => { persists += 1; }, clock);
    installSettings(fake.host, { config: DEFAULT_CONFIG, store, onConfig: () => {} });

    store.add('x');
    const afterStoreAdd = persists;

    fake.set({ reminders: [{ text: 'y' }] });
    expect(persists).toBe(afterStoreAdd + 1);
  });
});
