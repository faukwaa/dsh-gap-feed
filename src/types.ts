export interface GapFeedConfig {
  enabled: boolean;
  minThinkSeconds: number;
  cooldownMinutes: number;
  maxPerHour: number;
  /** 黑名单词：标题命中任一即过滤 */
  blacklist: string[];
}

export interface NewsItem {
  id: string;
  title: string;
  /** 热度（字符串，头条 HotValue 可能超出安全整数范围） */
  hot: string;
  url: string;
  category?: string;
  /** 来源标签：toutiao | github | bilibili */
  source: string;
}

export interface Reminder {
  id: string;
  text: string;
  /** 触发时间点（epoch 毫秒） */
  dueAt: number;
  done: boolean;
  enabled: boolean;
  /** 创建时间（epoch 毫秒） */
  createdAt: number;
}

export type ContentItem =
  | { type: 'news'; news: NewsItem }
  | { type: 'reminder'; reminder: Reminder };

/** 与 SPEC §3 默认值一致 */
export const DEFAULT_CONFIG: GapFeedConfig = {
  enabled: true,
  minThinkSeconds: 20,
  cooldownMinutes: 15,
  maxPerHour: 4,
  blacklist: [],
};
