import type { GapFeedConfig } from './types.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export interface ShouldInjectInput {
  now: number;
  thinkSeconds: number;
  lastInjectedAt: number | null;
  recentInjections: number[];
  config: GapFeedConfig;
}

export function shouldInject({ now, thinkSeconds, lastInjectedAt, recentInjections, config }: ShouldInjectInput): boolean {
  if (!config.enabled) return false;
  if (thinkSeconds < config.minThinkSeconds) return false;
  if (lastInjectedAt !== null && now - lastInjectedAt < config.cooldownMinutes * MINUTE_MS) return false;
  const inLastHour = recentInjections.filter((t) => t >= now - HOUR_MS).length;
  return inLastHour < config.maxPerHour;
}
