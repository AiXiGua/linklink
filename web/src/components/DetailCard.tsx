import React from 'react';
import {
  Clock,
  FolderGit2,
  GitBranch,
  Link2,
  MessageSquare,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { GraphEdge, GraphNode, KIND_META, MemoryDetailResponse } from '../types';

interface DetailCardProps {
  node: GraphNode;
  detail: MemoryDetailResponse | null;
  connectedEdges: Array<{ edge: GraphEdge; neighbor: GraphNode }>;
  onClose: () => void;
  onJumpToNode: (nodeId: string) => void;
}

function formatTime(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

export const DetailCard: React.FC<DetailCardProps> = ({
  node,
  detail,
  connectedEdges,
  onClose,
  onJumpToNode,
}) => {
  const meta = KIND_META[node.kind];
  const mem = detail?.memory;

  return (
    <aside className="fixed top-20 right-5 bottom-5 w-[390px] max-w-[calc(100vw-2.5rem)] z-30 glass-panel rounded-2xl flex flex-col overflow-hidden animate-slide-in">
      {/* Header */}
      <div className="px-5 pt-4 pb-3.5 border-b border-slate-200/70 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-2">
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border"
              style={{
                backgroundColor: meta.softBg,
                borderColor: meta.border,
                color: meta.text,
              }}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: meta.color }}
              />
              {meta.label}
            </span>
            {node.project && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600">
                <FolderGit2 className="w-3 h-3 text-slate-400" />
                {node.project}
              </span>
            )}
            {node.status === 'superseded' && (
              <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">
                已被新结论替代
              </span>
            )}
          </div>
          <h2 className="text-[16px] font-semibold text-slate-900 leading-snug">
            {node.title}
          </h2>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100/80 transition-colors shrink-0 cursor-pointer"
          aria-label="关闭详情"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Content */}
        <div>
          <p className="text-[14px] leading-relaxed text-slate-700 whitespace-pre-wrap">
            {node.content}
          </p>
        </div>

        {/* Tags */}
        {node.tags.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <Tag className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
            {node.tags.map((t) => (
              <span
                key={t}
                className="px-2.5 py-0.5 rounded-lg text-xs font-medium bg-slate-100/90 text-slate-600 border border-slate-200/70"
              >
                #{t}
              </span>
            ))}
          </div>
        )}

        {/* Connected Memories (连连看跳转) */}
        {connectedEdges.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2.5">
              <Link2 className="w-3.5 h-3.5 text-indigo-500" />
              连连看关联（{connectedEdges.length}）
            </div>
            <div className="space-y-2">
              {connectedEdges.map(({ edge, neighbor }) => {
                const nMeta = KIND_META[neighbor.kind];
                const relation = edge.semantic?.relation;
                return (
                  <button
                    key={edge.id}
                    onClick={() => onJumpToNode(neighbor.id)}
                    className="w-full text-left p-2.5 rounded-xl bg-white/80 hover:bg-indigo-50/60 border border-slate-200/80 hover:border-indigo-200 transition-all group cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: nMeta.color }}
                        />
                        {nMeta.label} · {neighbor.project || '默认'}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 group-hover:bg-indigo-100/80 group-hover:text-indigo-700 transition-colors">
                        {edge.kind === 'supersedes'
                          ? (edge.source === node.id ? '替代旧结论' : '已被此结论替代')
                          : edge.label}
                      </span>
                    </div>
                    <div className="text-[13px] font-medium text-slate-800 group-hover:text-indigo-900 line-clamp-1">
                      {neighbor.title}
                    </div>
                    {edge.semantic && (
                      <div className="mt-1 text-[12px] leading-5 text-teal-700">
                        {edge.semantic.status === 'inferred' ? '推断' : '已确认'} · 无向 · {edge.semantic.version === 'embedding-v1' ? '向量余弦相似度' : '概念相似度'} {Math.round(edge.semantic.similarity * 100)}%
                        {edge.semantic.version === 'embedding-v1'
                          ? <div>标题和正文的向量接近，仅表示主题相似。</div>
                          : <div>「{edge.semantic.evidence[edge.source === node.id ? 0 : 1]}」与「{edge.semantic.evidence[edge.source === node.id ? 1 : 0]}」均匹配“{edge.semantic.concept}”。仅表示主题相近。</div>}
                        {relation && (
                          <div className="mt-2 border-t pt-1 text-amber-700">
                            未核实 · 模型自评 {Math.round(relation.confidence * 100)}%
                            <div>{relation.source === node.id ? '当前记忆' : '关联记忆'}
                              {{ depends_on: '依赖', supports: '支持', solves: '解决' }[relation.kind]}
                              {relation.target === node.id ? '当前记忆' : '关联记忆'}</div>
                            <div>起点「{relation.source_quote}」</div>
                            <div>终点「{relation.target_quote}」</div>
                          </div>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Revision History */}
        {mem && mem.history && mem.history.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">
              <GitBranch className="w-3.5 h-3.5 text-teal-600" />
              演进记录
            </div>
            <div className="space-y-2">
              {mem.history.map((rev, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-xl bg-slate-50/90 border border-slate-200/70 text-xs text-slate-600"
                >
                  <div className="flex items-center justify-between text-slate-400 mb-1">
                    <span className="font-medium text-slate-600">
                      {rev.action === 'supersede' ? '替代旧结论' : '合并更新'}
                    </span>
                    <span>{formatTime(rev.timestamp)}</span>
                  </div>
                  <div className="text-slate-700 font-medium">{rev.previous_title}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Source Session */}
        {detail?.source_session && (
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">
              <MessageSquare className="w-3.5 h-3.5 text-amber-500" />
              来源会话
            </div>
            <div className="p-3 rounded-xl bg-slate-50/90 border border-slate-200/70">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-xs font-semibold text-slate-800 line-clamp-1">
                  {detail.source_session.title || detail.source_session.id}
                </span>
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500 shrink-0">
                  {detail.source_session.source || 'opencode'}
                </span>
              </div>
              {detail.source_session.summary && (
                <p className="text-xs text-slate-600 leading-relaxed mt-1">
                  {detail.source_session.summary}
                </p>
              )}
              {detail.source_messages && detail.source_messages.length > 0 && (
                <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 space-y-2 max-h-40 overflow-y-auto">
                  {detail.source_messages.slice(-4).map((m) => (
                    <div key={m.id} className="text-xs">
                      <span className="font-semibold text-slate-500 mr-1.5">
                        {m.role === 'user' ? '用户' : '助手'}:
                      </span>
                      <span className="text-slate-600 line-clamp-2">{m.content}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer metadata */}
      <div className="px-5 py-2.5 border-t border-slate-200/70 bg-slate-50/60 flex items-center justify-between text-[11px] text-slate-400">
        <span className="inline-flex items-center gap-1">
          <Clock className="w-3 h-3" />
          更新于 {formatTime(node.updated_at)}
        </span>
        <span className="inline-flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-indigo-400" />
          关联度 {node.degree}
        </span>
      </div>
    </aside>
  );
};
