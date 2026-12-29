import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ClipboardPaste,
  ImagePlus,
  Link2,
  LoaderCircle,
  ScanText,
  X,
} from 'lucide-react';
import { api, media } from '@/lib/api';
import { editableContent } from '@/lib/articleImages';
import { sanitizeTagText, useLibrary } from '@/lib/library';
import type { ArticleDetail, Capture } from '@/lib/types';
import { extractUrl, isPureUrl } from '@/lib/url';
import { Choice, Field, Sheet, Toggle } from './Common';

function suggestedTitle(text: string, url: string, subject = '') {
  if (subject && !extractUrl(subject)) return subject.slice(0, 180);
  if (!url || isPureUrl(text)) return '';
  const prefix = text
    .slice(0, text.indexOf(url))
    .trim()
    .replace(/^\d+\s+.{1,24}?发布了一篇小红书笔记，快来看吧[!！]?\s*/, '');
  const clipped = prefix
    .split(/\n|复制后打开|点击链接|打开小红书|快来看吧|戳链接/)[0]
    .replace(/^[【「]/, '')
    .replace(/[」】\-，,：!！\s]+$/, '')
    .replace(/\s*\|\s*小红书$/, '')
    .trim();
  return clipped.length >= 2 && clipped.length < 128 ? clipped : '';
}

