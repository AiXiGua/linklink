import React, { useEffect, useRef, useState } from 'react';
import { QueueProgressCard, useQueueProgress, refreshQueueProgress } from './QueueProgress';
import {
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  KeyRound,
  Loader2,
  Server,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { HealthResponse, SettingsResponse, UpdateState } from '../types';

interface SettingsModalProps {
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
}) => {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [maxTokens, setMaxTokens] = useState('8192');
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
        setMaxTokens(String(data.llm.max_tokens || 8192));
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

  if (!open) return null;

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const r = await fetch('/api/update/check?force=true', { method: 'POST' });
      if (r.ok) {
        const u: UpdateState = await r.json();
        setUpdateState(u);
        onUpdateChanged?.(u);
      }
    } catch {
      // ignore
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
      }
    } catch {
      // ignore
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
          max_tokens: Number(maxTokens) || 8192,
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
    try {
      const res = await fetch('/api/settings/llm/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim(),
          max_tokens: tokens,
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
      const testedModel = data.model || model.trim();
      const message = data.message || '';
      setFeedback({
        ok: Boolean(data.ok),
        msg: data.ok
          ? message + '（耗时 ' + data.latency_ms + 'ms）'
          : '连接失败：' + (data.model ? message : '模型 ' + testedModel + '：' + message),
      });
    } catch (e: unknown) {
      if (revision !== formRevision.current || !isOpen.current) return;
      setFeedback({ ok: false, msg: e instanceof Error ? e.message : '测试失败' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/20 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg glass-panel rounded-2xl overflow-hidden animate-modal-in">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600">
              <Server className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-slate-900">设置与模型配置</h2>
              <p className="text-xs text-slate-500">
                配置仅保存在本机 <code className="font-mono">~/.linklink/config.toml</code>，修改后实时生效
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[calc(100vh-125px)] overflow-y-auto">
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
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Base URL
              </label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => { setBaseUrl(e.target.value); formRevision.current += 1; setFeedback(null); }}
                placeholder="https://api.openai.com/v1"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  模型名称 (Model)
                </label>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => { setModel(e.target.value); formRevision.current += 1; setFeedback(null); }}
                  placeholder="gpt-4o-mini"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Max Tokens
                </label>
                <input
                  type="number"
                  value={maxTokens}
                  onChange={(e) => { setMaxTokens(e.target.value); formRevision.current += 1; setFeedback(null); }}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                API Key
                {settings?.llm.api_key_set && (
                  <span className="ml-2 font-mono text-[11px] text-slate-400">
                    当前：{settings.llm.api_key_masked}
                  </span>
                )}
              </label>
              <input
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

          <hr className="border-slate-200/70" />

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
              aria-checked={demoMode}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                  demoMode ? 'translate-x-5.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {/* App Version & GitHub Releases Auto-Update */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <ArrowUpCircle className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="text-xs font-semibold text-slate-900">版本与更新</span>
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-mono bg-slate-100 text-slate-600">
                  v{updateState?.current_version || health?.version || '0.4.0'}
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
                已是最新版本（v{updateState.latest_version || updateState.current_version}）
              </div>
            )}

            {updateState?.status === 'error' && updateState.error && (
              <div className="p-2.5 rounded-lg text-[11px] bg-rose-50 border border-rose-200 text-rose-700 flex items-start gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="break-all">{updateState.error}</span>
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
                  <pre className="text-[11px] text-slate-600 whitespace-pre-wrap font-sans max-h-28 overflow-y-auto leading-relaxed bg-slate-50 rounded-lg p-2 border border-slate-200/70">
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

          {/* Local Service Info */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 text-[11px] text-slate-500 space-y-1">
            <div className="flex justify-between">
              <span>服务版本</span>
              <span className="font-mono text-slate-700">v{health?.version || '0.2.0'}</span>
            </div>
            <div className="flex justify-between">
              <span>本机监听地址</span>
              <span className="font-mono text-slate-700">
                http://{settings?.host || '127.0.0.1'}:{settings?.port || 3320}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="shrink-0">数据目录</span>
              <span className="font-mono text-slate-700 truncate">
                {settings?.data_dir || '~/.linklink'}
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="shrink-0">真实库统计</span>
              <span className="text-slate-700 text-right">
                {health?.counts.memories_active ?? 0} 条记忆 · {health?.counts.sessions ?? 0} 个会话 · 队列 {progress?.remaining ?? health?.counts.pending_jobs ?? 0}
              </span>
            </div>
            <QueueProgressCard embedded />
          </div>
        </div>
      </div>
    </div>
  );
};
