import type { GapFeedConfig, NewsItem } from './types.js';

export interface Source {
  fetch(): Promise<NewsItem[]>;
}

const TOUTIAO_URL = 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc';
const FETCH_TIMEOUT_MS = 5000;
const DEFAULT_REFRESH_MS = 30 * 60 * 1000;
/** 缺 origin 参数返回 {"message":"parameter err"}（实机验证 2026-08-18），UA 同必须 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

interface BoardItem {
  Title?: string;
  HotValue?: string | number;
  Url?: string;
}

/** 头条热榜原始条目 → NewsItem；标题为空返回 null */
function toNewsItem(raw: BoardItem): NewsItem | null {
  const title = raw.Title?.trim();
  if (!title) return null;
  return {
    id: raw.Url ?? title,
    title,
    hot: String(raw.HotValue ?? ''),
    url: raw.Url ?? '',
  };
}

/** 黑名单词过滤 + 同标题去重 */
export function filterNews(items: NewsItem[], config: GapFeedConfig): NewsItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    if (seen.has(i.title)) return false;
    seen.add(i.title);
    return !config.blacklist.some((word) => i.title.includes(word));
  });
}

/** 头条热榜源：fetch 失败/超时返回 []，不抛错 */
export class ToutiaoSource implements Source {
  constructor(private readonly timeoutMs: number = FETCH_TIMEOUT_MS) {}

  async fetch(): Promise<NewsItem[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(TOUTIAO_URL, { signal: controller.signal });
      if (!res.ok) return [];
      const body = (await res.json()) as { data?: BoardItem[] };
      return (body.data ?? []).map(toNewsItem).filter((i): i is NewsItem => i !== null);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 带 TTL 缓存：refreshMs 内直接返回缓存，不重复请求 */
export class CachedSource implements Source {
  private items: NewsItem[] = [];
  private fetchedAt: number | null = null;

  constructor(
    private readonly source: Source,
    private readonly refreshMs: number = DEFAULT_REFRESH_MS,
    private readonly clock: () => number = Date.now,
  ) {}

  async fetch(): Promise<NewsItem[]> {
    const now = this.clock();
    if (this.fetchedAt !== null && now - this.fetchedAt < this.refreshMs) {
      return this.items;
    }
    this.items = await this.source.fetch();
    this.fetchedAt = now;
    return this.items;
  }
}
