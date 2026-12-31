import React, { useEffect, useRef, useState } from 'react';
import { ImportModal } from './ImportModal';
import { ProxySettings } from './ProxySettings';
import {
  PALETTES, PALETTE_META, PaletteId, ThemePref,
  setPaletteId, setThemePref, useTheme,
} from '../theme';
import { Check, Cpu, Database, Info, Monitor, Moon, Palette, Settings2, Sun } from 'lucide-react';
import { QueueProgressCard, useQueueProgress, refreshQueueProgress } from './QueueProgress';
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  KeyRound,
  Loader2,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { HealthResponse, SettingsResponse, UpdateState } from '../types';

export type SettingsSection = 'model' | 'appearance' | 'import' | 'updates' | 'about';

const SECTIONS = [
  { id: 'model', label: '模型', icon: Cpu, desc: '配置用于后台整理记忆的 OpenAI 兼容模型。' },
  { id: 'appearance', label: '外观', icon: Palette, desc: '选择喜欢的配色与显示模式，切换后立即生效并自动保存。' },
  { id: 'import', label: '导入', icon: Database, desc: '严格只读扫描本机数据，自动去重与脱敏，并在后台限速整理为长期记忆。' },
  { id: 'updates', label: '版本与更新', icon: ArrowUpCircle, desc: '从 GitHub 获取连连看的新版本与更新说明。' },
  { id: 'about', label: '关于/数据', icon: Info, desc: '查看连连看的本地服务状态与数据信息。' },
] as const;

const MODES: Array<{ id: ThemePref; label: string; icon: typeof Sun }> = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'system', label: '跟随系统', icon: Monitor },
];

const PALETTE_DESCRIPTIONS: Record<PaletteId, string> = {
  a: '清冷灰底，配以靛蓝主色',
  b: '柔和底色，点缀淡紫与薄荷',
  c: '沉静海蓝色调，配以暖珊瑚',
};

function PalettePreview({ id }: { id: PaletteId }) {
  const { mode } = useTheme();
  const t = PALETTES[id][mode];
  const k = t.kinds;
  return (
    <svg className="settings-preview" viewBox="0 0 180 92" aria-hidden="true">
      <rect width="180" height="92" rx="9" fill={t.base} />
      <ellipse cx="35" cy="20" rx="70" ry="48" fill={t.accentA} opacity={t.dark ? .12 : .07} />
      <ellipse cx="150" cy="75" rx="65" ry="45" fill={t.accentB} opacity={t.dark ? .12 : .07} />
      <g fill="none" stroke={t.edge} strokeWidth="1.3">
        <path d="M24 70 L48 44 L88 70 L160 45 L151 26" />
        <path d="M48 44 L35 20 M88 70 L103 45" />
      </g>
      <path d="M48 44 C65 25 83 26 103 45 S132 49 151 26" fill="none" stroke={t.accentA} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="48" cy="44" r="7" fill={t.base} stroke={k.decision.a} strokeWidth="2.5" />
      <circle cx="103" cy="45" r="6" fill={t.base} stroke={k.convention.a} strokeWidth="2.5" />
      <rect x="145" y="20" width="12" height="12" rx="3" fill={t.base} stroke={k.todo.a} strokeWidth="2.3" />
      <path d="M24 65 L30 75 L18 75 Z" fill={t.base} stroke={k.pitfall.a} strokeWidth="2" strokeLinejoin="round" />
      <circle cx="88" cy="71" r="4" fill={t.base} stroke={k.preference.a} strokeWidth="2" />
      <circle cx="160" cy="45" r="3.5" fill={t.base} stroke={k.convention.a} strokeWidth="1.8" />
      <circle cx="34" cy="20" r="3" fill={t.base} stroke={k.decision.a} strokeWidth="1.6" />
      <rect x="114" y="57" width="49" height="11" rx="5.5" fill={t.labelBg} />
      <rect x="120" y="61" width="35" height="3" rx="1.5" fill={t.text3} opacity=".6" />
    </svg>
  );
}

