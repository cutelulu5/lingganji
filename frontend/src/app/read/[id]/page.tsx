import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  CheckCheck,
  Compass,
  Copy,
  Ellipsis,
  ExternalLink,
  Image,
  Link2,
  Link2Off,
  MessageSquare,
  Network,
  NotebookPen,
  PenLine,
  Plus,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { preferences, api, media } from '@/lib/api';
import { editableContent, photoLayout } from '@/lib/articleImages';
import { copyText, dayLabel, otherEnd, REL_LABEL, statusNames, useLibrary } from '@/lib/library';
import type { ArticleDetail, KnowledgeEdge, Relation } from '@/lib/types';
import {
  Action,
  Choice,
  Empty,
  Field,
  Finder,
  Gallery,
  Header,
  IconButton,
  Loading,
  Sheet,
} from '@/components/Common';
import { Source, StarButton, Tags } from '@/components/ArticleCard';

function formatReadingTime(minutes: number): string {
  if (minutes <= 0) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

function Equation({ tex, block }: { tex: string; block: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    // Render into an isolated node. Never inject the page's HTML or allow
    // TeX to fetch resources, create links or set arbitrary HTML attributes.
    element.classList.remove('math-source');
    try {
      if (tex.length <= 4096) {
        katex.render(tex, element, {
          displayMode: block,
          trust: false,
          maxSize: 12,
          maxExpand: 500,
          strict: 'ignore',
          throwOnError: true,
        });
        return;
      }
    } catch {
      // Unsupported TeX should leave a readable source and the rest of the article intact.
    }
    element.classList.add('math-source');
    element.textContent = tex;
  }, [tex, block]);
  return <span className={block ? 'equation block' : 'equation'} ref={ref} />;
}

type BodyProps = {
  content: string;
  images: string[];
  photos: string[];
  view: (index: number) => void;
  open: (url: string) => void;
};

