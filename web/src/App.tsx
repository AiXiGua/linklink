import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Sparkles,
  Search,
  MessageSquare,
  Folder,
  Sun,
  Moon,
  X,
  Clock,
  ArrowRight,
  GitBranch,
  History,
  Tag,
  Layers,
  Command,
  Activity,
  ChevronRight,
  BookOpen,
  User,
  Bot,
} from "lucide-react";
import type {
  HealthInfo,
  Memory,
  MemoryDetail,
  MemoryHit,
  MemoryKind,
  ProjectItem,
  SessionDetail,
  SessionHit,
} from "./types";

const KIND_META: Record<
  MemoryKind,
  { label: string; dot: string; badge: string; desc: string }
> = {
  preference: {
    label: "偏好",
    dot: "bg-violet-500",
    badge:
      "bg-violet-50 text-violet-700 ring-violet-200/80 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-500/30",
    desc: "开发习惯与个人偏好",
  },
  decision: {
    label: "决策",
    dot: "bg-indigo-500",
    badge:
      "bg-indigo-50 text-indigo-700 ring-indigo-200/80 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30",
    desc: "技术选型与产品决定",
  },
  convention: {
    label: "约定",
    dot: "bg-emerald-500",
    badge:
      "bg-emerald-50 text-emerald-700 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30",
    desc: "项目规范与接口约定",
  },
  pitfall: {
    label: "踩坑",
    dot: "bg-rose-500",
    badge:
      "bg-rose-50 text-rose-700 ring-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-500/30",
    desc: "问题根因与避坑指南",
  },
  todo: {
    label: "待办",
    dot: "bg-amber-500",
    badge:
      "bg-amber-50 text-amber-700 ring-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30",
    desc: "后续计划与遗留事项",
  },
};

const ALL_KINDS: MemoryKind[] = [
  "preference",
  "decision",
  "convention",
  "pitfall",
  "todo",
];

