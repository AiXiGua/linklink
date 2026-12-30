import React, { useEffect, useSyncExternalStore } from 'react';
import { AlertCircle, CheckCircle2, Layers3, Loader2, PauseCircle } from 'lucide-react';

export interface QueueProgress {
  total: number;
  done: number;
  failed: number;
  processed: number;
  remaining: number;
  in_flight: number;
  retrying: number;
  current_session_id: string | null;
  current_title: string | null;
  last_error: string | null;
  status: 'idle' | 'running' | 'paused' | 'unconfigured' | 'retrying' | 'completed' | 'failed';
  eta_seconds: number | null;
}

let snapshot: QueueProgress | null = null;
let timer: number | undefined;
let inFlight = false;
let refreshAgain = false;
const listeners = new Set<() => void>();

export async function refreshQueueProgress(): Promise<void> {
  if (inFlight) {
    refreshAgain = true;
    return;
  }
  window.clearTimeout(timer);
  inFlight = true;
  try {
    const res = await fetch('/api/queue/progress', { cache: 'no-store' });
    if (res.ok) {
      const next = (await res.json()) as QueueProgress;
      const same =
        snapshot !== null &&
        snapshot.status === next.status &&
        snapshot.total === next.total &&
        snapshot.done === next.done &&
        snapshot.failed === next.failed &&
        snapshot.processed === next.processed &&
        snapshot.remaining === next.remaining &&
        snapshot.in_flight === next.in_flight &&
        snapshot.retrying === next.retrying &&
        snapshot.current_session_id === next.current_session_id &&
        snapshot.current_title === next.current_title &&
        snapshot.last_error === next.last_error &&
        snapshot.eta_seconds === next.eta_seconds;
      if (!same) {
        snapshot = next;
        listeners.forEach((l) => l());
      }
    }
  } catch {
    // Keep the last known progress during a transient disconnect.
  } finally {
    inFlight = false;
    if (listeners.size > 0) {
      const delay = refreshAgain ? 0 : 1500;
      refreshAgain = false;
      timer = window.setTimeout(refreshQueueProgress, delay);
    }
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) refreshQueueProgress();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearTimeout(timer);
  };
}

export function useQueueProgress() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

function statusLabel(p: QueueProgress): string {
  switch (p.status) {
    case 'running': return '整理中';
    case 'paused': return '已暂停';
    case 'unconfigured': return '未配置模型';
    case 'retrying': return '等待重试';
    case 'completed': return '已完成';
    case 'failed': return '已结束 · 失败 ' + p.failed;
    default: return '暂无任务';
  }
}

function percentOf(p: QueueProgress): number {
  if (p.total <= 0) return 0;
  if (p.remaining === 0) return 100;
  // Never show 100% while sessions are still pending.
  return Math.min(99, Math.floor((p.processed / p.total) * 100));
}

function etaLabel(seconds: number): string {
  if (seconds < 60) return '预计还需 ' + Math.max(1, Math.ceil(seconds)) + ' 秒';
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return '预计还需 ' + minutes + ' 分钟';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return '预计还需 ' + hours + ' 小时' + (rest ? ' ' + rest + ' 分钟' : '');
}

function StatusIcon({ p, className }: { p: QueueProgress; className: string }) {
  if (p.status === 'running') return <Loader2 className={className + ' progress-spin'} />;
  if (p.status === 'completed') return <CheckCircle2 className={className} />;
  if (p.status === 'unconfigured' || p.status === 'paused' || p.status === 'retrying')
    return <PauseCircle className={className} />;
  if (p.status === 'failed') return <AlertCircle className={className} />;
  return <Layers3 className={className} />;
}

const Bar: React.FC<{ p: QueueProgress; slim?: boolean }> = ({ p, slim }) => {
  const percent = percentOf(p);
  return (
    <div
      className={'queue-track' + (slim ? ' queue-track-slim' : '')}
      role="progressbar"
      aria-label="记忆整理进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={'已整理 ' + p.done + ' / ' + p.total + '，剩余 ' + p.remaining + '，失败 ' + p.failed}
    >
      <div className="queue-fill" style={{ width: percent + '%' }} />
    </div>
  );
};

