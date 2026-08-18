import type { GapFeedSettings, SettingsHost } from '../src/settings';

/** 测试用 settings 服务替身：内存值 + watchers，mirror 真实 SettingsProvider 语义 */
export interface FakeSettings {
  host: SettingsHost;
  registers: Array<{ ns: string; schema: unknown; options?: unknown }>;
  /** 模拟设置页编辑：合并 patch 并触发 watch（保留未提及字段，含 id） */
  set(patch: Partial<GapFeedSettings>): void;
  value: GapFeedSettings;
}

export function makeFakeSettings(initial: Partial<GapFeedSettings> = {}): FakeSettings {
  let value: GapFeedSettings = { ...initial };
  const watchers = new Set<(next: GapFeedSettings) => void>();
  const registers: FakeSettings['registers'] = [];
  const fire = (): void => {
    for (const cb of watchers) cb(value);
  };
  const host = {
    register(ns: string, schema: unknown, options?: unknown) {
      registers.push({ ns, schema, options });
      return {
        get: () => value,
        watch(cb: (next: GapFeedSettings) => void) {
          watchers.add(cb);
          return () => {
            watchers.delete(cb);
          };
        },
        update: async (patch: Partial<GapFeedSettings>) => {
          value = { ...value, ...patch };
          fire();
        },
        replace: async (section: GapFeedSettings) => {
          value = section;
          fire();
        },
      };
    },
  } as unknown as SettingsHost;
  return {
    host,
    registers,
    set(patch) {
      value = { ...value, ...patch };
      fire();
    },
    get value() {
      return value;
    },
  };
}
