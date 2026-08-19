import type { ContentItem, GapFeedConfig, NewsItem, Reminder } from './types.js';

export interface SelectContentInput {
  reminders: Reminder[];
  news: NewsItem[];
  now: number;
  seenKeys: string[];
  config: GapFeedConfig;
}

export function selectContent({ reminders, news, now, seenKeys }: SelectContentInput): ContentItem | null {
  const active = reminders.filter((r) => r.enabled && !r.done && !seenKeys.includes(r.id));
  // 只有「到点」的提醒才优先于新闻补推；未到点提醒不打扰（等它到点）
  const due = active.find((r) => r.dueAt <= now);
  if (due) return { type: 'reminder', reminder: due };
  const item = news.find((n) => !seenKeys.includes(n.id));
  return item ? { type: 'news', news: item } : null;
}
