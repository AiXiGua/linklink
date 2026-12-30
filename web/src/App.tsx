import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Database,
  LayoutGrid,
  LocateFixed,
  Network,
  Search,
  Settings,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { DetailCard } from './components/DetailCard';
import { GraphCanvas } from './components/GraphCanvas';
import { ImportModal } from './components/ImportModal';
import { ListView } from './components/ListView';
import { SettingsModal } from './components/SettingsModal';
import { QueueProgressPill, useQueueSync } from './components/QueueProgress';
import {
  GraphData,
  GraphEdge,
  GraphNode,
  GraphQueryResult,
  HealthResponse,
  KIND_META,
  MemoryDetailResponse,
  MemoryKind,
} from './types';

const DEMO_SAMPLE_QUERIES = [
  '构建卡住怎么解决',
  'WebView2 独立窗口',
  'SSE 流式解析坑',
];

export default function App() {
  const [viewMode, setViewMode] = useState<'graph' | 'list'>('graph');
  const [demoMode, setDemoMode] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1' || params.get('demo') === 'true') return true;
    return localStorage.getItem('linklink_demo_mode') === '1';
  });
  const [query, setQuery] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('q') || '';
  });

  const [graph, setGraph] = useState<GraphData>({
    nodes: [],
    edges: [],
    projects: [],
    demo: false,
  });
  const [queryResult, setQueryResult] = useState<GraphQueryResult | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryDetailResponse | null>(null);
  const [kindFilter, setKindFilter] = useState<MemoryKind | null>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cameraAction, setCameraAction] = useState<{
    type: 'fit' | 'zoom_in' | 'zoom_out';
    seq: number;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [headerLayout, setHeaderLayout] = useState({ searchWidth: 576, stacked: false });

  useLayoutEffect(() => {
    const header = headerRef.current;
    const toolbar = toolbarRef.current;
    if (!header || !toolbar) return;
    const update = () => {
      const available = header.clientWidth - 2 * (toolbar.getBoundingClientRect().width + 12);
      const stacked = available < 320;
      const searchWidth = stacked ? Math.min(576, header.clientWidth) : Math.min(576, available);
      setHeaderLayout((prev) =>
        prev.searchWidth === searchWidth && prev.stacked === stacked
          ? prev
          : { searchWidth, stacked }
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);

  const toggleDemo = useCallback((next: boolean) => {
    setDemoMode(next);
    localStorage.setItem('linklink_demo_mode', next ? '1' : '0');
    setSelectedNodeId(null);
    setDetail(null);
    setQueryResult(null);
    setProjectFilter(null);
  }, []);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      if (res.ok) setHealth(await res.json());
    } catch {
      // ignore
    }
  }, []);

  const fetchGraph = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (demoMode) qs.set('demo', 'true');
      const res = await fetch(`/api/graph?${qs.toString()}`);
      if (res.ok) {
        const data: GraphData = await res.json();
        setGraph(data);
      }
    } catch {
      // ignore
    }
  }, [demoMode]);

  useEffect(() => {
    fetchHealth();
    fetchGraph();
  }, [fetchHealth, fetchGraph]);

  // Live SSE updates from backend
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (
          payload.type === 'memory_updated' ||
          payload.type === 'session_updated' ||
          payload.type === 'settings_updated' ||
          payload.type === 'status_updated'
        ) {
          fetchHealth();
          if (!demoMode && payload.type === 'memory_updated') {
            fetchGraph();
          }
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [demoMode, fetchGraph, fetchHealth]);

  useQueueSync(() => {
    fetchHealth();
    if (!demoMode) fetchGraph();
  });

  // Debounced natural-language query expansion
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      if (!selectedNodeId) {
        setQueryResult(null);
      }
      return;
    }
    const timer = window.setTimeout(async () => {
      const qs = new URLSearchParams({ q: trimmed });
      if (demoMode) qs.set('demo', 'true');
      if (projectFilter) qs.set('project', projectFilter);
      try {
        const res = await fetch(`/api/graph/query?${qs.toString()}`);
        if (res.ok) {
          const data: GraphQueryResult = await res.json();
          setQueryResult(data);
        }
      } catch {
        // ignore
      }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [query, demoMode, projectFilter, selectedNodeId]);

  // Keyboard shortcut: Ctrl+K focuses search, Esc clears
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        if (importOpen) setImportOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
        else if (selectedNodeId) {
          setSelectedNodeId(null);
          setDetail(null);
          if (!query.trim()) setQueryResult(null);
        } else if (query) {
          setQuery('');
          setQueryResult(null);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importOpen, settingsOpen, selectedNodeId, query]);

  // Select a node -> re-center chain on it & open floating detail card
  const handleSelectNode = useCallback(
    async (node: GraphNode | null) => {
      if (!node) {
        setSelectedNodeId(null);
        setDetail(null);
        if (!query.trim()) {
          setQueryResult(null);
        }
        return;
      }
      setSelectedNodeId(node.id);

      // Expand chain centered on clicked node
      const qs = new URLSearchParams({ focus_id: node.id });
      if (demoMode) qs.set('demo', 'true');
      fetch(`/api/graph/query?${qs.toString()}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data) setQueryResult(data);
        })
        .catch(() => {});

      // Fetch full detail
      const dqs = demoMode ? '?demo=true' : '';
      fetch(`/api/memories/${encodeURIComponent(node.id)}${dqs}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data) setDetail(data);
        })
        .catch(() => {});
    },
    [demoMode, query]
  );

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) || null,
    [graph.nodes, selectedNodeId]
  );

  const connectedEdges = useMemo(() => {
    if (!selectedNodeId) return [];
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const list: Array<{ edge: GraphEdge; neighbor: GraphNode }> = [];
    for (const e of graph.edges) {
      if (e.source === selectedNodeId) {
        const nb = nodeMap.get(e.target);
        if (nb) list.push({ edge: e, neighbor: nb });
      } else if (e.target === selectedNodeId) {
        const nb = nodeMap.get(e.source);
        if (nb) list.push({ edge: e, neighbor: nb });
      }
    }
    list.sort((a, b) => b.edge.weight - a.edge.weight);
    return list;
  }, [graph, selectedNodeId]);

  const matchedIds = useMemo(
    () => new Set(queryResult?.nodes.map((n) => n.id) || []),
    [queryResult]
  );

  const triggerCamera = (type: 'fit' | 'zoom_in' | 'zoom_out') => {
    setCameraAction((prev) => ({ type, seq: (prev?.seq ?? 0) + 1 }));
  };

  const isEmptyReal = !demoMode && graph.nodes.length === 0;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#F7F9FC] text-slate-800 select-none">
      {/* Main Full-Bleed Canvas or List View */}
      {viewMode === 'graph' ? (
        <GraphCanvas
          graph={graph}
          queryResult={queryResult}
          selectedId={selectedNodeId}
          kindFilter={kindFilter}
          projectFilter={projectFilter}
          onSelectNode={handleSelectNode}
          cameraAction={cameraAction}
        />
      ) : (
        <ListView
          nodes={graph.nodes}
          query={query}
          matchedIds={matchedIds}
          kindFilter={kindFilter}
          projectFilter={projectFilter}
          selectedId={selectedNodeId}
          onSelect={handleSelectNode}
        />
      )}

      {/* Floating Frosted-Glass Top Bar */}
      <header ref={headerRef} className="app-header fixed top-4 left-4 right-4 z-30 pointer-events-none" data-stacked={headerLayout.stacked}>
        {/* Center Floating Natural-Language Search Box */}
        <div className="app-search pointer-events-auto min-w-0" style={{ width: headerLayout.searchWidth }}>
          <div className="glass-panel rounded-2xl px-3.5 py-2 flex items-center gap-2.5 focus-within:border-indigo-400 focus-within:ring-4 focus-within:ring-indigo-100/80 transition-all">
            <Search className="w-4 h-4 text-indigo-500 shrink-0" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入一句话找相关记忆，例如：构建卡住怎么解决…（Ctrl+K）"
              className="w-full bg-transparent text-[13.5px] text-slate-800 placeholder:text-slate-400 focus:outline-none"
            />
            {queryResult && queryResult.nodes.length > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100 shrink-0">
                连出 {queryResult.nodes.length} 条
              </span>
            )}
            {query && (
              <button
                onClick={() => {
                  setQuery('');
                  setSelectedNodeId(null);
                  setDetail(null);
                  setQueryResult(null);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Quick sample query chips in demo mode when search is empty */}
          {demoMode && !query && !selectedNodeId && viewMode === 'graph' && (
            <div className="mt-2 flex items-center justify-center gap-1.5 flex-wrap">
              {DEMO_SAMPLE_QUERIES.map((sq) => (
                <button
                  key={sq}
                  onClick={() => setQuery(sq)}
                  className="glass-pill px-2.5 py-1 rounded-full text-[11px] font-medium text-slate-600 hover:text-indigo-700 hover:border-indigo-300 transition-colors cursor-pointer"
                >
                  试试：{sq}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Controls */}
        <div className="app-controls flex flex-col items-end gap-2">
        <div ref={toolbarRef} className="pointer-events-auto flex items-center gap-2">
        {demoMode && (
          <span
            className="glass-pill px-2.5 py-1 rounded-full text-[11px] font-semibold text-amber-700 whitespace-nowrap"
            title="当前显示的是内置演示数据，不会混入真实数据库"
          >
            演示数据
          </span>
        )}
        <div className="glass-panel rounded-2xl p-1.5 flex items-center gap-1 shrink-0">
          <button
            onClick={() => setViewMode('graph')}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              viewMode === 'graph'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Network className="w-3.5 h-3.5" />
            图谱
          </button>
          <button
            onClick={() => setViewMode('list')}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              viewMode === 'list'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            列表
          </button>

          <div className="w-px h-5 bg-slate-200 mx-0.5" />

          <button
            onClick={() => setImportOpen(true)}
            className="px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Database className="w-3.5 h-3.5 text-teal-600" />
            导入历史
          </button>

          <button
            onClick={() => toggleDemo(!demoMode)}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              demoMode
                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            title="一键切换内置中文演示数据（不混入真实记忆）"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-500" />
            演示
          </button>

          <button
            onClick={() => setSettingsOpen(true)}
            className="relative p-1.5 rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            title="模型配置与状态"
          >
            <Settings className="w-4 h-4" />
            {health && !health.llm.configured && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-white" />
            )}
          </button>
        </div>
        </div>
        <div className="app-progress pointer-events-auto empty:hidden">
          <QueueProgressPill onClick={() => setSettingsOpen(true)} demoMode={demoMode} />
        </div>
        </div>
      </header>

      {/* Bottom-Left Floating Legend & Project Filters */}
      {!isEmptyReal && (
        <div className="fixed bottom-4 left-4 z-20 flex flex-col gap-2 max-w-[calc(100vw-8rem)]">
          {/* Project filter pills */}
          {graph.projects.length > 0 && (
            <div className="glass-pill rounded-2xl px-2.5 py-1.5 flex items-center gap-1 flex-wrap">
              <button
                onClick={() => setProjectFilter(null)}
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  projectFilter === null
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                全部项目 ({graph.nodes.length})
              </button>
              {graph.projects.map((p) => (
                <button
                  key={p}
                  onClick={() => setProjectFilter(projectFilter === p ? null : p)}
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    projectFilter === p
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          )}

          {/* Memory type legend */}
          <div className="glass-pill rounded-2xl px-3 py-1.5 flex items-center gap-2.5 flex-wrap w-fit">
            {(Object.keys(KIND_META) as MemoryKind[]).map((k) => {
              const m = KIND_META[k];
              const active = kindFilter === k;
              return (
                <button
                  key={k}
                  onClick={() => setKindFilter(active ? null : k)}
                  className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full transition-all cursor-pointer ${
                    active
                      ? 'bg-slate-800 text-white'
                      : kindFilter
                      ? 'opacity-45 hover:opacity-80 text-slate-600'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: m.color }}
                  />
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom-Right Zoom & Fit Controls */}
      {viewMode === 'graph' && !isEmptyReal && (
        <div
          className={`fixed bottom-4 z-20 glass-pill rounded-2xl p-1 flex items-center gap-0.5 transition-all ${
            selectedNode ? 'right-[418px]' : 'right-4'
          }`}
        >
          <button
            onClick={() => triggerCamera('zoom_in')}
            className="p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            title="放大"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            onClick={() => triggerCamera('zoom_out')}
            className="p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            title="缩小"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            onClick={() => triggerCamera('fit')}
            className="p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            title="重置视图"
            aria-label="重置视图"
          >
            <LocateFixed className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Empty State Onboarding Card */}
      {isEmptyReal && (
        <div className="fixed inset-0 z-20 pointer-events-none flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-md w-full glass-panel rounded-3xl p-7 text-center animate-modal-in">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 to-teal-500 text-white flex items-center justify-center mx-auto mb-4 shadow-md">
              <Sparkles className="w-7 h-7" />
            </div>
            <h1 className="text-lg font-bold text-slate-900 mb-2">
              欢迎使用连连看 · linklink
            </h1>
            <p className="text-sm text-slate-500 leading-relaxed mb-6">
              你的本地记忆库目前还是空的。你可以导入本机 OpenCode / Grok Build 的历史会话，或先开启内置演示数据体验关系图谱的连线高亮效果。
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <button
                onClick={() => toggleDemo(true)}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                开启演示数据体验图谱
              </button>
              <button
                onClick={() => setImportOpen(true)}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:border-indigo-300 inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Database className="w-4 h-4 text-teal-600" />
                导入历史会话
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Translucent Detail Card */}
      {selectedNode && (
        <DetailCard
          node={selectedNode}
          detail={detail}
          connectedEdges={connectedEdges}
          onClose={() => handleSelectNode(null)}
          onJumpToNode={(id) => {
            const target = graph.nodes.find((n) => n.id === id);
            if (target) handleSelectNode(target);
          }}
        />
      )}

      {/* History Import Modal */}
      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImportDone={() => {
          fetchHealth();
          if (!demoMode) fetchGraph();
        }}
      />

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        demoMode={demoMode}
        health={health}
        onToggleDemo={toggleDemo}
        onClose={() => setSettingsOpen(false)}
        onSaved={fetchHealth}
      />
    </div>
  );
}
