import { describe, expect, it } from 'vitest';
import { selectContent } from '../src/picker';
import { DEFAULT_CONFIG } from '../src/types';
import type { NewsItem, Reminder } from '../src/types';

const now = 1_700_000_000_000;

function reminder(over: Partial<Reminder> = {}): Reminder {
  return { id: 'r1', text: '开会', dueAt: now + 1000, done: false, enabled: true, createdAt: now - 1000, ...over };
}

function news(over: Partial<NewsItem> = {}): NewsItem {
  return { id: 'n1', title: '新闻', hot: '1', url: 'https://example.com/n1', source: 'toutiao', ...over };
}

describe('selectContent', () => {
  it('到点提醒优先于未到点提醒和新闻', () => {
    const due = reminder({ id: 'due', dueAt: now - 1000 });
    const upcoming = reminder({ id: 'upcoming', dueAt: now + 1000 });
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [upcoming, due], news: [n], now, seenKeys: [], config: DEFAULT_CONFIG });
    expect(result).toEqual({ type: 'reminder', reminder: due });
  });

  it('未到点提醒优先于新闻', () => {
    const upcoming = reminder({ id: 'upcoming', dueAt: now + 1000 });
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [upcoming], news: [n], now, seenKeys: [], config: DEFAULT_CONFIG });
    expect(result).toEqual({ type: 'reminder', reminder: upcoming });
  });

  it('无提醒时选新闻', () => {
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [], news: [n], now, seenKeys: [], config: DEFAULT_CONFIG });
    expect(result).toEqual({ type: 'news', news: n });
  });

  it('seenKeys 里的提醒被跳过', () => {
    const due = reminder({ id: 'due', dueAt: now - 1000 });
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [due], news: [n], now, seenKeys: ['due'], config: DEFAULT_CONFIG });
    expect(result).toEqual({ type: 'news', news: n });
  });

  it('seenKeys 里的新闻被跳过', () => {
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [], news: [n], now, seenKeys: ['n'], config: DEFAULT_CONFIG });
    expect(result).toBeNull();
  });

  it('done 或 disabled 的提醒不参与选择', () => {
    const done = reminder({ id: 'done', dueAt: now - 1000, done: true });
    const disabled = reminder({ id: 'disabled', dueAt: now - 1000, enabled: false });
    const n = news({ id: 'n' });
    const result = selectContent({ reminders: [done, disabled], news: [n], now, seenKeys: [], config: DEFAULT_CONFIG });
    expect(result).toEqual({ type: 'news', news: n });
  });

  it('空队列返回 null', () => {
    const result = selectContent({ reminders: [], news: [], now, seenKeys: [], config: DEFAULT_CONFIG });
    expect(result).toBeNull();
  });
});
