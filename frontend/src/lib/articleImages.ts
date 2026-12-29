import type { ArticleDetail } from './types';

const localImage = /!\[(配图|行内公式|独立公式)\]\(media\/([a-f0-9]{64}\.jpg)\)/g;

// Download order can differ from reading order after a refresh or a manual attachment.
export function photoLayout({ clean_content, images }: ArticleDetail) {
  const attached = new Set(images);
  const figures = new Set<string>();
  for (const [, label, name] of clean_content.matchAll(localImage)) {
    attached.delete(name);
    if (label === '配图' && images.includes(name)) figures.add(name);
  }
  return { photos: [...figures, ...attached], attachments: [...attached] };
}

// Show short, movable labels when editing or copying. Only expand labels we
// actually created, using the original filename even if an earlier photo was removed.
export function editableContent({ clean_content, images }: ArticleDetail) {
  const labels = new Map<string, { label: string; name: string }>();
  const text = clean_content.replace(localImage, (markup, kind, name) => {
    const existing = labels.get(markup);
    if (existing) return existing.label;
    const index = images.indexOf(name);
    if (index < 0) return '〔图片未保存〕';
    let label = '〔' + kind + ' ' + (index + 1) + '〕';
    // A pasted caption can already contain the same literal label.
    while (clean_content.includes(label)) label = '〔' + label + '〕';
    labels.set(markup, { label, name });
    return label;
  });
  return {
    text,
    restore(body: string, retained: string[]) {
      if (body === text && images.every((name) => retained.includes(name))) return clean_content;
      for (const [markup, { label, name }] of labels) {
        body = body.replaceAll(label, retained.includes(name) ? markup : '');
      }
      return body;
    },
  };
}
