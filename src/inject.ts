import { createElement } from 'react';
import type { ReactNode } from 'react';
import type { ContentItem, NewsItem, Reminder } from './types.js';

/**
 * shell.overlay 注入通道（spike-r1 §1/§3 结论）：
 * - `ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name, id }, 组件))`
 * - `shell.overlay` 是 ui-layout 声明的 list slot（scope:root、无 owner props、additive）
 * - 卡片组件通过 register 的 `inject.hooks` 面拿到 `useCard` 钩子（uSES 订阅），
 *   内容变化自动重渲染，无需引 react 的 hooks 到插件侧。
 * - plugin unload 由 register 挂进 caller ctx.effect 级联清理，插件不存 disposer。
 */

/** 卡片展示数据：标题 + 副行 + 可选链接（news 有、reminder 无） */
export interface CardView {
  title: string;
  sub: string;
  url: string | null;
}

/** ContentItem → 只读卡片数据（纯函数，news/reminder 共用一条通道） */
export function cardOf(item: ContentItem): CardView {
  return item.type === 'news' ? newsCard(item.news) : reminderCard(item.reminder);
}

const SOURCE_LABEL: Record<string, string> = {
  toutiao: '头条热榜',
  github: 'GitHub 热门',
  bilibili: 'B站热榜',
};

function newsCard(news: NewsItem): CardView {
  const label = SOURCE_LABEL[news.source] ?? news.source;
  return { title: news.title, sub: `${label} · 🔥 ${news.hot}`, url: news.url || null };
}

function reminderCard(reminder: Reminder): CardView {
  return { title: reminder.text, sub: `到期 ${new Date(reminder.dueAt).toISOString()}`, url: null };
}

/** uSES 兼容的卡片源：持有当前展示项，变更即通知订阅者（slot `hooks` 契约） */
export interface CardSource {
  getSnapshot(): ContentItem | null;
  subscribe(fn: () => void): () => void;
  show(item: ContentItem): void;
  clear(): void;
}

export function createCardSource(): CardSource {
  let item: ContentItem | null = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((fn) => fn());
  return {
    getSnapshot: () => item,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    show(next) {
      item = next;
      notify();
    },
    clear() {
      item = null;
      notify();
    },
  };
}

/** shell.overlay 组件的 props 契约（spike-r1 §3）：只消费注入的 `useCard` 钩子 */
export interface OverlayCardProps {
  useCard: <S>(sel: (item: ContentItem | null) => S) => S;
}

type SlotComponent = (props: OverlayCardProps) => ReactNode;

/** register 的最小声明形状（list slot 必填 `id`，spike-r1 §1） */
export interface SlotRegisterOptions {
  name: string;
  id: string;
  order?: number;
  inject?: () => { hooks: Record<string, CardSource> };
}

interface SlotRegistryLike {
  inject(key: string, callback: () => () => void): () => void;
  register(options: SlotRegisterOptions, component: SlotComponent): () => void;
}

/** 注入通道所需的最小 ctx 面（`ctx.slots` 由 client-runtime 注入，cordis Context 未声明） */
export interface OverlayHost {
  slots: SlotRegistryLike;
}

const CARD_STYLE = {
  position: 'absolute' as const,
  right: 16,
  bottom: 16,
  maxWidth: 320,
  padding: '10px 12px',
  background: 'rgba(30, 30, 30, 0.92)',
  color: '#eee',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  borderRadius: 8,
  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.3)',
  font: '13px/1.4 system-ui, sans-serif',
};

const TITLE_STYLE = { fontWeight: 600, marginBottom: 4 };
const SUB_STYLE = { opacity: 0.72, fontSize: 12 };

/** 只读小卡片：标题 + 副行（热度/到期时间）+ 链接（news 可点，新窗口打开） */
function OverlayCard(props: OverlayCardProps): ReactNode {
  const item = props.useCard((i) => i);
  if (!item) return null;
  const card = cardOf(item);
  const title = createElement('div', { style: TITLE_STYLE }, card.title);
  const sub = createElement('div', { style: SUB_STYLE }, card.sub);
  const body = card.url
    ? createElement('a', { href: card.url, target: '_blank', rel: 'noreferrer', style: { color: 'inherit', textDecoration: 'none' } }, title, sub)
    : createElement('div', null, title, sub);
  return createElement('div', { style: CARD_STYLE }, body);
}

/** 把卡片源注入 shell.overlay（additive，不 shadow 任何条目）；unload 由 register 级联清理 */
export function installOverlay(ctx: OverlayHost, source: CardSource): void {
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: 'gap-feed-card', order: 0, inject: () => ({ hooks: { card: source } }) },
      OverlayCard,
    ),
  );
}
