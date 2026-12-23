import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Inbox,
  ImagePlus,
  Link2,
  PenLine,
  Search,
  Share2,
  SlidersHorizontal,
  Star,
  Archive,
  RotateCcw,
  ClipboardPaste,
  CheckCheck,
} from 'lucide-react';
import { ArticleList } from '@/components/ArticleCard';
import {
  Action,
  Choice,
  Empty,
  Finder,
  Header,
  IconButton,
  Loading,
  SelectRow,
  Sheet,
} from '@/components/Common';
import { TrailArt } from '@/components/TrailArt';
import { api } from '@/lib/api';
import { inLastWeek, sourceNames, useLibrary } from '@/lib/library';

function Banner() {
  const { items, capture, tab } = useLibrary();
  const week = useMemo(() => items.filter((a) => inLastWeek(a.created_at)), [items]);
  const interest = useMemo(() => {
    const topics = new Map<string, number>();
    for (const a of week) for (const t of a.tags) topics.set(t.name, (topics.get(t.name) || 0) + 1);
    return [...topics]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map((t) => t[0])
      .join('、');
  }, [week]);
  return (
    <button
      className={'banner ' + (!items.length ? 'welcome' : '')}
      onClick={() => (items.length ? tab('review') : capture())}
    >
      <TrailArt />
      {items.length ? (
        <div className="banner-copy">
          <span>近 7 天</span>
          <h2>
            收藏了 <b>{week.length}</b> 篇
          </h2>
          <span className="interest">
            {interest ? '关注 ' + interest : week.length ? '看看本周的灵感' : '重温过去的收藏'}
          </span>
          <span className="banner-link">
            查看回顾 <ArrowRight size={15} />
          </span>
        </div>
      ) : (
        <div className="banner-copy">
          <h2>让灵感有迹可循</h2>
          <span>从一篇收藏开始</span>
          <span className="banner-add">
            添加收藏 <ArrowUpRight size={14} />
          </span>
        </div>
      )}
    </button>
  );
}
function FirstSteps() {
  const { capture } = useLibrary();
  const [show, explain] = useState(false);
  return (
    <>
      <div className="section-line">
        <h2>收下第一条灵感</h2>
      </div>
      <div className="action-list first-steps">
        <Action
          icon={Link2}
          label="粘贴链接"
          description="微信公众号、小红书和其他网页"
          onClick={() => capture({ mode: 'link' })}
        />
        <Action
          icon={ImagePlus}
          label="导入图片"
          description="保存截图、图文笔记或照片"
          onClick={() => capture({ mode: 'image' })}
        />
        <Action
          icon={PenLine}
          label="写一段随笔"
          description="记下刚刚闪过的想法"
          onClick={() => capture({ mode: 'note' })}
        />
      </div>
      <button className="share-tip" onClick={() => explain(true)}>
        <Share2 size={17} />
        如何从微信和小红书收藏？
        <ChevronRight size={15} />
      </button>
      {show && (
        <Sheet title="从其他应用收藏" close={() => explain(false)}>
          <div className="guide">
            <h3>微信里的公众号文章</h3>
            <p>打开文章，点右上角的更多菜单，选择「复制链接」。回到灵感迹，点「粘贴链接」。</p>
            <h3>小红书里的图文笔记</h3>
            <p>选择分享并复制链接。可以粘贴整段分享文案，灵感迹会从中找出网址。</p>
            <h3>直接分享或保存截图</h3>
            <p>
              如果能打开系统分享菜单，直接选择「灵感迹」。网页需要登录或验证时，可以补充正文或从相册分享截图。
            </p>
          </div>
          <button
            className="primary full"
            onClick={() => {
              explain(false);
              capture({ mode: 'link' });
            }}
          >
            <ClipboardPaste size={17} />
            粘贴链接
          </button>
        </Sheet>
      )}
    </>
  );
}

