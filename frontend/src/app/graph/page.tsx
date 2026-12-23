import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
} from 'd3-force';
import type { SimulationLinkDatum } from 'd3-force';
import {
  ArrowUpRight,
  ChevronRight,
  Focus,
  List,
  Minus,
  Network,
  Plus,
  Route,
  Scan,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { otherEnd, useLibrary } from '@/lib/library';
import type { Article, GraphNode, KnowledgeEdge } from '@/lib/types';
import InsightsPanel from '@/components/InsightsPanel';
import { Action, Empty, Finder, Header, IconButton, Sheet } from '@/components/Common';

const TAG_PALETTE = ['#267863', '#c77540', '#6c779e', '#a96e7a', '#769347', '#438597', '#9c7547'];
function hashColor(key: string): string {
  if (!key) return '#aeaeb2';
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return TAG_PALETTE[Math.abs(h) % TAG_PALETTE.length];
}

type Node = GraphNode & { x: number; y: number; degree: number; color: string; r: number; label: string };
type Link = SimulationLinkDatum<Node> & { edge: KnowledgeEdge };
type Point = { x: number; y: number };
type Transform = Point & { k: number };
const limit = 160;
const bound = (k: number) => Math.min(4, Math.max(0.19, k));

function layout(articles: Article[], edges: KnowledgeEdge[], width: number, height: number) {
  const degree = new Map<string, number>();
  for (const e of edges) for (const p of [e.source, e.target]) degree.set(p, (degree.get(p) || 0) + 1);
  const n = articles.length;
  const gap = n <= 8 ? 54 : n < 30 ? 43 : 30;
  const nodes: Node[] = articles.map((a, i) => {
    const size = degree.get(a.id) || 0,
      angle = i * 2.39996;
    const chars = Array.from(a.title);
    const cut = width < 360 ? 6 : n > 16 ? 7 : 8;
    return {
      id: a.id,
      title: a.title,
      tags: a.tags.map((t) => t.name),
      degree: size,
      label: chars.slice(0, cut).join('') + (chars.length > cut ? '…' : ''),
      x: Math.cos(angle) * gap * Math.sqrt(i),
      y: Math.sin(angle) * gap * Math.sqrt(i),
      color: hashColor(a.tags[0]?.name || a.source_platform),
      r: Math.min(17, 8 + Math.sqrt(size) * 2.3),
    };
  });
  const links: Link[] = edges.map((edge) => ({ source: edge.source, target: edge.target, edge }));
  const simulation = forceSimulation<Node>(nodes)
    .force('center', forceCenter(0, 0))
    .force('repel', forceManyBody().strength(n > 70 ? -160 : -310))
    .force(
      'near',
      forceLink<Node, Link>(links)
        .id((d) => d.id)
        .distance(gap * 2.5)
        .strength((d) => 0.25 + 0.25 * d.edge.weight)
    )
    .force('x', forceX<Node>().strength(0.08))
    .force('y', forceY<Node>().strength(0.05))
    .force('space', forceCollide<Node>().radius(gap).iterations(2))
    .stop();
  simulation.tick(n > 70 ? 80 : 140);
  const left = Math.min(...nodes.map((d) => d.x)),
    right = Math.max(...nodes.map((d) => d.x));
  const top = Math.min(...nodes.map((d) => d.y)),
    bottom = Math.max(...nodes.map((d) => d.y));
  // Match the bounds to the actual viewport. Extremely tall phone screens
  // still keep the local neighborhood of each node recognizable.
  const w = Math.max(1, right - left),
    h = Math.max(1, bottom - top);
  const k = Math.max(0.23, Math.min(1.35, (width - 102) / w, (height - 93) / h));
  const expandX = n > 3 ? Math.min(1.92, Math.max(1, (width - 104) / w / k)) : 1;
  const expandY = n > 3 ? Math.min(1.75, Math.max(1, (height - 94) / h / k)) : 1;
  for (const node of nodes) {
    node.x = (node.x - (left + right) / 2) * expandX;
    node.y = (node.y - (top + bottom) / 2) * expandY;
    const sx = node.x * k + width / 2,
      sy = node.y * k + height / 2;
    if (sx > width - 76 && sy > height - 166) node.x -= (sx - (width - 76)) / k;
  }
  return { nodes, links, fit: { k, x: 0, y: -5 } };
}

function MapView({
  articles,
  edges,
  selected,
  select,
}: {
  articles: Article[];
  edges: KnowledgeEdge[];
  selected: string;
  select: (id: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [box, resize] = useState({ w: 340, h: 410 });
  const [pos, move] = useState<Transform>();
  const touch = useRef(new Map<number, Point>());
  const pressed = useRef({ x: 0, y: 0, moved: false, id: '' });
  const scene = useMemo(() => layout(articles, edges, box.w, box.h), [articles, edges, box.w, box.h]);
  const { nodes, links, fit } = scene;
  const p = pos || fit;
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      if (w && h) resize({ w, h });
    });
    ro.observe(container.current!);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    move(undefined);
  }, [scene]);
  const around = new Set([
    selected,
    ...edges
      .filter((e) => e.source === selected || e.target === selected)
      .map((e) => otherEnd(e, selected)),
  ]);
  const zoom = (factor: number) => {
    move((old) => {
      const prev = old || fit;
      const k = bound(prev.k * factor);
      return { x: (prev.x * k) / prev.k, y: (prev.y * k) / prev.k, k };
    });
  };
  const xy = (e: ReactPointerEvent): Point => {
    const rect = container.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left - box.w / 2, y: e.clientY - rect.top - box.h / 2 };
  };
  const down = (e: ReactPointerEvent<SVGSVGElement>) => {
    const spot = xy(e);
    if (!touch.current.size)
      pressed.current = {
        ...spot,
        moved: false,
        id: (e.target as Element).closest('[data-id]')?.getAttribute('data-id') || '',
      };
    else pressed.current.moved = true;
    touch.current.set(e.pointerId, spot);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: ReactPointerEvent) => {
    const old = touch.current.get(e.pointerId);
    if (!old) return;
    const spot = xy(e);
    const second = [...touch.current].find(([key]) => key !== e.pointerId)?.[1];
    if (Math.hypot(spot.x - pressed.current.x, spot.y - pressed.current.y) > 5)
      pressed.current.moved = true;
    touch.current.set(e.pointerId, spot);
    if (!pressed.current.moved) return;
    move((before) => {
      const prev = before || fit;
      if (second) {
        const ratio =
          Math.hypot(spot.x - second.x, spot.y - second.y) /
          Math.max(1, Math.hypot(old.x - second.x, old.y - second.y));
        const k = bound(prev.k * ratio);
        return {
          x: second.x + ((prev.x - second.x) * k) / prev.k,
          y: second.y + ((prev.y - second.y) * k) / prev.k,
          k,
        };
      }
      return { ...prev, x: prev.x + spot.x - old.x, y: prev.y + spot.y - old.y };
    });
  };
  const up = (e: ReactPointerEvent) => {
    touch.current.delete(e.pointerId);
    if (e.type === 'pointerup' && !touch.current.size && !pressed.current.moved) select(pressed.current.id);
  };
  const pt = (d: Node) => ({ x: d.x * p.k + box.w / 2 + p.x, y: d.y * p.k + box.h / 2 + p.y });
  const r = (d: Node) => Math.min(22, Math.max(4, d.r * Math.sqrt(p.k)));
  const sorted = [...nodes].sort(
    (a, b) =>
      Number(b.id === selected) - Number(a.id === selected) ||
      Number(around.has(b.id)) - Number(around.has(a.id)) ||
      b.degree - a.degree
  );
  const labels = new Map<string, Point & { half: number }>();
  const positions = nodes.map((node) => ({ ...pt(node), id: node.id, r: r(node) }));
  for (const d of sorted) {
    const spot = pt(d);
    if (spot.x < 0 || spot.y < 0 || spot.x > box.w || spot.y > box.h) continue;
    if (selected && !around.has(d.id)) continue;
    const half = 3 + Array.from(d.label).reduce((size, c) => size + (c.charCodeAt(0) > 255 ? 6.2 : 3.6), 0);
    const gap = r(d) + 14 + (d.id === selected ? 4 : 0);
    const mid = Math.max(half + 6, Math.min(box.w - half - 6, spot.x));
    const choices = [
      { x: mid, y: spot.y + gap, half },
      { x: mid, y: spot.y - gap, half },
      { x: spot.x + gap - 4 + half, y: spot.y, half },
      { x: spot.x - gap + 4 - half, y: spot.y, half },
    ];
    const pos = choices.find(
      (b) =>
        b.x > half + 2 &&
        b.x < box.w - half - 2 &&
        b.y > 10 &&
        b.y < box.h - 10 &&
        !(b.x + half > box.w - 62 && b.y > box.h - 152) &&
        ![...labels.values()].some(
          (v) => Math.abs(b.x - v.x) < half + v.half + 3 && Math.abs(b.y - v.y) < 20
        ) &&
        !positions.some(
          (v) => v.id !== d.id && Math.abs(v.x - b.x) < half + v.r + 1 && Math.abs(v.y - b.y) < 11 + v.r
        )
    );
    if (pos) labels.set(d.id, pos);
    else if (d.id === selected) labels.set(d.id, choices[0]);
  }
  return (
    <div className="constellation" ref={container}>
      <svg
        width="100%"
        height="100%"
        aria-label="收藏关系图，可拖动和双指缩放"
        onPointerDown={down}
        onPointerMove={drag}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {links.map((l) => {
          const a = pt(l.source as Node);
          const b = pt(l.target as Node);
          const active = selected && (l.edge.source === selected || l.edge.target === selected);
          return (
            <line
              key={l.edge.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={active ? 'active-link' : 'map-link'}
              opacity={selected && !active ? 0.16 : 1}
              strokeWidth={active ? 2 : 1.1}
              strokeDasharray={l.edge.origin === 'manual' ? '4 3' : undefined}
            />
          );
        })}
        {sorted
          .slice()
          .reverse()
          .map((d) => {
            const { x, y } = pt(d),
              focus = d.id === selected;
            const radius = r(d);
            return (
              <g
                key={d.id}
                data-id={d.id}
                role="button"
                aria-label={d.title}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') select(d.id);
                }}
                opacity={!selected || around.has(d.id) ? 1 : 0.25}
              >
                <circle cx={x} cy={y} r={Math.max(22, radius)} fill="transparent" />
                {focus && (
                  <circle cx={x} cy={y} r={radius + 5} fill="none" stroke={d.color} strokeWidth="1.8" />
                )}
                <circle cx={x} cy={y} r={radius} fill={d.color} stroke="var(--card)" strokeWidth="2" />
                {focus && <circle cx={x} cy={y} r="3" fill="white" />}
              </g>
            );
          })}
        {nodes.map((d) => {
          const point = labels.get(d.id);
          return (
            point && (
              <text
                key={d.id}
                data-id={d.id}
                textAnchor="middle"
                x={point.x}
                y={point.y + 4}
                fontWeight={selected === d.id ? 700 : 500}
              >
                {d.label}
              </text>
            )
          );
        })}
      </svg>
      <div className="map-tools">
        <IconButton label="放大图谱" icon={Plus} onClick={() => zoom(1.32)} size={18} />
        <IconButton label="缩小图谱" icon={Minus} onClick={() => zoom(0.76)} size={18} />
        <IconButton label="复位图谱" icon={Scan} onClick={() => move(undefined)} size={18} />
      </div>
    </div>
  );
}

