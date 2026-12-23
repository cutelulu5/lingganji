import { useEffect, useState } from 'react';
import { ArrowUpRight, Network, Orbit, Route } from 'lucide-react';
import type { GraphInsights } from '@/lib/types';
import { api, message } from '@/lib/api';
import { useLibrary } from '@/lib/library';
import { Action, Empty, Loading, Sheet } from './Common';

export default function InsightsPanel({
  close,
  select,
}: {
  close: () => void;
  select: (id: string) => void;
}) {
  const [info, set] = useState<GraphInsights>();
  const [failed, fail] = useState('');
  const { items } = useLibrary();
  useEffect(() => {
    let alive = true;
    api('insights')
      .then((v) => {
        if (alive) set(v);
      })
      .catch((e) => fail(message(e)));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Sheet title="图谱洞察" close={close} tall>
      {failed ? (
        <p>{failed}</p>
      ) : !info ? (
        <Loading text="正在分析本地关联" />
      ) : info.empty ? (
        <Empty
          icon={Network}
          title="多连起几篇收藏试试"
          text="至少需要 3 篇收藏和 1 条关联，才能发现主题群和跨主题联系。"
        />
      ) : (
        <div className="insights">
          <p className="intro">
            {items.length > 200 ? '最近 200 篇' : '当前收藏'}形成了 {info.stats.communities} 个主题群，
            {info.stats.orphans} 篇还没有关联。
          </p>
          <h3>
            <Orbit size={18} />
            关联最多
          </h3>
          {info.hubs.slice(0, 4).map((h) => (
            <Action
              key={h.id}
              label={h.title}
              description={h.degree + ' 条关联'}
              onClick={() => select(h.id)}
            />
          ))}
          {!!info.surprising_links.length && (
            <>
              <h3>
                <Route size={18} />
                值得对读
              </h3>
              {info.surprising_links.slice(0, 3).map((p, i) => (
                <div className="pair" key={i}>
                  <button onClick={() => select(p.source.id)}>
                    {p.source.title}
                    <ArrowUpRight size={16} />
                  </button>
                  <button onClick={() => select(p.target.id)}>
                    {p.target.title}
                    <ArrowUpRight size={16} />
                  </button>
                </div>
              ))}
            </>
          )}
          {!!info.communities.length && (
            <>
              <h3>主题群</h3>
              {info.communities.slice(0, 10).map((c) => (
                <div className="cluster" key={c.id}>
                  <b>{c.label}</b> · {c.size} 篇<p>{c.sample_titles.slice(0, 2).join(' / ')}</p>
                </div>
              ))}
            </>
          )}
          {!!info.gaps.orphans.length && (
            <>
              <h3>还没连起来</h3>
              {info.gaps.orphans.slice(0, 5).map((a) => (
                <Action label={a.title} key={a.id} onClick={() => select(a.id)} />
              ))}
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