const filters = [
  ['all', '全部', Inbox, '这里暂时没有收藏', '归档里的内容可以随时移回。'],
  ['unread', '未读', BookOpen, '已经读完了', '新收藏的文章会出现在这里。'],
  ['star', '星标', Star, '留住特别的那一篇', '点一下文章旁边的星星，就能在这里找到它。'],
  ['read', '已读', CheckCheck, '还没有标为已读的内容', '在阅读页点「标为已读」后，就能在这里找到它。'],
  ['archive', '归档', Archive, '没有已归档的收藏', '在阅读页的更多菜单里可以归档。'],
] as const;
export default function LibraryPage() {
  const { items } = useLibrary();
  const [status, setStatus] = useState('all');
  const [source, setSource] = useState('all');
  const [order, setOrder] = useState('recent');
  const [show, toggle] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const selected = filters.find((f) => f[0] === status)!;
  const sources = [...new Set(items.map((a) => a.source_platform))];
  const matches = items.filter(
    (a) =>
      (source === 'all' || a.source_platform === source) &&
      (status === 'archive'
        ? a.status === 'archived'
        : status === 'star'
          ? a.is_favorited
          : a.status !== 'archived' &&
            (status === 'all' ||
              (status === 'unread' ? a.status !== 'completed' : a.status === 'completed')))
  );
  if (order === 'old') matches.reverse();
  if (order === 'edited') matches.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return (
    <>
      <Header main title="灵感迹" brand />
      <div className="scroll home" ref={scroll}>
        <Banner />
        {!items.length ? (
          <FirstSteps />
        ) : (
          <>
            <div className="section-line library-heading">
              <h2>
                我的收藏 <small>{matches.length}</small>
              </h2>
              <IconButton
                label="筛选与排序"
                className={source !== 'all' || order !== 'recent' ? 'selected' : ''}
                icon={SlidersHorizontal}
                size={19}
                onClick={() => toggle(true)}
              />
            </div>
            <div className="shelf-filters" role="group" aria-label="阅读状态">
              {filters.map(([key, label]) => (
                <button aria-pressed={key === status} key={key} onClick={() => setStatus(key)}>
                  {label}
                </button>
              ))}
            </div>
            {source !== 'all' && (
              <button className="text-button source-filter" onClick={() => setSource('all')}>
                {sourceNames[source] || '其他网页'} <RotateCcw size={14} /> 清除筛选
              </button>
            )}
            {matches.length ? (
              <ArticleList items={matches} key={source + status} />
            ) : (
              <Empty
                title={source === 'all' ? selected[3] : '没有匹配的收藏'}
                icon={selected[2]}
                text={source === 'all' ? selected[4] : '试试其他来源或阅读状态。'}
              />
            )}
          </>
        )}
      </div>
      {show && (
        <Sheet
          title="筛选与排序"
          close={() => toggle(false)}
          footer={
            <button className="primary full" onClick={() => toggle(false)}>
              查看 {matches.length} 篇
            </button>
          }
        >
          <h3 className="minor">排序方式</h3>
          <Choice
            label="排序方式"
            value={order}
            options={[
              ['recent', '最新收藏'],
              ['old', '最早收藏'],
              ['edited', '最近更新'],
            ]}
            set={setOrder}
          />
          <h3 className="minor gap-before">内容来源</h3>
          <SelectRow name="全部来源" active={source === 'all'} onSelect={() => setSource('all')} />
          {sources.map((s) => (
            <SelectRow
              key={s}
              name={sourceNames[s] || '其他网页'}
              active={source === s}
              onSelect={() => setSource(s)}
            />
          ))}
        </Sheet>
      )}
    </>
  );
}

export function SearchPage() {
  const { items, topics, go, error } = useLibrary();
  const [q, setQ] = useState('');
  const [found, results] = useState<string[]>([]);
  const [loading, wait] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!q.trim()) return;
    wait(true);
    const timeout = setTimeout(
      () =>
        api('search', { query: q.trim() })
          .then((ids) => {
            if (alive) results(ids);
          })
          .catch(error)
          .finally(() => alive && wait(false)),
      180
    );
    return () => {
      alive = false;
      clearTimeout(timeout);
    };
  }, [q, items]);
  const matches = items.filter((a) => found.includes(a.id));
  return (
    <>
      <Header title="搜索收藏" />
      <div className="pad">
        <Finder value={q} set={setQ} placeholder="搜索标题、正文、想法和标签" focus />
      </div>
      <div className="scroll">
        {q.trim() ? (
          loading ? (
            <Loading text="搜索中" />
          ) : matches.length ? (
            <>
              <h3 className="minor gap-before">找到 {matches.length} 篇</h3>
              <ArticleList items={matches} key={q} />
            </>
          ) : (
            <Empty icon={Search} title="没找到相关内容" text="换一个关键词或缩短搜索内容试试。" />
          )
        ) : topics.length ? (
          <>
            <h3 className="minor gap-before">常见主题</h3>
            <div className="tags">
              {topics.slice(0, 18).map(([tag]) => (
                <button className="tag" key={tag} onClick={() => go({ page: 'tag', tag })}>
                  <span>{tag}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <Empty
            icon={Search}
            title="在手机上查找收藏"
            text="归档里的文章、自己写的想法和笔记也可以搜到。"
          />
        )}
      </div>
    </>
  );
}
