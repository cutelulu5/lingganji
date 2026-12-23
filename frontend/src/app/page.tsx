import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChartNoAxesCombined, Network, Plus, Route as Trail } from 'lucide-react';
import { api, message } from '@/lib/api';
import { Library, backHandlers, organize } from '@/lib/library';
import type { Question, Store } from '@/lib/library';
import type { ArticleDetail, Capture, DeviceConfig, Route, Snapshot, Tab } from '@/lib/types';
import AddContentModal from '@/components/AddContentModal';
import { Brand, Loading } from '@/components/Common';
import ReviewSettings from '@/components/ReviewSettings';
import LibraryPage, { SearchPage } from './library/page';
import Threads, { Topic } from './threads/page';
import GraphPage from './graph/page';
import Reader from './read/[id]/page';
import Settings, { Model, Licenses } from './settings/page';

const tabs = [
  ['home', '收藏', BookOpen],
  ['threads', '线索', Trail],
  ['graph', '图谱', Network],
  ['review', '回顾', ChartNoAxesCombined],
] as const;
const empty: Snapshot = { items: [], edges: [] };
type Prompt = Question & { resolve: (yes: boolean) => void };
export default function App() {
  const [config, configure] = useState<DeviceConfig>();
  const [data, setData] = useState<Snapshot>(empty);
  const [active, select] = useState<Tab>('home');
  const [tabVersion, resetTab] = useState(0);
  const [stack, setStack] = useState<(Route & { key: number })[]>([]);
  const [inbox, setInbox] = useState<(Capture & { serial: number })[]>([]);
  const [startup, setStartup] = useState('');
  const [notice, notify] = useState('');
  const [prompt, confirm] = useState<Prompt>();
  const timeout = useRef<number>();
  const sequence = useRef(0);
  const revision = useRef(0);
  const ready = useRef(false);
  const toast = useCallback((text: string) => {
    clearTimeout(timeout.current);
    notify(text);
    timeout.current = window.setTimeout(() => notify(''), 2600);
  }, []);
  const error = useCallback((e: unknown) => toast(message(e)), [toast]);
  const ask = useCallback(
    (p: Question) => new Promise<boolean>((resolve) => confirm({ ...p, resolve })),
    []
  );
  const answer = (yes: boolean) => {
    prompt?.resolve(yes);
    confirm(undefined);
  };
  const refresh = useCallback(async () => {
    const seq = ++revision.current;
    const snap = await api('snapshot');
    if (seq === revision.current) {
      setData(snap);
      if (snap.redirects && Object.keys(snap.redirects).length)
        setStack((routes) =>
          routes.map((r) =>
            (r.page === 'read' || r.page === 'network') && snap.redirects?.[r.id]
              ? { ...r, id: snap.redirects[r.id] }
              : r
          )
        );
    }
  }, []);
  const update = useCallback(
    async (id: string, data: Partial<ArticleDetail>) => {
      const updated = await api('update', { id, data });
      await refresh();
      return updated;
    },
    [refresh]
  );
  const tab = useCallback((key: Tab) => {
    select(key);
    resetTab((v) => v + 1);
    setStack([]);
  }, []);
  const back = useCallback(() => setStack((s) => s.slice(0, -1)), []);
  const go = useCallback((route: Route) => {
    const key = ++sequence.current;
    setStack((s) => [...s.slice(-11), { ...route, key }]);
  }, []);
  const read = useCallback((id: string) => go({ page: 'read', id }), [go]);
  const capture = useCallback(
    (args: Capture = {}) => setInbox((q) => [...q, { ...args, serial: ++sequence.current }]),
    []
  );
  const groups = useMemo(() => organize(data), [data]);
  useEffect(() => {
    const reload = () => Promise.all([api('config'), refresh()]).then(([c]) => configure(c));
    window.onNativeEvent = (e) => {
      if (e.type === 'incoming') capture(e.data);
      if (e.type === 'review') tab('review');
      if (e.type === 'changed' && ready.current) void reload().catch(error);
    };
    void reload()
      .then(() => {
        ready.current = true;
        return api('ready');
      })
      .catch((e) => setStartup(message(e)));
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') window.onAndroidBack?.();
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      delete window.onNativeEvent;
    };
  }, []);
  window.onAndroidBack = () => {
    if (prompt) answer(false);
    else if (backHandlers.length) backHandlers[backHandlers.length - 1]();
    else if (stack.length) back();
    else if (active !== 'home') tab('home');
    else return false;
    return true;
  };
  if (!config || startup)
    return (
      <div className="startup">
        <Brand />
        <h1 className="logotype">灵感迹</h1>
        {startup ? (
          <>
            <p>{startup}</p>
            <button className="primary" onClick={() => location.reload()}>
              重试
            </button>
          </>
        ) : (
          <Loading text="正在打开本地收藏" />
        )}
      </div>
    );
  const store: Store = {
    ...data,
    ...groups,
    config,
    refresh,
    configure,
    update,
    read,
    go,
    tab,
    back,
    capture,
    toast,
    error,
    ask,
  };
  return (
    <Library.Provider value={store}>
      <main id="phone">
        <section className="base" aria-hidden={stack.length > 0}>
          <div className="tab-page" key={active + tabVersion}>
            {active === 'home' ? (
              <LibraryPage />
            ) : active === 'threads' ? (
              <Threads />
            ) : active === 'graph' ? (
              <GraphPage />
            ) : (
              <ReviewSettings />
            )}
          </div>
          <nav className="bottom-bar" aria-label="主导航">
            {tabs.map(([id, label, Icon]) => (
              <button
                type="button"
                key={id}
                aria-current={active === id ? 'page' : undefined}
                onClick={() => {
                  if (active === id)
                    document.querySelector('.tab-page .scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
                  else tab(id);
                }}
              >
                <Icon size={22} />
                {label}
              </button>
            ))}
            <button type="button" className="add-button" aria-label="添加灵感" onClick={() => capture()}>
              <Plus size={27} />
            </button>
          </nav>
        </section>
        {stack.map((r, i) => (
          <section key={r.key} className="screen" aria-hidden={i !== stack.length - 1}>
            {r.page === 'read' ? (
              <Reader id={r.id} />
            ) : r.page === 'settings' ? (
              <Settings />
            ) : r.page === 'search' ? (
              <SearchPage />
            ) : r.page === 'tag' ? (
              <Topic tag={r.tag} title={r.title} within={r.within} />
            ) : r.page === 'network' ? (
              <GraphPage focus={r.id} />
            ) : r.page === 'model' ? (
              <Model />
            ) : (
              <Licenses />
            )}
          </section>
        ))}
        {!!inbox.length && (
          <AddContentModal
            key={inbox[0].serial}
            initial={inbox[0]}
            close={(names) => {
              const keep = new Set(inbox.slice(1).flatMap((entry) => entry.images || []));
              const release = names.filter((name) => !keep.has(name));
              for (let i = 0; i < release.length; i += 12)
                void api('releaseImages', { images: release.slice(i, i + 12) }).catch(error);
              setInbox((q) => q.slice(1));
            }}
          />
        )}
        {prompt && (
          <div
            className="overlay confirm-wrap"
            onClick={(e) => {
              if (e.target === e.currentTarget) answer(false);
            }}
          >
            <div className="confirm" role="alertdialog" aria-modal="true" aria-label={prompt.title}>
              <h2>{prompt.title}</h2>
              <p>{prompt.body}</p>
              <div className="button-row">
                <button className="quiet" onClick={() => answer(false)}>
                  取消
                </button>
                <button className={'primary ' + (prompt.danger ? 'red' : '')} onClick={() => answer(true)}>
                  {prompt.action || '继续'}
                </button>
              </div>
            </div>
          </div>
        )}
        {notice && (
          <div role="status" className="toast">
            {notice}
          </div>
        )}
      </main>
    </Library.Provider>
  );
}
