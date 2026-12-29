// Packaged WebView <-> Android. No HTTP endpoint, listener or remote assets.
import type { ArticleDetail, DeviceConfig, GraphInsights, Incoming, Review, Snapshot } from './types';

type Outputs = {
  config: DeviceConfig;
  saveModel: DeviceConfig;
  clearModel: DeviceConfig;
  offline: DeviceConfig;
  reminder: DeviceConfig;
  testModel: true;
  ready: true;
  theme: true;
  licenses: string;
  paste: string;
  copy: true;
  open: true;
  browse: true;
  share: true;
  pickImage: string[] | null;
  ocr: { text: string; pages: number };
  export: { articles: number; images: number } | null;
  import: { added: number; skipped: number } | null;
  snapshot: Snapshot;
  article: ArticleDetail;
  update: ArticleDetail;
  save: { id: string; duplicate: boolean };
  merge: ArticleDetail;
  releaseImages: true;
  job: true;
  delete: true;
  link: true;
  unlink: true;
  search: string[];
  insights: GraphInsights;
  review: Review;
};
export type NativeEvent = { type: 'changed' | 'review' } | { type: 'incoming'; data: Incoming };
declare global {
  interface Window {
    Lingganji?: { postMessage: (s: string) => void; onmessage?: (e: MessageEvent<string>) => void };
    onNativeEvent?: (event: NativeEvent) => void;
    onAndroidBack?: () => boolean;
  }
}
let sequence = 0;
type Waiting = {
  parts: string[];
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: number;
};
const pending = new Map<number, Waiting>();
if (window.Lingganji)
  window.Lingganji.onmessage = (event) => {
    const { id, part, last } = JSON.parse(event.data);
    const job = pending.get(id);
    if (!job) return;
    job.parts.push(part);
    if (!last) return;
    pending.delete(id);
    clearTimeout(job.timer);
    try {
      const res = JSON.parse(job.parts.join(''));
      if (res.ok) job.resolve(res.data ?? null);
      else job.reject(new Error(res.error || '操作未完成'));
    } catch {
      job.reject(new Error('无法读取返回内容，请重试'));
    }
  };

export function api<K extends keyof Outputs>(op: K, args: object = {}): Promise<Outputs[K]> {
  return new Promise((resolve, reject) => {
    if (!window.Lingganji) {
      reject(new Error('请在 Android 手机上安装并打开灵感迹'));
      return;
    }
    const id = ++sequence;
    const timer = window.setTimeout(
      () => {
        if (pending.delete(id)) reject(new Error('等待超时，请重试'));
      },
      ['pickImage', 'export', 'import', 'reminder', 'ocr'].includes(op) ? 1800000 : 180000
    );
    pending.set(id, { parts: [], resolve, reject, timer });
    try {
      window.Lingganji.postMessage(JSON.stringify({ id, op, args }));
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e);
    }
  });
}

export function message(e: unknown) {
  return e instanceof Error ? e.message : '操作未完成，请重试';
}
export const preferences = window.localStorage;
export const media = (id: string) => '/media/' + encodeURIComponent(id);
