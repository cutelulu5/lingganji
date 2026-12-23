import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  LoaderCircle,
  Plus,
  RefreshCcw,
  Sparkles,
  NotebookPen,
} from 'lucide-react';
import { Choice, Empty, Header, Loading } from './Common';
import { api, message } from '@/lib/api';
import { dayLabel, sourceNames, useLibrary } from '@/lib/library';
import type { Review } from '@/lib/types';

function day(s: string) {
  return Number(s.slice(5, 7)) + '月' + Number(s.slice(8)) + '日';
}
function Activity({ report: r }: { report: Review }) {
  const { go, byId } = useLibrary();
  const max = Math.max(1, ...r.days.map((d) => d.count));
  const date = (s: string) => {
    const d = new Date(s);
    return (
      d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2)
    );
  };
  const bars =
    r.period < 90
      ? r.days.map((d) => [d])
      : Array.from({ length: 13 }, (_, i) => r.days.slice(i * 7, i * 7 + 7));
  const levels = bars.map((days) => days.reduce((n, d) => n + d.count, 0));
  const high = Math.max(...levels, max);
  const [i, active] = useState(-1);
  const selected = i >= 0 ? bars[i] : undefined;
  const title = selected
    ? day(selected[0].date) + (selected.length > 1 ? ' – ' + day(selected[selected.length - 1].date) : '')
    : '';
  const open = () => {
    if (!selected) return;
    const scope = new Set(selected.map((d) => d.date));
    const within = r.ids.filter((id) => scope.has(date(byId.get(id)?.created_at || '')));
    if (within.length) go({ page: 'tag', tag: '', within, title });
  };
  const dayName = (d: string) => '日一二三四五六'[new Date(d + 'T12:00:00').getDay()];
  return (
    <div className="activity-card">
      <div className="chart-title">
        <h3>{r.period === 90 ? '每周收藏' : '每日收藏'}</h3>
        {selected ? (
          <button disabled={!levels[i]} onClick={open}>
            {title} · {levels[i]} 篇 {!!levels[i] && <ChevronRight size={14} />}
          </button>
        ) : (
          <small>活跃 {r.active_days} 天</small>
        )}
      </div>
      <div className={'bars bars-' + r.period}>
        {bars.map((days, n) => (
          <button
            key={n}
            aria-label={day(days[0].date) + ' 收下 ' + levels[n] + ' 篇'}
            aria-pressed={i === n}
            onClick={() => active(i === n ? -1 : n)}
          >
            <span
              style={{ height: Math.max(3, (levels[n] * 76) / high) + 'px' }}
              className={levels[n] ? '' : 'zero'}
            >
              {(r.period === 7 || (levels[n] === high && levels.indexOf(high) === n)) && (
                <small>{levels[n]}</small>
              )}
            </span>
            {r.period === 7 && <em>{dayName(days[0].date)}</em>}
          </button>
        ))}
      </div>
      {r.period !== 7 && (
        <div className="range">
          <span>{day(r.start)}</span>
          <span>{day(r.end)}</span>
        </div>
      )}
    </div>
  );
}

