import { useMemo, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  ChevronRight,
  Hash,
  Plus,
  Route,
  Search,
  Tags,
} from 'lucide-react';
import { Action, Choice, Empty, Finder, Header } from '@/components/Common';
import { Source } from '@/components/ArticleCard';
import { dayLabel, useLibrary } from '@/lib/library';
import type { Article } from '@/lib/types';

function Trail({ tag, items, index }: { tag: string; items: Article[]; index: number }) {
  const { go } = useLibrary();
  const n = items.length;
  const points = Math.min(n, 5);
  const first = Date.parse(items[n - 1].created_at),
    last = Date.parse(items[0].created_at);
  const positions = Array.from({ length: points }, (_, i) => {
    const date = Date.parse(items[Math.round((n - 1) * (1 - i / Math.max(1, points - 1)))].created_at);
    return 5 + 90 * (last > first ? (date - first) / (last - first) : i / Math.max(1, points - 1));
  });
  return (
    <button className={'trail-item hue-' + (index % 4)} onClick={() => go({ page: 'tag', tag })}>
      <div className="thread-badge">
        <Hash size={20} />
      </div>
      <div>
        <h3>
          {tag}
          <small>{n} 篇</small>
        </h3>
        <span>{items[0].title}</span>
        {n > 1 && (
          <div className="trail-ages">
            <small>{dayLabel(items[n - 1].created_at)}</small>
            <svg aria-hidden viewBox="0 0 100 24">
              <path stroke="currentColor" strokeWidth="1.4" d="M5 12H95" />
              {positions.map((x, i) => (
                <circle key={i} cx={x} cy="12" r="3" fill="currentColor" />
              ))}
            </svg>
            <small>{dayLabel(items[0].created_at)}</small>
          </div>
        )}
      </div>
      <ChevronRight size={17} />
    </button>
  );
}
export default function Threads() {
  const { topics, items, capture, go } = useLibrary();
  const [q, setQ] = useState('');
  const [order, sort] = useState('many');
  const visible = topics.filter(([name]) => name.toLowerCase().includes(q.trim().toLowerCase()));
  if (order === 'new') visible.sort((a, b) => b[1][0].created_at.localeCompare(a[1][0].created_at));
  const missing = items.filter((a) => !a.tags.length);
  const [limit, more] = useState(30);
  return (
    <>
      <Header title="灵感线索" main />
      <div className="scroll threads">
        {!!topics.length && (
          <>
            <Finder value={q} set={setQ} placeholder="查找主题" />
            <div className="section-line">
              <h2>
                主题 <small>{visible.length}</small>
              </h2>
              <Choice
                stretch={false}
                label="线索排序"
                value={order}
                set={sort}
                options={[
                  ['many', '篇数'],
                  ['new', '最近'],
                ]}
              />
            </div>
            {visible.length ? (
              visible
                .slice(0, limit)
                .map(([name, list], i) => <Trail key={name} tag={name} items={list} index={i} />)
            ) : (
              <Empty title="没有匹配的主题" text="试试更短的关键词。" icon={Search} />
            )}
            {limit < visible.length && (
              <button className="quiet full" onClick={() => more(limit + 30)}>
                更多主题
              </button>
            )}
          </>
        )}
        {!topics.length && (
          <Empty
            icon={Route}
            title="沿着主题，找回灵感"
            text="收藏后会从正文提取主题。也可以手动添加相同的标签，把不同来源的内容串在一起。"
          >
            <button className="primary" onClick={() => capture()}>
              <Plus size={17} />
              添加灵感
            </button>
          </Empty>
        )}
        {missing.length > 0 && !q && (
          <div className="action-list gap-before">
            <Action
              icon={Tags}
              label={'待添加标签 · ' + missing.length + ' 篇'}
              description="完善内容，更容易发现关联"
              onClick={() => go({ page: 'tag', tag: '', title: '待添加标签' })}
            />
          </div>
        )}
      </div>
    </>
  );
}
export function Topic({ tag, within, title }: { tag: string; within?: string[]; title?: string }) {
  const { items, read, connected } = useLibrary();
  const [recent, set] = useState(false);
  const list = useMemo(() => {
    const ids = within && new Set(within);
    const result = items.filter((a) =>
      ids ? ids.has(a.id) : tag ? a.tags.some((t) => t.name === tag) : !a.tags.length
    );
    return recent ? result : result.reverse();
  }, [items, within, recent, tag]);
  const Icon = recent ? ArrowDownWideNarrow : ArrowUpWideNarrow;
  return (
    <>
      <Header title={title || tag} />
      <div className="scroll">
        <div className="section-line time-line-header">
          <h3>{list.length} 篇收藏</h3>
          <button className="text-button" onClick={() => set(!recent)}>
            <Icon size={17} />
            {recent ? '最新在前' : '最早在前'}
          </button>
        </div>
        {!list.length && <Empty title="这里没有收藏" text="主题会随标签自动更新。" icon={Tags} />}
        <div className="timeline">
          {list.map((a) => (
            <button key={a.id} onClick={() => read(a.id)}>
              <div className="article-meta">
                <time>{dayLabel(a.created_at, true)}</time>
                <span className="dot" />
                <Source item={a} />
              </div>
              <h3>{a.title}</h3>
              {(a.reflection || a.summary) && <p className="excerpt">{a.reflection || a.summary}</p>}
              {!!connected.get(a.id)?.length && <small>{connected.get(a.id)!.length} 篇关联</small>}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
