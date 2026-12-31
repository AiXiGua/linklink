import React, { useEffect, useState } from 'react';
import { CheckCircle2, Globe2, Loader2, XCircle } from 'lucide-react';

type Mode = 'system' | 'manual' | 'none';

interface View {
  mode: Mode;
  url: string;
  username: string;
  password_set: boolean;
  use_system_certs: boolean;
  effective_proxy: string;
  source: string;
  error: string | null;
  windows: boolean;
}

interface TestResult {
  ok: boolean;
  effective_proxy: string;
  source: string;
  category: string | null;
  message: string;
  status: number | null;
  elapsed_ms: number;
}

interface Form {
  mode: Mode;
  url: string;
  username: string;
  password: string;
  clear_password: boolean;
  use_system_certs: boolean;
}

const MODES: Array<{ id: Mode; label: string }> = [
  { id: 'system', label: '跟随系统' },
  { id: 'manual', label: '手动' },
  { id: 'none', label: '不使用代理' },
];

function toForm(v: View): Form {
  return {
    mode: v.mode,
    url: v.url,
    username: v.username,
    password: '',
    clear_password: false,
    use_system_certs: v.use_system_certs,
  };
}

async function readResponse<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(text || '本地服务返回 HTTP ' + r.status);
  }
  return r.json() as Promise<T>;
}