export default function ReviewSettings() {
  const { go, read, items, edges, ask, error, capture, config, byId } = useLibrary();
  const [days, period] = useState(7);
  const [report, set] = useState<Review>();
  const [failure, fail] = useState('');
  const [busy, wait] = useState(false);
  const [view, format] = useState('ai');
  const seq = useRef(0);
  const load = async (ai = false) => {
    const rev = ++seq.current;
    fail('');
    if (ai) wait(true);
    try {
      const r = await api('review', { days, ai });
      if (rev === seq.current) {
        set(r);
        if (ai) format('ai');
      }
    } catch (e) {
      if (ai) error(e);
      else fail(message(e));
    } finally {
      if (ai) wait(false);
    }
  };
  useEffect(() => {
    void load();
  }, [days, items, edges]);
  const analyze = async () => {
    if (config.offline) {
      if (
        await ask({ title: '已开启离线模式', body: '使用模型回顾需要先关闭离线模式。', action: '前往设置' })
      )
        go({ page: 'settings' });
    } else if (!config.base) go({ page: 'model' });
    else if (
      report &&
      (await ask({
        title: '生成模型回顾？',
        body:
          '将本期的主题频次、' +
          report.sample_count +
          ' 篇收藏的标题、来源和摘要发送到 ' +
          new URL(config.base).host +
          '。无摘要时会使用开头的文字。',
        action: '生成回顾',
      }))
    )
      void load(true);
  };
  // Render text with [[N]] tokens replaced by clickable links to the article.
  const renderTextWithLinks = (
    text: string,
    citations: { idx: number; id: string; title: string }[]
  ): React.ReactNode[] => {
    const idxToCite = new Map(citations.map((c) => [c.idx, c]));
    const re = /\[\[(\d+)\]\]/g;
    const out: React.ReactNode[] = [];
    let lastIdx = 0;
    let m: RegExpExecArray | null;
    let key = 0;
    while ((m = re.exec(text)) !== null) {
      if (m.index > lastIdx) {
        out.push(text.substring(lastIdx, m.index));
      }
      const cite = idxToCite.get(parseInt(m[1], 10));
      if (cite) {
        out.push(
          <button className="inline-link" key={key++} onClick={() => read(cite.id)}>
            《{cite.title}》
          </button>
        );
      } else {
        out.push(m[0]);
      }
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < text.length) {
      out.push(text.substring(lastIdx));
    }
    return out;
  };

  const r = report?.period === days ? report : null;
  const current = (view === 'ai' && r?.saved) || r;
  const pick = r && byId.get(r.pick);
  return (
    <>
      <Header main title="近期回顾" />
      <div className="pad">
        <Choice
          label="回顾周期"
          value={String(days)}
          options={[
            ['7', '近 7 天'],
            ['30', '近 30 天'],
            ['90', '近 90 天'],
          ]}
          set={(v) => {
            if (!busy) period(Number(v));
          }}
        />
      </div>
      <div className="scroll review" key={days}>
        {failure ? (
          <Empty title="回顾生成失败" text={failure} icon={CalendarDays}>
            <button className="quiet" onClick={() => load()}>
              重试
            </button>
          </Empty>
        ) : !r || !current ? (
          <Loading text="正在整理近期收藏" />
        ) : !r.article_count ? (
          <Empty
            icon={CalendarDays}
            title={'近 ' + days + ' 天没有新收藏'}
            text={
              items.length
                ? '试试更长的回顾周期，或添加一篇新收藏。'
                : '这里会总结你关注的主题、阅读记录和相关内容。'
            }
          >
            <button className="primary" onClick={() => capture()}>
              <Plus size={17} />
              添加灵感
            </button>
          </Empty>
        ) : (
          <>
            <div className="date-range">
              <CalendarDays size={15} />
              {day(r.start)} – {day(r.end)}
            </div>
            <div className="review-metrics">
              <button onClick={() => go({ page: 'tag', tag: '', within: r.ids, title: '本期收藏' })}>
                <b>{r.article_count}</b>
                <span>
                  新收藏 <ArrowUpRight size={12} />
                </span>
              </button>
              <div>
                <b>{r.read_count}</b>
                <span>其中已读</span>
              </div>
              <div>
                <b>{r.link_count}</b>
                <span>涉及关联</span>
              </div>
            </div>
            <section className="review-story">
              <div className="chart-title">
                <h3>{current === r ? <NotebookPen size={17} /> : <Sparkles size={17} />}最近在关注</h3>
                {r.saved && (
                  <Choice
                    label="回顾方式"
                    value={view}
                    options={[
                      ['local', '本地'],
                      ['ai', 'AI'],
                    ]}
                    set={format}
                    stretch={false}
                  />
                )}
              </div>
              <p>{renderTextWithLinks(current.text, current.citations)}</p>
              {current !== r && r.saved && (
                <small>
                  {dayLabel(r.saved.generated_at, true)} · 参考 {current.sample_count} 篇
                </small>
              )}
              <button className="text-button" onClick={analyze} disabled={busy}>
                {busy ? (
                  <LoaderCircle className="spin" size={16} />
                ) : r.saved ? (
                  <RefreshCcw size={15} />
                ) : (
                  <Sparkles size={15} />
                )}
                {busy
                  ? '正在生成回顾'
                  : r.saved
                    ? '重新生成模型回顾'
                    : config.base
                      ? '生成模型回顾'
                      : '配置模型，深入回顾'}
              </button>
            </section>
            {!!r.topics.length && (
              <>
                <div className="section-line">
                  <h2>关注主题</h2>
                  <small>对比前 {days} 天</small>
                </div>
                <div className="topic-bars">
                  {r.topics.map((t) => {
                    const diff = t.count - t.previous;
                    return (
                      <button
                        key={t.tag}
                        onClick={() =>
                          go({ page: 'tag', tag: t.tag, within: t.ids, title: '本期 · ' + t.tag })
                        }
                      >
                        <strong>{t.tag}</strong>
                        <span>
                          <i style={{ width: (100 * t.count) / r.topics[0].count + '%' }} />
                        </span>
                        <b>{t.count} 篇</b>
                        <em className={diff > 0 ? 'up' : ''}>
                          {!t.previous ? '新增' : diff > 0 ? '+' + diff : diff || '持平'}
                        </em>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <Activity report={r} key={days} />
            <div className="source-counts">
              {Object.entries(r.sources).map(([k, n]) => (
                <span key={k}>
                  {sourceNames[k] || '其他网页'} <b>{n}</b>
                </span>
              ))}
            </div>
            {pick && (
              <>
                <div className="section-line">
                  <h2>值得重读</h2>
                </div>
                <button className="revisit" onClick={() => read(pick.id)}>
                  <span>
                    <strong>{pick.title}</strong>
                    {pick.summary && <span className="excerpt">{pick.summary}</span>}
                  </span>
                  <ChevronRight size={18} />
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