function formatRelativeTime(ms: number): string {
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatFullTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("linklink-theme");
    if (saved) return saved === "dark";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  });

  const [tab, setTab] = useState<"memories" | "sessions">("memories");
  const [query, setQuery] = useState("");
  const [selectedKind, setSelectedKind] = useState<MemoryKind | "">("");
  const [selectedProject, setSelectedProject] = useState("");
  const [includeSuperseded, setIncludeSuperseded] = useState(false);

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [memories, setMemories] = useState<MemoryHit[]>([]);
  const [sessions, setSessions] = useState<SessionHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveFlash, setLiveFlash] = useState<string | null>(null);

  const [drawer, setDrawer] = useState<
    | { type: "memory"; detail: MemoryDetail }
    | { type: "session"; detail: SessionDetail }
    | null
  >(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteMemories, setPaletteMemories] = useState<MemoryHit[]>([]);
  const [paletteSessions, setPaletteSessions] = useState<SessionHit[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const paletteInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("linklink-theme", dark ? "dark" : "light");
  }, [dark]);

  const fetchMeta = useCallback(async () => {
    try {
      const [hRes, pRes] = await Promise.all([
        fetch("/api/health"),
        fetch("/api/projects"),
      ]);
      if (hRes.ok) setHealth(await hRes.json());
      if (pRes.ok) {
        const pj = await pRes.json();
        setProjects(pj.projects ?? []);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  const fetchMemories = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (selectedKind) params.set("kind", selectedKind);
      if (selectedProject) params.set("project", selectedProject);
      if (includeSuperseded) params.set("include_superseded", "true");
      params.set("limit", "80");
      const res = await fetch(`/api/memories?${params}`);
      if (res.ok) {
        const data = await res.json();
        setMemories(data.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [query, selectedKind, selectedProject, includeSuperseded]);

  const fetchSessions = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (selectedProject) params.set("project", selectedProject);
      params.set("limit", "80");
      const res = await fetch(`/api/sessions?${params}`);
      if (res.ok) {
        const data = await res.json();
        setSessions(data.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [query, selectedProject]);

  useEffect(() => {
    void fetchMeta();
  }, [fetchMeta]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (tab === "memories") {
        void fetchMemories();
      } else {
        void fetchSessions();
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [tab, fetchMemories, fetchSessions]);

  // Live SSE updates
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setLiveConnected(true);
    es.onerror = () => setLiveConnected(false);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        void fetchMeta();
        if (data.type === "memory_updated") {
          void fetchMemories();
          setLiveFlash("已同步新记忆");
          setTimeout(() => setLiveFlash(null), 2400);
        } else if (data.type === "session_updated") {
          void fetchSessions();
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [fetchMeta, fetchMemories, fetchSessions]);

  // Global keyboard shortcuts: Ctrl+K / Cmd+K and Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        if (paletteOpen) {
          setPaletteOpen(false);
        } else if (drawer) {
          setDrawer(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, drawer]);

  useEffect(() => {
    if (paletteOpen) {
      setTimeout(() => paletteInputRef.current?.focus(), 30);
    } else {
      setPaletteQuery("");
    }
  }, [paletteOpen]);

  // Palette search
  useEffect(() => {
    if (!paletteOpen) return;
    const t = setTimeout(async () => {
      const q = paletteQuery.trim();
      const [mRes, sRes] = await Promise.all([
        fetch(`/api/memories?q=${encodeURIComponent(q)}&limit=6`),
        fetch(`/api/sessions?q=${encodeURIComponent(q)}&limit=4`),
      ]);
      if (mRes.ok) {
        const mj = await mRes.json();
        setPaletteMemories(mj.items ?? []);
      }
      if (sRes.ok) {
        const sj = await sRes.json();
        setPaletteSessions(sj.items ?? []);
      }
    }, 100);
    return () => clearTimeout(t);
  }, [paletteOpen, paletteQuery]);

  const openMemory = async (id: string) => {
    setDrawerLoading(true);
    try {
      const res = await fetch(`/api/memories/${encodeURIComponent(id)}`);
      if (res.ok) {
        const detail: MemoryDetail = await res.json();
        setDrawer({ type: "memory", detail });
      }
    } finally {
      setDrawerLoading(false);
    }
  };

  const openSession = async (id: string) => {
    setDrawerLoading(true);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`);
      if (res.ok) {
        const detail: SessionDetail = await res.json();
        setDrawer({ type: "session", detail });
      }
    } finally {
      setDrawerLoading(false);
    }
  };

  const activeMemoryId = drawer?.type === "memory" ? drawer.detail.memory.id : null;
  const activeSessionId = drawer?.type === "session" ? drawer.detail.session.id : null;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 transition-colors duration-200 dark:bg-[#0b0f17] dark:text-slate-100">
      {/* Left Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200/80 bg-white/80 backdrop-blur-sm dark:border-slate-800/80 dark:bg-[#0f1522]/90">
        {/* Brand */}
        <div className="flex items-center justify-between px-4 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm shadow-indigo-500/25">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight">
                <span>连连看</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  v{health?.version ?? "0.1.0"}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                linklink · 本地记忆库
              </div>
            </div>
          </div>

          <button
            onClick={() => setDark((d) => !d)}
            title={dark ? "切换浅色主题" : "切换深色主题"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>

        {/* Nav */}
        <nav className="space-y-1 px-3">
          <button
            onClick={() => setTab("memories")}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
              tab === "memories"
                ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                : "text-slate-600 hover:bg-slate-100/80 dark:text-slate-400 dark:hover:bg-slate-800/60"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Layers className="h-4 w-4" />
              记忆库
            </span>
            <span className="rounded-full bg-white/80 px-2 py-0.5 text-xs tabular-nums text-slate-500 shadow-2xs dark:bg-slate-800 dark:text-slate-400">
              {health?.counts.memories_active ?? 0}
            </span>
          </button>

          <button
            onClick={() => setTab("sessions")}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition ${
              tab === "sessions"
                ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                : "text-slate-600 hover:bg-slate-100/80 dark:text-slate-400 dark:hover:bg-slate-800/60"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <MessageSquare className="h-4 w-4" />
              会话记录
            </span>
            <span className="rounded-full bg-white/80 px-2 py-0.5 text-xs tabular-nums text-slate-500 shadow-2xs dark:bg-slate-800 dark:text-slate-400">
              {health?.counts.sessions ?? 0}
            </span>
          </button>
        </nav>

        {/* Scrollable Filters */}
        <div className="mt-5 flex-1 space-y-5 overflow-y-auto px-3 pb-4">
          {tab === "memories" && (
            <div>
              <div className="mb-2 px-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
                记忆类型
              </div>
              <div className="space-y-0.5">
                <button
                  onClick={() => setSelectedKind("")}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    selectedKind === ""
                      ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-600 hover:bg-slate-100/60 dark:text-slate-400 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <span className="h-2 w-2 rounded-full bg-slate-400" />
                  全部类型
                </button>
                {ALL_KINDS.map((k) => (
                  <button
                    key={k}
                    onClick={() => setSelectedKind(selectedKind === k ? "" : k)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      selectedKind === k
                        ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                        : "text-slate-600 hover:bg-slate-100/60 dark:text-slate-400 dark:hover:bg-slate-800/40"
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${KIND_META[k].dot}`} />
                    <span>{KIND_META[k].label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 px-2 text-[11px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
              项目
            </div>
            <div className="space-y-0.5">
              <button
                onClick={() => setSelectedProject("")}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  selectedProject === ""
                    ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                    : "text-slate-600 hover:bg-slate-100/60 dark:text-slate-400 dark:hover:bg-slate-800/40"
                }`}
              >
                <Folder className="h-3.5 w-3.5 text-slate-400" />
                <span className="truncate">全部项目</span>
              </button>
              {projects.map((p) => (
                <button
                  key={p.name}
                  onClick={() =>
                    setSelectedProject(selectedProject === p.name ? "" : p.name)
                  }
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    selectedProject === p.name
                      ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                      : "text-slate-600 hover:bg-slate-100/60 dark:text-slate-400 dark:hover:bg-slate-800/40"
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="truncate">{p.name}</span>
                  </span>
                  <span className="text-[11px] tabular-nums text-slate-400">
                    {p.count}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Status Footer */}
        <div className="border-t border-slate-200/80 p-3 dark:border-slate-800/80">
          <div className="rounded-xl bg-slate-50/90 p-2.5 ring-1 ring-slate-200/70 dark:bg-slate-900/70 dark:ring-slate-800">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
                <span className="relative flex h-2 w-2">
                  <span
                    className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${
                      liveConnected ? "animate-ping bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      liveConnected ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                </span>
                {health?.counts.pending_jobs
                  ? `整理中 (${health.counts.pending_jobs})`
                  : liveConnected
                  ? "服务在线"
                  : "重连中..."}
              </span>
              <span className="text-[10px] text-slate-400">BM25 中文</span>
            </div>
            <div
              className="mt-1.5 truncate text-[11px] text-slate-400 dark:text-slate-500"
              title={health?.llm.model ?? ""}
            >
              模型: {health?.llm.model ?? "—"}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Search Bar */}
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200/80 bg-white/75 px-6 py-3.5 backdrop-blur-md dark:border-slate-800/80 dark:bg-[#0f1522]/75">
          <div className="relative flex max-w-xl flex-1 items-center">
            <Search className="pointer-events-none absolute left-3.5 h-4 w-4 text-slate-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tab === "memories"
                  ? "搜索记忆、偏好、踩坑记录或代码标识符..."
                  : "搜索历史会话标题或摘要..."
              }
              className="w-full rounded-xl border border-slate-200/90 bg-slate-50/80 py-2 pl-10 pr-20 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-indigo-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15 dark:border-slate-700/80 dark:bg-slate-900/70 dark:text-slate-100 dark:focus:border-indigo-500 dark:focus:bg-slate-900"
            />
            {query ? (
              <button
                onClick={() => setQuery("")}
                className="absolute right-3 rounded p-0.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600 dark:hover:bg-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                onClick={() => setPaletteOpen(true)}
                className="absolute right-2.5 flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-400 shadow-2xs transition hover:border-slate-300 hover:text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
              >
                <Command className="h-3 w-3" />K
              </button>
            )}
          </div>

          <div className="flex items-center gap-3">
            {liveFlash && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30">
                <Activity className="h-3.5 w-3.5" />
                {liveFlash}
              </span>
            )}
            {tab === "memories" && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-500 select-none dark:text-slate-400">
                <input
                  type="checkbox"
                  checked={includeSuperseded}
                  onChange={(e) => setIncludeSuperseded(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600"
                />
                显示已替代历史
              </label>
            )}
          </div>
        </header>

        {/* List Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === "memories" ? (
            <div className="mx-auto max-w-4xl">
              <div className="mb-4 flex items-center justify-between">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {loading
                    ? "检索中..."
                    : `共 ${memories.length} 条记忆${selectedProject ? ` · 项目 ${selectedProject}` : ""}${
                        selectedKind ? ` · ${KIND_META[selectedKind].label}` : ""
                      }`}
                </div>
              </div>

              {memories.length === 0 && !loading ? (
                <EmptyState
                  title={query ? "没有找到匹配的记忆" : "记忆库还是空的"}
                  desc={
                    query
                      ? "试试换个关键词，或清空左侧的类型/项目筛选条件。"
                      : "在 OpenCode 中正常对话，每轮结束后连连看会自动整理高价值记忆并实时出现在这里。"
                  }
                />
              ) : (
                <div className="grid gap-3">
                  {memories.map(({ memory }) => {
                    const meta = KIND_META[memory.kind] ?? KIND_META.decision;
                    const isSelected = activeMemoryId === memory.id;
                    const isSuperseded = memory.status === "superseded";
                    return (
                      <button
                        key={memory.id}
                        onClick={() => void openMemory(memory.id)}
                        className={`animate-card-in group w-full rounded-2xl border p-4 text-left transition-all duration-150 ${
                          isSelected
                            ? "border-indigo-400 bg-indigo-50/40 shadow-sm ring-1 ring-indigo-400/30 dark:border-indigo-500/70 dark:bg-indigo-500/10"
                            : "border-slate-200/80 bg-white hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md hover:shadow-slate-200/40 dark:border-slate-800/90 dark:bg-[#111827] dark:hover:border-slate-700 dark:hover:shadow-black/30"
                        } ${isSuperseded ? "opacity-65" : ""}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${meta.badge}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                              {meta.label}
                            </span>
                            {memory.project && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <Folder className="h-3 w-3 text-slate-400" />
                                {memory.project}
                              </span>
                            )}
                            {isSuperseded && (
                              <span className="rounded-md bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                已被新结论替代
                              </span>
                            )}
                            {(memory.history.length > 0 || memory.supersedes) && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                                <GitBranch className="h-3 w-3" />
                                有演变记录
                              </span>
                            )}
                          </div>
                          <span className="flex items-center gap-1 text-[11px] text-slate-400">
                            <Clock className="h-3 w-3" />
                            {formatRelativeTime(memory.updated_at)}
                          </span>
                        </div>

                        <h3 className="mt-2.5 text-[15px] font-semibold tracking-tight text-slate-900 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-300">
                          {memory.title}
                        </h3>
                        <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300/90">
                          {memory.content}
                        </p>

                        {memory.tags.length > 0 && (
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            {memory.tags.map((t) => (
                              <span
                                key={t}
                                className="inline-flex items-center gap-1 rounded-md bg-slate-100/80 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800/80 dark:text-slate-400"
                              >
                                <Tag className="h-2.5 w-2.5" />
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-4xl">
              <div className="mb-4 text-xs text-slate-500 dark:text-slate-400">
                {loading ? "加载中..." : `共 ${sessions.length} 条历史会话`}
              </div>

              {sessions.length === 0 && !loading ? (
                <EmptyState
                  title={query ? "没有找到匹配的会话" : "还没有采集到会话"}
                  desc="运行 linklink install 并重启 OpenCode 后，对话会自动记录到这里。"
                />
              ) : (
                <div className="grid gap-3">
                  {sessions.map(({ session }) => {
                    const isSelected = activeSessionId === session.id;
                    return (
                      <button
                        key={session.id}
                        onClick={() => void openSession(session.id)}
                        className={`animate-card-in group w-full rounded-2xl border p-4 text-left transition-all duration-150 ${
                          isSelected
                            ? "border-indigo-400 bg-indigo-50/40 shadow-sm ring-1 ring-indigo-400/30 dark:border-indigo-500/70 dark:bg-indigo-500/10"
                            : "border-slate-200/80 bg-white hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md hover:shadow-slate-200/40 dark:border-slate-800/90 dark:bg-[#111827] dark:hover:border-slate-700 dark:hover:shadow-black/30"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 rounded-full ${
                                session.status === "active"
                                  ? "bg-emerald-500"
                                  : "bg-slate-400"
                              }`}
                            />
                            {session.project && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <Folder className="h-3 w-3 text-slate-400" />
                                {session.project}
                              </span>
                            )}
                            <span className="text-[11px] text-slate-400">
                              {session.message_count} 条消息
                            </span>
                          </div>
                          <span className="flex items-center gap-1 text-[11px] text-slate-400">
                            <Clock className="h-3 w-3" />
                            {formatRelativeTime(session.updated_at)}
                          </span>
                        </div>
                        <h3 className="mt-2 text-[15px] font-semibold text-slate-900 group-hover:text-indigo-600 dark:text-slate-100 dark:group-hover:text-indigo-300">
                          {session.title || "未命名会话"}
                        </h3>
                        <p className="mt-1.5 line-clamp-2 text-sm text-slate-600 dark:text-slate-400">
                          {session.summary || "等待本轮对话结束后自动生成摘要..."}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Right Slide-in Detail Panel */}
      {drawer && (
        <aside className="animate-slide-in flex w-[460px] shrink-0 flex-col border-l border-slate-200/80 bg-white shadow-2xl shadow-slate-900/5 dark:border-slate-800/80 dark:bg-[#0f1522] dark:shadow-black/40">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5 dark:border-slate-800/80">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
              {drawer.type === "memory" ? (
                <>
                  <BookOpen className="h-4 w-4 text-indigo-500" />
                  记忆详情
                </>
              ) : (
                <>
                  <MessageSquare className="h-4 w-4 text-indigo-500" />
                  会话详情
                </>
              )}
            </div>
            <button
              onClick={() => setDrawer(null)}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5">
            {drawerLoading ? (
              <div className="py-12 text-center text-sm text-slate-400">
                加载中...
              </div>
            ) : drawer.type === "memory" ? (
              <MemoryDetailView
                detail={drawer.detail}
                onOpenMemory={(id) => void openMemory(id)}
                onOpenSession={(id) => void openSession(id)}
              />
            ) : (
              <SessionDetailView
                detail={drawer.detail}
                onOpenMemory={(id) => void openMemory(id)}
              />
            )}
          </div>
        </aside>
      )}

      {/* Ctrl+K Command Palette */}
      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/40 pt-[12vh] backdrop-blur-xs"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="animate-palette-in w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xl dark:border-slate-700/80 dark:bg-[#111827]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-slate-200/80 px-4 py-3 dark:border-slate-800">
              <Search className="h-4 w-4 text-indigo-500" />
              <input
                ref={paletteInputRef}
                type="text"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="快速跳转记忆、会话或切换视图..."
                className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
              />
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-400 dark:bg-slate-800">
                ESC
              </span>
            </div>

            <div className="max-h-96 overflow-y-auto p-2">
              {paletteMemories.length > 0 && (
                <div className="mb-2">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">
                    记忆
                  </div>
                  {paletteMemories.map(({ memory }) => (
                    <button
                      key={memory.id}
                      onClick={() => {
                        setPaletteOpen(false);
                        void openMemory(memory.id);
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition hover:bg-indigo-50 dark:hover:bg-indigo-500/15"
                    >
                      <div className="flex items-center gap-2.5 truncate">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            KIND_META[memory.kind]?.dot ?? "bg-indigo-500"
                          }`}
                        />
                        <span className="truncate font-medium">
                          {memory.title}
                        </span>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    </button>
                  ))}
                </div>
              )}

              {paletteSessions.length > 0 && (
                <div className="mb-2">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">
                    会话
                  </div>
                  {paletteSessions.map(({ session }) => (
                    <button
                      key={session.id}
                      onClick={() => {
                        setPaletteOpen(false);
                        void openSession(session.id);
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-sm transition hover:bg-indigo-50 dark:hover:bg-indigo-500/15"
                    >
                      <div className="flex items-center gap-2.5 truncate">
                        <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate">
                          {session.title || "未命名会话"}
                        </span>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    </button>
                  ))}
                </div>
              )}

              <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
                <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">
                  快捷操作
                </div>
                <button
                  onClick={() => {
                    setDark((d) => !d);
                    setPaletteOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  切换为{dark ? "浅色" : "深色"}主题
                </button>
                <button
                  onClick={() => {
                    setTab(tab === "memories" ? "sessions" : "memories");
                    setPaletteOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ArrowRight className="h-4 w-4" />
                  切换到{tab === "memories" ? "会话记录" : "记忆库"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-white/60 px-6 py-16 text-center dark:border-slate-800 dark:bg-slate-900/40">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500 dark:bg-indigo-500/15 dark:text-indigo-300">
        <Sparkles className="h-6 w-6" />
      </div>
      <h3 className="mt-4 text-sm font-semibold text-slate-800 dark:text-slate-100">
        {title}
      </h3>
      <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        {desc}
      </p>
    </div>
  );
}

function MemoryDetailView({
  detail,
  onOpenMemory,
  onOpenSession,
}: {
  detail: MemoryDetail;
  onOpenMemory: (id: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const { memory, source_session, source_messages, superseded_by_memory, supersedes_memory } =
    detail;
  const meta = KIND_META[memory.kind] ?? KIND_META.decision;

  return (
    <div className="space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${meta.badge}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
            {meta.label}
          </span>
          {memory.project && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <Folder className="h-3 w-3 text-slate-400" />
              {memory.project}
            </span>
          )}
          {memory.status === "superseded" && (
            <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
              已替代
            </span>
          )}
        </div>

        <h2 className="mt-3 text-lg font-semibold leading-snug text-slate-900 dark:text-slate-50">
          {memory.title}
        </h2>
        <div className="mt-1.5 text-xs text-slate-400">
          更新于 {formatFullTime(memory.updated_at)}
        </div>
      </div>

      <div className="rounded-xl bg-slate-50 p-4 text-sm leading-relaxed whitespace-pre-wrap text-slate-700 ring-1 ring-slate-200/70 dark:bg-slate-900/70 dark:text-slate-200 dark:ring-slate-800">
        {memory.content}
      </div>

      {memory.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {memory.tags.map((t) => (
            <span
              key={t}
              className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >
              <Tag className="h-3 w-3 text-slate-400" />
              {t}
            </span>
          ))}
        </div>
      )}

      {/* Supersede / Evolution Links */}
      {(superseded_by_memory || supersedes_memory || memory.history.length > 0) && (
        <div className="space-y-2.5 border-t border-slate-200/80 pt-4 dark:border-slate-800">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <History className="h-3.5 w-3.5" />
            演变历史
          </div>

          {superseded_by_memory && (
            <button
              onClick={() => onOpenMemory(superseded_by_memory.id)}
              className="flex w-full items-center justify-between rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-left text-xs transition hover:bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10"
            >
              <div>
                <div className="font-medium text-amber-800 dark:text-amber-300">
                  已被更新的结论替代 →
                </div>
                <div className="mt-0.5 text-slate-700 dark:text-slate-200">
                  {superseded_by_memory.title}
                </div>
              </div>
              <ChevronRight className="h-4 w-4 text-amber-500" />
            </button>
          )}

          {supersedes_memory && (
            <button
              onClick={() => onOpenMemory(supersedes_memory.id)}
              className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left text-xs transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:bg-slate-800/80"
            >
              <div>
                <div className="font-medium text-slate-500 dark:text-slate-400">
                  替代了旧记忆
                </div>
                <div className="mt-0.5 text-slate-700 dark:text-slate-200">
                  {supersedes_memory.title}
                </div>
              </div>
              <ChevronRight className="h-4 w-4 text-slate-400" />
            </button>
          )}

          {memory.history.map((rev, i) => (
            <div
              key={i}
              className="rounded-xl border border-slate-200/70 bg-slate-50/60 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/40"
            >
              <div className="flex items-center justify-between text-slate-400">
                <span>合并前版本</span>
                <span>{formatFullTime(rev.timestamp)}</span>
              </div>
              <div className="mt-1 font-medium text-slate-700 dark:text-slate-200">
                {rev.previous_title}
              </div>
              <div className="mt-1 text-slate-500 dark:text-slate-400">
                {rev.previous_content}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Source Session */}
      {source_session && (
        <div className="space-y-3 border-t border-slate-200/80 pt-4 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
              <MessageSquare className="h-3.5 w-3.5" />
              来源会话
            </span>
            <button
              onClick={() => onOpenSession(source_session.id)}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
            >
              查看完整会话
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              {source_session.title || "未命名会话"}
            </div>
            {source_session.summary && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {source_session.summary}
              </p>
            )}
          </div>

          {source_messages.length > 0 && (
            <div className="space-y-2">
              {source_messages.slice(-4).map((m) => (
                <div
                  key={m.id}
                  className={`rounded-xl px-3 py-2 text-xs leading-relaxed ${
                    m.role === "user"
                      ? "bg-indigo-50/70 text-slate-800 dark:bg-indigo-500/15 dark:text-slate-100"
                      : "bg-slate-100/80 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300"
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1 text-[10px] font-medium text-slate-400">
                    {m.role === "user" ? (
                      <>
                        <User className="h-3 w-3" /> 用户
                      </>
                    ) : (
                      <>
                        <Bot className="h-3 w-3" /> 助手
                      </>
                    )}
                  </div>
                  <div className="line-clamp-4 whitespace-pre-wrap">{m.content}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SessionDetailView({
  detail,
  onOpenMemory,
}: {
  detail: SessionDetail;
  onOpenMemory: (id: string) => void;
}) {
  const { session, messages, memories } = detail;

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2">
          {session.project && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <Folder className="h-3 w-3 text-slate-400" />
              {session.project}
            </span>
          )}
          <span className="text-xs text-slate-400">
            {formatFullTime(session.started_at)}
          </span>
        </div>
        <h2 className="mt-2.5 text-lg font-semibold text-slate-900 dark:text-slate-50">
          {session.title || "未命名会话"}
        </h2>
        {session.summary && (
          <p className="mt-2 rounded-xl bg-indigo-50/70 p-3 text-xs leading-relaxed text-indigo-900 dark:bg-indigo-500/10 dark:text-indigo-200">
            {session.summary}
          </p>
        )}
      </div>

      {memories.length > 0 && (
        <div className="space-y-2 border-t border-slate-200/80 pt-4 dark:border-slate-800">
          <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            本次会话提炼的记忆 ({memories.length})
          </div>
          <div className="space-y-1.5">
            {memories.map((m: Memory) => (
              <button
                key={m.id}
                onClick={() => onOpenMemory(m.id)}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/80 px-3 py-2 text-left text-xs transition hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-indigo-500/50"
              >
                <div className="flex items-center gap-2 truncate">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      KIND_META[m.kind]?.dot ?? "bg-indigo-500"
                    }`}
                  />
                  <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                    {m.title}
                  </span>
                </div>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2.5 border-t border-slate-200/80 pt-4 dark:border-slate-800">
        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          对话记录 ({messages.length})
        </div>
        {messages.map((m) => (
          <div
            key={m.id}
            className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
              m.role === "user"
                ? "bg-indigo-50/80 text-slate-900 dark:bg-indigo-500/15 dark:text-slate-100"
                : "bg-slate-100/80 text-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
            }`}
          >
            <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="flex items-center gap-1 font-medium">
                {m.role === "user" ? (
                  <>
                    <User className="h-3 w-3" /> 用户
                  </>
                ) : (
                  <>
                    <Bot className="h-3 w-3" /> 助手
                  </>
                )}
              </span>
              <span>{formatRelativeTime(m.created_at)}</span>
            </div>
            <div className="whitespace-pre-wrap">{m.content}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
