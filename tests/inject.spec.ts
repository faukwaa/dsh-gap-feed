import { describe, expect, it, vi } from 'vitest';
import { cardOf, createCardSource, installOverlay } from '../src/inject';
import type { OverlayHost } from '../src/inject';
import type { NewsItem, Reminder } from '../src/types';

const news: NewsItem = { id: 'n1', title: '新闻标题', hot: '100', url: 'https://example.com/1', source: 'toutiao' };
const reminder: Reminder = { id: 'r1', text: '开会', dueAt: 1_700_000_000_000, done: false, enabled: true, createdAt: 0 };

describe('cardOf', () => {
  it('news 渲染为标题 + 热度副行 + 链接', () => {
    expect(cardOf({ type: 'news', news })).toEqual({ title: '新闻标题', sub: '头条热榜 · 🔥 100', url: 'https://example.com/1' });
  });

  it('news 无 url 时链接为空', () => {
    expect(cardOf({ type: 'news', news: { ...news, url: '' } }).url).toBeNull();
  });

  it('reminder 渲染为标题 + 到期时间副行，无链接', () => {
    const view = cardOf({ type: 'reminder', reminder });
    expect(view.title).toBe('开会');
    expect(view.url).toBeNull();
    expect(view.sub).toContain('到期 ');
  });
});

describe('createCardSource', () => {
  it('show 更新快照并通知订阅者，clear 复位', () => {
    const source = createCardSource();
    const onChange = vi.fn();
    source.subscribe(onChange);

    expect(source.getSnapshot()).toBeNull();
    source.show({ type: 'news', news });
    expect(source.getSnapshot()).toEqual({ type: 'news', news });
    expect(onChange).toHaveBeenCalledTimes(1);

    source.clear();
    expect(source.getSnapshot()).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('subscribe 返回取消订阅函数', () => {
    const source = createCardSource();
    const onChange = vi.fn();
    const unsubscribe = source.subscribe(onChange);
    unsubscribe();
    source.show({ type: 'news', news });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('installOverlay', () => {
  it('按 spike-r1 声明格式注册 shell.overlay 条目（list slot、唯一 id、additive）', () => {
    const source = createCardSource();
    const register = vi.fn(() => () => {});
    const inject = vi.fn((_key: string, callback: () => unknown) => callback() as () => void);
    const host: OverlayHost = { slots: { inject, register } };

    installOverlay(host, source);

    expect(inject).toHaveBeenCalledWith('shell.overlay', expect.any(Function));
    expect(register).toHaveBeenCalledTimes(1);

    type ComponentUnderTest = (props: { useCard: (sel: (item: unknown) => unknown) => unknown }) => unknown;
    const [options, component] = register.mock.calls[0] as unknown as [Record<string, unknown>, ComponentUnderTest];
    expect(options.name).toBe('shell.overlay');
    expect(options.id).toBe('gap-feed-card');

    // inject 面把卡片源暴露为 hooks.card，组件据此拿 useCard
    const injected = (options.inject as () => { hooks: Record<string, unknown> })();
    expect(injected.hooks.card).toBe(source);

    // 组件是只读卡片：无内容返回 null，有内容渲染出节点（ReactNode）
    expect(component({ useCard: () => null })).toBeNull();
    const node = component({ useCard: () => ({ type: 'news', news }) }) as { type: string };
    expect(node.type).toBe('div');
  });
});