const Body = memo(
  function Body({ content, images, photos, view, open }: BodyProps) {
    // The original Markdown reader now opens links in an external browser.
    // Neither remote images nor untrusted HTML execute inside the app origin.
    return (
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
        components={{
          pre: ({ node, children }) => {
            const child = node?.children[0];
            const classes = child?.type === 'element' && child.properties.className;
            return Array.isArray(classes) && classes.includes('math-display') ? (
              <>{children}</>
            ) : (
              <pre>{children}</pre>
            );
          },
          code: ({ className, children }) =>
            className === 'language-math math-inline' || className === 'language-math math-display' ? (
              <Equation tex={String(children)} block={className.endsWith('math-display')} />
            ) : (
              <code className={className}>{children}</code>
            ),
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <button className="inline-link" onClick={() => open(href)}>
                {children}
              </button>
            ) : (
              <>{children}</>
            ),
          img: ({ src, alt }) => {
            // Only locally stored JPEGs attached to this article can be rendered.
            const name = images.find((file) => src === 'media/' + file);
            if (alt === '配图') {
              if (!name) return null;
              const index = photos.indexOf(name);
              if (index < 0) return null;
              return (
                <button className="article-photo" onClick={() => view(index)}>
                  <img src={media(name)} alt={'配图 ' + (index + 1)} loading="lazy" />
                </button>
              );
            }
            if (alt !== '行内公式' && alt !== '独立公式') return null;
            if (!name) return <span>〔公式图片未保存〕</span>;
            return (
              <img
                className={alt === '行内公式' ? 'equation-image' : 'equation-image block'}
                src={media(name)}
                alt={alt}
                loading="lazy"
              />
            );
          },
          table: ({ children }) => (
            <div className="table">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    );
  },
  (before, after) =>
    before.content === after.content &&
    before.open === after.open &&
    before.view === after.view &&
    before.images.join() === after.images.join()
);

function LinkEditor({
  article,
  edge,
  close,
}: {
  article: ArticleDetail;
  edge?: KnowledgeEdge;
  close: () => void;
}) {
  const { ask, byId, connected, items, refresh, error, toast } = useLibrary();
  const [q, setQ] = useState('');
  const [id, select] = useState(edge ? otherEnd(edge, article.id) : '');
  const [relation, change] = useState<Relation>(edge?.relation_type || 'related');
  const [desc, write] = useState(edge?.relation_desc || '');
  const [busy, wait] = useState(false);
  const existing = new Set((connected.get(article.id) || []).map((e) => otherEnd(e, article.id)));
  const other = byId.get(id);
  const candidates = items.filter(
    (a) =>
      a.id !== article.id &&
      !existing.has(a.id) &&
      [a.title, a.author, a.summary, ...a.tags.map((t) => t.name)]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase())
  );
  const save = async (remove = false) => {
    if (busy || !id) return;
    if (
      remove &&
      !(await ask({
        title: '解除这条关联？',
        body: '两篇收藏都会保留。灵感迹不会再自动连接它们，你仍可手动添加。',
        action: '解除',
        danger: true,
      }))
    )
      return;
    wait(true);
    try {
      await api(remove ? 'unlink' : 'link', {
        source: edge?.source || article.id,
        target: edge?.target || id,
        relation_type: relation,
        relation_desc: desc,
      });
      await refresh();
      close();
      toast(remove ? '关联已解除' : '关联已保存');
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  return (
    <Sheet
      title={edge ? '管理关联' : '关联另一篇'}
      close={close}
      footer={
        other && (
          <div className="button-row">
            {edge && (
              <button className="quiet danger" disabled={busy} onClick={() => save(true)}>
                <Link2Off size={16} />
                解除
              </button>
            )}
            <button className="primary" disabled={busy} onClick={() => save()}>
              保存关联
            </button>
          </div>
        )
      }
    >
      {other ? (
        <div className="editor">
          <div className="linked-title">
            <Link2 size={18} />
            <b>{other.title}</b>
            {!edge && <IconButton icon={X} size={16} label="重选" onClick={() => select('')} />}
          </div>
          <h3 className="minor">关系类型</h3>
          <div className="relation-choices">
            {(Object.keys(REL_LABEL) as Relation[]).map((k) => (
              <button key={k} aria-pressed={relation === k} onClick={() => change(k)}>
                {REL_LABEL[k]}
              </button>
            ))}
          </div>
          <Field label="为什么把它们连起来？">
            <textarea
              value={desc}
              maxLength={280}
              rows={3}
              onChange={(e) => write(e.target.value)}
              placeholder="写下这两篇内容的联系…"
            />
          </Field>
        </div>
      ) : (
        <>
          <Finder placeholder="搜索标题或标签" value={q} set={setQ} />
          {candidates.length ? (
            candidates
              .slice(0, 80)
              .map((a) => (
                <Action
                  key={a.id}
                  label={a.title}
                  description={a.tags.map((t) => t.name).join(' · ')}
                  onClick={() => select(a.id)}
                />
              ))
          ) : (
            <Empty
              title={q ? '没有匹配的收藏' : '没有未关联的收藏'}
              text="这里显示还没和当前内容建立关联的文章。"
              icon={Link2}
            />
          )}
        </>
      )}
    </Sheet>
  );
}
function Reflection({ article, close }: { article: ArticleDetail; close: () => void }) {
  const { update, error, toast, ask } = useLibrary();
  const [text, set] = useState(article.reflection);
  const [busy, wait] = useState(false);
  const save = async () => {
    wait(true);
    try {
      await update(article.id, { reflection: text });
      toast('想法已保存');
      close();
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  const stop = async () => {
    if (
      text === article.reflection ||
      (await ask({ title: '放弃修改？', body: '刚写的想法还没有保存。', action: '放弃', danger: true }))
    )
      close();
  };
  return (
    <Sheet
      title="我的想法"
      close={stop}
      footer={
        <button className="primary full" disabled={busy} onClick={save}>
          保存想法
        </button>
      }
    >
      <textarea
        aria-label="我的想法"
        rows={7}
        autoFocus
        value={text}
        maxLength={30000}
        onChange={(e) => set(e.target.value)}
        placeholder="为什么收藏它？它让你想起了什么？"
      />
    </Sheet>
  );
}
type Panel = 'actions' | 'thought' | 'links' | 'ai' | 'font' | '';
export default function Reader({ id }: { id: string }) {
  const store = useLibrary();
  const { byId, connected, update, go, read, back, refresh, ask, error, toast, capture, config } = store;
  const [a, setArticle] = useState<ArticleDetail>();
  const { photos, attachments } = useMemo(
    () => (a ? photoLayout(a) : { photos: [], attachments: [] }),
    [a]
  );
  const [failed, setFailed] = useState(false);
  const [panel, show] = useState<Panel>('');
  const [photo, view] = useState(-1);
  const [editing, edit] = useState<KnowledgeEdge>();
  const [scale, changeSize] = useState(() => preferences.getItem('readerFont') || '17');
  const relations = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const progressBar = useRef<HTMLDivElement>(null);
  const positionKey = 'reader-position:' + id;
  const [bookmark, resume] = useState(() => Number(preferences.getItem(positionKey)) || 0);
  const track = () => {
    const el = viewport.current;
    if (!el || !progressBar.current) return;
    const max = el.scrollHeight - el.clientHeight;
    const percent = max > 50 ? Math.min(100, Math.max(0, Math.round((el.scrollTop / max) * 100))) : 0;
    progressBar.current.style.transform = 'scaleX(' + percent / 100 + ')';
    if (el.scrollTop > 60 && bookmark) resume(0);
    if (a?.status !== 'completed' && max > el.clientHeight * 0.65 && percent >= 6 && percent <= 96)
      preferences.setItem(positionKey, String(percent));
    else if (max > 0) preferences.removeItem(positionKey);
  };
  const continueReading = () => {
    const el = viewport.current;
    if (el)
      el.scrollTo({ top: ((el.scrollHeight - el.clientHeight) * bookmark) / 100, behavior: 'smooth' });
    resume(0);
  };
  const linkList = connected.get(id) || [];
  const current = byId.get(id);
  useEffect(() => {
    let active = true;
    if (!current) {
      setFailed(true);
      return;
    }
    api('article', { id })
      .then((result) => {
        if (active) {
          setArticle(result);
          setFailed(false);
        }
      })
      .catch((e) => {
        if (active) {
          setFailed(true);
          error(e);
        }
      });
    return () => {
      active = false;
    };
  }, [id, current?.updated_at, current?.ai_status, current?.fetch_status, !!current]);

  const open = useCallback(
    async (url: string) => {
      if (
        config.offline &&
        !(await ask({
          title: '在其他应用打开链接？',
          body: '灵感迹处于离线模式。接下来打开的浏览器或应用可能会联网。',
          action: '打开',
        }))
      )
        return;
      api('open', { url }).catch(error);
    },
    [config.offline, ask, error]
  );

  if (failed)
    return (
      <>
        <Header title="收藏" />
        <Empty title="找不到这条收藏" text="它可能已被删除。" icon={BookOpen}>
          <button onClick={back} className="quiet">
            返回
          </button>
        </Empty>
      </>
    );
  if (!a)
    return (
      <>
        <Header title="阅读" />
        <Loading />
      </>
    );
  const hasText = !!a.clean_content;
  const archived = a.status === 'archived';
  const done = a.status === 'completed';
  const pending = a.fetch_status === 'pending' || a.ai_status === 'pending';
  const close = () => show('');
  const save = async (data: Partial<ArticleDetail>, tips: string) => {
    try {
      setArticle(await update(id, data));
      if (data.status === 'completed') {
        preferences.removeItem(positionKey);
        resume(0);
      }
      close();
      toast(tips);
    } catch (e) {
      error(e);
    }
  };
  const archive = () =>
    save(
      { status: archived ? a.previous_status || 'unread' : 'archived' },
      archived ? '已移回收藏' : '已归档'
    );
  const remove = async () => {
    if (
      !(await ask({
        title: '删除这条收藏？',
        body: '正文、想法和相关连线会一起删除，无法撤销。',
        action: '删除',
        danger: true,
      }))
    )
      return;
    try {
      await api('delete', { id });
      preferences.removeItem(positionKey);
      close();
      back();
      await refresh();
      toast('已删除');
    } catch (e) {
      error(e);
    }
  };
  const job = async (action: 'fetch' | 'ai' | 'cancel' | 'browse', vision = false) => {
    if (action !== 'cancel' && config.offline) {
      if (
        await ask({
          title: '当前处于离线模式',
          body: '要进行这项操作，请先在设置里关闭离线模式。',
          action: '前往设置',
        })
      ) {
        close();
        go({ page: 'settings' });
      }
      return;
    }
    if (
      (action === 'fetch' || action === 'browse') &&
      hasText &&
      !(await ask({
        title: action === 'browse' ? '在应用内打开原文？' : '重新读取原文？',
        body:
          action === 'browse'
            ? '点「保存正文和图片」后会替换已有正文。原有图片、想法和手动标签会保留。'
            : '成功后会替换已保存的正文，并更新自动提取的内容。你的想法和手动标签会保留。',
        action: action === 'browse' ? '打开网页' : '重新读取',
      }))
    )
      return;
    if (action === 'ai') {
      if (!config.base) {
        close();
        go({ page: 'model' });
        return;
      }
      const count = Math.min(4, a.images.length);
      if (
        !(await ask({
          title: vision ? '发送图片和文字给模型？' : '用模型整理这篇收藏？',
          body:
            '将标题、正文' +
            (vision ? '和前 ' + count + ' 张图片' : '') +
            '发送至 ' +
            new URL(config.base).host +
            '。为寻找关联，还会提供至多 10 篇旧收藏的标题、摘要和主题。',
          action: vision ? '发送并整理' : '开始整理',
        }))
      )
        return;
    }
    try {
      if (action === 'browse') {
        close();
        await api('browse', {
          id,
          replace: hasText,
          dark: document.documentElement.classList.contains('dark'),
        });
        return;
      }
      await api('job', { id, action, vision });
      close();
      await refresh();
      toast(action === 'cancel' ? '已取消' : '已加入处理队列');
    } catch (e) {
      error(e);
    }
  };
  const link = (edge?: KnowledgeEdge) => {
    edit(edge);
    show('links');
  };
  return (
    <>
      <Header title="">
        {bookmark > 0 && a.status !== 'completed' && (
          <button className="text-button resume" onClick={continueReading}>
            继续阅读 {bookmark}%
          </button>
        )}
        <StarButton item={a} />
        <IconButton
          label="分享收藏"
          icon={Share2}
          onClick={() =>
            api('share', {
              text: [a.title, a.url || editableContent(a).text.slice(0, 24000)]
                .filter(Boolean)
                .join('\n'),
            }).catch(error)
          }
        />
        <IconButton label="更多操作" icon={Ellipsis} onClick={() => show('actions')} />
      </Header>
      <div className="reading-progress" aria-hidden>
        <div ref={progressBar} />
      </div>
      <div className="scroll reader" ref={viewport} onScroll={track}>
        <div className="article-meta">
          <Source item={a} />
          <span className="dot" />
          <time>{dayLabel(a.created_at, true)}</time>
        </div>
        <h1>{a.title}</h1>
        <div className="reader-meta">
          {a.author && <span>{a.author}</span>}
          {hasText && (
            <span>
              {a.word_count} 字 · {formatReadingTime(a.reading_time)}
            </span>
          )}
          <span>{statusNames[a.status]}</span>
        </div>
        <Tags item={a} />
        {a.url && (
          <button className="text-button open-url" onClick={() => open(a.url)}>
            打开原文 <ExternalLink size={15} />
          </button>
        )}
        {pending ? (
          <div className="status-card">
            <p>
              {config.offline
                ? '处理已暂停，退出离线模式后继续。'
                : a.fetch_status === 'pending'
                  ? '已保存链接，联网后会尝试读取原文。'
                  : '正在等候模型整理，稍后可以回来查看。'}
            </p>
            <button className="text-button" onClick={() => job('cancel')}>
              取消任务
            </button>
          </div>
        ) : (
          <>
            {(a.fetch_error || a.fetch_status === 'partial' || a.fetch_status === 'failed') && (
              <div className="status-card">
                <p>
                  {/HTTP (401|403)\b/.test(a.fetch_error)
                    ? '网站可能需要登录或验证。请在应用内打开网页，看到正文后再保存。'
                    : a.fetch_error ||
                      (hasText
                        ? '只读取到部分内容，可手动补充。'
                        : '目前仅保存了链接，可读取网页或手动补充正文。')}
                </p>
                {a.url && (
                  <button className="primary full browse-page" onClick={() => job('browse')}>
                    <Compass size={18} />
                    浏览器辅助收藏
                  </button>
                )}
                <div>
                  <button className="text-button" onClick={() => capture({ edit: a })}>
                    补充内容
                  </button>
                  {a.url && (
                    <button className="text-button" onClick={() => job('fetch')}>
                      读取原文
                    </button>
                  )}
                </div>
              </div>
            )}
            {a.ai_status === 'failed' && (
              <div className="status-card">
                <p>{a.ai_error || '模型整理失败'}</p>
                <button className="text-button" onClick={() => show('ai')}>
                  重新整理
                </button>
              </div>
            )}
          </>
        )}
        {!!a.highlights?.length && (
          <details className="highlights">
            <summary>
              <BookOpen size={16} />
              原文摘录 <small>本机提取</small>
            </summary>
            <ul>
              {a.highlights.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </details>
        )}
        {a.summary && (
          <div className="summary">
            <h3>
              <Sparkles size={17} />
              模型摘要
            </h3>
            <p>{a.summary}</p>
            {!!a.key_points.length && (
              <ul>
                {a.key_points.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {a.reflection && (
          <button className="thought" onClick={() => show('thought')}>
            <h3>
              <NotebookPen size={16} />
              我的想法
            </h3>
            <p>{a.reflection}</p>
          </button>
        )}
        {!!attachments.length && (
          <div className={'photos' + (attachments.length === 1 ? ' single' : '')}>
            {attachments.map((name, i) => (
              <button key={name} onClick={() => view(photos.indexOf(name))}>
                <img src={media(name)} loading="lazy" alt={'已保存图片 ' + (i + 1)} />
              </button>
            ))}
          </div>
        )}
        {hasText && (
          <div className="markdown" style={{ fontSize: scale + 'px' }}>
            <Body content={a.clean_content} images={a.images} photos={photos} view={view} open={open} />
          </div>
        )}
        {!hasText && !a.url && !a.images.length && (
          <button className="quiet full gap-before" onClick={() => capture({ edit: a })}>
            <PenLine size={17} />
            补充正文
          </button>
        )}
        <div className="read-actions">
          <button className="quiet" onClick={() => capture({ edit: a })}>
            <PenLine size={16} />
            编辑
          </button>
          {archived ? (
            <button className="quiet" onClick={archive}>
              <ArchiveRestore size={17} />
              移出归档
            </button>
          ) : (
            <button
              className={done ? 'quiet' : 'primary'}
              onClick={() =>
                save({ status: done ? 'unread' : 'completed' }, done ? '已标为未读' : '已标为已读')
              }
            >
              <CheckCheck size={17} />
              {done ? '标为未读' : '标为已读'}
            </button>
          )}
        </div>
        <div ref={relations} className="connections">
          <div className="section-line">
            <h2>
              关联收藏 <small>{linkList.length}</small>
            </h2>
            <button className="text-button" onClick={() => link()}>
              <Plus size={16} />
              添加关联
            </button>
          </div>
          {!linkList.length && (
            <p className="hint">有共同主题的收藏会在这里相遇，也可以自己连起两篇内容。</p>
          )}
          {linkList.map((e) => {
            const target = byId.get(otherEnd(e, id));
            if (!target) return null;
            return (
              <div key={e.id} className="connection">
                <button onClick={() => read(target.id)}>
                  <small>
                    {REL_LABEL[e.relation_type]} ·{' '}
                    {e.origin === 'manual' ? '手动' : e.origin === 'ai' ? '模型推荐' : '共同主题'}
                  </small>
                  <strong>{target.title}</strong>
                  {e.relation_desc && <p>{e.relation_desc}</p>}
                </button>
                <IconButton label="管理关联" icon={Link2} size={18} onClick={() => link(e)} />
              </div>
            );
          })}
          <button className="quiet full" onClick={() => go({ page: 'network', id })}>
            <Network size={16} />
            在图谱中查看
          </button>
        </div>
      </div>
      <div className="reader-bar">
        <button onClick={() => show('thought')}>
          <MessageSquare size={19} />
          {a.reflection ? '我的想法' : '写想法'}
        </button>
        <button onClick={() => relations.current?.scrollIntoView({ behavior: 'smooth' })}>
          <Link2 size={20} />
          关联 {linkList.length || ''}
        </button>
        <button disabled={pending} onClick={() => show('ai')}>
          <Sparkles size={18} />
          {a.summary ? '重新整理' : 'AI 整理'}
        </button>
      </div>
      {photo >= 0 && photo < photos.length && (
        <Gallery names={photos} start={photo} close={() => view(-1)} />
      )}
      {panel === 'actions' && (
        <Sheet title="更多操作" close={close}>
          <Action
            icon={PenLine}
            label="编辑收藏"
            onClick={() => {
              close();
              capture({ edit: a });
            }}
          />
          <Action icon={Type} label="阅读字号" onClick={() => show('font')} />
          {a.url && (
            <Action
              icon={Copy}
              label="复制原文链接"
              onClick={() => {
                close();
                copyText(store, a.url);
              }}
            />
          )}
          {!!a.clean_content && (
            <Action
              icon={Copy}
              label="复制正文"
              onClick={() => {
                close();
                copyText(store, editableContent(a).text);
              }}
            />
          )}
          {a.url && !pending && (
            <>
              <Action icon={Compass} label="浏览器辅助收藏" onClick={() => job('browse')} />
              <Action icon={RefreshCw} label="重新读取原文" onClick={() => job('fetch')} />
            </>
          )}
          {!archived && (
            <Action
              icon={CheckCheck}
              label={done ? '标为未读' : '标为已读'}
              onClick={() =>
                save({ status: done ? 'unread' : 'completed' }, done ? '已标为未读' : '已标为已读')
              }
            />
          )}
          <Action
            icon={archived ? ArchiveRestore : Archive}
            label={archived ? '移出归档' : '归档'}
            onClick={archive}
          />
          <Action icon={Trash2} label="删除收藏" danger onClick={remove} />
        </Sheet>
      )}
      {panel === 'font' && (
        <Sheet title="阅读字号" close={close}>
          <Choice
            label="阅读字号"
            value={scale}
            set={(value) => {
              preferences.setItem('readerFont', value);
              changeSize(value);
            }}
            options={[
              ['15', '小'],
              ['17', '标准'],
              ['19', '大'],
              ['22', '特大'],
            ]}
          />
          <p className="preview-font" style={{ fontSize: scale + 'px' }}>
            阅读，让散落的灵感慢慢连成线。
          </p>
        </Sheet>
      )}
      {panel === 'ai' && (
        <Sheet title="AI 整理" close={close}>
          {!config.base ? (
            <>
              <p className="hint">
                添加一个 OpenAI 兼容模型，可以提取摘要和要点，寻找与旧收藏之间的联系。
              </p>
              <button
                className="primary full gap-before"
                onClick={() => {
                  close();
                  go({ page: 'model' });
                }}
              >
                设置模型
              </button>
            </>
          ) : (
            <>
              <Action
                icon={Sparkles}
                label="整理正文"
                description={hasText ? '生成摘要、要点和关联' : '请先补充正文'}
                disabled={!hasText}
                onClick={() => job('ai')}
              />
              {!!a.images.length && (
                <Action
                  icon={Image}
                  label="识别图片并整理"
                  description="最多 4 张，需支持视觉的模型"
                  onClick={() => job('ai', true)}
                />
              )}
              {!hasText && (
                <Action
                  icon={PenLine}
                  label="补充内容"
                  onClick={() => {
                    close();
                    capture({ edit: a });
                  }}
                />
              )}
            </>
          )}
        </Sheet>
      )}
      {panel === 'thought' && <Reflection article={a} close={close} />}
      {panel === 'links' && <LinkEditor article={a} edge={editing} close={close} />}
    </>
  );
}