export default function GraphPage({ focus = '' }: { focus?: string }) {
  const { items, edges, byId, connected, read, capture } = useLibrary();
  const [selected, select] = useState(focus);
  const [center, centerOn] = useState(focus);
  const [panel, open] = useState('');
  const [q, search] = useState('');
  const [topic, filter] = useState('');
  const article = byId.get(selected);
  const { visible, links } = useMemo(() => {
    let entries = items;
    if (center && byId.has(center)) {
      const ids = new Set([center, ...(connected.get(center) || []).map((e) => otherEnd(e, center))]);
      entries = [byId.get(center)!, ...items.filter((a) => a.id !== center && ids.has(a.id))];
    } else if (topic) entries = items.filter((a) => a.tags.some((t) => t.name === topic));
    const visible = entries.slice(0, limit);
    const ids = new Set(visible.map((a) => a.id));
    return { visible, links: edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }, [items, edges, topic, center]);
  const close = () => {
    open('');
    search('');
  };
  const focusOn = (id: string) => {
    select(id);
    centerOn(id);
    filter('');
    close();
  };
  const results = items.filter((a) =>
    [a.title, a.summary, ...a.tags.map((t) => t.name)].join(' ').toLowerCase().includes(q.toLowerCase())
  );
  const related = connected.get(selected) || [];
  const title = center ? '局部图谱' : topic ? '主题图谱' : '灵感图谱';
  return (
    <>
      <Header title={title} main={!focus}>
        <IconButton label="查找节点" icon={Search} onClick={() => open('search')} />
        <IconButton label="图谱洞察" icon={Sparkles} onClick={() => open('insight')} />
      </Header>
      {!items.length ? (
        <div className="scroll">
          <Empty
            icon={Network}
            title="让收藏彼此相连"
            text="每篇收藏都是一个节点。有共同主题的文章会自动连线，也可以在阅读页手动添加关联。"
          >
            <button className="primary" onClick={() => capture()}>
              <Plus size={17} />
              添加灵感
            </button>
          </Empty>
        </div>
      ) : (
        <>
          <div className="map-caption">
            <span>
              {!center && !topic && items.length > limit ? '最近 ' : ''}
              {visible.length} 篇 · {links.length} 条关联
            </span>
            {center || topic ? (
              <button onClick={() => focusOn('')}>
                查看全图 <X size={14} />
              </button>
            ) : (
              <button onClick={() => open('search')}>
                <List size={15} />
                全部节点
              </button>
            )}
          </div>
          {!!visible.length && (
            <MapView articles={visible} edges={links} selected={selected} select={select} />
          )}
          <div className="map-panel">
            {article ? (
              <>
                <div className="map-focus">
                  <button onClick={() => read(selected)}>
                    <strong>{article.title}</strong>
                    <ChevronRight size={17} />
                  </button>
                  <IconButton icon={X} label="取消选中" size={17} onClick={() => select('')} />
                </div>
                <div className="focus-row">
                  <button className="text-button" onClick={() => open('links')}>
                    <Route size={15} />
                    {related.length} 篇关联
                  </button>
                  {article.tags[0] && (
                    <button
                      className="tag"
                      onClick={() => {
                        filter(article.tags[0].name);
                        centerOn('');
                      }}
                    >
                      <span>{article.tags[0].name}</span>
                    </button>
                  )}
                  {center !== selected && (
                    <button className="text-button" onClick={() => focusOn(selected)}>
                      <Focus size={15} />
                      聚焦
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="map-hint">
                <p>
                  轻触节点看关联
                  <br />
                  <small>拖动平移 · 双指缩放</small>
                </p>
                <button className="quiet" onClick={() => open('insight')}>
                  <Sparkles size={16} />
                  图谱洞察
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {panel === 'insight' && <InsightsPanel close={close} select={focusOn} />}
      {panel === 'search' && (
        <Sheet title="查找节点" close={close} tall>
          <Finder value={q} set={search} placeholder="搜索所有收藏和标签" />
          {!results.length && <Empty icon={Search} title="没有找到" text="试试其他标题或标签。" />}
          {results.slice(0, 100).map((a) => (
            <Action
              key={a.id}
              label={a.title}
              description={(connected.get(a.id)?.length || 0) + ' 条关联'}
              onClick={() => focusOn(a.id)}
            />
          ))}
          {results.length > 100 && <p className="hint">仅列出前 100 篇，可输入关键词缩小范围。</p>}
        </Sheet>
      )}
      {panel === 'links' && (
        <Sheet title="关联收藏" close={close}>
          {!related.length && (
            <Empty title="还没有关联" icon={Route} text="到阅读页手动关联另一篇收藏。">
              <button
                className="primary"
                onClick={() => {
                  close();
                  read(selected);
                }}
              >
                打开收藏
                <ArrowUpRight size={15} />
              </button>
            </Empty>
          )}
          {related.map((e) => {
            const a = byId.get(otherEnd(e, selected));
            return (
              a && (
                <Action
                  key={e.id}
                  label={a.title}
                  description={e.relation_desc}
                  onClick={() => focusOn(a.id)}
                />
              )
            );
          })}
        </Sheet>
      )}
    </>
  );
}
