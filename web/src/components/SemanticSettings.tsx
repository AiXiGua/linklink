import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';

interface EmbeddingSettings {
  enabled: boolean;
  base_url: string;
  model: string;
  api_key_set: boolean;
  api_key_masked: string;
  queries: boolean;
  relations: boolean;
  relation_model: string;
  detected_dimensions: number;
  status?: {
    state?: string;
    indexed?: number;
    pending?: number;
    last_error?: string | null;
    dimensions?: number | null;
  };
}

export const SemanticSettings: React.FC<{ open: boolean }> = ({ open }) => {
  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [queries, setQueries] = useState(false);
  const [relations, setRelations] = useState(false);
  const [relationModel, setRelationModel] = useState('');
  const [saved, setSaved] = useState<EmbeddingSettings | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const load = async () => {
    const res = await fetch('/api/settings/embedding');
    if (!res.ok) return;
    const data: EmbeddingSettings = await res.json();
    setSaved(data);
    setEnabled(data.enabled);
    setBaseUrl(data.base_url || '');
    setModel(data.model || '');
    setQueries(data.queries);
    setRelations(data.relations);
    setRelationModel(data.relation_model || '');
    setApiKey('');
  };

  useEffect(() => {
    if (!open) return;
    load().catch(() => {});
    const id = window.setInterval(() => {
      fetch('/api/settings/embedding')
        .then((r) => r.json())
        .then((data: EmbeddingSettings) => setSaved((prev) => (prev ? { ...prev, status: data.status, detected_dimensions: data.detected_dimensions, api_key_set: data.api_key_set, api_key_masked: data.api_key_masked } : data)))
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(id);
  }, [open]);

  const payload = () => ({
    enabled,
    base_url: baseUrl.trim(),
    model: model.trim(),
    api_key: apiKey.trim() ? apiKey.trim() : undefined,
    queries,
    relations,
    relation_model: relationModel.trim(),
  });

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/settings/embedding/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()),
      });
      const data = await res.json();
      if (data.ok) {
        setFeedback({ ok: true, msg: '连接成功：返回维度 ' + data.dimensions + '，耗时 ' + data.latency_ms + ' ms' });
      } else {
        setFeedback({ ok: false, msg: data.error || '连接失败' });
      }
    } catch (e) {
      setFeedback({ ok: false, msg: e instanceof Error ? e.message : '连接失败' });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/settings/embedding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data === 'string' ? data : data.error || '保存失败');
      setSaved(data);
      setApiKey('');
      setFeedback({ ok: true, msg: '已保存并立即生效' });
    } catch (e) {
      setFeedback({ ok: false, msg: e instanceof Error ? e.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const status = saved?.status;
  const dims = status?.dimensions ?? saved?.detected_dimensions;

  return (
    <div className="space-y-3">
      <label className="flex items-center justify-between gap-3 text-xs font-semibold text-slate-700">
        <span>启用语义关联</span>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </label>
      <p className="text-[11px] text-slate-500">默认关闭。开启后在后台为记忆生成向量，用于语义关联。保存后立即生效，无需重启。</p>

      <div>
        <label htmlFor="embedding-base-url" className="block text-xs font-medium text-slate-600 mb-1">Embedding Base URL</label>
        <input id="embedding-base-url" type="text" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://127.0.0.1:8000/v1" className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
      </div>
      <div>
        <label htmlFor="embedding-model" className="block text-xs font-medium text-slate-600 mb-1">模型</label>
        <input id="embedding-model" type="text" value={model} onChange={(e) => setModel(e.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
      </div>
      <div>
        <label htmlFor="embedding-api-key" className="block text-xs font-medium text-slate-600 mb-1">
          API Key
          <span className="ml-2 font-normal text-[11px] text-slate-400">选填，内网服务通常不需要</span>
          {saved?.api_key_set && <span className="ml-2 font-mono text-[11px] text-slate-400">当前：{saved.api_key_masked}</span>}
        </label>
        <input id="embedding-api-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={saved?.api_key_set ? '留空保持原有密钥不变' : '选填，内网服务通常不需要'} className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
      </div>

      <label className="flex items-center justify-between gap-3 text-xs text-slate-700">
        <span>查询也使用向量</span>
        <input type="checkbox" checked={queries} onChange={(e) => setQueries(e.target.checked)} />
      </label>
      <label className="flex items-center justify-between gap-3 text-xs text-slate-700">
        <span>关系判定</span>
        <input type="checkbox" checked={relations} onChange={(e) => setRelations(e.target.checked)} />
      </label>
      <div>
        <label htmlFor="embedding-relation-model" className="block text-xs font-medium text-slate-600 mb-1">关系判定模型</label>
        <input id="embedding-relation-model" type="text" value={relationModel} onChange={(e) => setRelationModel(e.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100" />
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
        状态：{status?.state || 'disabled'} · 已缓存向量 {status?.indexed ?? 0} · 待处理 {status?.pending ?? 0}
        {dims ? ' · 检测到的维度 ' + dims : ''}
        {status?.last_error ? ' · 最近错误：' + status.last_error : ''}
      </div>
      <p className="text-[11px] leading-relaxed text-slate-500">
        隐私说明：开启后，记忆的标题和正文会发送到你填写的 Embedding 服务以生成向量。若开启关系判定，相关记忆文本还会发送到关系判定模型。密钥只保存在本机配置中，不会回显。
      </p>

      {feedback && (
        <div className={'p-3 rounded-xl text-xs flex items-start gap-2 border ' + (feedback.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700')}>
          {feedback.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <XCircle className="w-4 h-4 shrink-0 mt-0.5" />}
          <span className="break-all min-w-0">{feedback.msg}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button onClick={handleTest} disabled={testing || !baseUrl.trim() || !model.trim()} className="px-3.5 py-2 rounded-xl text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5">
          {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          测试连接
        </button>
        <button onClick={handleSave} disabled={saving} className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5">
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          保存并立即生效
        </button>
      </div>
    </div>
  );
};
