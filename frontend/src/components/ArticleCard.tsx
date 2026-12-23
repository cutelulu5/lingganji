import { useCallback, useState } from 'react';
import {
  BookOpen,
  Camera,
  Globe2,
  Hourglass,
  MessageCircle,
  PenLine,
  Star,
  StickyNote,
  ChevronDown,
} from 'lucide-react';
import type { Article } from '@/lib/types';
import { media } from '@/lib/api';
import { dayLabel, sourceName, useLibrary } from '@/lib/library';

export function Source({ item }: { item: Article }) {
  const type = item.source_platform;
  const Icon =
    type === 'wechat'
      ? MessageCircle
      : type === 'xhs'
        ? StickyNote
        : type === 'image'
          ? Camera
          : type === 'note'
            ? PenLine
            : Globe2;
  return (
    <span className={'source ' + type}>
      <Icon size={13} />
      {sourceName(item)}
    </span>
  );
}
export function StarButton({ item }: { item: Article }) {
  const { update, error } = useLibrary();
  return (
    <button
      className={'icon-button star' + (item.is_favorited ? ' starred' : '')}
      aria-label={item.is_favorited ? '取消星标' : '加星标'}
      aria-pressed={item.is_favorited}
      onClick={() => update(item.id, { is_favorited: !item.is_favorited }).catch(error)}
    >
      <Star size={19} />
    </button>
  );
}
export function Tags({ item, limit = 12 }: { item: Article; limit?: number }) {
  const { go } = useLibrary();
  const handleTagClick = useCallback((tag: string) => go({ page: 'tag', tag }), [go]);
  if (!item.tags.length) return null;
  return (
    <div className="tags">
      {item.tags.slice(0, limit).map((t) => (
        <button key={t.id} onClick={() => handleTagClick(t.name)} className="tag">
          <span>{t.name}</span>
        </button>
      ))}
    </div>
  );
}
export default function ArticleCard({ article: a }: { article: Article }) {
  const { read, config } = useLibrary();
  const pending = a.fetch_status === 'pending' || a.ai_status === 'pending';
  const detail = a.reflection || a.summary;
  return (
    <article className="article-card">
      <div className="article-meta">
        <Source item={a} />
        <span className="dot" />
        <time>{dayLabel(a.created_at)}</time>
        {a.status === 'completed' && <BookOpen size={13} aria-label="已读" />}
        {a.status === 'archived' && <span>已归档</span>}
        <StarButton item={a} />
      </div>
      <button className="article-open" onClick={() => read(a.id)}>
        <span className="article-copy">
          <strong>{a.title}</strong>
          {detail && detail !== a.title && (
            <span className="excerpt">
              {a.reflection ? '想法 · ' : ''}
              {detail}
            </span>
          )}
          {pending ? (
            <span className="state-line">
              <Hourglass size={12} />
              {config.offline
                ? '已暂停，等待联网'
                : a.fetch_status === 'pending'
                  ? '等待读取原文'
                  : '等待模型整理'}
            </span>
          ) : a.fetch_status === 'failed' || a.fetch_status === 'partial' ? (
            <span className="state-line warning">
              {a.body_length
                ? a.fetch_status === 'failed'
                  ? '更新未成功，已保留原文'
                  : '仅保存了部分内容'
                : '链接已保存，可补充正文'}
            </span>
          ) : (
            a.ai_status === 'failed' && <span className="state-line warning">整理未完成，点开重试</span>
          )}
        </span>
        {a.images.length > 0 && <img className="thumb" loading="lazy" src={media(a.images[0])} alt="" />}
      </button>
      <Tags item={a} limit={3} />
    </article>
  );
}
export function ArticleList({ items }: { items: Article[] }) {
  const [limit, show] = useState(35);
  return (
    <div className="article-list">
      {items.slice(0, limit).map((article) => (
        <ArticleCard key={article.id} article={article} />
      ))}
      {items.length > limit && (
        <button className="text-button more" onClick={() => show((n) => n + 35)}>
          再看 {Math.min(35, items.length - limit)} 篇<ChevronDown size={15} />
        </button>
      )}
    </div>
  );
}