function radioKeys<T extends string>(
  e: React.KeyboardEvent<HTMLDivElement>,
  values: readonly T[],
  current: T,
  select: (v: T) => void,
  vertical = false,
) {
  const i = values.indexOf(current);
  let n = -1;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % values.length;
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') n = (i - 1 + values.length) % values.length;
  else if (e.key === 'Home') n = 0;
  else if (e.key === 'End') n = values.length - 1;
  if (n < 0) return;
  e.preventDefault();
  select(values[n]);
  const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(
    vertical ? '[role="tab"]' : '[role="radio"]'
  ));
  buttons[n]?.focus();
}

interface SettingsModalProps {
  initialSection?: SettingsSection;
  onImportDone?: () => void;
  open: boolean;
  demoMode: boolean;
  health: HealthResponse | null;
  onToggleDemo: (next: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
  onUpdateChanged?: (u: UpdateState) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  demoMode,
  health,
  onToggleDemo,
  onClose,
  onSaved,
  onUpdateChanged,
  initialSection = 'model',
  onImportDone,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [importVisited, setImportVisited] = useState(false);
  const { pref, mode, palette } = useTheme();
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 700px)').matches);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [embeddingModel, setEmbeddingModel] = useState('');
  const [embedStatus, setEmbedStatus] = useState<{indexed?: number; pending?: number; relations_count?: number; last_error?: string | null; state?: string} | null>(null);
  const [testLines, setTestLines] = useState<Array<{ok: boolean; text: string}>>([]);
  const [apiKey, setApiKey] = useState('');
  const [maxTokens, setMaxTokens] = useState('16384');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const formRevision = useRef(0);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const isOpen = useRef(open);
  isOpen.current = open;
  const progress = useQueueProgress();
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    formRevision.current += 1;
    if (!open) return;
    setFeedback(null);
    setApiKey('');
    fetch('/api/settings')
      .then((r) => r.json())
      .then((data: SettingsResponse) => {
        if (cancelled) return;
        setSettings(data);
        setBaseUrl(data.llm.base_url);
        setModel(data.llm.model);
        setEmbeddingModel(data.llm.embedding_model || '');
        setEmbedStatus((data as SettingsResponse & { embedding?: typeof embedStatus }).embedding || null);
        setMaxTokens(String(data.llm.max_tokens || 16384));
      })
      .catch(() => {});
    fetch('/api/update/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((u: UpdateState | null) => {
        if (!cancelled && u) {
          setUpdateState(u);
          onUpdateChanged?.(u);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !updateState) return;
    const busy =
      updateState.status === 'downloading' ||
      updateState.status === 'verifying' ||
      updateState.status === 'applying' ||
      updateState.status === 'restarting';
    if (!busy) return;
    const id = window.setInterval(async () => {
      try {
        const r = await fetch('/api/update/status', { cache: 'no-store' });
        if (r.ok) {
          const u: UpdateState = await r.json();
          setUpdateState(u);
          onUpdateChanged?.(u);
        }
      } catch {
        // server restarting
      }
    }, 400);
    return () => window.clearInterval(id);
  }, [open, updateState?.status, onUpdateChanged]);

  useEffect(() => {
    if (!open) {
      setImportVisited(false);
      return;
    }
    setSection(initialSection);
  }, [open, initialSection]);

  useEffect(() => {
    if (open && section === 'import') setImportVisited(true);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [open, section]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 700px)');
    const change = () => setCompact(mq.matches);
    mq.addEventListener('change', change);
    return () => mq.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => {
      dialogRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const target = e.target as HTMLElement | null;
        if (target?.matches('[data-import-path-input]')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          target.dispatchEvent(new Event('linklink-cancel-path'));
        } else {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeRef.current();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && !(el instanceof HTMLInputElement && el.type === 'file'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialogRef.current.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  const showLocalUpdateError = (message: string) => {
    const next: UpdateState = {
      current_version: health?.version || '',
      latest_version: null,
      release_notes: null,
      release_url: null,
      asset_name: null,
      asset_url: null,
      sha256_url: null,
      downloaded_bytes: 0,
      total_bytes: null,
      last_checked_at: null,
      auto_check: true,
      ...updateState,
      status: 'error',
      error: message + '。请打开「设置 → 版本与更新 → 代理」检查代理设置。',
    };
    setUpdateState(next);
    onUpdateChanged?.(next);
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const r = await fetch('/api/update/check?force=true', { method: 'POST' });
      if (r.ok) {
        const u: UpdateState = await r.json();
        setUpdateState(u);
        onUpdateChanged?.(u);
      } else {
        showLocalUpdateError('检查更新失败：本地服务返回 HTTP ' + r.status);
      }
    } catch (e) {
      showLocalUpdateError('检查更新失败：无法连接本地服务（' + (e instanceof Error ? e.message : String(e)) + '）');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleToggleAutoCheck = async (next: boolean) => {
    try {
      const r = await fetch('/api/update/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_check: next }),
      });
      if (r.ok) {
        const u: UpdateState = await r.json();
        setUpdateState(u);
        onUpdateChanged?.(u);
      }
    } catch {
      // ignore
    }
  };

  const handleInstallUpdate = async () => {
    setInstallingUpdate(true);
    try {
      const r = await fetch('/api/update/install', { method: 'POST' });
      if (r.ok) {
        const u: UpdateState = await r.json();
        setUpdateState(u);
        onUpdateChanged?.(u);
      } else {
        let detail = '本地服务返回 HTTP ' + r.status;
        try {
          const body = await r.json();
          if (body?.error) detail = body.error;
        } catch {
          // keep HTTP status
        }
        showLocalUpdateError('下载更新失败：' + detail);
      }
    } catch (e) {
      showLocalUpdateError('下载更新失败：无法连接本地服务（' + (e instanceof Error ? e.message : String(e)) + '）');
    } finally {
      setInstallingUpdate(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/settings/llm', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim() || undefined,
          max_tokens: Number(maxTokens) || 16384,
          embedding_model: embeddingModel.trim(),
        }),
      });
      if (!res.ok) {
        const msg = await res.text();
        throw new Error(msg || '保存失败');
      }
      setApiKey('');
      setFeedback({ ok: true, msg: '已保存到本地 config.toml 并立即生效，无需重启' });
      onSaved();
      void refreshQueueProgress();
      const refreshed = await fetch('/api/settings').then((r) => r.json());
      setSettings(refreshed);
    } catch (e: unknown) {
      setFeedback({ ok: false, msg: e instanceof Error ? e.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const urlChanged =
    !!settings &&
    baseUrl.trim().replace(/\/+$/, '') !== settings.llm.base_url.trim().replace(/\/+$/, '');

  const handleTest = async () => {
    const tokens = Number(maxTokens);
    if (!maxTokens.trim() || !Number.isInteger(tokens) || tokens < 256 || tokens > 131072) {
      setFeedback({ ok: false, msg: 'Max Tokens 需为 256 到 131072 之间的整数' });
      return;
    }
    const revision = formRevision.current;
    setTesting(true);
    setFeedback(null);
    setTestLines([]);
    try {
      const res = await fetch('/api/settings/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim(),
          max_tokens: tokens,
          embedding_model: embeddingModel.trim(),
        }),
      });
      const body = await res.text();
      let data: { ok?: boolean; message?: string; latency_ms?: number; model?: string };
      try {
        data = JSON.parse(body);
      } catch {
        throw new Error(body || '测试失败');
      }
      if (!res.ok) throw new Error(data.message || body || '测试失败');
      if (revision !== formRevision.current || !isOpen.current) return;
      const lines = [{ ok: Boolean(data.ok), text: data.message || (data.ok ? '摘要模型正常' : '摘要模型失败') }];
      const embedding = (data as { embedding?: { ok?: boolean; message?: string } | null }).embedding;
      if (embeddingModel.trim() && embedding) {
        lines.push({ ok: Boolean(embedding.ok), text: embedding.message || (embedding.ok ? 'Embedding 正常' : 'Embedding 失败') });
      }
      setTestLines(lines);
      setFeedback(null);
    } catch (e: unknown) {
      if (revision !== formRevision.current || !isOpen.current) return;
      setFeedback({ ok: false, msg: e instanceof Error ? e.message : '测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const active = SECTIONS.find((x) => x.id === section) || SECTIONS[0];
  const paletteIds: PaletteId[] = ['a', 'b', 'c'];
  const panelProps = (id: SettingsSection) => ({
    id: 'settings-panel-' + id,
    role: 'tabpanel',
    'aria-labelledby': 'settings-tab-' + id,
    hidden: section !== id,
    className: 'settings-panel',
  });

  return (
    <div
      className="settings-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="settings-dialog animate-modal-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
      >
        <aside className="settings-sidebar">
          <div className="settings-brand">
            <span className="settings-brand-icon"><Settings2 size={16} /></span>
            <h2 id="settings-dialog-title">设置</h2>
          </div>
          <div
            className="settings-nav"
            role="tablist"
            aria-label="设置分类"
            aria-orientation={compact ? 'horizontal' : 'vertical'}
            onKeyDown={(e) => radioKeys<SettingsSection>(e, SECTIONS.map((x) => x.id), section, setSection, true)}
          >
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={'settings-tab-' + id}
                aria-controls={'settings-panel-' + id}
                aria-selected={section === id}
                tabIndex={section === id ? 0 : -1}
                className="settings-nav-item"
                onClick={() => setSection(id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
                {id === 'updates' && updateState?.status === 'available' && (
                  <span className="settings-nav-dot" aria-label="有新版本" />
                )}
              </button>
            ))}
          </div>
          <div className="settings-sidebar-footer">
            <span>连连看</span>
            <span className="font-mono">v{updateState?.current_version || health?.version || '0.4.6'}</span>
            <p>所有配置仅保存在本机</p>
          </div>
        </aside>

        <div className="settings-main">
          <header className="settings-header">
            <div className="min-w-0">
              <h3 id="settings-section-title">{active.label}</h3>
              <p>{active.desc}</p>
            </div>
            <button type="button" onClick={onClose} className="settings-close" aria-label="关闭设置" title="关闭（Esc）">
              <X size={17} />
            </button>
          </header>

          <div className="settings-content" ref={contentRef}>
            <section {...panelProps('model')}>
          {/* LLM Settings */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
                OpenAI 兼容 LLM 端点（用于后台整理记忆）
              </span>
              {settings && (
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                    settings.llm.configured
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}
                >
                  {settings.llm.configured ? '已就绪' : '待配置'}
                </span>
              )}
            </div>

            <div>
              <label htmlFor="settings-base-url" className="block text-xs font-medium text-slate-600 mb-1">
                Base URL
              </label>
              <input
 id="settings-base-url"
                type="text"
                value={baseUrl}
                onChange={(e) => { setBaseUrl(e.target.value); formRevision.current += 1; setFeedback(null); }}
                placeholder="https://api.openai.com/v1"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <div className="settings-model-grid">
              <div className="min-w-0">
                <label htmlFor="settings-model" className="block text-xs font-medium text-slate-600 mb-1">
                  摘要模型
                </label>
                <input
 id="settings-model"
                  type="text"
                  value={model}
                  onChange={(e) => { setModel(e.target.value); formRevision.current += 1; setFeedback(null); }}
                  placeholder="gpt-4o-mini"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div>
                <label htmlFor="settings-max-tokens" className="block text-xs font-medium text-slate-600 mb-1">
                  Max Tokens
                </label>
                <input
 id="settings-max-tokens"
                  type="number"
                  value={maxTokens}
                  onChange={(e) => { setMaxTokens(e.target.value); formRevision.current += 1; setFeedback(null); }}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
            </div>

            <div>
              <label htmlFor="settings-api-key" className="block text-xs font-medium text-slate-600 mb-1">
                API Key
                {settings?.llm.api_key_set && (
                  <span className="ml-2 font-mono text-[11px] text-slate-400">
                    当前：{settings.llm.api_key_masked}
                  </span>
                )}
              </label>
              <input
 id="settings-api-key"
                type="password"
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); formRevision.current += 1; setFeedback(null); }}
                placeholder={
                  settings?.llm.api_key_set
                    ? (urlChanged ? '地址已更改；测试新地址不会使用原有密钥' : '留空保持原有密钥不变；输入新值则覆盖')
                    : '输入 API Key（本地模型可填 not-needed）'
                }
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <div>
              <label htmlFor="settings-embedding-model" className="block text-xs font-medium text-slate-600 mb-1">
                Embedding 模型
                <span className="ml-2 font-normal text-[11px] text-slate-400">选填，留空则不使用语义关联</span>
              </label>
              <input
                id="settings-embedding-model"
                type="text"
                value={embeddingModel}
                onChange={(e) => { setEmbeddingModel(e.target.value); formRevision.current += 1; setFeedback(null); setTestLines([]); }}
                placeholder="选填，留空则不使用语义关联"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            {testLines.length > 0 && (
              <div className="space-y-1">
                {testLines.map((line) => (
                  <div key={line.text} className={'p-2.5 rounded-xl text-xs border ' + (line.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700')}>
                    {line.text}
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
              向量 已生成 {embedStatus?.indexed ?? 0} / 待处理 {embedStatus?.pending ?? 0} · 已判定关系 {embedStatus?.relations_count ?? 0}
              {embedStatus?.last_error ? ' · 最近错误：' + embedStatus.last_error : ''}
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl text-xs flex items-start gap-2 border ${
                  feedback.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="break-all min-w-0">{feedback.msg}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={handleTest}
                disabled={testing || !baseUrl.trim() || !model.trim()}
                className="px-3.5 py-2 rounded-xl text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
              >
                {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                测试连接
              </button>
              <button
                onClick={handleSave}
                disabled={saving || !baseUrl.trim() || !model.trim()}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                保存并立即生效
              </button>
            </div>
          </div>


            </section>

            <section {...panelProps('appearance')}>
              <div>
                <div className="settings-label-row">
                  <h4 id="settings-palette-label">配色方案</h4>
                  <span className="settings-muted">{PALETTE_META[palette].name}</span>
                </div>
                <div
                  className="settings-palettes"
                  role="radiogroup"
                  aria-labelledby="settings-palette-label"
                  onKeyDown={(e) => radioKeys(e, paletteIds, palette, setPaletteId)}
                >
                  {paletteIds.map((id) => {
                    const t = PALETTES[id][mode];
                    const selected = palette === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        className="settings-palette"
                        onClick={() => setPaletteId(id)}
                      >
                        <PalettePreview id={id} />
                        <span className="settings-palette-title">
                          <span>{PALETTE_META[id].name}</span>
                          <span className="settings-check" aria-hidden="true">{selected && <Check size={11} strokeWidth={3} />}</span>
                        </span>
                        <span className="settings-palette-desc">{PALETTE_DESCRIPTIONS[id]}</span>
                        <span className="settings-swatches" aria-hidden="true">
                          {[t.accentA, t.kinds.convention.a, t.kinds.pitfall.a, t.kinds.preference.a, t.kinds.todo.a].map((c, i) => (
                            <i key={i} style={{ background: c }} />
                          ))}
                          {id === 'a' && <em>默认</em>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="settings-divider" />

              <div>
                <div className="settings-label-row">
                  <h4 id="settings-mode-label">显示模式</h4>
                  {pref === 'system' && <span className="settings-muted">当前系统为{mode === 'dark' ? '深色' : '浅色'}</span>}
                </div>
                <div
                  className="settings-modes"
                  role="radiogroup"
                  aria-labelledby="settings-mode-label"
                  onKeyDown={(e) => radioKeys(e, MODES.map((m) => m.id), pref, setThemePref)}
                >
                  {MODES.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={pref === id}
                      tabIndex={pref === id ? 0 : -1}
                      onClick={() => setThemePref(id)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>
                <p className="settings-hint">“跟随系统”会随操作系统的浅色或深色设置自动切换。右下角按钮可快速切换显示模式。</p>
              </div>
            </section>

            <section {...panelProps('import')}>
              {(importVisited || section === 'import') && (
                <ImportModal
                  embedded
                  open={open}
                  onClose={onClose}
                  onImportDone={onImportDone || onSaved}
                />
              )}
              <QueueProgressCard embedded />
            </section>

            <section {...panelProps('updates')}>
          {/* App Version & GitHub Releases Auto-Update */}
          <div className="settings-card settings-update-card">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <ArrowUpCircle className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900">当前版本</span>
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-mono bg-slate-100 text-slate-600">
                  v{updateState?.current_version || health?.version || '0.4.6'}
                </span>
                {updateState?.status === 'available' && updateState.latest_version && (
                  <span className="v3-count-chip">
                    新版本 v{updateState.latest_version}
                  </span>
                )}
              </div>
              <button
                onClick={handleCheckUpdate}
                disabled={checkingUpdate || updateState?.status === 'checking' || updateState?.status === 'downloading'}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
              >
                <RefreshCw className={"w-3 h-3" + (checkingUpdate || updateState?.status === 'checking' ? " animate-spin" : "")} />
                检查更新
              </button>
            </div>

            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>启动时自动检查更新（每天最多一次）</span>
              <button
                onClick={() => handleToggleAutoCheck(!(updateState?.auto_check ?? true))}
                className={"relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer " + ((updateState?.auto_check ?? true) ? "bg-indigo-600" : "bg-slate-300")}
                role="switch"
                aria-label="启动时自动检查更新"
                aria-checked={updateState?.auto_check ?? true}
              >
                <span
                  className={"inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 " + ((updateState?.auto_check ?? true) ? "translate-x-4.5" : "translate-x-0.5")}
                />
              </button>
            </div>

            {updateState?.status === 'up_to_date' && (
              <div className="text-[11px] text-emerald-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                已是最新版本（v{updateState.current_version}）
              </div>
            )}

            {updateState?.status === 'error' && updateState.error && (
              <div role="alert" className="p-2.5 rounded-lg text-[11px] bg-rose-50 border border-rose-200 text-rose-700 flex items-start gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <div className="min-w-0 space-y-1.5">
                  <div style={{ overflowWrap: 'anywhere' }}>{updateState.error}</div>
                  {!updateState.error.includes('版本与更新 → 代理') && (
                    <div>如果无法连接 GitHub，请打开「设置 → 版本与更新 → 代理」检查代理设置。</div>
                  )}
                  <button
                    type="button"
                    className="settings-link"
                    onClick={() => {
                      const el = document.getElementById('update-proxy-settings');
                      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      el?.focus({ preventScroll: true });
                    }}
                  >打开代理设置</button>
                </div>
              </div>
            )}

            {(updateState?.status === 'available' ||
              updateState?.status === 'downloading' ||
              updateState?.status === 'verifying' ||
              updateState?.status === 'applying' ||
              updateState?.status === 'restarting') && (
              <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    连连看 v{updateState.latest_version} 已发布
                  </span>
                  {updateState.release_url && (
                    <a
                      href={updateState.release_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-indigo-600 hover:underline inline-flex items-center gap-1"
                    >
                      GitHub 发布页
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
                {updateState.release_notes && (
                  <pre className="text-[11px] text-slate-600 whitespace-pre-wrap font-sans max-h-60 overflow-y-auto leading-relaxed bg-slate-50 rounded-lg p-2 border border-slate-200/70">
                    {updateState.release_notes}
                  </pre>
                )}
                {(updateState.status === 'downloading' ||
                  updateState.status === 'verifying' ||
                  updateState.status === 'applying' ||
                  updateState.status === 'restarting') ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-600">
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                        {updateState.status === 'downloading'
                          ? '正在下载安装包…'
                          : updateState.status === 'verifying'
                          ? '正在校验 SHA-256…'
                          : updateState.status === 'applying'
                          ? '正在保存配置并替换程序…'
                          : '正在重启连连看…'}
                      </span>
                      {updateState.total_bytes && updateState.total_bytes > 0 && (
                        <span className="font-mono tabular-nums">
                          {Math.min(100, Math.round((updateState.downloaded_bytes / updateState.total_bytes) * 100))}%
                        </span>
                      )}
                    </div>
                    <div className="queue-track queue-track-slim">
                      <div
                        className="queue-fill"
                        style={{
                          width:
                            updateState.status === 'downloading' && updateState.total_bytes
                              ? Math.min(100, Math.round((updateState.downloaded_bytes / updateState.total_bytes) * 100)) + '%'
                              : '100%',
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[11px] text-slate-400">
                      自动校验 SHA-256，更新前保留本机模型配置
                    </span>
                    <button
                      onClick={handleInstallUpdate}
                      disabled={installingUpdate}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载并更新
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>


              <p className="settings-hint">新版本从 GitHub Releases 下载，安装前会校验 SHA-256，并保留本机的模型配置。</p>

              <ProxySettings />
            </section>

            <section {...panelProps('about')}>
              <div className="settings-about">
                <img src="/favicon.svg" alt="" width={42} height={42} />
                <div>
                  <h4>连连看 <span className="font-mono">v{health?.version || '0.4.6'}</span></h4>
                  <p>本地 Agent 记忆图谱，让散落的记忆连成线索。</p>
                </div>
              </div>
              <div className="settings-stats">
                <div><strong>{health?.counts.memories_active ?? 0}</strong><span>真实记忆</span></div>
                <div><strong>{health?.counts.sessions ?? 0}</strong><span>会话</span></div>
                <div><strong>{progress?.remaining ?? health?.counts.pending_jobs ?? 0}</strong><span>队列任务</span></div>
              </div>
              <dl className="settings-card settings-info">
                <div><dt>软件版本</dt><dd className="font-mono">v{health?.version || '0.4.6'}</dd></div>
                <div><dt>本机监听地址</dt><dd className="font-mono">http://{settings?.host || '127.0.0.1'}:{settings?.port || 3320}</dd></div>
                <div><dt>数据目录</dt><dd className="font-mono">{settings?.data_dir || '~/.linklink'}</dd></div>
                <div><dt>配置文件</dt><dd className="font-mono">{settings?.data_dir ? settings.data_dir.replace(/[\\/]+$/, '') + (settings.data_dir.includes('\\') ? '\\' : '/') + 'config.toml' : '~/.linklink/config.toml'}</dd></div>
              </dl>
          {/* Demo Dataset Toggle */}
          <div className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-indigo-50/50 border border-indigo-100">
            <div>
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                内置演示数据集
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                包含 66 条跨项目中文记忆与演进链路，仅供体验图谱，绝不混入真实数据库
              </p>
            </div>
            <button
              onClick={() => onToggleDemo(!demoMode)}
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer ${
                demoMode ? 'bg-indigo-600' : 'bg-slate-300'
              }`}
              role="switch"
              aria-label="内置演示数据集"
              aria-checked={demoMode}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                  demoMode ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>


              <a className="settings-link" href="https://github.com/AiXiGua/linklink" target="_blank" rel="noreferrer">
                GitHub 项目主页 <ExternalLink size={13} />
              </a>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
