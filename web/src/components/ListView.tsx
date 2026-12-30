import React from 'react';
import { FolderGit2, Link2, Sparkles } from 'lucide-react';
import { GraphNode, KIND_META, MemoryKind } from '../types';

interface ListViewProps {
  nodes: GraphNode[];
  query: string;
  matchedIds: Set<string>;
  kindFilter: MemoryKind | null;
  projectFilter: string | null;
  selectedId: string | null;
  onSelect: (node: GraphNode) => void;
}

export const ListView: React.FC<ListViewProps> = ({
  nodes,
  query,
  matchedIds,
  kindFilter,
  projectFilter,
  selectedId,
  onSelect,
}) => {
  const filtered = nodes.filter((n) => {
    if (kindFilter && n.kind !== kindFilter) return false;
    if (projectFilter && n.project !== projectFilter) return false;
    if (query.trim() && matchedIds.size > 0 && !matchedIds.has(n.id)) return false;
    return true;
  });

  return (
    <div className="h-full w-full overflow-y-auto pt-24 pb-24 px-6">
      <div className="max-w-5xl mx-auto">
        <div className="flex items-center justify-between mb-4">
          <div className="text-sm text-slate-500">
            共 <span className="font-semibold text-slate-800">{filtered.length}</span> 条记忆
            {query.trim() ? `（与“${query}”相关）` : ''}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((n) => {
            const meta = KIND_META[n.kind];
            const isSel = selectedId === n.id;
            return (
              <button
                key={n.id}
                onClick={() => onSelect(n)}
                className={`text-left p-4 rounded-2xl bg-white/90 hover:bg-white border transition-all cursor-pointer ${
                  isSel
                    ? 'border-indigo-400 ring-2 ring-indigo-100 shadow-md'
                    : 'border-slate-200/80 hover:border-indigo-200 hover:shadow-md shadow-xs'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                    style={{
                      backgroundColor: meta.softBg,
                      borderColor: meta.border,
                      color: meta.text,
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    {meta.label}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    <Link2 className="w-3 h-3" />
                    {n.degree}
                  </span>
                </div>
                <h3 className="text-[14px] font-semibold text-slate-900 mb-1.5 line-clamp-2">
                  {n.title}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed line-clamp-3 mb-3">
                  {n.content}
                </p>
                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-2 border-t border-slate-100">
                  <span className="inline-flex items-center gap-1">
                    <FolderGit2 className="w-3 h-3" />
                    {n.project || '默认'}
                  </span>
                  <span className="inline-flex items-center gap-1 text-indigo-500">
                    <Sparkles className="w-3 h-3" />
                    查看关联
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
