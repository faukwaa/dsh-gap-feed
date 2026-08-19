import { afterEach, describe, expect, it, vi } from 'vitest';
import { BiliBiliSource, CachedSource, filterNews, GitHubSource, MultiSource, ToutiaoSource } from '../src/news';
import type { Source } from '../src/news';
import { DEFAULT_CONFIG } from '../src/types';
import type { NewsItem } from '../src/types';

const board = {
  data: [
    { Title: '第一条新闻', HotValue: 1000000, Url: 'https://example.com/1' },
    { Title: '第二条新闻', HotValue: 500000, Url: 'https://example.com/2' },
    { Title: '   ', HotValue: 1, Url: 'https://example.com/blank' },
  ],
};

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

afterEach(() => {
  fetchMock.mockReset();
});

function item(over: Partial<NewsItem> = {}): NewsItem {
  return { id: 'n1', title: '标题', hot: '1', url: 'https://example.com/n1', source: 'toutiao', ...over };
}

describe('ToutiaoSource', () => {
  it('正常解析出 NewsItem（标题/热度/链接）', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => board });
    const source = new ToutiaoSource();
    await expect(source.fetch()).resolves.toEqual([
      { id: 'https://example.com/1', title: '第一条新闻', hot: '1000000', url: 'https://example.com/1', source: 'toutiao' },
      { id: 'https://example.com/2', title: '第二条新闻', hot: '500000', url: 'https://example.com/2', source: 'toutiao' },
    ]);
  });

  it('fetch 失败返回 [] 不抛错', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    const source = new ToutiaoSource();
    await expect(source.fetch()).resolves.toEqual([]);
  });

  it('HTTP 非 2xx 返回 []', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    const source = new ToutiaoSource();
    await expect(source.fetch()).resolves.toEqual([]);
  });

  it('超时返回 [] 不抛错', async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('AbortError')));
        }),
    );
    const source = new ToutiaoSource(1);
    await expect(source.fetch()).resolves.toEqual([]);
  });
});

describe('filterNews', () => {
  it('黑名单词过滤', () => {
    const items = [item({ title: '股市大涨' }), item({ id: 'n2', title: '某明星八卦' })];
    const config = { ...DEFAULT_CONFIG, blacklist: ['明星'] };
    expect(filterNews(items, config).map((i) => i.title)).toEqual(['股市大涨']);
  });

  it('同标题去重', () => {
    const items = [item({ title: '重复' }), item({ id: 'n2', title: '重复' })];
    expect(filterNews(items, DEFAULT_CONFIG)).toHaveLength(1);
  });
});

describe('CachedSource', () => {
  it('TTL 内不重复请求', async () => {
    const inner: Source = { fetch: vi.fn(async () => [item()]) };
    const source = new CachedSource(inner, 30 * 60_000, () => 1000);
    await source.fetch();
    await source.fetch();
    expect(inner.fetch).toHaveBeenCalledTimes(1);
  });

  it('TTL 过期后重新请求', async () => {
    let now = 1000;
    const inner: Source = { fetch: vi.fn(async () => [item()]) };
    const source = new CachedSource(inner, 30 * 60_000, () => now);
    await source.fetch();
    now += 30 * 60_000 + 1;
    await source.fetch();
    expect(inner.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('GitHubSource', () => {
  it('解析仓库为 NewsItem（full_name/stars/url）', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [{ full_name: 'a/b', stargazers_count: 123, html_url: 'https://github.com/a/b' }],
      }),
    });
    const items = await new GitHubSource().fetch();
    expect(items[0]).toMatchObject({ title: 'a/b', hot: '123', url: 'https://github.com/a/b', source: 'github' });
  });

  it('HTTP 非 2xx 返回 []', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false });
    await expect(new GitHubSource().fetch()).resolves.toEqual([]);
  });
});

describe('BiliBiliSource', () => {
  it('解析视频为 NewsItem（bvid/title/url）', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { list: [{ bvid: 'BV1xx', title: '视频标题<b>富文本</b>', stat: { view: 999 } }] } }),
    });
    const items = await new BiliBiliSource().fetch();
    expect(items[0]).toMatchObject({ title: '视频标题富文本', hot: '播放 999', url: 'https://www.bilibili.com/video/BV1xx', source: 'bilibili' });
  });
});

describe('MultiSource', () => {
  it('合并多源结果，单源失败不影响其他', async () => {
    const ok = { fetch: vi.fn(async () => [{ id: 'a', title: 'A', hot: '1', url: 'u', source: 'github' }]) };
    const bad = { fetch: vi.fn(async () => { throw new Error('boom'); }) };
    await expect(new MultiSource([bad, ok]).fetch()).resolves.toEqual([
      { id: 'a', title: 'A', hot: '1', url: 'u', source: 'github' },
    ]);
  });
});
