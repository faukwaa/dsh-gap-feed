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
  const due = active.find((r) => r.dueAt <= now);
  if (due) return { type: 'reminder', reminder: due };
  const upcoming = active.find((r) => r.dueAt > now);
  if (upcoming) return { type: 'reminder', reminder: upcoming };
  const item = news.find((n) => !seenKeys.includes(n.id));
  return item ? { type: 'news', news: item } : null;
}
