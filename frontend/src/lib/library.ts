import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type {
  Article,
  ArticleDetail,
  Capture,
  DeviceConfig,
  KnowledgeEdge,
  Relation,
  Route,
  Snapshot,
  Tab,
} from './types';
import { api } from './api';

export type Question = { title: string; body: string; action?: string; danger?: boolean };
export type Store = Snapshot & {
  config: DeviceConfig;
  byId: Map<string, Article>;
  connected: Map<string, KnowledgeEdge[]>;
  topics: [string, Article[]][];
  refresh: () => Promise<void>;
  configure: (cfg: DeviceConfig) => void;
  update: (id: string, data: Partial<ArticleDetail>) => Promise<ArticleDetail>;
  read: (id: string) => void;
  go: (route: Route) => void;
  tab: (tab: Tab) => void;
  back: () => void;
  capture: (init?: Capture) => void;
  toast: (text: string) => void;
  error: (e: unknown) => void;
  ask: (prompt: Question) => Promise<boolean>;
};
export const Library = createContext<Store>(null as any);
export const useLibrary = () => useContext(Library);

export const backHandlers: (() => void)[] = [];
export function useBack(handler: () => void, active = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useLayoutEffect(() => {
    if (!active) return;
    const callback = () => ref.current();
    backHandlers.push(callback);
    return () => {
      const i = backHandlers.indexOf(callback);
      if (i !== -1) backHandlers.splice(i, 1);
    };
  }, [active]);
}

export function organize({ items, edges }: Snapshot) {
  const byId = new Map(items.map((a) => [a.id, a]));
  const connected = new Map<string, KnowledgeEdge[]>();
  for (const edge of edges)
    for (const id of [edge.source, edge.target]) {
      if (!connected.has(id)) connected.set(id, []);
      connected.get(id)!.push(edge);
    }
  const grouped = new Map<string, Article[]>();
  for (const a of items)
    for (const tag of a.tags) {
      if (!grouped.has(tag.name)) grouped.set(tag.name, []);
      grouped.get(tag.name)!.push(a);
    }
  const topics = [...grouped.entries()].sort((a, b) => b[1].length - a[1].length);
  return { byId, connected, topics };
}

export const REL_LABEL: Record<Relation, string> = {
  related: '相关',
  prerequisite: '前置知识',
  extends: '延伸阅读',
  contradicts: '观点对立',
};
export const sourceNames: Record<string, string> = {
  wechat: '微信公众号',
  xhs: '小红书',
  note: '随笔',
  image: '图片',
  zhihu: '知乎',
  juejin: '掘金',
  toutiao: '今日头条',
  jianshu: '简书',
  csdn: 'CSDN',
  medium: 'Medium',
  sspai: '少数派',
  '36kr': '36氪',
  weibo: '微博',
  bilibili: '哔哩哔哩',
  douban: '豆瓣',
  douyin: '抖音',
  x: 'X',
  twitter: 'X',
  youtube: 'YouTube',
  github: 'GitHub',
  xiaoyuzhou: '小宇宙',
};
export function sourceName(a: Article) {
  if (sourceNames[a.source_platform]) return sourceNames[a.source_platform];
  try {
    return new URL(a.url).hostname.replace(/^www\./, '');
  } catch {
    return '网页';
  }
}
export const statusNames: Record<Article['status'], string> = {
  unread: '未读',
  reading: '在读',
  completed: '已读',
  archived: '已归档',
};
export function dayLabel(value: string, full = false) {
  const d = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const clock = d.getHours() + ':' + ('0' + d.getMinutes()).slice(-2);
  if (!full) {
    if (d.toDateString() === today.toDateString()) return clock;
    if (d.toDateString() === yesterday.toDateString()) return '昨天';
  }
  return (
    (d.getFullYear() !== today.getFullYear() || full ? d.getFullYear() + '年' : '') +
    (d.getMonth() + 1) +
    '月' +
    d.getDate() +
    '日' +
    (full ? ' ' + clock : '')
  );
}
export function inLastWeek(value: string) {
  const t = new Date();
  t.setDate(t.getDate() - 6);
  t.setHours(0, 0, 0, 0);
  return new Date(value) >= t;
}
export const otherEnd = (e: KnowledgeEdge, id: string) => (id === e.target ? e.source : e.target);
export const sanitizeTagText = (input: string) =>
  input
    .split(/[\n,#，、＃;；]+/u)
    .map((t) => t.trim())
    .filter(Boolean);
export async function copyText(store: Store, text: string) {
  try {
    await api('copy', { text });
    store.toast('已复制');
  } catch (e) {
    store.error(e);
  }
}
