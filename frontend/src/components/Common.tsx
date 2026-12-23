import { useEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ChevronLeft,
  LoaderCircle,
  Search,
  Settings2,
  Settings,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useBack, useLibrary } from '@/lib/library';
import { media } from '@/lib/api';

export function IconButton({
  label,
  icon: Icon,
  size = 21,
  className = '',
  ...props
}: { label: string; icon: LucideIcon; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={'icon-button ' + className}
      {...props}
    >
      <Icon size={size} aria-hidden />
    </button>
  );
}
export function Loading({ text = '正在读取' }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <LoaderCircle className="spin" size={21} />
      {text}
    </div>
  );
}
export function Header({
  title,
  children,
  main = false,
  brand = false,
  close,
}: {
  title: string;
  children?: ReactNode;
  main?: boolean;
  brand?: boolean;
  close?: () => void;
}) {
  const { go, back, config } = useLibrary();
  return (
    <header className={'header ' + (main ? 'main-header' : '')}>
      {!main && <IconButton icon={ArrowLeft} label="返回" onClick={close || back} />}
      {brand && <Brand />}
      <h1 className={brand ? 'logotype' : ''}>{title}</h1>
      {main && config.offline && (
        <button className="offline-indicator" onClick={() => go({ page: 'settings' })}>
          离线
        </button>
      )}
      {children}
      {main && !children && (
        <>
          <IconButton icon={Search} label="搜索" onClick={() => go({ page: 'search' })} />
          <IconButton icon={Settings} label="设置" onClick={() => go({ page: 'settings' })} />
        </>
      )}
    </header>
  );
}
export function Brand() {
  return (
    <svg className="brand" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M5 32C0 14 14 8 34 4c4 17-2 28-16 30-4 .6-8-.1-10-1" fill="currentColor" />
      <path
        d="M6 36c0-13 15-10 11-15-1.4-2-3-4 4-7.3"
        stroke="var(--paper)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle cx="25" cy="11.5" r="2.7" fill="#f5c77a" />
    </svg>
  );
}
export function Sheet({
  title,
  children,
  close,
  footer,
  tall = false,
  accent = '',
  className = '',
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  footer?: ReactNode;
  tall?: boolean;
  accent?: string;
  className?: string;
}) {
  useBack(close);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current?.previousElementSibling;
    if (el && !el.hasAttribute('inert')) {
      el.setAttribute('inert', '');
      return () => el.removeAttribute('inert');
    }
  }, []);
  return (
    <div
      ref={root}
      className="overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-label={title}
        aria-modal="true"
        className={'sheet ' + (tall ? 'tall ' : '') + className}
      >
        <div className="grip" />
        <div className="sheet-title">
          <h2>{title}</h2>
          {accent && <small>{accent}</small>}
          <IconButton label="关闭" icon={X} onClick={close} size={19} />
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
      </section>
    </div>
  );
}
export function Empty({
  icon: Icon,
  title,
  text,
  children,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-mark">
        <Icon size={27} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      className="toggle"
      role="switch"
      type="button"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
export function Choice({
  value,
  options,
  set,
  label,
  stretch = true,
}: {
  value: string;
  options: readonly (readonly [string, string])[];
  set: (v: string) => void;
  label: string;
  stretch?: boolean;
}) {
  return (
    <div className={'choice ' + (stretch ? 'wide' : '')} role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button type="button" key={key} aria-pressed={value === key} onClick={() => set(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}
export function Field({ label, info, children }: { label: string; info?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label}
        {info && <small>{info}</small>}
      </span>
      {children}
    </label>
  );
}
export function Finder({
  value,
  set,
  placeholder,
  focus = false,
  filter,
}: {
  value: string;
  set: (q: string) => void;
  placeholder: string;
  focus?: boolean;
  filter?: () => void;
}) {
  return (
    <div className="finder">
      <Search size={18} />
      <input
        type="search"
        autoFocus={focus}
        value={value}
        enterKeyHint="search"
        aria-label={placeholder}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onChange={(e) => set(e.target.value)}
        placeholder={placeholder}
      />
      {value && <IconButton size={17} label="清空搜索" icon={X} onClick={() => set('')} />}
      {filter && <IconButton size={18} label="筛选" icon={Settings2} onClick={filter} />}
    </div>
  );
}
export function Action({
  icon: Icon,
  label,
  description,
  onClick,
  end,
  danger = false,
  disabled = false,
}: {
  icon?: LucideIcon;
  label: string;
  description?: ReactNode;
  onClick?: () => void;
  end?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
}) {
  const body = (
    <>
      {Icon && <Icon size={20} />}
      <span>
        {label}
        {description && <small>{description}</small>}
      </span>
      {end || (onClick && <ChevronRight size={16} />)}
    </>
  );
  const cls = 'action-row' + (danger ? ' danger' : '');
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} disabled={disabled}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
export function SelectRow({
  name,
  active,
  onSelect,
}: {
  name: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button type="button" className="select-row" onClick={onSelect} aria-pressed={active}>
      {name}
      {active && <Check size={19} />}
    </button>
  );
}
export function Gallery({ names, start, close }: { names: string[]; start: number; close: () => void }) {
  useBack(close);
  const [n, set] = useState(start);
  const [zoom, setZoom] = useState(false);
  const show = (index: number) => {
    set(index);
    setZoom(false);
  };
  return (
    <section className="gallery" role="dialog" aria-label="查看图片">
      <div>
        <span>
          {n + 1} / {names.length}
        </span>
        <IconButton label="关闭图片" icon={X} onClick={close} />
      </div>
      <div className={'gallery-scroll' + (zoom ? ' zoom' : '')}>
        <img src={media(names[n])} alt={'图片 ' + (n + 1)} onClick={() => setZoom(!zoom)} />
      </div>
      <div>
        <IconButton label="上一张" icon={ChevronLeft} disabled={!n} onClick={() => show(n - 1)} />
        <span>轻触图片{zoom ? '还原' : '放大'}</span>
        <IconButton
          label="下一张"
          icon={ChevronRight}
          disabled={n === names.length - 1}
          onClick={() => show(n + 1)}
        />
      </div>
    </section>
  );
}
