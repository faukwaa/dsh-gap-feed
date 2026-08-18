import { describe, expect, it } from 'vitest';
import { shouldInject } from '../src/decision';
import type { ShouldInjectInput } from '../src/decision';
import { DEFAULT_CONFIG } from '../src/types';

const now = 1_700_000_000_000;
const MINUTE = 60_000;

function input(over: Partial<ShouldInjectInput> = {}): ShouldInjectInput {
  return {
    now,
    thinkSeconds: 30,
    lastInjectedAt: null,
    recentInjections: [],
    config: DEFAULT_CONFIG,
    ...over,
  };
}

describe('shouldInject', () => {
  it('enabled=false 恒 false', () => {
    expect(shouldInject(input({ config: { ...DEFAULT_CONFIG, enabled: false } }))).toBe(false);
  });

  it('thinkSeconds 低于阈值 false', () => {
    expect(shouldInject(input({ thinkSeconds: 19 }))).toBe(false);
  });

  it('thinkSeconds 等于阈值 true', () => {
    expect(shouldInject(input({ thinkSeconds: 20 }))).toBe(true);
  });

  it('cooldown 内 false', () => {
    expect(shouldInject(input({ lastInjectedAt: now - 5 * MINUTE }))).toBe(false);
  });

  it('cooldown 边界（恰好 15 分钟）true', () => {
    expect(shouldInject(input({ lastInjectedAt: now - 15 * MINUTE }))).toBe(true);
  });

  it('cooldown 外 true', () => {
    expect(shouldInject(input({ lastInjectedAt: now - 20 * MINUTE }))).toBe(true);
  });

  it('最近 1 小时达上限 false', () => {
    const recentInjections = [1, 2, 3, 4].map((m) => now - m * MINUTE);
    expect(shouldInject(input({ recentInjections }))).toBe(false);
  });

  it('最近 1 小时未达上限 true', () => {
    const recentInjections = [1, 2, 3].map((m) => now - m * MINUTE);
    expect(shouldInject(input({ recentInjections }))).toBe(true);
  });

  it('超过 1 小时的注入不计入上限', () => {
    const recentInjections = [61, 62, 63, 64, 65].map((m) => now - m * MINUTE);
    expect(shouldInject(input({ recentInjections }))).toBe(true);
  });
});