export default function AddContentModal({
  initial,
  close,
}: {
  initial: Capture;
  close: (images: string[]) => void;
}) {
  const { config, toast, error, ask, topics, update, read, refresh, tab } = useLibrary();
  const edit = initial.edit;
  const text = initial.text || '';
  const [mode, setMode] = useState<string>(
    initial.mode ||
      (extractUrl(text) || edit?.url
        ? 'link'
        : initial.images?.length
          ? 'image'
          : text || edit
            ? 'note'
            : 'link')
  );
  const [urlInput, setUrlInput] = useState(mode === 'link' ? text : '');
  const url = edit?.url || (mode === 'link' ? extractUrl(urlInput) || '' : '');
  const suggested = useMemo(
    () => suggestedTitle(urlInput, url, initial.title),
    [urlInput, url, initial.title]
  );
  const [title, setTitle] = useState(edit?.title ?? (mode !== 'link' ? initial.title || '' : ''));
  const [author, setAuthor] = useState(edit?.author || '');
  const original = useMemo(() => edit && editableContent(edit), [edit]);
  const [body, setBody] = useState(original?.text ?? (mode === 'link' ? '' : text));
  const [tags, setTags] = useState(edit?.manual_tags.join('，') || '');
  const [thought, setThought] = useState(edit?.reflection || '');
  const [images, setImages] = useState(edit?.images || initial.images || []);
  const drafts = useRef(new Set(images));
  const finish = () => close([...drafts.current]);
  const [hidden, hide] = useState(edit?.hidden_tags || []);
  const [more, expand] = useState(!!edit);
  const [fetch, wantsFetch] = useState(true);
  const [busy, wait] = useState(false);
  const [modified, change] = useState(false);
  const [reading, scan] = useState(false);
  const [recognized, markOcr] = useState(false);
  const dirty = modified || !!(text || initial.images?.length);
  const stop = async () => {
    if (busy) return;
    if (
      !dirty ||
      (await ask({
        title: '放弃本次编辑？',
        body: '当前未保存的内容将丢失。',
        action: '放弃',
        danger: true,
      }))
    )
      finish();
  };
  const paste = async () => {
    try {
      const clip = await api('paste');
      if (!clip?.trim()) return toast('剪贴板中没有文字');
      if (mode === 'link') {
        setUrlInput(clip);
        if (!extractUrl(clip)) toast('没有找到链接，可以切换为随笔');
      } else setBody((s) => (s ? s + '\n' : '') + clip);
      change(true);
    } catch (e) {
      error(e);
    }
  };
  const pick = async () => {
    if (images.length >= 12) return toast('每篇最多保存 12 张图片');
    wait(true);
    try {
      const added = await api('pickImage');
      if (added?.length) {
        added.forEach((name) => drafts.current.add(name));
        setImages([...new Set([...images, ...added])].slice(0, 12));
        change(true);
        if (added.length + images.length > 12) toast('已保留前 12 张图片');
      }
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  useEffect(() => {
    if (initial.mode === 'image' && !images.length && !edit) void pick();
  }, []);
  const recognize = async () => {
    if (!images.length || busy) return;
    wait(true);
    scan(true);
    try {
      const result = await api('ocr', { images });
      if (!body.includes(result.text)) setBody((v) => (v.trim() ? v.trim() + '\n\n' : '') + result.text);
      change(true);
      markOcr(true);
      if (mode === 'link') expand(true);
      toast('已在本机识别 ' + result.pages + ' 张，请核对文字');
    } catch (e) {
      error(e);
    } finally {
      wait(false);
      scan(false);
    }
  };
  const submit = async () => {
    if (busy) return;
    if (mode === 'link' && !url) return toast('请粘贴包含 http 或 https 网址的内容');
    if (!body.trim() && !images.length && !title.trim() && !url) return toast('请先添加一些内容');
    if (edit && !title.trim()) return toast('请填写标题');
    const manual_tags = sanitizeTagText(tags);
    if (manual_tags.length > 12 || manual_tags.some((t) => t.length > 28))
      return toast('最多 12 个标签，每个不超过 28 字');
    const content = original ? original.restore(body, images) : body;
    if (content.length > 240000) return toast('正文过长，请控制在 24 万字以内');
    const draft = {
      title: title.trim() || suggested,
      author,
      clean_content: content,
      manual_tags,
      reflection: thought,
      images,
      hidden_tags: hidden,
    };
    wait(true);
    try {
      if (edit) {
        const data = Object.fromEntries(
          Object.entries(draft).filter(
            ([k, v]) => JSON.stringify(edit[k as keyof ArticleDetail]) !== JSON.stringify(v)
          )
        );
        if (
          (edit.summary || edit.ai_status === 'pending') &&
          ('title' in data || 'clean_content' in data || 'images' in data)
        ) {
          if (
            !(await ask({
              title: '更新原文？',
              body: '修改标题、正文或图片会清除旧的模型整理结果。保存后可重新整理。',
              action: '保存修改',
            }))
          )
            return;
        }
        await update(edit.id, data);
        finish();
        toast('修改已保存');
      } else {
        const data = {
          ...draft,
          url,
          fetch,
          content_origin: mode,
          suggested_title: !title.trim() && !!suggested,
        };
        const result = await api('save', data);
        if (result.duplicate) {
          const annotated = !!(
            thought.trim() ||
            images.length ||
            manual_tags.length ||
            body.trim() ||
            author.trim() ||
            title.trim()
          );
          if (annotated) {
            const changed = body.trim() || images.length || title.trim();
            const warning = changed ? '修改正文、图片或标题后，旧的模型摘要需要重新生成。' : '';
            if (
              !(await ask({
                title: '已经收藏过这篇内容',
                body: '合并会追加新文字、标签和图片，保留原想法。手填的标题和作者会覆盖原值。' + warning,
                action: '合并保存',
              }))
            )
              return;
            await api('merge', { id: result.id, data });
          }
          await refresh();
          finish();
          read(result.id);
          toast(annotated ? '已合并到原收藏' : '已收藏过，已为你打开原记录');
        } else {
          await refresh();
          finish();
          tab('home');
          toast(
            url && fetch && !body.trim() && config.offline
              ? '链接已保存，退出离线模式后读取'
              : '已保存到手机'
          );
        }
      }
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  const changeMode = (value: string) => {
    if (value === 'note' && urlInput && !url && !body) {
      setBody(urlInput);
      setUrlInput('');
    }
    setMode(value);
  };
  const manual = sanitizeTagText(tags);
  const suggestions = topics.filter(([name]) => !manual.includes(name)).slice(0, 6);
  const pictures = (
    <>
      <div className="attachments">
        {images.map((name) => (
          <div key={name}>
            <img src={media(name)} alt="待保存的图片" />
            <button
              aria-label="移除图片"
              onClick={() => {
                setImages(images.filter((n) => n !== name));
                change(true);
              }}
            >
              <X size={15} />
            </button>
          </div>
        ))}
        {images.length < 12 && (
          <button className="pick" onClick={pick} disabled={busy}>
            <ImagePlus size={20} />
            {images.length ? '继续添加' : '选择图片'}
          </button>
        )}
      </div>
      {images.length > 0 && (
        <div className="ocr-actions">
          <button className="text-button" onClick={recognize} disabled={busy}>
            {reading ? <LoaderCircle size={17} className="spin" /> : <ScanText size={17} />}
            {reading ? '正在本机识别…' : '从图片提取文字'}
          </button>
          <small>{recognized ? '已追加，可编辑' : '离线可用'}</small>
        </div>
      )}
    </>
  );
  return (
    <Sheet
      title={edit ? '编辑收藏' : '添加灵感'}
      close={stop}
      tall={!!edit}
      footer={
        <button className="primary full" disabled={busy} onClick={submit}>
          {busy ? <LoaderCircle className="spin" size={18} /> : <Check size={18} />}
          {edit ? '保存修改' : '保存到手机'}
        </button>
      }
    >
      <fieldset className="editor" disabled={busy} onChange={() => change(true)}>
        {!edit && (
          <Choice
            label="收藏方式"
            value={mode}
            set={changeMode}
            options={[
              ['link', '链接'],
              ['note', '随笔'],
              ['image', '图片'],
            ]}
          />
        )}
        {!edit && mode === 'link' && (
          <>
            <div className="url-box">
              <textarea
                rows={3}
                aria-label="链接或分享文案"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => setUrlInput(e.target.value)}
                value={urlInput}
                placeholder="粘贴文章链接，或含链接的分享文案…"
              />
              <div>
                <span>
                  {url && (
                    <>
                      <Link2 size={14} />
                      {url.replace(/^https?:\/\//i, '').split('/')[0]}
                    </>
                  )}
                </span>
                <button className="text-button" onClick={paste}>
                  <ClipboardPaste size={15} />
                  粘贴
                </button>
              </div>
            </div>
            {url && !body.trim() && (
              <div className="toggle-line">
                <span>{config.offline ? '退出离线模式后读取原文' : '自动读取公开网页'}</span>
                <Toggle label="自动读取原文" checked={fetch} onChange={wantsFetch} />
              </div>
            )}
          </>
        )}
        {mode === 'image' && pictures}
        <Field label="标题" info={edit ? '' : '选填'}>
          <input
            maxLength={260}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={suggested || (mode === 'link' ? '默认使用文章标题' : '自动从内容中提取')}
          />
        </Field>
        {(mode !== 'link' || edit) && (
          <Field label={edit?.url ? '正文' : mode === 'image' ? '图片文字' : '随笔内容'}>
            <textarea
              rows={edit ? 9 : mode === 'note' ? 5 : 3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={240000}
              placeholder={edit?.url ? '粘贴正文，方便离线阅读' : '写下此刻的灵感…'}
            />
          </Field>
        )}
        {mode === 'note' && !edit && !body && (
          <button className="text-button paste-note" onClick={paste}>
            <ClipboardPaste size={15} />
            粘贴文字
          </button>
        )}
        <Field label="我的标签" info="用逗号分隔">
          <input value={tags} placeholder="例如 阅读，设计" onChange={(e) => setTags(e.target.value)} />
        </Field>
        {suggestions.length > 0 && (
          <div className="tags suggested">
            {suggestions.map(([s]) => (
              <button
                key={s}
                className="tag"
                onClick={() => {
                  setTags([...manual, s].join('，'));
                  change(true);
                }}
              >
                <span>+ {s}</span>
              </button>
            ))}
          </div>
        )}
        {edit && !!edit.suggested_tags?.length && (
          <div className="machine-tags">
            <span>
              自动标签 <small>轻触可隐藏或恢复</small>
            </span>
            <div className="tags">
              {edit.suggested_tags
                .filter((t) => !manual.includes(t))
                .map((tag) => (
                  <button
                    key={tag}
                    className="tag"
                    aria-pressed={!hidden.includes(tag)}
                    onClick={() => {
                      hide((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
                      change(true);
                    }}
                  >
                    <span>
                      {tag} {hidden.includes(tag) ? '＋' : '×'}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        )}
        {!edit && (
          <button className="disclosure" aria-expanded={more} onClick={() => expand(!more)}>
            {mode === 'link' ? '补充正文、图片和想法' : '我的想法'}
            <ChevronDown size={16} />
          </button>
        )}
        {more && (
          <>
            {mode === 'link' && !edit && (
              <Field label="文章正文" info="填写后跳过网页读取">
                <textarea
                  maxLength={240000}
                  rows={5}
                  placeholder="无法打开原文时，可以粘贴正文"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </Field>
            )}
            {mode !== 'image' && pictures}
            <Field label="我的想法">
              <textarea
                maxLength={30000}
                value={thought}
                rows={3}
                onChange={(e) => setThought(e.target.value)}
                placeholder="为什么想留下这篇？"
              />
            </Field>
            {mode === 'link' && (
              <Field label="作者">
                <input value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={90} />
              </Field>
            )}
          </>
        )}
        {!edit && config.autoAi && !config.offline && !!(body.trim() || (url && fetch)) && (
          <p className="hint">已开启自动整理，正文会发送到你配置的模型。图片需另行确认。</p>
        )}
      </fieldset>
    </Sheet>
  );
}
