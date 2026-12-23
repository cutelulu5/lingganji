import { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Bell,
  Check,
  CloudOff,
  Eye,
  EyeOff,
  FileText,
  HardDrive,
  LoaderCircle,
  LockKeyhole,
  Palette,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { api, message } from '@/lib/api';
import { useLibrary } from '@/lib/library';
import { Action, Choice, Field, Header, IconButton, Loading, Toggle } from '@/components/Common';
import { useTheme } from '@/components/ThemeProvider';
import type { Theme } from '@/components/ThemeProvider';

export default function Settings() {
  const { config, configure, go, items, edges, topics, error, ask, refresh } = useLibrary();
  const { theme, setTheme } = useTheme();
  const [busy, wait] = useState(false);
  const [result, report] = useState('');
  const change = async (op: 'offline' | 'reminder', enabled: boolean) => {
    if (busy) return;
    if (op === 'offline' && !enabled) {
      const n = items.filter((a) => a.fetch_status === 'pending' || a.ai_status === 'pending').length;
      if (
        n &&
        !(await ask({
          title: '恢复联网？',
          body: n + ' 篇收藏正在等待。恢复后会继续读取原文或执行已授权的模型请求。',
          action: '恢复',
        }))
      )
        return;
    }
    wait(true);
    try {
      configure(await api(op, { enabled }));
      await refresh();
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  const document = async (mode: 'import' | 'export') => {
    if (busy) return;
    if (
      !(await ask(
        mode === 'export'
          ? {
              title: '导出本地备份？',
              body: 'ZIP 包含未加密的正文、图片、想法和关联。请存到可信位置。模型配置和密钥不会导出。',
              action: '选择位置',
            }
          : {
              title: '从备份合并收藏？',
              body: '请选择灵感迹导出的 ZIP。已有收藏不会被覆盖，相同的链接或记录会跳过。',
              action: '选择备份',
            }
      ))
    )
      return;
    wait(true);
    report('');
    try {
      if (mode === 'export') {
        const result = await api(mode);
        if (result) report('已导出 ' + result.articles + ' 篇收藏、' + result.images + ' 张图片。');
      } else {
        const result = await api(mode);
        if (result) {
          await refresh();
          report('已导入 ' + result.added + ' 篇，跳过 ' + result.skipped + ' 篇。');
        }
      }
    } catch (e) {
      error(e);
    } finally {
      wait(false);
    }
  };
  return (
    <>
      <Header title="设置" />
      <div className="scroll settings">
        <div className="local-info">
          <HardDrive size={22} />
          <div>
            <b>保存在这台手机</b>
            <p>
              {items.length} 篇收藏 · {topics.length} 个主题 · {edges.length} 条关联
            </p>
          </div>
        </div>
        <h3 className="minor">网络与整理</h3>
        <div className="action-list">
          <Action
            label="离线模式"
            icon={CloudOff}
            description="暂停网页读取和模型请求，本地功能照常使用"
            end={
              <Toggle
                label="离线模式"
                checked={config.offline}
                onChange={(v) => change('offline', v)}
                disabled={busy}
              />
            }
          />
          <Action
            label="模型设置"
            icon={Sparkles}
            description={
              config.base
                ? config.model + (config.autoAi ? ' · 自动整理' : ' · 手动整理')
                : '可选 · OpenAI 兼容接口'
            }
            onClick={() => go({ page: 'model' })}
          />
        </div>
        <h3 className="minor">阅读与回顾</h3>
        <div className="action-list">
          <Action
            label="每周回顾提醒"
            description={
              config.reminder && !config.notifications
                ? '请在系统设置中允许通知'
                : '每周日晚上 8 点左右提醒一次'
            }
            icon={Bell}
            end={
              <Toggle
                label="每周回顾提醒"
                checked={config.reminder}
                onChange={(v) => change('reminder', v)}
                disabled={busy}
              />
            }
          />
          <div className="theme-row">
            <Palette size={20} />
            <span>外观</span>
            <Choice
              label="外观"
              value={theme}
              set={(v) => setTheme(v as Theme)}
              options={[
                ['system', '跟随系统'],
                ['light', '浅色'],
                ['dark', '深色'],
              ]}
              stretch={false}
            />
          </div>
        </div>
        <h3 className="minor">本地数据</h3>
        <div className="action-list">
          <Action
            label="导出备份"
            icon={ArrowUpFromLine}
            onClick={() => document('export')}
            disabled={busy}
          />
          <Action
            label="导入备份"
            icon={ArrowDownToLine}
            onClick={() => document('import')}
            disabled={busy}
          />
        </div>
        {busy ? (
          <Loading text="正在处理" />
        ) : (
          result && (
            <div className="result" role="status">
              <Check size={16} />
              {result}
            </div>
          )
        )}
        <p className="hint">卸载应用会清除本机收藏。换手机或卸载前，请先导出备份。</p>
        <h3 className="minor">关于</h3>
        <div className="action-list">
          <Action
            label="开源许可"
            icon={FileText}
            description={'灵感迹 ' + config.version + ' · 基于 Trove AI'}
            onClick={() => go({ page: 'licenses' })}
          />
        </div>
      </div>
    </>
  );
}

export function Model() {
  const { config, configure, ask, toast, back, refresh } = useLibrary();
  const [base, setBase] = useState(config.base);
  const [model, setModel] = useState(config.model);
  const [key, secret] = useState('');
  const [clearKey, noKey] = useState(false);
  const [reveal, show] = useState(false);
  const [autoAi, automatic] = useState(config.autoAi);
  const [busy, wait] = useState('');
  const [result, report] = useState('');
  const [ok, success] = useState(false);
  const apply = async (kind: 'saveModel' | 'testModel' | 'clearModel') => {
    if (busy) return;
    if (
      kind === 'clearModel' &&
      !(await ask({
        title: '清除模型配置？',
        body: '将删除地址、模型名和已存密钥，停止等待中的模型任务。已保存的摘要不会删除。',
        action: '清除',
        danger: true,
      }))
    )
      return;
    if (kind !== 'clearModel' && (!base.trim() || !model.trim())) {
      success(false);
      report('请填写接口地址和模型名称');
      return;
    }
    if (
      kind === 'saveModel' &&
      autoAi &&
      (!config.autoAi || config.base !== base) &&
      !(await ask({
        title: '允许自动整理新收藏？',
        body: '有正文的新收藏会发送至你填写的接口。为建立关联，还会附上最多 10 篇旧收藏的标题、摘要和主题。不会自动上传图片。',
        action: '允许并保存',
      }))
    )
      return;
    wait(kind);
    report('');
    try {
      const args = {
        base: base.trim(),
        model: model.trim(),
        key: clearKey ? '' : key.trim(),
        clearKey,
        autoAi,
      };
      if (kind === 'testModel') {
        await api(kind, args);
        report('连接成功，模型已响应。');
        success(true);
      } else {
        configure(await api(kind, args));
        secret('');
        await refresh();
        back();
        toast(kind === 'saveModel' ? '模型设置已保存' : '模型配置已清除');
      }
    } catch (e) {
      report(message(e));
      success(false);
    } finally {
      wait('');
    }
  };
  return (
    <>
      <Header title="模型设置" />
      <div className="scroll model">
        <p className="intro">按需启用摘要、要点和关联分析。手机直接访问你填写的 OpenAI 兼容接口。</p>
        {config.offline && (
          <div className="notice-line">
            <WifiOff size={17} />
            离线模式下只能保存配置。
          </div>
        )}
        <div className="editor" onChange={() => report('')}>
          <Field label="接口地址" info="Base URL">
            <input
              type="url"
              placeholder="https://api.openai.com/v1"
              value={base}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => setBase(e.target.value)}
              maxLength={1200}
            />
          </Field>
          <p className="hint">
            使用 Chat Completions。外部地址需使用 HTTPS，也支持手机本机的 127.0.0.1 接口。
          </p>
          <Field label="模型名称">
            <input
              value={model}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              placeholder="填写服务提供的模型 ID"
              onChange={(e) => setModel(e.target.value)}
              maxLength={160}
            />
          </Field>
          {!clearKey && (
            <div className="secret">
              <Field label="API 密钥">
                <input
                  type={reveal ? 'text' : 'password'}
                  value={key}
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  maxLength={4096}
                  placeholder={config.hasKey ? '已保存，留空沿用原密钥' : '输入密钥'}
                  onChange={(e) => secret(e.target.value)}
                />
              </Field>
              <IconButton
                label={reveal ? '隐藏密钥' : '显示密钥'}
                icon={reveal ? EyeOff : Eye}
                size={19}
                onClick={() => show(!reveal)}
              />
            </div>
          )}
          <div className="toggle-line">
            <span>接口无需密钥</span>
            <Toggle
              checked={clearKey}
              label="接口无需密钥"
              onChange={(v) => {
                noKey(v);
                report('');
              }}
            />
          </div>
          <div className="action-list">
            <Action
              label="自动整理新收藏"
              description="新收藏有正文时发送给此模型。图片需要单独确认。"
              icon={Sparkles}
              end={<Toggle checked={autoAi} label="自动整理新收藏" onChange={automatic} />}
            />
          </div>
          <div className="privacy">
            <LockKeyhole size={15} />
            <p>密钥保存在这台手机上，受 Android Keystore 保护。测试只发送一条简短消息。</p>
          </div>
        </div>
        {config.base && (
          <button className="text-button danger" disabled={!!busy} onClick={() => apply('clearModel')}>
            <Trash2 size={15} />
            清除模型配置
          </button>
        )}
      </div>
      <div className="fixed-footer">
        {result && (
          <div role="status" className={'result' + (ok ? '' : ' danger')}>
            {ok && <ShieldCheck size={17} />}
            {result}
          </div>
        )}
        <div className="button-row">
          <button className="quiet" disabled={!!busy || config.offline} onClick={() => apply('testModel')}>
            {busy === 'testModel' ? (
              <>
                <LoaderCircle className="spin" size={16} />
                测试中
              </>
            ) : (
              '测试连接'
            )}
          </button>
          <button className="primary" disabled={!!busy} onClick={() => apply('saveModel')}>
            保存设置
          </button>
        </div>
      </div>
    </>
  );
}

export function Licenses() {
  const [licenses, set] = useState('');
  useEffect(() => {
    api('licenses')
      .then(set)
      .catch((e) => set(message(e)));
  }, []);
  return (
    <>
      <Header title="开源许可" />
      <div className="scroll licenses">{licenses ? <pre>{licenses}</pre> : <Loading />}</div>
    </>
  );
}