export const QueueProgressCard: React.FC<{ embedded?: boolean }> = ({ embedded }) => {
  const p = useQueueProgress();
  if (!p) return null;
  const percent = percentOf(p);
  const current = p.current_title || (p.in_flight ? p.current_session_id : null);

  return (
    <div className={'queue-card' + (embedded ? ' queue-card-embedded' : '')} data-status={p.status}>
      <div className="queue-heading">
        <div className="queue-title">
          <Layers3 className="w-3.5 h-3.5 queue-accent" />
          <span>记忆整理进度</span>
          <span className="queue-badge">
            <StatusIcon p={p} className="w-3 h-3" />
            {statusLabel(p)}
          </span>
        </div>
        <span className="queue-percent">{p.total > 0 ? percent + '%' : '—'}</span>
      </div>
      <Bar p={p} />
      <div className="queue-meta">
        <span>
          {p.total > 0
            ? '已整理 ' + p.done + ' / ' + p.total + ' · 剩余 ' + p.remaining
            : '导入会话后，将在这里显示后台整理进度'}
        </span>
        {p.eta_seconds != null && p.remaining > 0 && <span>{etaLabel(p.eta_seconds)}</span>}
      </div>
      {(current || p.retrying > 0 || (p.failed > 0 && p.status !== 'failed')) && (
        <div className="queue-meta queue-details">
          <span className="truncate" title={current || undefined}>
            {current ? '正在整理：' + current : ''}
          </span>
          <span className="flex gap-2 shrink-0">
            {p.retrying > 0 && <span className="queue-warning">{p.retrying} 个待重试</span>}
            {p.failed > 0 && p.status !== 'failed' && (
              <span className="queue-danger">失败 {p.failed}</span>
            )}
          </span>
        </div>
      )}
      {p.status === 'unconfigured' && (
        <div className="queue-warning text-[11px]">请在设置中配置并保存模型，保存后会自动继续整理。</div>
      )}
      {p.last_error && (
        <div className="queue-danger text-[11px] truncate" title={p.last_error}>
          最近错误：{p.last_error}
        </div>
      )}
    </div>
  );
};

export const QueueProgressPill: React.FC<{ onClick: () => void; demoMode: boolean }> = ({
  onClick,
  demoMode,
}) => {
  const p = useQueueProgress();
  if (!p || p.remaining === 0) return null;
  const percent = percentOf(p);
  return (
    <button
      type="button"
      className="glass-pill queue-pill animate-modal-in"
      data-status={p.status}
      onClick={onClick}
      title="查看整理进度与模型设置"
    >
      <div className="flex items-center justify-between gap-3 w-full">
        <span className="flex items-center gap-1.5 font-semibold queue-text min-w-0">
          <StatusIcon p={p} className="w-3.5 h-3.5 shrink-0 queue-status-icon" />
          <span className="truncate">{demoMode ? '真实库 · ' : ''}{statusLabel(p)}</span>
        </span>
        <span className="queue-accent font-semibold tabular-nums">{percent}%</span>
      </div>
      <Bar p={p} slim />
      <div className="queue-meta w-full">
        <span>已整理 {p.done} / {p.total} · 剩余 {p.remaining}</span>
        {p.failed > 0 ? (
          <span className="queue-danger">失败 {p.failed}</span>
        ) : p.retrying > 0 ? (
          <span className="queue-warning">待重试 {p.retrying}</span>
        ) : p.eta_seconds != null ? (
          <span>{etaLabel(p.eta_seconds)}</span>
        ) : null}
      </div>
    </button>
  );
};

/** Refresh surrounding data as extraction advances, throttling frequent updates. */
export function useQueueSync(onAdvance: () => void) {
  const p = useQueueProgress();
  const previous = React.useRef<QueueProgress | null>(null);
  const lastRefresh = React.useRef(0);
  const callback = React.useRef(onAdvance);
  callback.current = onAdvance;

  useEffect(() => {
    if (!p) return;
    const prev = previous.current;
    previous.current = p;
    if (!prev) return;
    const finished = prev.remaining > 0 && p.remaining === 0;
    const changed =
      prev.processed !== p.processed ||
      prev.remaining !== p.remaining ||
      prev.status !== p.status;
    if (finished || (changed && Date.now() - lastRefresh.current > 4000)) {
      lastRefresh.current = Date.now();
      callback.current();
    }
  }, [p]);
}
