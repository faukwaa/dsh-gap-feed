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

/** 从 Url 提取稳定 id：trending/<topic_id> 或 article/<id>。
 *  ⚠️ 不能直接用完整 Url——带 hot_board_impr_id 每次请求都变（实机验证），
 *  用作去重键会让同一热点每次刷新都当新的（推过的热点重复推）。 */
function stableId(url: string, title: string): string {
  const m = url.match(/(?:trending|article)\/(\d+)/);
  return m ? m[1] : title;
}

/** 头条热榜原始条目 → NewsItem；标题为空返回 null */
function toNewsItem(raw: BoardItem): NewsItem | null {
  const title = raw.Title?.trim();
  if (!title) return null;
  const url = raw.Url ?? '';
  return {
    id: stableId(url, title),
    title,
    hot: String(raw.HotValue ?? ''),
    url,
    source: 'toutiao',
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
      return (body.data ?? [])
        .map(toNewsItem)
        .filter((i): i is NewsItem => i !== null)
        .map((i) => ({ ...i, source: 'toutiao' }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

/** GitHub 本周热门仓库源（search API，CORS 开放免 token，per_page=10） */
export class GitHubSource implements Source {
  constructor(private readonly timeoutMs: number = FETCH_TIMEOUT_MS) {}

  async fetch(): Promise<NewsItem[]> {
    const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const url = `https://api.github.com/search/repositories?q=created:%3E${since}&sort=stars&order=desc&per_page=10`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as {
        items?: { full_name?: string; stargazers_count?: number; description?: string | null; html_url?: string }[];
      };
      return (body.items ?? [])
        .map((r) => ({
          id: r.html_url ?? r.full_name ?? '',
          title: r.full_name ?? '',
          hot: String(r.stargazers_count ?? 0),
          url: r.html_url ?? '',
          description: r.description ?? '',
          source: 'github',
        }))
        .filter((i) => i.title !== '');
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

/** B站全站热榜源（ranking/v2，免登录但需 buvid3 cookie + Referer，见 zh-last30days 验证） */
export class BiliBiliSource implements Source {
  constructor(
    private readonly timeoutMs: number = FETCH_TIMEOUT_MS,
    private readonly buvid3: string = 'HermesJCC123',
  ) {}

  async fetch(): Promise<NewsItem[]> {
    const url = 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': UA,
          Referer: 'https://www.bilibili.com/',
          Cookie: `buvid3=${this.buvid3}`,
        },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as {
        data?: { list?: { bvid?: string; title?: string; stat?: { view?: number } }[] };
      };
      return (body.data?.list ?? [])
        .map((v) => ({
          id: v.bvid ?? '',
          title: (v.title ?? '').replace(/<[^>]+>/g, ''),
          hot: v.stat?.view ? `播放 ${v.stat.view}` : '',
          url: v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : '',
          source: 'bilibili',
        }))
        .filter((i) => i.id !== '');
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 组合源：并发抓取所有子源并合并（单源失败不影响其他） */
export class MultiSource implements Source {
  constructor(private readonly sources: Source[]) {}

  async fetch(): Promise<NewsItem[]> {
    const settled = await Promise.allSettled(this.sources.map((s) => s.fetch()));
    return settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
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