export const ProxySettings: React.FC<{ onSaved?: () => void }> = ({ onSaved }) => {
  const [saved, setSaved] = useState<View | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/update/proxy', { cache: 'no-store' })
      .then(r => readResponse<View>(r))
      .then(v => {
        if (!alive) return;
        setSaved(v);
        setForm(toForm(v));
      })
      .catch(e => {
        if (alive) setNotice({ ok: false, text: '读取代理设置失败：' + (e instanceof Error ? e.message : String(e)) });
      });
    return () => { alive = false; };
  }, []);

  const change = (patch: Partial<Form>) => {
    setForm(f => f ? { ...f, ...patch } : f);
    setNotice(null);
    setResult(null);
  };

  const dirty = !!saved && !!form && (
    form.mode !== saved.mode ||
    form.url !== saved.url ||
    form.username !== saved.username ||
    form.password !== '' ||
    form.clear_password ||
    form.use_system_certs !== saved.use_system_certs
  );

  const payload = (f: Form) => JSON.stringify({
    mode: f.mode,
    url: f.url.trim(),
    username: f.username,
    password: f.password || null,
    clear_password: f.clear_password,
    use_system_certs: f.use_system_certs,
  });

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setNotice(null);
    try {
      const r = await fetch('/api/update/proxy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: payload(form),
      });
      const v = await readResponse<View>(r);
      setSaved(v);
      setForm(toForm(v));
      setNotice({ ok: true, text: '代理设置已保存，下一次检查更新和下载会立即使用。' });
      onSaved?.();
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (!form) return;
    setTesting(true);
    setResult(null);
    try {
      const r = await fetch('/api/update/proxy/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload(form),
      });
      setResult(await readResponse<TestResult>(r));
    } catch (e) {
      setResult({
        ok: false,
        effective_proxy: '无法确定',
        source: '',
        category: 'local',
        message: '无法调用本地服务：' + (e instanceof Error ? e.message : String(e)),
        status: null,
        elapsed_ms: 0,
      });
    } finally {
      setTesting(false);
    }
  };

  const sameSavedCredentials = !!saved && !!form && saved.password_set && (() => {
    // The backend retains a saved password only when the proxy and username stay the same.
    try {
      const a = new URL(form.url.trim());
      const b = new URL(saved.url);
      const port = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : u.protocol.startsWith('socks') ? '1080' : '80');
      const user = form.username || decodeURIComponent(a.username);
      return a.protocol === b.protocol && a.hostname === b.hostname && port(a) === port(b) && user === saved.username;
    } catch {
      return false;
    }
  })();

  return (
    <div className="settings-card proxy-settings" id="update-proxy-settings" tabIndex={-1}>
      <div className="proxy-heading">
        <div className="flex items-center gap-2">
          <Globe2 className="w-4 h-4 text-indigo-600 shrink-0" />
          <span className="text-xs font-semibold text-slate-900">代理</span>
        </div>
        <span className="proxy-muted">仅用于检查更新和下载安装包</span>
      </div>

      {!form ? (
        notice ? <div className="proxy-result proxy-error" role="alert">{notice.text}</div> :
          <div className="proxy-muted">正在读取代理设置…</div>
      ) : (
        <fieldset disabled={saving || testing} className="proxy-fields">
          <div className="settings-modes proxy-modes" role="radiogroup" aria-label="代理模式">
            {MODES.map(m => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={form.mode === m.id}
                onClick={() => change({ mode: m.id })}
                onKeyDown={e => {
                  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                    e.preventDefault();
                    const i = MODES.findIndex(x => x.id === form.mode);
                    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
                    const n = (i + step + MODES.length) % MODES.length;
                    change({ mode: MODES[n].id });
                    const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button');
                    buttons?.[n]?.focus();
                  }
                }}
              >{m.label}</button>
            ))}
          </div>

          {form.mode === 'system' && (
            <p className="proxy-description">
              优先读取 HTTPS_PROXY、HTTP_PROXY、ALL_PROXY 环境变量并遵守 NO_PROXY；未设置时读取 Windows 的固定代理和例外列表。不支持 PAC 自动配置脚本。
            </p>
          )}
          {form.mode === 'none' && (
            <p className="proxy-description">检查更新和下载安装包时直接连接 GitHub。</p>
          )}

          {form.mode === 'manual' && (
            <div className="proxy-manual">
              <label>
                <span>代理地址</span>
                <input
                  type="text"
                  value={form.url}
                  onChange={e => change({ url: e.target.value })}
                  placeholder="http://proxy.example.com:8080"
                  autoComplete="off"
                  spellCheck={false}
                />
                <small>支持 http://、https://、socks5://、socks5h://，也可以在地址中填写用户名和密码。</small>
              </label>
              <div className="proxy-credentials">
                <label>
                  <span>用户名 <em>（可选）</em></span>
                  <input
                    type="text"
                    value={form.username}
                    onChange={e => change({ username: e.target.value })}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="无需认证可留空"
                  />
                </label>
                <label>
                  <span>密码 <em>（可选）</em></span>
                  <input
                    type="password"
                    value={form.password}
                    onChange={e => change({ password: e.target.value, clear_password: false })}
                    autoComplete="new-password"
                    placeholder={sameSavedCredentials && !form.clear_password ? '已保存，留空则保持不变' : '无需认证可留空'}
                  />
                </label>
              </div>
              {saved?.password_set && form.password === '' && (
                <div className="proxy-password-actions">
                  {form.clear_password ? (
                    <>
                      <span>保存后将清除已保存的密码。</span>
                      <button type="button" className="settings-link" onClick={() => change({ clear_password: false })}>撤销</button>
                    </>
                  ) : (
                    <button type="button" className="settings-link" onClick={() => change({ clear_password: true })}>清除已保存的密码</button>
                  )}
                </div>
              )}
            </div>
          )}

          <label className="proxy-cert">
            <input
              type="checkbox"
              checked={form.use_system_certs}
              onChange={e => change({ use_system_certs: e.target.checked })}
            />
            <span>
              <strong>使用系统证书库</strong>
              <small>在内置根证书之外，同时信任操作系统中安装的根证书，适用于企业 HTTPS 解密网络。</small>
            </span>
          </label>

          {!dirty && saved && (
            <div className="proxy-effective">
              <span className="proxy-muted">当前生效</span>
              <code>{saved.effective_proxy}</code>
              {saved.source && <span className="proxy-tag">{saved.source}</span>}
            </div>
          )}
          {!dirty && saved?.error && <div className="proxy-result proxy-error">{saved.error}</div>}

          <div className="proxy-actions">
            <button type="button" className="proxy-button" onClick={test}>
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {testing ? '正在测试…' : '测试代理'}
            </button>
            <button type="button" className="proxy-button proxy-primary" onClick={save} disabled={!dirty}>
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存代理设置
            </button>
            {dirty && <span className="proxy-muted">有未保存的更改，测试使用当前填写的内容</span>}
          </div>

          {notice && (
            <div className={'proxy-result ' + (notice.ok ? 'proxy-success' : 'proxy-error')} role="status">{notice.text}</div>
          )}
          {result && (
            <div className={'proxy-result ' + (result.ok ? 'proxy-success' : 'proxy-error')} role="status">
              <div className="flex items-start gap-1.5">
                {result.ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" /> : <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />}
                <div className="min-w-0">
                  <div>{result.message}</div>
                  <div className="proxy-test-route">
                    使用的代理：<code>{result.effective_proxy}</code>
                    {result.source && !result.effective_proxy.includes(result.source) ? ' · ' + result.source : ''}
                    {result.elapsed_ms > 0 ? ' · ' + result.elapsed_ms + ' ms' : ''}
                  </div>
                  {result.category === 'tls' && !form.use_system_certs && (
                    <button type="button" className="settings-link" onClick={() => change({ use_system_certs: true })}>
                      启用「使用系统证书库」
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </fieldset>
      )}
    </div>
  );
};
