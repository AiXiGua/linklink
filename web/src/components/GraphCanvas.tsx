import React, { useEffect, useRef } from 'react';
import {
  EdgeKind,
  GraphData,
  GraphEdge,
  GraphNode,
  GraphQueryResult,
  MemoryKind,
} from '../types';
import {
  CanvasTheme,
  ChainLayoutMode,
  getCanvasTheme,
  PaletteId,
  rgba as hexA,
  ThemeMode,
  useTheme,
} from '../theme';

interface SimNode extends GraphNode {
  homeX: number;
  homeY: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  vx: number;
  vy: number;
  radius: number;
  projIndex: number;
  alpha: number;
  pillW: number;
  pillH: number;
  pillTitle: string;
  pillFont: string;
  pillLeftPad: number;
  pillTruncated: boolean;
  glyphRadius: number;
  glyphReserve: number;
}

interface SimEdge extends GraphEdge {
  sourceNode: SimNode;
  targetNode: SimNode;
  curveOffset: number;
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface GraphCanvasProps {
  graph: GraphData;
  queryResult: GraphQueryResult | null;
  selectedId: string | null;
  kindFilter: MemoryKind | null;
  projectFilter: string | null;
  onSelectNode: (node: GraphNode | null) => void;
  cameraAction: { type: 'fit' | 'zoom_in' | 'zoom_out'; seq: number } | null;
  chainLayout?: ChainLayoutMode;
  paused?: boolean;
}

const FONT_FAMILY =
  '"Inter", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", system-ui, sans-serif';

let measureCtxCache: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtxCache) return measureCtxCache;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  measureCtxCache = c.getContext('2d');
  return measureCtxCache;
}

const textWidthCache = new Map<string, number>();
const ellipsizeCache = new Map<string, { text: string; width: number; truncated: boolean }>();

function clearTextCaches() {
  textWidthCache.clear();
  ellipsizeCache.clear();
}

function measureTextCached(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  font: string
): number {
  const key = font + '\0' + text;
  const cached = textWidthCache.get(key);
  if (cached !== undefined) return cached;
  const m = ctx || getMeasureCtx();
  if (!m) return text.length * 11;
  m.font = font;
  const w = m.measureText(text).width;
  if (textWidthCache.size > 5000) textWidthCache.clear();
  textWidthCache.set(key, w);
  return w;
}

function ellipsizeToWidth(
  ctx: CanvasRenderingContext2D | null,
  text: string,
  font: string,
  maxWidth: number
): { text: string; width: number; truncated: boolean } {
  const maxWKey = Math.round(maxWidth);
  const key = font + '\0' + maxWKey + '\0' + text;
  const cached = ellipsizeCache.get(key);
  if (cached) return cached;

  const fullW = measureTextCached(ctx, text, font);
  if (fullW <= maxWidth) {
    const res = { text, width: fullW, truncated: false };
    if (ellipsizeCache.size > 5000) ellipsizeCache.clear();
    ellipsizeCache.set(key, res);
    return res;
  }
  const ellipsis = '…';
  const ellW = measureTextCached(ctx, ellipsis, font);
  const budget = Math.max(12, maxWidth - ellW);
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const w = measureTextCached(ctx, text.slice(0, mid), font);
    if (w <= budget) lo = mid;
    else hi = mid - 1;
  }
  const cut = text.slice(0, Math.max(1, lo)).trimEnd() + ellipsis;
  const res = { text: cut, width: measureTextCached(ctx, cut, font), truncated: true };
  if (ellipsizeCache.size > 5000) ellipsizeCache.clear();
  ellipsizeCache.set(key, res);
  return res;
}

const fontPartsCache = new Map<string, { weight: string; size: number }>();
const canvasPixelScale = new WeakMap<CanvasRenderingContext2D, { x: number; y: number }>();

function screenFont(font: string, zoom: number, minimum: number): string {
  let parts = fontPartsCache.get(font);
  if (!parts) {
    const a = font.indexOf(' ');
    const b = font.indexOf(' ', a + 1);
    parts = { weight: font.slice(0, a), size: parseFloat(font.slice(a + 1, b)) };
    if (fontPartsCache.size > 500) fontPartsCache.clear();
    fontPartsCache.set(font, parts);
  }
  // Nominal size at 1x; zooming changes screen text size more gradually.
  const factor = zoom < 1
    ? Math.pow(Math.max(zoom, 0.1), 0.2)
    : Math.min(1.55, 1 + Math.max(0, zoom - 1.15) * 0.55);
  const size = Math.round(Math.max(minimum, parts.size * factor));
  return parts.weight + ' ' + size + 'px ' + FONT_FAMILY;
}

function fontSizeOf(font: string): number {
  const a = font.indexOf(' ');
  return parseFloat(font.slice(a + 1));
}

// Render directly at device resolution instead of scaling glyphs with the camera.
function fillCrispText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  font: string
) {
  const m = ctx.getTransform();
  const scale = canvasPixelScale.get(ctx);
  const dpr = scale?.x ?? 1;
  const dprY = scale?.y ?? 1;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dprY, 0, 0);
  ctx.font = font;
  let px = m.a * x + m.c * y + m.e;
  const py = m.b * x + m.d * y + m.f;
  if (ctx.textAlign === 'center' || ctx.textAlign === 'right') {
    const width = measureTextCached(ctx, text, font) * dpr;
    px -= ctx.textAlign === 'center' ? width / 2 : width;
    ctx.textAlign = 'left';
  }
  ctx.fillText(text, Math.round(px) / dpr, Math.round(py) / dprY);
  ctx.restore();
}

function tabularDigitWidth(ctx: CanvasRenderingContext2D, font: string): number {
  let width = 0;
  for (let i = 0; i <= 9; i++) {
    width = Math.max(width, measureTextCached(ctx, String(i), font));
  }
  return width;
}

function computePillMetrics(
  ctx: CanvasRenderingContext2D | null,
  n: SimNode,
  hop: number
) {
  const fontSize = hop === 0 ? 14 : 13;
  const fontWeight = hop === 0 ? 600 : 500;
  const font = fontWeight + ' ' + fontSize + 'px ' + FONT_FAMILY;
  const pillH = hop === 0 ? 38 : hop === 1 ? 34 : 32;
  const minW = hop === 0 ? 144 : hop === 1 ? 132 : 124;
  const maxW = hop === 0 ? 320 : hop === 1 ? 280 : 260;
  const glyphRadius = hop === 0 ? 8.6 : hop === 1 ? 7.6 : 7.2;

  const badgeX = pillH * 0.5;
  const leftPad = Math.ceil(badgeX + glyphRadius + (hop === 0 ? 10 : 8));
  const rightPad = 14;
  const maxTextW = Math.max(60, maxW - leftPad - rightPad);

  const measured = ellipsizeToWidth(ctx, n.title, font, maxTextW);
  const pillW = Math.ceil(
    Math.max(minW, Math.min(maxW, leftPad + measured.width + rightPad))
  );

  // The type glyph is drawn inside the pill (where the old number badge was),
  // so the pill itself is the node and nothing extends beyond its bounds.
  const glyphReserve = 0;

  n.pillFont = font;
  n.pillTitle = measured.text;
  n.pillTruncated = measured.truncated;
  n.pillH = pillH;
  n.pillW = pillW;
  n.pillLeftPad = leftPad;
  n.glyphRadius = glyphRadius;
  n.glyphReserve = glyphReserve;
}

function boxesOverlap(a: Box, b: Box, pad = 0): boolean {
  return !(
    a.x2 + pad < b.x1 ||
    a.x1 - pad > b.x2 ||
    a.y2 + pad < b.y1 ||
    a.y1 - pad > b.y2
  );
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function roundedPoly(c: CanvasRenderingContext2D, pts: number[][], rad: number) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
    const a1 = [
      p1[0] + ((p0[0] - p1[0]) / d1) * rad,
      p1[1] + ((p0[1] - p1[1]) / d1) * rad,
    ];
    const a2 = [
      p1[0] + ((p2[0] - p1[0]) / d2) * rad,
      p1[1] + ((p2[1] - p1[1]) / d2) * rad,
    ];
    if (i === 0) c.moveTo(a1[0], a1[1]);
    else c.lineTo(a1[0], a1[1]);
    c.quadraticCurveTo(p1[0], p1[1], a2[0], a2[1]);
  }
  c.closePath();
}

function traceShape(
  c: CanvasRenderingContext2D,
  kind: MemoryKind,
  cx: number,
  cy: number,
  r: number
) {
  c.beginPath();
  if (kind === 'pitfall') {
    const pts = [
      [cx, cy - r * 1.08],
      [cx + r * 1.02, cy + r * 0.78],
      [cx - r * 1.02, cy + r * 0.78],
    ];
    roundedPoly(c, pts, r * 0.22);
  } else if (kind === 'convention') {
    const pts: number[][] = [];
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 3;
      pts.push([cx + Math.cos(a) * r * 1.06, cy + Math.sin(a) * r * 1.06]);
    }
    roundedPoly(c, pts, r * 0.18);
  } else if (kind === 'preference') {
    const s = r * 1.12;
    c.moveTo(cx, cy + s * 0.86);
    c.bezierCurveTo(
      cx - s * 1.15,
      cy + s * 0.1,
      cx - s * 0.72,
      cy - s * 0.95,
      cx,
      cy - s * 0.32
    );
    c.bezierCurveTo(
      cx + s * 0.72,
      cy - s * 0.95,
      cx + s * 1.15,
      cy + s * 0.1,
      cx,
      cy + s * 0.86
    );
    c.closePath();
  } else if (kind === 'todo') {
    const h = r * 0.92;
    const rr = r * 0.42;
    c.moveTo(cx - h + rr, cy - h);
    c.arcTo(cx + h, cy - h, cx + h, cy + h, rr);
    c.arcTo(cx + h, cy + h, cx - h, cy + h, rr);
    c.arcTo(cx - h, cy + h, cx - h, cy - h, rr);
    c.arcTo(cx - h, cy - h, cx + h, cy - h, rr);
    c.closePath();
  } else {
    c.arc(cx, cy, r, 0, Math.PI * 2);
  }
}

function kindGradient(
  c: CanvasRenderingContext2D,
  th: CanvasTheme,
  kind: MemoryKind,
  cx: number,
  cy: number,
  r: number
) {
  const g = th.kinds[kind];
  const grad = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  grad.addColorStop(0, g.a);
  grad.addColorStop(1, g.b);
  return grad;
}

function buildRingSprite(
  th: CanvasTheme,
  kind: MemoryKind,
  radius: number,
  dpr: number
): HTMLCanvasElement {
  const pad = 10;
  const logical = (radius + pad) * 2;
  const off = document.createElement('canvas');
  off.width = Math.ceil(logical * dpr);
  off.height = Math.ceil(logical * dpr);
  const c = off.getContext('2d');
  if (!c) return off;
  c.scale(dpr, dpr);
  const cx = logical / 2;
  const cy = logical / 2;
  const g = th.kinds[kind];
  const lw = Math.max(1.8, radius * 0.30);

  c.save();
  if (th.dark) {
    c.shadowColor = hexA(g.a, 0.38);
    c.shadowBlur = 7;
  } else {
    c.shadowColor = 'rgba(20, 24, 40, 0.12)';
    c.shadowBlur = 5;
    c.shadowOffsetY = 1.5;
  }
  traceShape(c, kind, cx, cy, radius);
  c.fillStyle = th.ringCore;
  c.fill();
  c.restore();

  traceShape(c, kind, cx, cy, radius);
  c.fillStyle = th.ringCore;
  c.fill();
  traceShape(c, kind, cx, cy, radius - lw / 2);
  c.lineWidth = lw;
  c.strokeStyle = kindGradient(c, th, kind, cx, cy, radius);
  c.lineJoin = 'round';
  c.stroke();

  traceShape(c, kind, cx, cy, Math.max(radius - lw - 0.4, 1));
  c.fillStyle = kindGradient(c, th, kind, cx, cy, radius);
  c.globalAlpha = th.dark ? 0.14 : 0.08;
  c.fill();
  c.globalAlpha = 1;
  return off;
}

function buildBackdrop(
  th: CanvasTheme,
  W: number,
  H: number,
  dpr: number
): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.ceil(W * dpr));
  off.height = Math.max(1, Math.ceil(H * dpr));
  const c = off.getContext('2d');
  if (!c) return off;
  c.scale(dpr, dpr);
  c.fillStyle = th.base;
  c.fillRect(0, 0, W, H);
  const span = Math.max(W, H);
  for (const [color, fx, fy, fr] of th.wash) {
    const cx = W * fx;
    const cy = H * fy;
    const rr = span * fr * 1.35;
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, rr);
    g.addColorStop(0, hexA(color, th.washAlpha));
    g.addColorStop(0.55, hexA(color, th.washAlpha * 0.42));
    g.addColorStop(1, hexA(color, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }
  c.strokeStyle = th.contour;
  c.lineWidth = 1.0;
  const lines = 15;
  for (let i = 0; i < lines; i++) {
    const baseY = (i / (lines - 1)) * (H + 160) - 80;
    c.beginPath();
    for (let x = -20; x <= W + 20; x += 14) {
      const t = x / W;
      const y =
        baseY +
        Math.sin(t * Math.PI * 1.6 + i * 0.42) * 44 +
        Math.sin(t * Math.PI * 3.1 + i * 0.23) * 16 +
        Math.cos(t * Math.PI * 0.9 + i * 0.7) * 20;
      if (x === -20) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  }
  return off;
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function quadPoint(
  x0: number,
  y0: number,
  cpx: number,
  cpy: number,
  x1: number,
  y1: number,
  t: number
) {
  const inv = 1 - t;
  return {
    x: inv * inv * x0 + 2 * inv * t * cpx + t * t * x1,
    y: inv * inv * y0 + 2 * inv * t * cpy + t * t * y1,
  };
}

function strokeQuadPartial(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  cpx: number,
  cpy: number,
  x1: number,
  y1: number,
  progress: number,
  fromEnd = false
) {
  const p = Math.max(0, Math.min(1, progress));
  ctx.beginPath();
  if (p >= 0.999) {
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(cpx, cpy, x1, y1);
    ctx.stroke();
    return;
  }
  const steps = 16;
  const startT = fromEnd ? 1 : 0;
  const start = quadPoint(x0, y0, cpx, cpy, x1, y1, startT);
  ctx.moveTo(start.x, start.y);
  for (let i = 1; i <= steps; i++) {
    const t = fromEnd ? 1 - (p * i) / steps : (p * i) / steps;
    const pt = quadPoint(x0, y0, cpx, cpy, x1, y1, t);
    ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();
}

function distToQuad(
  px: number,
  py: number,
  x0: number,
  y0: number,
  cpx: number,
  cpy: number,
  x1: number,
  y1: number
) {
  let best = Infinity;
  let prev = { x: x0, y: y0 };
  for (let i = 1; i <= 18; i++) {
    const pt = quadPoint(x0, y0, cpx, cpy, x1, y1, i / 18);
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    const len2 = dx * dx + dy * dy || 1;
    let u = ((px - prev.x) * dx + (py - prev.y) * dy) / len2;
    u = Math.max(0, Math.min(1, u));
    const qx = prev.x + dx * u;
    const qy = prev.y + dy * u;
    const d = Math.hypot(px - qx, py - qy);
    if (d < best) best = d;
    prev = pt;
  }
  return best;
}

interface PreviewPill {
  id: string;
  w: number;
  h: number;
  font: string;
  title: string;
  leftPad: number;
  glyphR: number;
  dx: number;
  dy: number;
  x: number;
  y: number;
  start: number;
  root: boolean;
  alpha: number;
  ox: number;
  oy: number;
}

interface PreviewLink {
  edgeId?: string;
  from: string;
  to: string;
  kind: EdgeKind;
  start: number;
  retiredAt: number | null;
}

interface HoverPreview {
  root: string;
  chain: boolean;
  started: number;
  glow: string;
  prevGlow: string | null;
  glowAt: number;
  pills: Map<string, PreviewPill>;
  links: PreviewLink[];
  exitAt: number | null;
}

const previewEase = (t: number) =>
  1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

function previewOpacity(p: HoverPreview, now: number, reduced: boolean): number {
  if (p.exitAt === null) return 1;
  if (reduced) return 0;
  return 1 - previewEase((now - p.exitAt) / 200);
}

function previewGlow(p: HoverPreview, id: string, now: number, reduced: boolean): number {
  const t = reduced ? 1 : previewEase((now - p.glowAt) / 160);
  if (p.glow === id) return t;
  if (p.prevGlow === id) return 1 - t;
  return 0;
}

function drawFlowingPillGlow(
  ctx: CanvasRenderingContext2D,
  th: CanvasTheme,
  w: number,
  h: number,
  now: number,
  reduceMotion: boolean,
  ease: number
) {
  const x = -w / 2;
  const y = -h / 2;
  const radius = h / 2;
  const flow = reduceMotion ? 0.15 : (now / 2400) % 1;
  const angle = flow * Math.PI * 2;
  const glowPad = 3.2;
  const gx0 = x - glowPad;
  const gy0 = y - glowPad;
  const gw = w + glowPad * 2;
  const gh = h + glowPad * 2;
  const gr = radius + glowPad;
  let border: CanvasGradient;
  if (typeof ctx.createConicGradient === 'function') {
    const cg = ctx.createConicGradient(angle, 0, 0);
    cg.addColorStop(0, hexA(th.accentA, 0.15));
    cg.addColorStop(0.18, th.accentA);
    cg.addColorStop(0.36, th.accentB);
    cg.addColorStop(0.5, th.dark ? '#F4F6FF' : '#FFFFFF');
    cg.addColorStop(0.64, th.accentB);
    cg.addColorStop(0.82, th.accentA);
    cg.addColorStop(1, hexA(th.accentA, 0.15));
    border = cg;
  } else {
    const lg = ctx.createLinearGradient(
      Math.cos(angle) * w,
      Math.sin(angle) * h,
      -Math.cos(angle) * w,
      -Math.sin(angle) * h
    );
    lg.addColorStop(0, th.accentA);
    lg.addColorStop(0.5, th.accentB);
    lg.addColorStop(1, th.accentA);
    border = lg;
  }
  ctx.save();
  drawRoundedRect(ctx, gx0 - 5, gy0 - 5, gw + 10, gh + 10, gr + 5);
  ctx.strokeStyle = border;
  ctx.globalAlpha = ease * (th.dark ? 0.34 : 0.22);
  ctx.lineWidth = 12;
  ctx.stroke();
  drawRoundedRect(ctx, gx0 - 2, gy0 - 2, gw + 4, gh + 4, gr + 2);
  ctx.strokeStyle = border;
  ctx.globalAlpha = ease * (th.dark ? 0.55 : 0.38);
  ctx.lineWidth = 5.5;
  ctx.stroke();
  drawRoundedRect(ctx, gx0, gy0, gw, gh, gr);
  ctx.strokeStyle = border;
  ctx.globalAlpha = ease * (th.dark ? 1 : 0.96);
  ctx.lineWidth = 2.6;
  ctx.stroke();
  ctx.restore();
}

function previewConnection(a: PreviewPill, b: PreviewPill) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dy) > (a.h + b.h) / 2 + 8) {
    const clamp = (v: number, w: number) =>
      Math.max(-Math.max(0, w / 2 - 20), Math.min(Math.max(0, w / 2 - 20), v));
    const dir = Math.sign(dy);
    return {
      p0: { x: a.x + clamp(dx * 0.24, a.w), y: a.y + dir * a.h / 2 },
      p1: { x: b.x - clamp(dx * 0.24, b.w), y: b.y - dir * b.h / 2 },
    };
  }
  const dir = dx >= 0 ? 1 : -1;
  return {
    p0: { x: a.x + dir * a.w / 2, y: a.y },
    p1: { x: b.x - dir * b.w / 2, y: b.y },
  };
}

function graphStructureKey(graph: GraphData): string {
  const nIds = graph.nodes.map((n) => n.id).sort().join(',');
  const eIds = graph.edges.map((e) => JSON.stringify([e.id, e.source, e.target, e.label, e.weight, e.semantic?.relation?.kind])).sort().join(',');
  return (graph.demo ? '1' : '0') + '|' + nIds + '|' + eIds;
}

const GraphCanvasInner: React.FC<GraphCanvasProps> = ({
  graph,
  queryResult,
  selectedId,
  kindFilter,
  projectFilter,
  onSelectNode,
  cameraAction,
  chainLayout = 'radial',
  paused = false,
}) => {
  const { mode: themeMode, palette } = useTheme();
  const themeRef = useRef<ThemeMode>(themeMode);
  const paletteRef = useRef<PaletteId>(palette);
  themeRef.current = themeMode;
  paletteRef.current = palette;

  const onSelectNodeRef = useRef(onSelectNode);
  onSelectNodeRef.current = onSelectNode;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<SimEdge[]>([]);
  const nodeMapRef = useRef<Map<string, SimNode>>(new Map());
  const projectsRef = useRef<string[]>([]);
  const overviewKeyIdsRef = useRef<Set<string>>(new Set());
  const spriteCacheRef = useRef<
    Map<string, { canvas: HTMLCanvasElement; pad: number }>
  >(new Map());
  const backdropRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(
    null
  );
  const prevBackdropRef = useRef<{
    canvas: HTMLCanvasElement;
    since: number;
  } | null>(null);
  const structureKeyRef = useRef<string>('');
  const lastDprRef = useRef<number>(
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  );

  const camRef = useRef({
    x: 0,
    y: 0,
    zoom: 0.9,
    tx: 0,
    ty: 0,
    tz: 0.9,
  });

  const hoverIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const isPanningRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const movedDuringDragRef = useRef(false);

  const queryRef = useRef<GraphQueryResult | null>(null);
  const selectedRef = useRef<string | null>(null);
  const kindFilterRef = useRef<MemoryKind | null>(null);
  const projectFilterRef = useRef<string | null>(null);
  const chainLayoutRef = useRef<ChainLayoutMode>(chainLayout);
  const pausedRef = useRef<boolean>(paused);
  const chainStartTimeRef = useRef<number>(0);
  const openedEdgeRef = useRef<string | null>(null);
  const openedNodeRef = useRef<string | null>(null);
  const pendingLabelNodeRef = useRef<string | null>(null);
  const hoverEdgeRef = useRef<string | null>(null);
  const pointerScreenRef = useRef({ x: 0, y: 0 });
  const chainEdgeHitsRef = useRef<
    Array<{
      id: string;
      from: string;
      to: string;
      text: string;
      color: string;
      x0: number;
      y0: number;
      cpx: number;
      cpy: number;
      x1: number;
      y1: number;
    }>
  >([]);
  const resetHoverPreviewRef = useRef<() => void>(() => {});
  const scheduleRenderRef = useRef<() => void>(() => {});
  const canvasSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const fontGenRef = useRef<number>(0);
  const clusterStatsRef = useRef<Array<{
    projName: string;
    cx: number;
    cy: number;
    minY: number;
    maxR: number;
    count: number;
    idx: number;
  }>>([]);
  const queryDerivedRef = useRef<{
    hopMap: Map<string, number>;
    seedOrder: Map<string, number>;
    activeEdgeMap: Map<string, {
      hop: number;
      from: string;
      to: string;
      label: string;
      kind: GraphEdge['kind'];
      weight: number;
    }>;
  }>({
    hopMap: new Map(),
    seedOrder: new Map(),
    activeEdgeMap: new Map(),
  });
  const overviewLabelCacheRef = useRef<{
    key: string;
    items: Array<{
      node: SimNode;
      box: Box;
      pw: number;
      ph: number;
      text: string;
      font: string;
      isForced: boolean;
    }>;
  }>({ key: '', items: [] });

  useEffect(() => {
    selectedRef.current = selectedId;
    scheduleRenderRef.current();
  }, [selectedId]);

  useEffect(() => {
    kindFilterRef.current = kindFilter;
    projectFilterRef.current = projectFilter;
    scheduleRenderRef.current();
  }, [kindFilter, projectFilter]);

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused) scheduleRenderRef.current();
  }, [paused]);

  useEffect(() => {
    scheduleRenderRef.current();
  }, [themeMode, palette]);

  const computeFitBounds = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    opts?: {
      topPad?: number;
      botPad?: number;
      leftPad?: number;
      rightPad?: number;
      maxZoom?: number;
    }
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const topPad = opts?.topPad ?? 108;
    const botPad = opts?.botPad ?? 106;
    const leftPad = opts?.leftPad ?? 68;
    const rightPad = opts?.rightPad ?? (selectedRef.current ? 420 : 68);
    const maxZoom = opts?.maxZoom ?? 1.2;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const spanX = Math.max(maxX - minX, 260);
    const spanY = Math.max(maxY - minY, 200);
    const availW = Math.max(rect.width - leftPad - rightPad, 240);
    const availH = Math.max(rect.height - topPad - botPad, 200);
    const zoom = Math.min(
      Math.max(Math.min(availW / spanX, availH / spanY), 0.35),
      maxZoom
    );

    camRef.current.tx = cx + (rightPad - leftPad) / (2 * zoom);
    camRef.current.ty = cy - (topPad - botPad) / (2 * zoom);
    camRef.current.tz = zoom;
  };

  const computeFitOverview = (targetNodes: SimNode[]) => {
    if (targetNodes.length === 0) return;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const n of targetNodes) {
      minX = Math.min(minX, n.homeX - 95);
      maxX = Math.max(maxX, n.homeX + 95);
      minY = Math.min(minY, n.homeY - 70);
      maxY = Math.max(maxY, n.homeY + 70);
    }
    computeFitBounds(minX, maxX, minY, maxY, {
      topPad: 112,
      botPad: 108,
      leftPad: 60,
      rightPad: 60,
      maxZoom: 1.15,
    });
  };

  // Explicit left-to-right layered DAG layout for query chains.
  // Guarantees zero overlap between pills, shaped glyphs, and reason labels even for 9-12+ nodes.
  const applyQueryLayout = (qr: GraphQueryResult | null) => {
    const nodes = simNodesRef.current;
    const nodeMap = nodeMapRef.current;

    if (!qr || qr.nodes.length === 0) {
      for (const n of nodes) {
        n.tx = n.homeX;
        n.ty = n.homeY;
      }
      if (nodes.length > 0 && !selectedRef.current) {
        computeFitOverview(nodes);
      }
      return;
    }

    const ctx = canvasRef.current?.getContext('2d') || getMeasureCtx();
    const hopMap = new Map<string, number>();
    const activeNodes: SimNode[] = [];
    for (const qn of qr.nodes) {
      const n = nodeMap.get(qn.id);
      if (!n) continue;
      hopMap.set(qn.id, qn.hop);
      computePillMetrics(ctx, n, qn.hop);
      activeNodes.push(n);
    }
    if (activeNodes.length === 0) return;

    const seedSet = new Set(qr.seeds);
    const parentMap = new Map<string, string>();
    const parentsAll = new Map<string, string[]>();
    for (const e of qr.edges) {
      if (!hopMap.has(e.from) || !hopMap.has(e.to)) continue;
      const hf = hopMap.get(e.from) ?? 0;
      const ht = hopMap.get(e.to) ?? 0;
      if (ht > hf) {
        if (!parentMap.has(e.to)) parentMap.set(e.to, e.from);
        const list = parentsAll.get(e.to);
        if (list) list.push(e.from);
        else parentsAll.set(e.to, [e.from]);
      } else if (seedSet.has(e.from) && !seedSet.has(e.to) && !parentMap.has(e.to)) {
        parentMap.set(e.to, e.from);
      }
    }

    const pos = new Map<string, { x: number; y: number }>();
    const seedOrder = new Map<string, number>();
    qr.seeds.forEach((id, i) => seedOrder.set(id, i));
    const layoutMode = chainLayoutRef.current;

    if (layoutMode === 'radial') {
      // Radial all-directions layout ("上下左右连接"): seeds centered, hop-1 distributed around 360°, hop-2 fanning outward
      const hop0: SimNode[] = [];
      const hop1: SimNode[] = [];
      const hop2: SimNode[] = [];
      for (const n of activeNodes) {
        const h = hopMap.get(n.id) ?? 2;
        if (h === 0) hop0.push(n);
        else if (h === 1) hop1.push(n);
        else hop2.push(n);
      }
      hop0.sort(
        (a, b) =>
          (seedOrder.get(a.id) ?? 999) - (seedOrder.get(b.id) ?? 999) ||
          a.homeY - b.homeY
      );
      const seedGap = 24;
      const seedTotalH =
        hop0.reduce((acc, n) => acc + n.pillH, 0) +
        Math.max(0, hop0.length - 1) * seedGap;
      let sy = -seedTotalH / 2;
      for (const n of hop0) {
        pos.set(n.id, { x: 0, y: sy + n.pillH / 2 });
        sy += n.pillH + seedGap;
      }

      // Order hop1 by parent seed index then home angle for minimal edge crossing
      const angleMap = new Map<string, number>();
      hop1.sort((a, b) => {
        const pa = parentMap.get(a.id);
        const pb = parentMap.get(b.id);
        const sa = pa ? (seedOrder.get(pa) ?? 0) : 0;
        const sb = pb ? (seedOrder.get(pb) ?? 0) : 0;
        if (sa !== sb) return sa - sb;
        return Math.atan2(a.homeY, a.homeX) - Math.atan2(b.homeY, b.homeX);
      });

      const maxSeedHalfW = hop0.reduce(
        (m, n) => Math.max(m, n.pillW / 2 + n.glyphReserve * 0.5),
        120
      );
      const maxH1HalfW = hop1.reduce(
        (m, n) => Math.max(m, n.pillW / 2 + n.glyphReserve * 0.5),
        110
      );
      const n1 = hop1.length;
      const rx1 = Math.max(240, maxSeedHalfW + maxH1HalfW + 64);
      const ry1 = Math.max(175, seedTotalH * 0.5 + 110 + n1 * 10);

      // Start at -Math.PI/2 + offset so nodes populate top, right, bottom, left evenly
      const startAng = n1 === 1 ? 0 : n1 === 2 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / Math.max(n1, 4);
      for (let i = 0; i < n1; i++) {
        const n = hop1[i];
        const ang = startAng + (i / n1) * Math.PI * 2;
        angleMap.set(n.id, ang);
        pos.set(n.id, {
          x: Math.cos(ang) * rx1,
          y: Math.sin(ang) * ry1,
        });
      }

      // Group hop2 by parent and fan outward along parent's angle
      const h2ByParent = new Map<string, SimNode[]>();
      for (const n of hop2) {
        const pid = parentMap.get(n.id) || (hop1[0]?.id ?? hop0[0]?.id ?? '');
        const list = h2ByParent.get(pid);
        if (list) list.push(n);
        else h2ByParent.set(pid, [n]);
      }
      const rx2 = rx1 + 250;
      const ry2 = ry1 + 135;
      h2ByParent.forEach((children, pid) => {
        const baseAng = angleMap.get(pid) ?? 0;
        const spread = Math.min(0.42, 0.24 * children.length);
        children.forEach((child, idx) => {
          const offset =
            children.length === 1
              ? 0
              : ((idx / (children.length - 1)) - 0.5) * spread * 2;
          const ang = baseAng + offset;
          const parentPos = pos.get(pid);
          if (parentPos && Math.abs(Math.cos(baseAng)) > 0.85) {
            // Use vertical space for side branches instead of extending the chain sideways.
            const side = Math.cos(baseAng) >= 0 ? 1 : -1;
            const vertical = children.length === 1 ? (side > 0 ? -1 : 1) : (idx === 0 ? -1 : 1);
            pos.set(child.id, {
              x: parentPos.x + side * 145,
              y: parentPos.y + vertical * 140,
            });
          } else {
            pos.set(child.id, {
              x: Math.cos(ang) * rx2,
              y: Math.sin(ang) * ry2,
            });
          }
        });
      });
    } else {
      // Left-to-right layered DAG layout ("向右连接")
      const colMap = new Map<number, SimNode[]>();
      for (const n of activeNodes) {
        const hop = hopMap.get(n.id) ?? 2;
        const list = colMap.get(hop);
        if (list) list.push(n);
        else colMap.set(hop, [n]);
      }
      const cols = Array.from(colMap.keys()).sort((a, b) => a - b);

      const colGap = 158;
      const rowGap = 26;
      const colX = new Map<number, number>();
      let cursorX = 0;
      cols.forEach((c, idx) => {
        const list = colMap.get(c)!;
        let leftExt = 0;
        let rightExt = 0;
        for (const n of list) {
          leftExt = Math.max(leftExt, n.pillW / 2 + n.glyphReserve);
          rightExt = Math.max(rightExt, n.pillW / 2);
        }
        if (idx === 0) {
          colX.set(c, leftExt);
          cursorX = leftExt + rightExt;
        } else {
          const cx = cursorX + colGap + leftExt;
          colX.set(c, cx);
          cursorX = cx + rightExt;
        }
      });

      for (const c of cols) {
        const list = colMap.get(c)!;
        if (c === cols[0]) {
          list.sort(
            (a, b) =>
              (seedOrder.get(a.id) ?? 999) - (seedOrder.get(b.id) ?? 999) ||
              a.homeY - b.homeY
          );
        } else {
          list.sort((a, b) => {
            const avgParentY = (id: string, fallback: number) => {
              const ps = parentsAll.get(id);
              if (!ps || ps.length === 0) {
                const p = parentMap.get(id);
                return p && pos.has(p) ? pos.get(p)!.y : fallback;
              }
              let sum = 0;
              let cnt = 0;
              for (const pid of ps) {
                const pp = pos.get(pid);
                if (pp) {
                  sum += pp.y;
                  cnt++;
                }
              }
              return cnt > 0 ? sum / cnt : fallback;
            };
            const ya = avgParentY(a.id, a.homeY);
            const yb = avgParentY(b.id, b.homeY);
            return ya - yb || a.id.localeCompare(b.id);
          });
        }

        const totalH =
          list.reduce((acc, n) => acc + n.pillH, 0) +
          Math.max(0, list.length - 1) * rowGap;
        let y = -totalH / 2;
        const cx = colX.get(c)!;
        for (const n of list) {
          pos.set(n.id, { x: cx, y: y + n.pillH / 2 });
          y += n.pillH + rowGap;
        }
      }
    }

    let rawMinX = Infinity,
      rawMaxX = -Infinity,
      rawMinY = Infinity,
      rawMaxY = -Infinity;
    for (const n of activeNodes) {
      const p = pos.get(n.id)!;
      rawMinX = Math.min(rawMinX, p.x - n.pillW / 2 - n.glyphReserve);
      rawMaxX = Math.max(rawMaxX, p.x + n.pillW / 2);
      rawMinY = Math.min(rawMinY, p.y - n.pillH / 2);
      rawMaxY = Math.max(rawMaxY, p.y + n.pillH / 2);
    }
    const offsetX = (rawMinX + rawMaxX) / 2;
    const offsetY = (rawMinY + rawMaxY) / 2;
    for (const n of activeNodes) {
      const p = pos.get(n.id)!;
      p.x -= offsetX;
      p.y -= offsetY;
    }

    // Give fitted chains enough room for readable text when the camera zooms out.
    const layoutCanvas = canvasRef.current;
    if (layoutCanvas) {
      const rect = layoutCanvas.getBoundingClientRect();
      const availW = Math.max(rect.width - 56 - (selectedRef.current ? 420 : 56), 240);
      const availH = Math.max(rect.height - 216, 200);
      const fittedZoom = Math.max(0.35, Math.min(
        1.15,
        availW / Math.max(rawMaxX - rawMinX + 44, 260),
        availH / Math.max(rawMaxY - rawMinY + 48, 200)
      ));
      if (fittedZoom < 1) {
        for (const n of activeNodes) {
          const hop = hopMap.get(n.id) ?? 2;
          const displayFont = screenFont(n.pillFont, fittedZoom, hop === 0 ? 13 : 12);
          const textWidth = measureTextCached(ctx, n.pillTitle, displayFont);
          // Allow for the slightly smaller fit after the pills are widened.
          const expectedZoom = Math.max(0.35, fittedZoom * (n.pillTruncated ? 1 : 0.9));
          const desired = Math.ceil(n.pillLeftPad + (textWidth + 4) / expectedZoom + 14);
          const limit = n.pillTruncated ? 1.3 : 1.8;
          n.pillW = Math.max(n.pillW, Math.min(desired, Math.ceil(n.pillW * limit)));
        }
      }
    }

    const padX = 30;
    const padY = 22;
    const maxIters = layoutMode === 'radial' ? 48 : 24;
    for (let iter = 0; iter < maxIters; iter++) {
      let moved = false;
      for (let i = 0; i < activeNodes.length; i++) {
        const a = activeNodes[i];
        const pa = pos.get(a.id)!;
        const ax1 = pa.x - a.pillW / 2 - a.glyphReserve;
        const ax2 = pa.x + a.pillW / 2;
        const ay1 = pa.y - a.pillH / 2;
        const ay2 = pa.y + a.pillH / 2;
        for (let j = i + 1; j < activeNodes.length; j++) {
          const b = activeNodes[j];
          const pb = pos.get(b.id)!;
          const bx1 = pb.x - b.pillW / 2 - b.glyphReserve;
          const bx2 = pb.x + b.pillW / 2;
          const by1 = pb.y - b.pillH / 2;
          const by2 = pb.y + b.pillH / 2;
          const ox = Math.min(ax2, bx2) - Math.max(ax1, bx1) + padX;
          const oy = Math.min(ay2, by2) - Math.max(ay1, by1) + padY;
          if (ox > 0 && oy > 0) {
            moved = true;
            if (oy <= ox) {
              const dir = pb.y >= pa.y ? 1 : -1;
              pa.y -= dir * oy * 0.52;
              pb.y += dir * oy * 0.52;
            } else {
              const dir = pb.x >= pa.x ? 1 : -1;
              pa.x -= dir * ox * 0.52;
              pb.x += dir * ox * 0.52;
            }
          }
        }
      }
      if (!moved) break;
    }

    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const n of nodes) {
      const p = pos.get(n.id);
      if (p) {
        n.tx = p.x;
        n.ty = p.y;
        minX = Math.min(minX, p.x - n.pillW / 2 - n.glyphReserve - 20);
        maxX = Math.max(maxX, p.x + n.pillW / 2 + 24);
        minY = Math.min(minY, p.y - n.pillH / 2 - 24);
        maxY = Math.max(maxY, p.y + n.pillH / 2 + 24);
      } else {
        n.tx = n.homeX;
        n.ty = n.homeY;
      }
    }

    if (activeNodes.length > 0 && isFinite(minX)) {
      computeFitBounds(minX, maxX, minY, maxY, {
        topPad: 108,
        botPad: 108,
        leftPad: 56,
        rightPad: selectedRef.current ? 420 : 56,
        maxZoom: 1.15,
      });
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (cancelled) return;
        clearTextCaches();
        fontGenRef.current += 1;
        overviewLabelCacheRef.current.key = '';
        if (queryRef.current && queryRef.current.nodes.length > 0) {
          applyQueryLayout(queryRef.current);
        }
        scheduleRenderRef.current();
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    resetHoverPreviewRef.current();
    queryRef.current = queryResult;
    chainStartTimeRef.current = performance.now();
    const pendingLabel = pendingLabelNodeRef.current;
    pendingLabelNodeRef.current = null;
    openedEdgeRef.current = null;
    hoverEdgeRef.current = null;
    if (
      pendingLabel &&
      queryResult &&
      queryResult.seeds.includes(pendingLabel)
    ) {
      openedNodeRef.current = pendingLabel;
    } else {
      openedNodeRef.current = null;
    }
    const hopMap = new Map<string, number>();
    const seedOrder = new Map<string, number>();
    const activeEdgeMap = new Map<
      string,
      {
        hop: number;
        from: string;
        to: string;
        label: string;
        kind: GraphEdge['kind'];
        weight: number;
      }
    >();
    if (queryResult) {
      queryResult.seeds.forEach((id, idx) => seedOrder.set(id, idx));
      for (const qn of queryResult.nodes) hopMap.set(qn.id, qn.hop);
      for (const ae of queryResult.edges) {
        activeEdgeMap.set(ae.id, {
          hop: ae.hop,
          from: ae.from,
          to: ae.to,
          label: ae.label,
          kind: ae.kind,
          weight: ae.weight,
        });
      }
    }
    queryDerivedRef.current = { hopMap, seedOrder, activeEdgeMap };
    applyQueryLayout(queryResult);
    scheduleRenderRef.current();
  }, [queryResult]);

  useEffect(() => {
    chainLayoutRef.current = chainLayout;
    if (queryRef.current && queryRef.current.nodes.length > 0) {
      applyQueryLayout(queryRef.current);
      scheduleRenderRef.current();
    }
  }, [chainLayout]);

  useEffect(() => {
    if (!cameraAction) return;
    if (cameraAction.type === 'fit') {
      if (queryRef.current && queryRef.current.nodes.length > 0) {
        applyQueryLayout(queryRef.current);
      } else {
        computeFitOverview(simNodesRef.current);
      }
    } else if (cameraAction.type === 'zoom_in') {
      camRef.current.tz = Math.min(camRef.current.tz * 1.28, 2.5);
    } else if (cameraAction.type === 'zoom_out') {
      camRef.current.tz = Math.max(camRef.current.tz / 1.28, 0.32);
    }
    scheduleRenderRef.current();
  }, [cameraAction]);

  // Build or incrementally update force layout WITHOUT jumping settled nodes
  useEffect(() => {
    const nextKey = graphStructureKey(graph);
    const prevNodes = simNodesRef.current;

    if (prevNodes.length > 0 && nextKey === structureKeyRef.current) {
      const incomingMap = new Map(graph.nodes.map((n) => [n.id, n]));
      for (const sn of prevNodes) {
        const inc = incomingMap.get(sn.id);
        if (inc) {
          sn.title = inc.title;
          sn.content = inc.content;
          sn.degree = inc.degree;
          sn.status = inc.status;
          sn.updated_at = inc.updated_at;
          sn.kind = inc.kind;
          sn.project = inc.project;
          sn.radius = Math.min(6.0 + Math.sqrt(inc.degree + 1) * 1.65, 11.0);
        }
      }
      overviewLabelCacheRef.current.key = '';
      scheduleRenderRef.current();
      return;
    }

    const hadPrevious = prevNodes.length > 0;
    const prevById = new Map<string, SimNode>(prevNodes.map((n) => [n.id, n]));
    structureKeyRef.current = nextKey;

    const projects = Array.from(
      new Set(graph.nodes.map((n) => n.project || '默认项目'))
    ).sort();
    projectsRef.current = projects;

    const projAnchors = new Map<string, { x: number; y: number }>();
    const pCount = Math.max(projects.length, 1);
    if (pCount === 1) {
      projAnchors.set(projects[0], { x: 0, y: 0 });
    } else if (pCount === 2) {
      projAnchors.set(projects[0], { x: -330, y: -20 });
      projAnchors.set(projects[1], { x: 330, y: 20 });
    } else if (pCount === 3) {
      projAnchors.set(projects[0], { x: -410, y: 60 });
      projAnchors.set(projects[1], { x: 0, y: -150 });
      projAnchors.set(projects[2], { x: 410, y: 75 });
    } else if (pCount === 4) {
      projAnchors.set(projects[0], { x: -420, y: -145 });
      projAnchors.set(projects[1], { x: 400, y: -130 });
      projAnchors.set(projects[2], { x: -340, y: 185 });
      projAnchors.set(projects[3], { x: 360, y: 175 });
    } else if (pCount === 5) {
      const preset = [
        { x: -480, y: -155 },
        { x: 15, y: -195 },
        { x: 500, y: -130 },
        { x: -275, y: 215 },
        { x: 290, y: 205 },
      ];
      projects.forEach((p, idx) => projAnchors.set(p, preset[idx]));
    } else {
      const cols = Math.ceil(Math.sqrt(pCount * 1.55));
      const rows = Math.ceil(pCount / cols);
      projects.forEach((p, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const stagger = row % 2 === 1 ? 110 : -50;
        const x = (col - (cols - 1) / 2) * 430 + stagger;
        const y = (row - (rows - 1) / 2) * 340;
        projAnchors.set(p, { x, y });
      });
    }

    const isIncremental =
      hadPrevious &&
      graph.nodes.length > 0 &&
      graph.nodes.some((n) => prevById.has(n.id));

    const newIds = new Set<string>();
    const nodes: SimNode[] = graph.nodes.map((n, i) => {
      const proj = n.project || '默认项目';
      const anchor = projAnchors.get(proj) || { x: 0, y: 0 };
      const radius = Math.min(6.0 + Math.sqrt(n.degree + 1) * 1.65, 11.0);
      const existing = isIncremental ? prevById.get(n.id) : undefined;
      if (existing) {
        return {
          ...n,
          homeX: existing.homeX,
          homeY: existing.homeY,
          x: existing.x,
          y: existing.y,
          tx: existing.tx,
          ty: existing.ty,
          vx: 0,
          vy: 0,
          radius,
          projIndex: Math.max(projects.indexOf(proj), 0),
          alpha: existing.alpha,
          pillW: existing.pillW,
          pillH: existing.pillH,
          pillTitle: existing.pillTitle,
          pillFont: existing.pillFont,
          pillLeftPad: existing.pillLeftPad,
          pillTruncated: existing.pillTruncated,
          glyphRadius: existing.glyphRadius,
          glyphReserve: existing.glyphReserve,
        };
      }
      newIds.add(n.id);
      const a = hashStr(n.id) * Math.PI * 2 + i * 2.39996;
      const r = 28 + Math.pow(hashStr(n.id + '_r'), 0.72) * 145;
      const ix = anchor.x + Math.cos(a) * r * 1.22;
      const iy = anchor.y + Math.sin(a) * r * 0.88;
      return {
        ...n,
        homeX: ix,
        homeY: iy,
        x: ix,
        y: iy,
        tx: ix,
        ty: iy,
        vx: 0,
        vy: 0,
        radius,
        projIndex: Math.max(projects.indexOf(proj), 0),
        alpha: 1,
        pillW: 180,
        pillH: 32,
        pillTitle: n.title,
        pillFont: '500 13px ' + FONT_FAMILY,
        pillLeftPad: 36,
        pillTruncated: false,
        glyphRadius: 8.8,
        glyphReserve: 34,
      };
    });

    const nodeMap = new Map<string, SimNode>();
    for (const n of nodes) nodeMap.set(n.id, n);

    const edges: SimEdge[] = [];
    for (const e of graph.edges) {
      const s = nodeMap.get(e.source);
      const t = nodeMap.get(e.target);
      if (s && t) {
        const dir = hashStr(e.id) > 0.5 ? 1 : -1;
        edges.push({
          ...e,
          sourceNode: s,
          targetNode: t,
          curveOffset: dir * (12 + hashStr(e.id + '_c') * 16),
        });
      }
    }

    const N = nodes.length;
    const ticks = isIncremental ? 45 : 210;
    for (let tick = 0; tick < ticks; tick++) {
      const cooling = Math.pow(1 - tick / (ticks + 15), 1.15);

      for (let i = 0; i < N; i++) {
        const a = nodes[i];
        const aMovable = !isIncremental || newIds.has(a.id);
        for (let j = i + 1; j < N; j++) {
          const b = nodes[j];
          const bMovable = !isIncremental || newIds.has(b.id);
          if (!aMovable && !bMovable) continue;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 1) {
            dx = 0.7;
            dy = -0.5;
            distSq = 0.74;
          }
          const dist = Math.sqrt(distSq);
          const sameProj = a.projIndex === b.projIndex;
          const minSep = sameProj ? 64 : 142;
          const repulse = sameProj ? 4400 : 8200;
          if (dist < 350) {
            let force = (repulse / (distSq + 220)) * cooling;
            if (dist < minSep) force += (minSep - dist) * 0.085;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            if (aMovable) {
              a.vx -= fx;
              a.vy -= fy;
            }
            if (bMovable) {
              b.vx += fx;
              b.vy += fy;
            }
          }
        }
      }

      for (const e of edges) {
        const a = e.sourceNode;
        const b = e.targetNode;
        const aMovable = !isIncremental || newIds.has(a.id);
        const bMovable = !isIncremental || newIds.has(b.id);
        if (!aMovable && !bMovable) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const sameProj = a.projIndex === b.projIndex;
        const ideal = sameProj ? 86 : 290;
        const strength = (sameProj ? 0.028 : 0.004) * e.weight * cooling;
        const f = (dist - ideal) * strength;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        if (aMovable) {
          a.vx += fx;
          a.vy += fy;
        }
        if (bMovable) {
          b.vx -= fx;
          b.vy -= fy;
        }
      }

      for (const n of nodes) {
        if (isIncremental && !newIds.has(n.id)) continue;
        const anchor = projAnchors.get(n.project || '默认项目') || { x: 0, y: 0 };
        n.vx += (anchor.x - n.x) * 0.017 * cooling;
        n.vy += (anchor.y - n.y) * 0.023 * cooling;
        n.vx *= 0.80;
        n.vy *= 0.80;
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    for (const n of nodes) {
      if (!isIncremental || newIds.has(n.id)) {
        n.homeX = n.x;
        n.homeY = n.y;
        if (!queryRef.current || queryRef.current.nodes.length === 0) {
          n.tx = n.x;
          n.ty = n.y;
        }
      }
    }

    const keyIds = new Set<string>();
    const byProj = new Map<string, SimNode[]>();
    for (const n of nodes) {
      const p = n.project || '默认项目';
      const list = byProj.get(p);
      if (list) list.push(n);
      else byProj.set(p, [n]);
    }
    byProj.forEach((list) => {
      const sorted = [...list].sort(
        (a, b) => b.degree - a.degree || b.updated_at - a.updated_at
      );
      sorted.slice(0, 4).forEach((n) => keyIds.add(n.id));
    });
    overviewKeyIdsRef.current = keyIds;

    simNodesRef.current = nodes;
    simEdgesRef.current = edges;
    nodeMapRef.current = nodeMap;
    overviewLabelCacheRef.current.key = '';

    // Precompute cluster wash geometry once per graph change
    const stats: typeof clusterStatsRef.current = [];
    byProj.forEach((group, projName) => {
      if (group.length < 2) return;
      let sumX = 0, sumY = 0, minY = Infinity;
      for (const n of group) {
        sumX += n.homeX;
        sumY += n.homeY;
        if (n.homeY < minY) minY = n.homeY;
      }
      const cx = sumX / group.length;
      const cy = sumY / group.length;
      let maxR = 110;
      for (const n of group) {
        const d = Math.hypot(n.homeX - cx, n.homeY - cy) + 75;
        if (d > maxR) maxR = d;
      }
      stats.push({
        projName,
        cx,
        cy,
        minY,
        maxR,
        count: group.length,
        idx: Math.max(projects.indexOf(projName), 0),
      });
    });
    clusterStatsRef.current = stats;

    if (!isIncremental && nodes.length > 0) {
      if (queryRef.current && queryRef.current.nodes.length > 0) {
        applyQueryLayout(queryRef.current);
      } else {
        computeFitOverview(nodes);
      }
      camRef.current.x = camRef.current.tx;
      camRef.current.y = camRef.current.ty;
      camRef.current.zoom = camRef.current.tz;
    }
    scheduleRenderRef.current();
  }, [graph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const reduceMotion =
      typeof window !== 'undefined' &&
      !!window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const getSprite = (kind: MemoryKind, radius: number, dpr: number) => {
      const bucket = Math.round(radius * 2) / 2;
      const key =
        paletteRef.current +
        ':' +
        themeRef.current +
        ':' +
        kind +
        ':' +
        bucket +
        ':' +
        dpr;
      const cached = spriteCacheRef.current.get(key);
      if (cached) return cached;
      const spr = {
        canvas: buildRingSprite(
          getCanvasTheme(themeRef.current, paletteRef.current),
          kind,
          bucket,
          dpr
        ),
        pad: 10,
      };
      spriteCacheRef.current.set(key, spr);
      return spr;
    };

    const screenToWorld = (sx: number, sy: number) => {
      const rect = canvas.getBoundingClientRect();
      const cam = camRef.current;
      return {
        x: (sx - rect.width / 2) / cam.zoom + cam.x,
        y: (sy - rect.height / 2) / cam.zoom + cam.y,
      };
    };

    let preview: HoverPreview | null = null;
    let exitingPreviews: HoverPreview[] = [];
    let previewTarget: string | null = null;
    let intentTimer = 0;
    let leaveTimer = 0;
    let previewDrag: {
      preview: HoverPreview;
      pill: PreviewPill;
      nodeX: number;
      nodeY: number;
      dx: number;
      dy: number;
    } | null = null;

    const cancelIntent = () => {
      if (intentTimer) window.clearTimeout(intentTimer);
      intentTimer = 0;
    };
    const cancelLeave = () => {
      if (leaveTimer) window.clearTimeout(leaveTimer);
      leaveTimer = 0;
    };
    const allHoverPreviews = () =>
      preview ? [...exitingPreviews, preview] : exitingPreviews;

    const dismissPreview = () => {
      if (preview) {
        if (!reduceMotion) {
          preview.exitAt = performance.now();
          exitingPreviews.push(preview);
          if (exitingPreviews.length > 3) exitingPreviews.shift();
        }
        preview = null;
      }
      scheduleRenderRef.current();
    };

    const toScreen = (n: SimNode) => {
      const cam = camRef.current;
      return {
        x: (n.x - cam.x) * cam.zoom + canvasSizeRef.current.w / 2,
        y: (n.y - cam.y) * cam.zoom + canvasSizeRef.current.h / 2,
      };
    };

    const makePreviewPill = (
      n: SimNode,
      center: boolean,
      chain: boolean,
      start: number
    ): PreviewPill => {
      if (chain) {
        return {
          id: n.id, w: n.pillW, h: n.pillH, font: n.pillFont,
          title: n.pillTitle, leftPad: n.pillLeftPad, glyphR: n.glyphRadius,
          dx: 0, dy: 0, x: n.x, y: n.y, start, root: center, alpha: 1,
          ox: 0, oy: 0,
        };
      }
      const zoom = Math.max(camRef.current.zoom, 0.3);
      const font = center ? '600 14px ' + FONT_FAMILY : '500 13px ' + FONT_FAMILY;
      const displayFont = screenFont(font, zoom, center ? 13 : 12);
      const unit = fontSizeOf(displayFont) / (center ? 14 : 13) / zoom;
      const h = (center ? 34 : 30) * unit;
      const glyphR = (center ? 8.6 : 7.6) * unit;
      const leftPad = h / 2 + glyphR + 8 * unit;
      const rightPad = 13 * unit;
      const maxW = Math.max(
        110,
        Math.min(center ? 250 : 200, (canvasSizeRef.current.w - 110) / 3)
      ) / zoom * (fontSizeOf(displayFont) / (center ? 14 : 13));
      const minW = Math.min((center ? 140 : 120) * unit, maxW);
      const measured = ellipsizeToWidth(
        ctx, n.title, displayFont, Math.max(40, (maxW - leftPad - rightPad) / unit)
      );
      const ell = { text: measured.text, width: measured.width * unit };
      return {
        id: n.id,
        w: Math.max(minW, Math.min(maxW, leftPad + ell.width + rightPad)),
        h, font, title: ell.text, leftPad, glyphR,
        dx: 0, dy: 0, x: 0, y: 0, start, root: center, alpha: 0,
        ox: 0, oy: 0,
      };
    };

    const previewNeighbors = (id: string, chain: boolean) => {
      const found = new Map<string, SimEdge>();
      const origin = nodeMapRef.current.get(id);
      if (!origin) return [] as Array<{ node: SimNode; edge: SimEdge }>;
      for (const e of simEdgesRef.current) {
        if (e.source !== id && e.target !== id) continue;
        // In a focused chain, follow the connections already displayed there.
        if (chain && !queryDerivedRef.current.activeEdgeMap.has(e.id)) continue;
        const other = e.source === id ? e.target : e.source;
        if (other === id) continue;
        const n = nodeMapRef.current.get(other);
        if (!n) continue;
        if (chain && !queryDerivedRef.current.hopMap.has(other)) continue;
        if (
          (kindFilterRef.current && n.kind !== kindFilterRef.current) ||
          (projectFilterRef.current && n.project !== projectFilterRef.current)
        ) continue;
        const prev = found.get(other);
        if (!prev || e.weight > prev.weight) found.set(other, e);
      }
      return [...found.entries()]
        .map(([other, edge]) => ({ node: nodeMapRef.current.get(other)!, edge }))
        .sort((a, b) => b.edge.weight - a.edge.weight || a.node.id.localeCompare(b.node.id));
    };

    const placePreviewPill = (hp: HoverPreview, pill: PreviewPill, n: SimNode) => {
      const root = nodeMapRef.current.get(hp.root);
      const rootPill = hp.pills.get(hp.root);
      if (!root || !rootPill) return false;
      const origin = toScreen(root);
      const W = canvasSizeRef.current.w;
      const H = canvasSizeRef.current.h;
      const desired = Math.atan2(n.y - root.y, n.x - root.x);
      const horizontal = chainLayoutRef.current === 'horizontal';
      let best: { dx: number; dy: number; score: number } | null = null;

      const candidates: Array<{ x: number; y: number }> = [];
      const rowStep = 94;
      for (let ring = 1; ring <= 2; ring++) {
        for (let row = -3; row <= 3; row++) {
          for (const col of [-2, -1, 0, 1, 2]) {
            if (row === 0 && col === 0) continue;
            if (Math.max(Math.abs(row), Math.abs(col)) > ring + 1) continue;
            if (ring === 2 && Math.max(Math.abs(row), Math.abs(col)) <= 2) continue;
            const x =
              col === 0
                ? 0
                : Math.sign(col) *
                  (rootPill.w / 2 + pill.w / 2 + 64 +
                    (Math.abs(col) - 1) * (pill.w + 36));
            const y = row * rowStep;
            candidates.push({ x, y });
          }
        }
      }

      for (const c of candidates) {
        const rawX = origin.x + c.x;
        const rawY = origin.y + c.y;
        const minX = 14 + pill.w / 2;
        const maxX = W - 14 - pill.w / 2;
        const minY = 76 + pill.h / 2;
        const maxY = H - 86 - pill.h / 2;
        if (minX > maxX || minY > maxY) continue;
        const x = Math.max(minX, Math.min(maxX, rawX));
        const y = Math.max(minY, Math.min(maxY, rawY));
        const dx = x - origin.x;
        const dy = y - origin.y;
        let overlap = false;
        for (const other of hp.pills.values()) {
          if (
            Math.abs(dx - other.dx) < (pill.w + other.w) / 2 + 16 &&
            Math.abs(dy - other.dy) < (pill.h + other.h) / 2 + 16
          ) {
            overlap = true;
            break;
          }
        }
        if (overlap) continue;
        let crossed = 0;
        for (const other of hp.pills.values()) {
          if (other.id === hp.root) continue;
          for (let step = 1; step < 10; step++) {
            const t = step / 10;
            if (
              Math.abs(dx * t - other.dx) < other.w / 2 + 8 &&
              Math.abs(dy * t - other.dy) < other.h / 2 + 8
            ) {
              crossed++;
              break;
            }
          }
        }
        let sameSide = 0;
        for (const other of hp.pills.values()) {
          if (other.id === hp.root) continue;
          if (Math.abs(dx) > 40 && Math.sign(other.dx) === Math.sign(dx) && Math.abs(other.dx) > 40) sameSide++;
          if (Math.abs(dy) > 40 && Math.sign(other.dy) === Math.sign(dy) && Math.abs(other.dy) > 40) sameSide++;
        }
        const angle = Math.atan2(dy * 2.2, dx);
        let diff = Math.abs(angle - desired);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        const distance = Math.hypot(dx / 300, dy / 150);
        const score =
          diff * 0.75 +
          distance * 1.05 +
          crossed * 3 +
          sameSide * 0.22 +
          Math.hypot(x - rawX, y - rawY) / 120 +
          (horizontal && dx < -10 ? 1.8 : 0);
        if (!best || score < best.score) best = { dx, dy, score };
      }
      if (!best) return false;
      pill.dx = best.dx;
      pill.dy = best.dy;
      return true;
    };

    const addPreviewNeighbors = (hp: HoverPreview, id: string, now: number, initial: boolean) => {
      const neighbors = previewNeighbors(id, hp.chain);
      const selectedNeighbors = (hp.chain || initial
        ? neighbors
        : neighbors.filter((v) => !hp.pills.has(v.node.id)));
      const count = selectedNeighbors.length;
      const stagger = count <= 1 ? 100 : Math.min(100, 900 / (count - 1));
      let index = 0;
      for (const { node, edge } of selectedNeighbors) {
        let pill = hp.pills.get(node.id);
        if (!pill) {
          pill = makePreviewPill(node, false, hp.chain, now + index * stagger);
          hp.pills.set(node.id, pill);
        }
        hp.links.push({
          edgeId: edge.id,
          from: id,
          to: node.id,
          kind: edge.kind,
          start: now + index * stagger,
          retiredAt: null,
        });
        index++;
      }
    };

    const nudgeOverviewPills = (hp: HoverPreview) => {
      if (hp.chain) return;
      const pills = [...hp.pills.values()];
      for (const pill of pills) {
        pill.ox = 0;
        pill.oy = 0;
      }
      const gapX = 10;
      const gapY = 8;
      for (let iter = 0; iter < 24; iter++) {
        let moved = false;
        for (let i = 0; i < pills.length; i++) {
          for (let j = i + 1; j < pills.length; j++) {
            const a = pills[i];
            const b = pills[j];
            const na = nodeMapRef.current.get(a.id);
            const nb = nodeMapRef.current.get(b.id);
            if (!na || !nb) continue;
            const ax = na.x + a.ox;
            const ay = na.y + a.oy;
            const bx = nb.x + b.ox;
            const by = nb.y + b.oy;
            const overlapX = (a.w + b.w) / 2 + gapX - Math.abs(bx - ax);
            const overlapY = (a.h + b.h) / 2 + gapY - Math.abs(by - ay);
            if (overlapX <= 0 || overlapY <= 0) continue;
            moved = true;
            const moveA = a.root ? 0 : b.root ? 1 : 0.5;
            const moveB = a.root ? 1 : b.root ? 0 : 0.5;
            // Prefer the cheaper vertical separation so wide pills stay near their nodes.
            if (overlapY <= overlapX + 18) {
              const dir = by === ay ? (j % 2 === 0 ? 1 : -1) : by > ay ? 1 : -1;
              a.oy -= dir * overlapY * moveA;
              b.oy += dir * overlapY * moveB;
            } else {
              const dir = bx === ax ? (j % 2 === 0 ? 1 : -1) : bx > ax ? 1 : -1;
              a.ox -= dir * overlapX * moveA;
              b.ox += dir * overlapX * moveB;
            }
          }
        }
        if (!moved) break;
      }
      const limit = 110;
      for (const pill of pills) {
        pill.ox = Math.max(-limit, Math.min(limit, pill.ox));
        pill.oy = Math.max(-limit, Math.min(limit, pill.oy));
      }
    };

    const activatePreview = (id: string) => {
      const n = nodeMapRef.current.get(id);
      if (!n) return;
      const chain = Boolean(queryRef.current && queryRef.current.nodes.length > 0);
      if (chain && !queryDerivedRef.current.hopMap.has(id)) return;
      const now = performance.now();

      if (preview && preview.chain === chain && preview.pills.has(id)) {
        if (preview.glow !== id) {
          preview.prevGlow = preview.glow;
          preview.glow = id;
          preview.glowAt = now;
          if (chain) {
            // Keep the existing chain visible; animate only the hovered pill's connections.
            for (const link of preview.links) {
              if (link.retiredAt === null) link.retiredAt = now;
            }
          }
          addPreviewNeighbors(preview, id, now, false);
          nudgeOverviewPills(preview);
        }
        scheduleRenderRef.current();
        return;
      }

      dismissPreview();
      const hp: HoverPreview = {
        root: id, chain, started: now,
        glow: id, prevGlow: null, glowAt: now,
        pills: new Map(), links: [], exitAt: null,
      };
      const rootPill = makePreviewPill(n, true, chain, now);
      hp.pills.set(id, rootPill);
      addPreviewNeighbors(hp, id, now, true);
      nudgeOverviewPills(hp);
      preview = hp;
      scheduleRenderRef.current();
    };

    const setPreviewTarget = (id: string | null) => {
      if (
        id &&
        queryRef.current &&
        queryRef.current.nodes.length > 0 &&
        !queryDerivedRef.current.hopMap.has(id)
      ) {
        id = null;
      }
      if (id === previewTarget) return;
      previewTarget = id;
      cancelIntent();

      if (!id) {
        if (preview && !leaveTimer) {
          // Give the pointer time to cross the gap to a related pill.
          leaveTimer = window.setTimeout(() => {
            leaveTimer = 0;
            dismissPreview();
          }, 150);
        }
        return;
      }
      cancelLeave();
      if (preview && preview.glow === id) return;
      intentTimer = window.setTimeout(() => {
        intentTimer = 0;
        if (dragNodeRef.current || isPanningRef.current) {
          previewTarget = null;
          return;
        }
        if (previewTarget === id) activatePreview(id);
      }, 100);
    };

    const resetHoverPreview = () => {
      cancelIntent();
      cancelLeave();
      preview = null;
      exitingPreviews = [];
      previewTarget = null;
      previewDrag = null;
    };
    resetHoverPreviewRef.current = resetHoverPreview;

    const baseHitTestNode = (wx: number, wy: number): SimNode | null => {
      const nodes = simNodesRef.current;
      const qr = queryRef.current;
      const activeSet =
        qr && qr.nodes.length > 0 ? new Set(qr.nodes.map((n) => n.id)) : null;

      if (activeSet) {
        for (let i = nodes.length - 1; i >= 0; i--) {
          const n = nodes[i];
          if (!activeSet.has(n.id)) continue;
          const x1 = n.x - n.pillW / 2 - n.glyphReserve - 4;
          const x2 = n.x + n.pillW / 2 + 4;
          const y1 = n.y - n.pillH / 2 - 4;
          const y2 = n.y + n.pillH / 2 + 4;
          if (wx >= x1 && wx <= x2 && wy >= y1 && wy <= y2) {
            return n;
          }
        }
      }

      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dx = wx - n.x;
        const dy = wy - n.y;
        const hitR = Math.max(n.radius + 9, 16);
        if (dx * dx + dy * dy <= hitR * hitR) {
          return n;
        }
      }
      return null;
    };

    const hitTestPreviewPill = (wx: number, wy: number): PreviewPill | null => {
      if (!preview || preview.chain) return null;
      const pills = [...preview.pills.values()];
      for (let i = pills.length - 1; i >= 0; i--) {
        const pill = pills[i];
        const n = nodeMapRef.current.get(pill.id);
        if (!n || pill.alpha < 0.15) continue;
        if (
          Math.abs(wx - (n.x + pill.ox)) <= pill.w / 2 + 3 &&
          Math.abs(wy - (n.y + pill.oy)) <= pill.h / 2 + 3
        ) return pill;
      }
      return null;
    };

    const hitTestNode = (wx: number, wy: number): SimNode | null => {
      const pill = hitTestPreviewPill(wx, wy);
      if (pill) {
        const n = nodeMapRef.current.get(pill.id);
        if (n) return n;
      }
      return baseHitTestNode(wx, wy);
    };

    const onPointerDown = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      pointerDownPosRef.current = { x: sx, y: sy };
      lastPointerRef.current = { x: sx, y: sy };
      movedDuringDragRef.current = false;

      const world = screenToWorld(sx, sy);
      const hit = hitTestNode(world.x, world.y);
      cancelIntent();
      const pp = hitTestPreviewPill(world.x, world.y);
      previewDrag =
        pp && preview && hit && pp.id !== preview.root
          ? { preview, pill: pp, nodeX: hit.x, nodeY: hit.y, dx: pp.dx, dy: pp.dy }
          : null;
      if (hit) {
        dragNodeRef.current = hit;
        canvas.setPointerCapture(e.pointerId);
      } else {
        isPanningRef.current = true;
        canvas.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const cam = camRef.current;

      if (dragNodeRef.current) {
        const dx = sx - pointerDownPosRef.current.x;
        const dy = sy - pointerDownPosRef.current.y;
        if (Math.hypot(dx, dy) > 4) movedDuringDragRef.current = true;
        const world = screenToWorld(sx, sy);
        if (previewDrag) {
          const offsetX = sx - pointerDownPosRef.current.x;
          const offsetY = sy - pointerDownPosRef.current.y;
          world.x = previewDrag.nodeX + offsetX / cam.zoom;
          world.y = previewDrag.nodeY + offsetY / cam.zoom;
          if (movedDuringDragRef.current) {
            previewDrag.pill.dx = previewDrag.dx + offsetX;
            previewDrag.pill.dy = previewDrag.dy + offsetY;
          }
        }
        dragNodeRef.current.x = world.x;
        dragNodeRef.current.y = world.y;
        dragNodeRef.current.tx = world.x;
        dragNodeRef.current.ty = world.y;
        if (!queryRef.current || queryRef.current.nodes.length === 0) {
          dragNodeRef.current.homeX = world.x;
          dragNodeRef.current.homeY = world.y;
        }
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (isPanningRef.current) {
        const dx = sx - lastPointerRef.current.x;
        const dy = sy - lastPointerRef.current.y;
        if (
          Math.hypot(
            sx - pointerDownPosRef.current.x,
            sy - pointerDownPosRef.current.y
          ) > 4
        ) {
          movedDuringDragRef.current = true;
        }
        cam.tx -= dx / cam.zoom;
        cam.ty -= dy / cam.zoom;
        cam.x = cam.tx;
        cam.y = cam.ty;
        lastPointerRef.current = { x: sx, y: sy };
        canvas.style.cursor = 'grabbing';
        return;
      }

      pointerScreenRef.current = { x: sx, y: sy };
      const world = screenToWorld(sx, sy);
      const hit = hitTestNode(world.x, world.y);
      hoverIdRef.current = hit ? hit.id : null;
      if (e.pointerType !== 'touch') setPreviewTarget(hit ? hit.id : null);
      let edgeHit: string | null = null;
      if (!hit && queryRef.current && queryRef.current.nodes.length > 0) {
        const thresh = 8 / Math.max(cam.zoom, 0.2);
        let best = thresh;
        for (const edge of chainEdgeHitsRef.current) {
          const d = distToQuad(
            world.x,
            world.y,
            edge.x0,
            edge.y0,
            edge.cpx,
            edge.cpy,
            edge.x1,
            edge.y1
          );
          if (d < best) {
            best = d;
            edgeHit = edge.id;
          }
        }
      }
      hoverEdgeRef.current = edgeHit;
      canvas.style.cursor = hit || edgeHit ? 'pointer' : 'grab';
    };

    const onPointerUp = (e: PointerEvent) => {
      const wasInteracting = Boolean(dragNodeRef.current) || isPanningRef.current;
      previewDrag = null;
      const wasDraggingNode = dragNodeRef.current;
      dragNodeRef.current = null;
      isPanningRef.current = false;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      if (wasInteracting && movedDuringDragRef.current) {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const world = screenToWorld(sx, sy);
        const hit =
          sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height
            ? hitTestNode(world.x, world.y)
            : null;
        hoverIdRef.current = hit ? hit.id : null;
        // Re-evaluate even if the earlier intent timer was cancelled.
        if (previewTarget === (hit ? hit.id : null) && hit && !preview) {
          previewTarget = null;
        }
        setPreviewTarget(hit ? hit.id : null);
        if (!hit && preview && !leaveTimer) {
          previewTarget = null;
          leaveTimer = window.setTimeout(() => {
            leaveTimer = 0;
            dismissPreview();
          }, 150);
        }
      } else if (wasInteracting) {
        const target = previewTarget;
        previewTarget = null;
        if (target) setPreviewTarget(target);
      }

      if (!movedDuringDragRef.current) {
        if (wasDraggingNode) {
          const hop = queryDerivedRef.current.hopMap.get(wasDraggingNode.id);
          const chainOpen = Boolean(
            queryRef.current && queryRef.current.nodes.length > 0
          );
          if (chainOpen && hop === undefined) {
            // Faded background nodes read as blank space: return to the overview.
            pendingLabelNodeRef.current = null;
            openedEdgeRef.current = null;
            openedNodeRef.current = null;
            onSelectNodeRef.current(null);
          } else {
          pendingLabelNodeRef.current =
            chainOpen && hop !== undefined && hop > 0
              ? wasDraggingNode.id
              : null;
          openedEdgeRef.current = null;
          onSelectNodeRef.current(wasDraggingNode);
          }
        } else {
          const rect = canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const world = screenToWorld(sx, sy);
          let edgeId: string | null = null;
          if (queryRef.current && queryRef.current.nodes.length > 0) {
            const thresh = 8 / Math.max(camRef.current.zoom, 0.2);
            let best = thresh;
            for (const edge of chainEdgeHitsRef.current) {
              const d = distToQuad(
                world.x,
                world.y,
                edge.x0,
                edge.y0,
                edge.cpx,
                edge.cpy,
                edge.x1,
                edge.y1
              );
              if (d < best) {
                best = d;
                edgeId = edge.id;
              }
            }
          }
          if (edgeId) {
            openedEdgeRef.current =
              openedEdgeRef.current === edgeId ? null : edgeId;
            openedNodeRef.current = null;
          } else {
            openedEdgeRef.current = null;
            openedNodeRef.current = null;
            onSelectNodeRef.current(null);
          }
        }
      }
    };

    const scheduleRender = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(render);
    };
    scheduleRenderRef.current = scheduleRender;

    const wrapPointerDown = (e: PointerEvent) => {
      onPointerDown(e);
      scheduleRender();
    };
    const wrapPointerMove = (e: PointerEvent) => {
      const prevHover = hoverIdRef.current;
      const prevEdge = hoverEdgeRef.current;
      onPointerMove(e);
      if (
        isPanningRef.current ||
        dragNodeRef.current !== null ||
        hoverIdRef.current !== prevHover ||
        hoverEdgeRef.current !== prevEdge
      ) {
        scheduleRender();
      }
    };
    const wrapPointerUp = (e: PointerEvent) => {
      onPointerUp(e);
      scheduleRender();
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const cam = camRef.current;

      const before = screenToWorld(sx, sy);
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = Math.min(Math.max(cam.tz * factor, 0.3), 2.6);
      cam.tz = nextZoom;

      const afterX = (sx - rect.width / 2) / nextZoom + cam.tx;
      const afterY = (sy - rect.height / 2) / nextZoom + cam.ty;
      cam.tx += before.x - afterX;
      cam.ty += before.y - afterY;
      scheduleRender();
    };

    const updateSize = () => {
      const r = canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        canvasSizeRef.current = { w: r.width, h: r.height };
      }
    };
    updateSize();
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            updateSize();
            scheduleRender();
          })
        : null;
    ro?.observe(canvas);
    let resolutionQuery: MediaQueryList | null = null;
    const onViewportChange = () => {
      updateSize();
      watchResolution();
      scheduleRender();
    };
    const watchResolution = () => {
      const query = '(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)';
      if (typeof window.matchMedia !== 'function' || resolutionQuery?.media === query) return;
      resolutionQuery?.removeEventListener('change', onViewportChange);
      resolutionQuery = window.matchMedia(query);
      resolutionQuery.addEventListener('change', onViewportChange);
    };
    watchResolution();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('focus', onViewportChange);
    window.visualViewport?.addEventListener('resize', onViewportChange);

    const onPointerLeave = () => {
      if (dragNodeRef.current || isPanningRef.current) return;
      cancelIntent();
      cancelLeave();
      previewTarget = null;
      hoverIdRef.current = null;
      hoverEdgeRef.current = null;
      canvas.style.cursor = 'grab';
      dismissPreview();
      scheduleRender();
    };
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', wrapPointerDown);
    canvas.addEventListener('pointermove', wrapPointerMove);
    canvas.addEventListener('pointerup', wrapPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const render = (now: number) => {
      rafId = 0;
      let W = canvasSizeRef.current.w;
      let H = canvasSizeRef.current.h;
      if (W < 1 || H < 1) {
        updateSize();
        W = canvasSizeRef.current.w;
        H = canvasSizeRef.current.h;
        if (W < 1 || H < 1) return;
      }
      const rawDpr = window.devicePixelRatio || 1;
      const dpr = Math.max(1, Math.min(rawDpr, 4));

      if (Math.abs(rawDpr - lastDprRef.current) > 0.01) {
        lastDprRef.current = rawDpr;
        clearTextCaches();
        fontGenRef.current += 1;
        overviewLabelCacheRef.current.key = '';
        if (queryRef.current && queryRef.current.nodes.length > 0) {
          applyQueryLayout(queryRef.current);
        }
      }

      const targetW = Math.max(1, Math.round(W * dpr));
      const targetH = Math.max(1, Math.round(H * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const cam = camRef.current;
      let animating = false;
      if (Math.abs(cam.tx - cam.x) < 0.05) cam.x = cam.tx;
      else {
        cam.x += (cam.tx - cam.x) * 0.16;
        animating = true;
      }
      if (Math.abs(cam.ty - cam.y) < 0.05) cam.y = cam.ty;
      else {
        cam.y += (cam.ty - cam.y) * 0.16;
        animating = true;
      }
      if (Math.abs(cam.tz - cam.zoom) < 0.0005) cam.zoom = cam.tz;
      else {
        cam.zoom += (cam.tz - cam.zoom) * 0.16;
        animating = true;
      }

      const nodes = simNodesRef.current;
      const edges = simEdgesRef.current;

      for (const n of nodes) {
        if (dragNodeRef.current === n) continue;
        const dx = n.tx - n.x;
        const dy = n.ty - n.y;
        if (Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08) {
          n.x = n.tx;
          n.y = n.ty;
        } else {
          n.x += dx * 0.18;
          n.y += dy * 0.18;
          animating = true;
        }
      }

      ctx.save();
      let pixelScale = canvasPixelScale.get(ctx);
      if (!pixelScale) {
        pixelScale = { x: dpr, y: dpr };
        canvasPixelScale.set(ctx, pixelScale);
      }
      pixelScale.x = canvas.width / W;
      pixelScale.y = canvas.height / H;
      ctx.setTransform(pixelScale.x, 0, 0, pixelScale.y, 0, 0);

      const th = getCanvasTheme(themeRef.current, paletteRef.current);
      const sizeSuffix = ':' + targetW + 'x' + targetH + ':' + dpr;
      const bgKey = paletteRef.current + ':' + themeRef.current + sizeSuffix;
      if (!backdropRef.current || backdropRef.current.key !== bgKey) {
        const prev = backdropRef.current;
        if (prev && prev.key.endsWith(sizeSuffix)) {
          prevBackdropRef.current = { canvas: prev.canvas, since: now };
        }
        backdropRef.current = {
          key: bgKey,
          canvas: buildBackdrop(th, W, H, dpr),
        };
      }
      ctx.drawImage(backdropRef.current.canvas, 0, 0, W, H);
      if (prevBackdropRef.current) {
        const t = (now - prevBackdropRef.current.since) / 240;
        if (t >= 1 || reduceMotion) {
          prevBackdropRef.current = null;
        } else {
          ctx.save();
          ctx.globalAlpha = 1 - Math.max(t, 0);
          ctx.drawImage(prevBackdropRef.current.canvas, 0, 0, W, H);
          ctx.restore();
        }
      }

      ctx.translate(W / 2, H / 2);
      ctx.scale(cam.zoom, cam.zoom);
      ctx.translate(-cam.x, -cam.y);

      const qr = queryRef.current;
      const hasChain = Boolean(qr && qr.nodes.length > 0);
      const elapsed = Math.max(0, now - chainStartTimeRef.current);
      const hoverId = hoverIdRef.current;
      const selected = selectedRef.current;
      const kFilter = kindFilterRef.current;
      const pFilter = projectFilterRef.current;

      const { hopMap, seedOrder, activeEdgeMap } = queryDerivedRef.current;
      const viewPad = 140 / cam.zoom;
      const viewMinX = cam.x - W / (2 * cam.zoom) - viewPad;
      const viewMaxX = cam.x + W / (2 * cam.zoom) + viewPad;
      const viewMinY = cam.y - H / (2 * cam.zoom) - viewPad;
      const viewMaxY = cam.y + H / (2 * cam.zoom) + viewPad;

      exitingPreviews = exitingPreviews.filter(
        (hp) => hp.exitAt !== null && !reduceMotion && now - hp.exitAt < 200
      );
      if (preview && !nodeMapRef.current.has(preview.root)) dismissPreview();
      const hoverPreviews = allHoverPreviews();
      const overviewHover = !hasChain && preview && !preview.chain ? preview.root : null;
      const hoverNeighbors = new Set<string>();
      if (overviewHover && preview) {
        for (const id of preview.pills.keys()) hoverNeighbors.add(id);
      }

      // 2. Cluster washes & bold cluster titles (precomputed geometry, cached text metrics)
      const placedOverviewBoxes: Box[] = [];
      for (const cs of clusterStatsRef.current) {
        const { projName, cx, cy, minY, maxR, count, idx } = cs;
        if (
          cx + maxR * 1.2 < viewMinX ||
          cx - maxR * 1.2 > viewMaxX ||
          cy + maxR * 1.2 < viewMinY ||
          cy - maxR * 1.2 > viewMaxY
        ) {
          continue;
        }
        const dimmed = hasChain || (pFilter && pFilter !== projName);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.12 : 0.45;
        const tint =
          th.kinds[
            (['decision', 'todo', 'convention', 'pitfall', 'preference'] as MemoryKind[])[
              idx % 5
            ]
          ];
        ctx.fillStyle = hexA(tint.a, th.dark ? 0.04 : 0.032);
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.92, 0, Math.PI * 2);
        ctx.fill();

        if (!hasChain) {
          const headerFont = screenFont('600 16px ' + FONT_FAMILY, cam.zoom, 14);
          const countFont = screenFont('500 11px ' + FONT_FAMILY, cam.zoom, 11);
          const headerText = projName;
          const countText = String(count);
          const tw = measureTextCached(ctx, headerText, headerFont) / cam.zoom;
          const digitWidth = tabularDigitWidth(ctx, countFont) / cam.zoom;
          const cw = digitWidth * countText.length;
          const gap = 7 / cam.zoom;
          const pw = tw + cw + gap;
          const hx = cx - pw / 2;
          const baseY = minY - 40;

          ctx.save();
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillStyle = th.clusterText;
          fillCrispText(ctx, headerText, hx, baseY, headerFont);
          ctx.fillStyle = th.clusterCount;
          ctx.textAlign = 'center';
          for (let i = 0; i < countText.length; i++) {
            fillCrispText(
              ctx,
              countText[i],
              hx + tw + gap + (i + 0.5) * digitWidth,
              baseY,
              countFont
            );
          }
          ctx.restore();

          ctx.fillStyle = tint.a;
          drawRoundedRect(ctx, hx, baseY + 5, Math.max(tw * 0.56, 30), 2.5, 1.25);
          ctx.fill();

          placedOverviewBoxes.push({
            x1: hx,
            y1: baseY - fontSizeOf(headerFont) / cam.zoom,
            x2: hx + pw,
            y2: baseY + 9,
          });
        }
        ctx.restore();
      }

      // 3. Background Edges (hairline, frustum-culled)
      for (const e of edges) {
        const ae = activeEdgeMap.get(e.id);
        if (ae) continue;

        const s = e.sourceNode;
        const t = e.targetNode;
        if (
          (s.x < viewMinX && t.x < viewMinX) ||
          (s.x > viewMaxX && t.x > viewMaxX) ||
          (s.y < viewMinY && t.y < viewMinY) ||
          (s.y > viewMaxY && t.y > viewMaxY)
        ) {
          continue;
        }
        const mx = (s.x + t.x) / 2;
        const my = (s.y + t.y) / 2;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.hypot(dx, dy) || 1;
        const sameProj = s.projIndex === t.projIndex;
        const curve = e.curveOffset * (sameProj ? 0.85 : 1.15);
        const cpx = mx - (dy / dist) * curve;
        const cpy = my + (dx / dist) * curve;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.quadraticCurveTo(cpx, cpy, t.x, t.y);
        if (e.kind === 'supersedes') ctx.setLineDash([4, 4]);
        const fadeOut = hasChain || Boolean(overviewHover);
        ctx.strokeStyle = fadeOut
          ? th.edgeFaded
          : e.semantic
          ? '#0d9488'
          : sameProj
          ? th.edge
          : th.edgeCross;
        ctx.lineWidth = fadeOut ? 0.55 : sameProj ? 0.85 : 0.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 4. Non-chain Overview Nodes (drawn below active chain, frustum-culled)
      for (const n of nodes) {
        const hop = hopMap.get(n.id);
        if (hasChain && hop !== undefined) continue;
        if (
          n.x < viewMinX ||
          n.x > viewMaxX ||
          n.y < viewMinY ||
          n.y > viewMaxY
        ) {
          continue;
        }

        const isSelected = selected === n.id;
        const isHovered = hoverId === n.id;
        const filterMismatch =
          (kFilter && n.kind !== kFilter) || (pFilter && n.project !== pFilter);

        let targetAlpha = 1;
        if (filterMismatch) targetAlpha = 0.1;
        else if (hasChain) targetAlpha = 0.075;
        else if (overviewHover && !hoverNeighbors.has(n.id)) targetAlpha = 0.22;
        if (n.status === 'superseded' && !isSelected) targetAlpha *= 0.65;
        if (reduceMotion || Math.abs(targetAlpha - n.alpha) < 0.008) {
          n.alpha = targetAlpha;
        } else {
          n.alpha += (targetAlpha - n.alpha) * 0.14;
          animating = true;
        }

        const r = n.radius * (isSelected ? 1.18 : isHovered ? 1.14 : 1);
        const spr = getSprite(n.kind, r, dpr);
        const drawSize = (Math.round(r * 2) / 2 + spr.pad) * 2;

        let iconAlpha = n.alpha;
        if (!hasChain) {
          for (const hp of hoverPreviews) {
            if (hp.chain) continue;
            const pill = hp.pills.get(n.id);
            if (!pill) continue;
            const opacity = previewOpacity(hp, now, reduceMotion);
            const appear = reduceMotion
              ? 1
              : previewEase((now - pill.start - (pill.root ? 0 : 300)) / (pill.root ? 320 : 300));
            iconAlpha *= 1 - appear * opacity;
          }
        }

        ctx.save();
        ctx.globalAlpha = iconAlpha;

        if ((isHovered || isSelected) && !hasChain && iconAlpha > 0.2) {
          const haloColor = th.kinds[n.kind].a;
          const haloR = r * 2.5;
          const hGrad = ctx.createRadialGradient(n.x, n.y, r * 0.5, n.x, n.y, haloR);
          hGrad.addColorStop(0, hexA(haloColor, th.dark ? 0.36 : 0.22));
          hGrad.addColorStop(1, hexA(haloColor, 0));
          ctx.fillStyle = hGrad;
          ctx.beginPath();
          ctx.arc(n.x, n.y, haloR, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.drawImage(
          spr.canvas,
          n.x - drawSize / 2,
          n.y - drawSize / 2,
          drawSize,
          drawSize
        );
        ctx.restore();
      }

      const chainObstacleBoxes: Box[] = [];
      if (hasChain) {
        for (const n of nodes) {
          if (!hopMap.has(n.id)) continue;
          chainObstacleBoxes.push({
            x1: n.x - n.pillW / 2 - n.glyphReserve - 6,
            y1: n.y - n.pillH / 2 - 6,
            x2: n.x + n.pillW / 2 + 6,
            y2: n.y + n.pillH / 2 + 6,
          });
        }
      }

      const relatedOrder = new Map<string, number>();
      if (qr && hasChain) {
        const related = [...qr.nodes]
          .filter((qn) => qn.hop > 0)
          .sort(
            (a, b) =>
              a.hop - b.hop ||
              (seedOrder.get(a.id) ?? 99) - (seedOrder.get(b.id) ?? 99) ||
              a.id.localeCompare(b.id)
          );
        related.forEach((qn, i) => relatedOrder.set(qn.id, i));
      }
      const relatedCount = relatedOrder.size;
      const stagger =
        relatedCount <= 1
          ? 100
          : Math.min(110, Math.max(36, 980 / (relatedCount - 1)));
      const lineDur = 190;
      const pillLag = 130;
      const pillDur = 220;
      const sequenceEnd =
        relatedCount === 0
          ? 220
          : (relatedCount - 1) * stagger + pillLag + pillDur;
      const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

      // 5. Active Chain & Hovered Edges (refined thin 2.0-2.6px core + soft glow)
      const edgeLabelCandidates: Array<{
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        cpx: number;
        cpy: number;
        text: string;
        color: string;
        priority: number;
        isHover: boolean;
        id: string;
        from: string;
        to: string;
      }> = [];
      chainEdgeHitsRef.current = [];
      const chainGeometry = new Map<string, {
        from: string;
        x0: number; y0: number; cpx: number; cpy: number; x1: number; y1: number;
      }>();

      for (const e of edges) {
        const ae = activeEdgeMap.get(e.id);
        if (!ae) continue;

        const fromNode = ae
          ? nodeMapRef.current.get(ae.from) || e.sourceNode
          : e.sourceNode;
        const toNode = ae
          ? nodeMapRef.current.get(ae.to) || e.targetNode
          : e.targetNode;

        let x0 = fromNode.x;
        let y0 = fromNode.y;
        let x1 = toNode.x;
        let y1 = toNode.y;
        const isHorizontal = chainLayoutRef.current === 'horizontal';
        const sameCol = Boolean(ae && isHorizontal && Math.abs(toNode.x - fromNode.x) <= 20);
        if (ae) {
          if (sameCol) {
            x0 = fromNode.x - fromNode.pillW / 2;
            x1 = toNode.x - toNode.pillW / 2;
          } else if (!isHorizontal && Math.abs(toNode.x - fromNode.x) < 90) {
            // Vertical connection in radial layout: attach cleanly to top/bottom of pills
            const goingDown = toNode.y > fromNode.y;
            x0 = fromNode.x;
            y0 = fromNode.y + (goingDown ? fromNode.pillH / 2 : -fromNode.pillH / 2);
            x1 = toNode.x;
            y1 = toNode.y + (goingDown ? -toNode.pillH / 2 : toNode.pillH / 2);
          } else if (toNode.x > fromNode.x + 20) {
            x0 = fromNode.x + fromNode.pillW / 2;
            x1 = toNode.x - toNode.pillW / 2;
          } else if (fromNode.x > toNode.x + 20) {
            x0 = fromNode.x - fromNode.pillW / 2;
            x1 = toNode.x + toNode.pillW / 2;
          }
        }

        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        const dx = x1 - x0;
        const dy = y1 - y0;
        const dist = Math.hypot(dx, dy) || 1;
        const curve = Math.sign(e.curveOffset || 1) * Math.min(20, dist * 0.07);
        const cpx = sameCol
          ? Math.min(x0, x1) - Math.min(54, 24 + Math.abs(dy) * 0.16)
          : mx - (dy / dist) * curve;
        const cpy = sameCol ? my : my + (dx / dist) * curve;

        if (ae) {
          chainGeometry.set(e.id, { from: fromNode.id, x0, y0, cpx, cpy, x1, y1 });
        }
        const hop = ae ? ae.hop : 1;
        const growFromEnd = Boolean(
          ae && (hopMap.get(fromNode.id) ?? 0) > (hopMap.get(toNode.id) ?? 0)
        );
        let reveal = 1;
        if (ae) {
          const childId =
            (hopMap.get(ae.to) ?? 0) === 0 ? ae.from : ae.to;
          const idx = relatedOrder.get(childId) ?? 0;
          const lineStart = idx * stagger;
          reveal = reduceMotion
            ? 1
            : easeOut((elapsed - lineStart) / lineDur);
        }
        if (reveal <= 0.01) continue;

        const fromG = th.kinds[fromNode.kind];
        const toG = th.kinds[toNode.kind];
        const band = ctx.createLinearGradient(x0, y0, x1, y1);
        band.addColorStop(0, fromG.a);
        band.addColorStop(0.5, fromG.b);
        band.addColorStop(1, toG.b);
        const coreW = ae ? (hop === 1 ? 2.6 : 2.0) : 1.9;

        ctx.save();
        ctx.lineCap = 'round';

        if (ae) {
          ctx.strokeStyle = hexA(fromG.a, th.dark ? 0.18 : 0.10);
          ctx.lineWidth = coreW * 3.2;
          ctx.globalAlpha = Math.min(1, reveal * 1.15);
          strokeQuadPartial(ctx, x0, y0, cpx, cpy, x1, y1, reveal, growFromEnd);
        }

        if (e.kind === 'supersedes') ctx.setLineDash([6, 4]);
        ctx.strokeStyle = band;
        ctx.lineWidth = coreW;
        ctx.globalAlpha = ae ? (hop === 2 ? 0.78 : 0.94) : 0.75;
        strokeQuadPartial(ctx, x0, y0, cpx, cpy, x1, y1, reveal, growFromEnd);
        ctx.setLineDash([]);

        if (ae && reveal > 0.98 && !reduceMotion) {
          const period = hop === 1 ? 2100 : 2600;
          const t = (elapsed % period) / period;
          const inv = 1 - t;
          const px = inv * inv * x0 + 2 * inv * t * cpx + t * t * x1;
          const py = inv * inv * y0 + 2 * inv * t * cpy + t * t * y1;

          const haloR = hop === 1 ? 6.5 : 5;
          const pGrad = ctx.createRadialGradient(px, py, 0.4, px, py, haloR);
          pGrad.addColorStop(0, '#FFFFFF');
          pGrad.addColorStop(0.4, fromG.a);
          pGrad.addColorStop(1, hexA(fromG.a, 0));
          ctx.globalAlpha = hop === 1 ? 0.88 : 0.6;
          ctx.fillStyle = pGrad;
          ctx.beginPath();
          ctx.arc(px, py, haloR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(px, py, hop === 1 ? 1.7 : 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        const labelText = e.semantic?.relation
          ? `未核实 · ${{ depends_on: '依赖', solves: '解决', supports: '支持' }[e.semantic.relation.kind]}`
          : e.semantic
          ? `推断 · ${e.semantic.concept}`
          : e.label;
        if (ae && reveal > 0.2) {
          chainEdgeHitsRef.current.push({
            id: e.id,
            from: fromNode.id,
            to: toNode.id,
            text: labelText,
            color: fromG.a,
            x0,
            y0,
            cpx,
            cpy,
            x1,
            y1,
          });
        }
        // Focused chain shows relation descriptions by default, as before.
        if (ae && reveal > 0.6) {
          edgeLabelCandidates.push({
            id: e.id,
            from: fromNode.id,
            to: toNode.id,
            x0,
            y0,
            x1,
            y1,
            cpx,
            cpy,
            text: labelText,
            color: fromG.a,
            priority: hop === 1 ? 2 : 1,
            isHover: false,
          });
        }
      }

      const chainOrder = new Map<string, number>();
      const orderedChainNodes: SimNode[] = [];
      if (qr && hasChain) {
        const ordered = [...qr.nodes].sort(
          (a, b) =>
            a.hop - b.hop ||
            (seedOrder.get(a.id) ?? 99) - (seedOrder.get(b.id) ?? 99)
        );
        ordered.forEach((qn, i) => chainOrder.set(qn.id, i + 1));
        for (const n of nodes) {
          if (hopMap.has(n.id)) orderedChainNodes.push(n);
        }
        orderedChainNodes.sort(
          (a, b) => (hopMap.get(b.id) ?? 9) - (hopMap.get(a.id) ?? 9)
        );
      }

      const chainReveal = (n: SimNode) => {
        const hop = hopMap.get(n.id) ?? 2;
        if (reduceMotion) {
          return { hop, localT: 1000, ease: 1 };
        }
        if (hop === 0) {
          const localT = elapsed;
          return { hop, localT, ease: easeOut(localT / 180) };
        }
        const idx = relatedOrder.get(n.id) ?? 0;
        const delay = idx * stagger + pillLag;
        const localT = Math.max(0, elapsed - delay);
        return { hop, localT, ease: easeOut(localT / pillDur) };
      };

      // 7. Edge Reason Labels (midpoint offset along normal; collision-checked against all pills/nodes)
      if (edgeLabelCandidates.length > 0) {
        edgeLabelCandidates.sort((a, b) => b.priority - a.priority);
        const placedEdgeLabels: Box[] = [];
        const tSamples = [0.5, 0.42, 0.58, 0.35, 0.65, 0.25, 0.75];
        const normalOffsets = [0, -14, 14, -26, 26, -42, 42, -56, 56];

        for (const item of edgeLabelCandidates) {
          if (cam.zoom < 0.4 && !item.isHover) break;
          if (!item.isHover && placedEdgeLabels.length >= 10) break;
          const font = screenFont('500 11px ' + FONT_FAMILY, cam.zoom, 11);
          const unit = 1 / cam.zoom;
          ctx.font = font;

          const dx = item.x1 - item.x0;
          const dy = item.y1 - item.y0;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;

          const maxWidths = [150, 100];
          let chosen: Box | null = null;
          let chosenText = '';
          let chosenPw = 0;
          const ph = 20 * unit;

          outer: for (const mw of maxWidths) {
            const ell = ellipsizeToWidth(ctx, item.text, font, mw);
            const pw = Math.ceil(ell.width + 14) * unit;
            for (const t of tSamples) {
              const inv = 1 - t;
              const bx =
                inv * inv * item.x0 + 2 * inv * t * item.cpx + t * t * item.x1;
              const by =
                inv * inv * item.y0 + 2 * inv * t * item.cpy + t * t * item.y1;
              for (const noff of normalOffsets) {
                const px = bx + nx * noff * Math.max(1, unit);
                const py = by + ny * noff * Math.max(1, unit);
                const box: Box = {
                  x1: px - pw / 2,
                  y1: py - ph / 2,
                  x2: px + pw / 2,
                  y2: py + ph / 2,
                };
                if (chainObstacleBoxes.some((cb) => boxesOverlap(box, cb, 3 * unit))) {
                  continue;
                }
                if (placedEdgeLabels.some((lb) => boxesOverlap(box, lb, 3 * unit))) {
                  continue;
                }
                chosen = box;
                chosenText = ell.text;
                chosenPw = pw;
                break outer;
              }
            }
          }

          if (!chosen) {
            // Preserve default relation labels even in a dense chain.
            const ell = ellipsizeToWidth(ctx, item.text, font, 100);
            chosenPw = Math.ceil(ell.width + 14) * unit;
            const px = 0.25 * item.x0 + 0.5 * item.cpx + 0.25 * item.x1;
            const py = 0.25 * item.y0 + 0.5 * item.cpy + 0.25 * item.y1;
            chosen = {
              x1: px - chosenPw / 2,
              y1: py - ph / 2,
              x2: px + chosenPw / 2,
              y2: py + ph / 2,
            };
            chosenText = ell.text;
          }
          placedEdgeLabels.push(chosen);

          ctx.save();
          drawRoundedRect(ctx, chosen.x1, chosen.y1, chosenPw, ph, ph / 2);
          ctx.fillStyle = th.dark ? 'rgba(28, 31, 44, 0.97)' : 'rgba(255, 255, 255, 0.97)';
          ctx.fill();
          ctx.strokeStyle = hexA(item.color, th.dark ? 0.30 : 0.22);
          ctx.lineWidth = unit;
          ctx.stroke();

          ctx.fillStyle = item.isHover ? th.chainText : th.labelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          fillCrispText(ctx, chosenText, chosen.x1 + chosenPw / 2, chosen.y1 + ph / 2, font);
          ctx.restore();
        }
      }

      const drawHoverPreview = (hp: HoverPreview, phase: 'all' | 'links') => {
        const opacity = previewOpacity(hp, now, reduceMotion);
        if (opacity <= 0.001) return;
        const root = nodeMapRef.current.get(hp.root);
        if (!root) return;
        const origin = toScreen(root);
        const exitProgress = hp.exitAt === null ? 0 : 1 - opacity;

        for (const pill of hp.pills.values()) {
          const n = nodeMapRef.current.get(pill.id);
          if (!n) continue;
          if (hp.chain) {
            pill.x = n.x;
            pill.y = n.y;
            pill.w = n.pillW;
            pill.h = n.pillH;
            pill.alpha = opacity;
          } else {
            // Expand at the node's real overview position; a small dodge only separates overlapping pills.
            const spread = reduceMotion
              ? 1
              : previewEase((now - pill.start - (pill.root ? 0 : 300)) / (pill.root ? 320 : 300));
            pill.x = n.x + pill.ox * spread;
            pill.y = n.y + pill.oy * spread;
            const appear = reduceMotion
              ? 1
              : previewEase((now - pill.start - (pill.root ? 0 : 300)) / (pill.root ? 320 : 300));
            pill.alpha = appear * opacity;
          }
        }

        ctx.save();
        ctx.lineCap = 'round';
        for (const link of hp.links) {
          const from = hp.pills.get(link.from);
          const to = hp.pills.get(link.to);
          const fromN = nodeMapRef.current.get(link.from);
          const toN = nodeMapRef.current.get(link.to);
          if (!from || !to || !fromN || !toN) continue;
          const lineDelay = hp.chain ? 0 : 180;
          let reveal = reduceMotion ? 1 : previewEase((now - link.start - lineDelay) / 220);
          if (reveal <= 0.01) continue;
          let linkAlpha = opacity;
          if (link.retiredAt !== null) {
            if (reduceMotion) continue;
            linkAlpha *= 1 - previewEase((now - link.retiredAt) / 200);
            if (linkAlpha <= 0.001) continue;
          }
          reveal *= 1 - exitProgress * 0.75;
          let p0: { x: number; y: number };
          let p1: { x: number; y: number };
          let cpx: number;
          let cpy: number;
          const realEdge = !hp.chain && link.edgeId
            ? simEdgesRef.current.find((edge) => edge.id === link.edgeId)
            : undefined;
          if (realEdge) {
            const s = realEdge.sourceNode;
            const t = realEdge.targetNode;
            const mx = (s.x + t.x) / 2;
            const my = (s.y + t.y) / 2;
            const edx = t.x - s.x;
            const edy = t.y - s.y;
            const edist = Math.hypot(edx, edy) || 1;
            const sameProj = s.projIndex === t.projIndex;
            const ecurve = realEdge.curveOffset * (sameProj ? 0.85 : 1.15);
            cpx = mx - (edy / edist) * ecurve;
            cpy = my + (edx / edist) * ecurve;
            const forward = link.from === s.id;
            const aNode = forward ? s : t;
            const bNode = forward ? t : s;
            const aPill = forward ? from : to;
            const bPill = forward ? to : from;
            const trim = (node: SimNode, pill: PreviewPill, towardX: number, towardY: number) => {
              const cx = pill.x;
              const cy = pill.y;
              const vx = towardX - cx;
              const vy = towardY - cy;
              const len = Math.hypot(vx, vy) || 1;
              const ux = vx / len;
              const uy = vy / len;
              const morph = pill.alpha;
              const hw = (node.radius + (pill.w / 2 - node.radius) * morph);
              const hh = (node.radius + (pill.h / 2 - node.radius) * morph);
              const tx = Math.abs(ux) < 1e-4 ? Infinity : hw / Math.abs(ux);
              const ty = Math.abs(uy) < 1e-4 ? Infinity : hh / Math.abs(uy);
              const d = Math.min(tx, ty);
              return { x: cx + ux * d, y: cy + uy * d };
            };
            const start = trim(aNode, aPill, cpx, cpy);
            const end = trim(bNode, bPill, cpx, cpy);
            // Grow outward from the hovered node (link.from).
            p0 = start;
            p1 = end;
          } else {
            const conn = previewConnection(from, to);
            p0 = conn.p0;
            p1 = conn.p1;
            const dx = p1.x - p0.x;
            const dy = p1.y - p0.y;
            const dist = Math.hypot(dx, dy) || 1;
            const curve = Math.min(16, dist * 0.06) / (hp.chain ? Math.max(cam.zoom, 0.3) : 1);
            cpx = (p0.x + p1.x) / 2 - (dy / dist) * curve;
            cpy = (p0.y + p1.y) / 2 + (dx / dist) * curve;
          }
          const existing = hp.chain && link.edgeId ? chainGeometry.get(link.edgeId) : undefined;
          if (existing) {
            const start = { x: existing.x0, y: existing.y0 };
            const end = { x: existing.x1, y: existing.y1 };
            p0 = existing.from === link.from ? start : end;
            p1 = existing.from === link.from ? end : start;
            cpx = existing.cpx;
            cpy = existing.cpy;
          }
          const fromG = th.kinds[fromN.kind];
          const toG = th.kinds[toN.kind];
          const width = hp.chain ? 1 / Math.max(cam.zoom, 0.65) : 1;

          ctx.strokeStyle = hexA(hp.chain ? th.accentA : fromG.a, th.dark ? 0.24 : 0.15);
          ctx.lineWidth = 7 * width;
          ctx.globalAlpha = linkAlpha * Math.min(1, reveal * 1.2);
          strokeQuadPartial(ctx, p0.x, p0.y, cpx, cpy, p1.x, p1.y, reveal);

          const grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
          grad.addColorStop(0, hp.chain ? th.accentA : fromG.a);
          grad.addColorStop(1, hp.chain ? th.accentB : toG.b);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 2.3 * width;
          ctx.globalAlpha = linkAlpha * 0.94;
          if (link.kind === 'supersedes') ctx.setLineDash([6, 4]);
          strokeQuadPartial(ctx, p0.x, p0.y, cpx, cpy, p1.x, p1.y, reveal);
          ctx.setLineDash([]);
        }

        if (!hp.chain && phase === 'all') {
          // Related pills first; the hovered pill is drawn last.
          const pills = [...hp.pills.values()].sort(
            (a, b) => Number(a.id === hp.glow) - Number(b.id === hp.glow)
          );
          for (const pill of pills) {
            const n = nodeMapRef.current.get(pill.id);
            if (!n || pill.alpha <= 0.01) continue;
            const appear = Math.min(1, pill.alpha / Math.max(opacity, 0.001));
            const icon = Math.max(n.radius * 2.1, 14);
            const w = icon + (pill.w - icon) * appear;
            const h = icon + (pill.h - icon) * appear;
            const scale = 1;
            const x = -w / 2;
            const y = -h / 2;
            const kg = th.kinds[n.kind];
            ctx.save();
            ctx.translate(pill.x, pill.y);
            ctx.scale(scale, scale);
            ctx.globalAlpha = pill.alpha;
            const glow = previewGlow(hp, pill.id, now, reduceMotion) * pill.alpha;
            if (glow > 0.01) {
              drawFlowingPillGlow(ctx, th, w, h, now, reduceMotion, glow);
            }
            if (!th.dark) {
              drawRoundedRect(ctx, x, y + 2, w, h, h / 2);
              ctx.fillStyle = th.shadow;
              ctx.fill();
            }
            drawRoundedRect(ctx, x, y, w, h, h / 2);
            ctx.fillStyle = th.chainLabelBg;
            ctx.fill();
            drawRoundedRect(ctx, x, y, w, h, h / 2);
            const lg = ctx.createLinearGradient(x, y, x + w, y + h);
            lg.addColorStop(0, kg.a);
            lg.addColorStop(1, kg.b);
            ctx.strokeStyle = lg;
            ctx.lineWidth = 1.3;
            ctx.stroke();

            const gx = x + h / 2;
            traceShape(ctx, n.kind, gx, 0, pill.glyphR);
            ctx.fillStyle = lg;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(gx, n.kind === 'pitfall' ? pill.glyphR * 0.18 : 0, 1.8, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();

            ctx.beginPath();
            const clipEnd = Math.max(0, w - pill.leftPad - 6 / cam.zoom);
            ctx.rect(x + pill.leftPad - 1, y + 1, clipEnd + 1, h - 2);
            ctx.clip();
            const displayFont = screenFont(pill.font, cam.zoom, pill.root ? 13 : 12);
            ctx.fillStyle = th.chainText;
            ctx.globalAlpha = pill.alpha * Math.max(0, (appear - 0.35) / 0.65);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            const available = Math.max(12, Math.floor((pill.w - pill.leftPad - 8 / cam.zoom) * cam.zoom));
            const displayTitle = ellipsizeToWidth(ctx, pill.title, displayFont, available).text;
            fillCrispText(ctx, displayTitle, x + pill.leftPad, 0, displayFont);
            ctx.restore();
          }

          // Redraw real relation lines in the gaps, so stacked pills do not hide them.
          ctx.save();
          ctx.beginPath();
          ctx.rect(-4000, -4000, 8000, 8000);
          for (const pill of hp.pills.values()) {
            if (pill.alpha <= 0.05) continue;
            const appear = Math.min(1, pill.alpha / Math.max(opacity, 0.001));
            const n = nodeMapRef.current.get(pill.id);
            if (!n) continue;
            const icon = Math.max(n.radius * 2.1, 14);
            const w = icon + (pill.w - icon) * appear;
            const h = icon + (pill.h - icon) * appear;
            ctx.rect(pill.x - w / 2 - 1, pill.y - h / 2 - 1, w + 2, h + 2);
          }
          ctx.clip('evenodd');
          ctx.lineCap = 'round';
          for (const link of hp.links) {
            const from = hp.pills.get(link.from);
            const to = hp.pills.get(link.to);
            const fromN = nodeMapRef.current.get(link.from);
            const toN = nodeMapRef.current.get(link.to);
            if (!from || !to || !fromN || !toN) continue;
            let reveal = reduceMotion ? 1 : previewEase((now - link.start - 180) / 220);
            if (reveal <= 0.01) continue;
            let linkAlpha = opacity;
            if (link.retiredAt !== null) {
              if (reduceMotion) continue;
              linkAlpha *= 1 - previewEase((now - link.retiredAt) / 200);
              if (linkAlpha <= 0.001) continue;
            }
            reveal *= 1 - exitProgress * 0.75;
            const realEdge = link.edgeId
              ? simEdgesRef.current.find((edge) => edge.id === link.edgeId)
              : undefined;
            if (!realEdge) continue;
            const sN = realEdge.sourceNode;
            const tN = realEdge.targetNode;
            const mx = (sN.x + tN.x) / 2;
            const my = (sN.y + tN.y) / 2;
            const edx = tN.x - sN.x;
            const edy = tN.y - sN.y;
            const edist = Math.hypot(edx, edy) || 1;
            const sameProj = sN.projIndex === tN.projIndex;
            const ecurve = realEdge.curveOffset * (sameProj ? 0.85 : 1.15);
            const cpx = mx - (edy / edist) * ecurve;
            const cpy = my + (edx / edist) * ecurve;
            const forward = link.from === sN.id;
            const aNode = forward ? sN : tN;
            const bNode = forward ? tN : sN;
            const aPill = forward ? from : to;
            const bPill = forward ? to : from;
            const trim = (node: SimNode, pill: PreviewPill, towardX: number, towardY: number) => {
              const cx = pill.x;
              const cy = pill.y;
              const vx = towardX - cx;
              const vy = towardY - cy;
              const len = Math.hypot(vx, vy) || 1;
              const ux = vx / len;
              const uy = vy / len;
              const morph = pill.alpha;
              const hw = node.radius + (pill.w / 2 - node.radius) * morph;
              const hh = node.radius + (pill.h / 2 - node.radius) * morph;
              const tx = Math.abs(ux) < 1e-4 ? Infinity : hw / Math.abs(ux);
              const ty = Math.abs(uy) < 1e-4 ? Infinity : hh / Math.abs(uy);
              const d = Math.min(tx, ty);
              return { x: cx + ux * d, y: cy + uy * d };
            };
            const p0 = trim(aNode, aPill, cpx, cpy);
            const p1 = trim(bNode, bPill, cpx, cpy);
            const fromG = th.kinds[fromN.kind];
            const toG = th.kinds[toN.kind];
            const grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
            grad.addColorStop(0, fromG.a);
            grad.addColorStop(1, toG.b);
            ctx.strokeStyle = grad;
            ctx.lineWidth = 2.1;
            ctx.globalAlpha = linkAlpha * 0.9;
            if (link.kind === 'supersedes') ctx.setLineDash([6, 4]);
            strokeQuadPartial(ctx, p0.x, p0.y, cpx, cpy, p1.x, p1.y, reveal);
            ctx.setLineDash([]);
          }
          ctx.restore();
        }
        ctx.restore();
      };

      for (const hp of hoverPreviews) {
        if (hp.chain) drawHoverPreview(hp, 'links');
      }

      // 8. Chain Pills (drawn LAST so pills are NEVER covered by nodes or edges!)
      let hoveredTruncatedNode: SimNode | null = null;
      if (hasChain) {
        for (const n of orderedChainNodes) {
          const { hop, localT, ease } = chainReveal(n);
          if (ease <= 0.01) continue;

          const isSelected = selected === n.id;
          const isHovered = hoverId === n.id;
          if (isHovered && n.pillTruncated) hoveredTruncatedNode = n;

          let hoverReveal = 0;
          if (preview && preview.chain) {
            for (const link of preview.links) {
              if (link.to !== n.id || link.retiredAt !== null) continue;
              const t = reduceMotion ? 1 : previewEase((now - link.start - 130) / 220);
              hoverReveal = Math.max(hoverReveal, t);
            }
          }
          const scale =
            0.9 + 0.1 * ease * (isHovered ? 1.03 : 1 + 0.035 * hoverReveal);
          const w = n.pillW;
          const h = n.pillH;
          const x = -w / 2;
          const y = -h / 2;
          const radius = h / 2;
          const kg = th.kinds[n.kind];

          ctx.save();
          ctx.translate(n.x, n.y);
          ctx.scale(scale, scale);
          ctx.globalAlpha = ease;

          let glow = hop === 0 ? ease : 0;
          if (hop !== 0) {
            for (const hp of hoverPreviews) {
              if (!hp.chain) continue;
              glow = Math.max(
                glow,
                previewGlow(hp, n.id, now, reduceMotion) * previewOpacity(hp, now, reduceMotion)
              );
            }
            glow *= ease;
          }
          if (glow > 0.01) {
            drawFlowingPillGlow(ctx, th, w, h, now, reduceMotion, glow);
          }

          if (!th.dark) {
            drawRoundedRect(ctx, x, y + 2, w, h, radius);
            ctx.fillStyle = th.shadow;
            ctx.fill();
          }

          const borderGrad = ctx.createLinearGradient(x, y, x + w, y + h);
          borderGrad.addColorStop(0, kg.a);
          borderGrad.addColorStop(1, kg.b);

          drawRoundedRect(ctx, x, y, w, h, radius);
          ctx.fillStyle = th.chainLabelBg;
          ctx.fill();

          if (hop === 0) {
            // Primary match: outer accent ring + faint tinted fill so it reads as the anchor.
            drawRoundedRect(ctx, x, y, w, h, radius);
            ctx.fillStyle = hexA(kg.a, th.dark ? 0.16 : 0.08);
            ctx.fill();
            drawRoundedRect(ctx, x - 3.5, y - 3.5, w + 7, h + 7, radius + 3.5);
            ctx.strokeStyle = hexA(kg.a, th.dark ? 0.42 : 0.30);
            ctx.lineWidth = 2.2;
            ctx.stroke();
          }
          ctx.lineWidth = hop === 0 ? 2.2 : isSelected ? 1.6 : isHovered ? 1.35 : 1.05;
          ctx.strokeStyle = borderGrad;
          ctx.stroke();

          // Type glyph inside the pill, in the slot previously used by the number badge.
          const gx = x + h * 0.5;
          const nr = n.glyphRadius;
          if (hop === 0) {
            // Primary match: soft halo ring around the glyph.
            ctx.beginPath();
            ctx.arc(gx, 0, nr + 4.2, 0, Math.PI * 2);
            ctx.fillStyle = hexA(kg.a, th.dark ? 0.26 : 0.16);
            ctx.fill();
          }
          traceShape(ctx, n.kind, gx, 0, nr);
          ctx.fillStyle = kindGradient(ctx, th, n.kind, gx, 0, nr);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(
            gx,
            n.kind === 'pitfall' ? nr * 0.18 : 0,
            Math.max(1.8, nr * 0.25),
            0,
            Math.PI * 2
          );
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();

          const textX = x + n.pillLeftPad;
          const availW = w - n.pillLeftPad - 12;
          ctx.save();
          ctx.beginPath();
          ctx.rect(textX - 1, y + 1, Math.max(10, availW + 2), h - 2);
          ctx.clip();
          let displayFont = screenFont(n.pillFont, cam.zoom, hop === 0 ? 13 : 12);
          ctx.fillStyle = th.chainText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          if (cam.zoom < 0.4) {
            const fitHeight = Math.max(8, Math.floor(h * cam.zoom - 3));
            if (fitHeight < fontSizeOf(displayFont)) {
              displayFont = (hop === 0 ? '600 ' : '500 ') + fitHeight + 'px ' + FONT_FAMILY;
            }
          }
          {
            const available = Math.max(12, Math.floor(availW * cam.zoom));
            const fitted = ellipsizeToWidth(ctx, n.title, displayFont, available);
            if (isHovered && fitted.truncated) hoveredTruncatedNode = n;
            fillCrispText(ctx, fitted.text, textX, 0, displayFont);
          }
          ctx.restore();

          ctx.restore();
        }
      }

      // 8b. Full-text hover tooltip when hovering a truncated chain pill
      if (hoveredTruncatedNode) {
        const n = hoveredTruncatedNode;
        const tipFont = '500 13px ' + FONT_FAMILY;
        const tipUnit = 1 / cam.zoom;
        ctx.font = tipFont;
        const tw = measureTextCached(ctx, n.title, ctx.font) * tipUnit;
        const pw = Math.ceil(tw + 22 * tipUnit);
        const ph = 30 * tipUnit;
        const tx = n.x - pw / 2;
        const ty = n.y - n.pillH / 2 - ph - 8;

        ctx.save();
        drawRoundedRect(ctx, tx, ty, pw, ph, 10);
        ctx.fillStyle = th.chainLabelBg;
        ctx.fill();
        ctx.strokeStyle = hexA(th.kinds[n.kind].a, 0.55);
        ctx.lineWidth = 1.1;
        ctx.stroke();

        ctx.font = tipFont;
        ctx.fillStyle = th.chainText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        fillCrispText(ctx, n.title, tx + pw / 2, ty + ph / 2, tipFont);
        ctx.restore();
      }

      // 9. Overview Key Labels (cached layout; recomputed only when structure/hover/filter/zoomBucket changes)
      if (!hasChain) {
        const fontSize = Math.round(Math.max(11, Math.min(14, 12 + (cam.zoom - 1) * 2)));
        const maxPerProj = cam.zoom > 1.25 ? 8 : cam.zoom > 0.95 ? 4 : 3;
        const cacheKey =
          dragNodeRef.current
            ? ''
            : structureKeyRef.current +
              '|' +
              (overviewHover || '') +
              '|' +
              (selected || '') +
              '|' +
              (kFilter || '') +
              '|' +
              (pFilter || '') +
              '|' +
              fontSize +
              '|' +
              Math.round(cam.zoom * 20) +
              '|' +
              maxPerProj +
              '|' +
              fontGenRef.current;

        let cachedItems = overviewLabelCacheRef.current.items;
        if (!cacheKey || overviewLabelCacheRef.current.key !== cacheKey) {
          const labelCandidates: Array<{ node: SimNode; priority: number }> = [];
          for (const n of nodes) {
            const isHovered = overviewHover === n.id;
            const isSelected = selected === n.id;
            const isNeighbor = overviewHover ? hoverNeighbors.has(n.id) : false;
            const isKey = overviewKeyIdsRef.current.has(n.id);
            const filterMismatch =
              (kFilter && n.kind !== kFilter) || (pFilter && n.project !== pFilter);
            if (filterMismatch && !isHovered && !isSelected) continue;

            if (isHovered || isSelected) {
              labelCandidates.push({ node: n, priority: 100 });
            } else if (isNeighbor) {
              labelCandidates.push({ node: n, priority: 50 + n.degree });
            } else if (isKey) {
              labelCandidates.push({ node: n, priority: 20 + n.degree });
            } else if (maxPerProj > 4) {
              labelCandidates.push({ node: n, priority: 5 + n.degree });
            }
          }

          labelCandidates.sort((a, b) => b.priority - a.priority);

          const nodeObstacleBoxes: Box[] = nodes.map((n) => ({
            x1: n.x - n.radius - 2,
            y1: n.y - n.radius - 2,
            x2: n.x + n.radius + 2,
            y2: n.y + n.radius + 2,
          }));

          const placedCountPerProj = new Map<number, number>();
          const built: typeof cachedItems = [];

          for (const item of labelCandidates) {
            const n = item.node;
            const isForced = item.priority >= 50;
            const pCnt = placedCountPerProj.get(n.projIndex) || 0;
            if (!isForced && pCnt >= maxPerProj) continue;

            const font = (isForced ? 600 : 500) + ' ' + fontSize + 'px ' + FONT_FAMILY;
            const unit = 1 / cam.zoom;
            const ell = ellipsizeToWidth(ctx, n.title, font, isForced ? 240 : 172);
            const pw = Math.ceil(ell.width + 16) * unit;
            const ph = Math.ceil(fontSize + 8) * unit;

            const offsets = [
              { x: n.x - pw / 2, y: n.y + n.radius + 6 },
              { x: n.x - pw / 2, y: n.y - n.radius - ph - 6 },
              { x: n.x + n.radius + 8, y: n.y - ph / 2 },
              { x: n.x - n.radius - pw - 8, y: n.y - ph / 2 },
            ];

            let chosen: Box | null = null;
            for (const pos of offsets) {
              const box: Box = {
                x1: pos.x,
                y1: pos.y,
                x2: pos.x + pw,
                y2: pos.y + ph,
              };
              if (placedOverviewBoxes.some((b) => boxesOverlap(box, b, 5))) {
                continue;
              }
              if (
                !isForced &&
                nodeObstacleBoxes.some(
                  (b, idx) => nodes[idx].id !== n.id && boxesOverlap(box, b, 2)
                )
              ) {
                continue;
              }
              chosen = box;
              break;
            }

            if (!chosen && isForced) {
              const pos = offsets[0];
              chosen = {
                x1: pos.x,
                y1: pos.y,
                x2: pos.x + pw,
                y2: pos.y + ph,
              };
            }
            if (!chosen) continue;

            placedOverviewBoxes.push(chosen);
            placedCountPerProj.set(n.projIndex, pCnt + 1);
            built.push({ node: n, box: chosen, pw, ph, text: ell.text, font, isForced });
          }

          cachedItems = built;
          if (cacheKey) {
            overviewLabelCacheRef.current = { key: cacheKey, items: built };
          }
        }

        for (const it of cachedItems) {
          const { node: n, box: chosen, pw, ph, text, font, isForced } = it;
          if (
            chosen.x2 < viewMinX ||
            chosen.x1 > viewMaxX ||
            chosen.y2 < viewMinY ||
            chosen.y1 > viewMaxY
          ) {
            continue;
          }
          if (cam.zoom < 0.45 && !isForced) continue;
          let hoverLabelAlpha = 1;
          if (preview && !preview.chain && preview.pills.has(n.id)) continue;
          for (const hp of exitingPreviews) {
            if (!hp.chain && hp.pills.has(n.id)) {
              hoverLabelAlpha = Math.min(hoverLabelAlpha, 1 - previewOpacity(hp, now, reduceMotion));
            }
          }
          ctx.save();
          ctx.globalAlpha = hoverLabelAlpha;
          drawRoundedRect(ctx, chosen.x1, chosen.y1, pw, ph, ph / 2);
          ctx.fillStyle = isForced ? th.chainLabelBg : th.labelBg;
          ctx.fill();
          if (isForced) {
            const lg = ctx.createLinearGradient(
              chosen.x1,
              chosen.y1,
              chosen.x2,
              chosen.y2
            );
            lg.addColorStop(0, th.kinds[n.kind].a);
            lg.addColorStop(1, th.kinds[n.kind].b);
            ctx.strokeStyle = lg;
            ctx.lineWidth = 1.2 / cam.zoom;
          } else {
            ctx.strokeStyle = th.panelBorder;
            ctx.lineWidth = 0.85 / cam.zoom;
          }
          ctx.stroke();

          ctx.font = font;
          ctx.fillStyle = isForced ? th.chainText : th.labelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          fillCrispText(ctx, text, chosen.x1 + pw / 2, chosen.y1 + ph / 2, font);
          ctx.restore();
        }
      }

      for (const hp of hoverPreviews) {
        if (!hp.chain) drawHoverPreview(hp, 'all');
      }

      // Drop retired chain highlights once they have faded.
      if (preview) {
        preview.links = preview.links.filter(
          (link) => link.retiredAt === null || (!reduceMotion && now - link.retiredAt < 200)
        );
      }

      ctx.restore();

      // Demand-driven rAF: stop completely when settled (0% idle CPU)
      const needsChainPulse = hasChain && !reduceMotion && !pausedRef.current;
      const needsHoverAnimation =
        hoverPreviews.length > 0 &&
        !reduceMotion &&
        (!pausedRef.current || exitingPreviews.length > 0);
      const needsBackdropFade = prevBackdropRef.current !== null;
      if (animating || needsBackdropFade || needsChainPulse || needsHoverAnimation) {
        rafId = requestAnimationFrame(render);
      }
    };

    scheduleRender();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      resetHoverPreview();
      resetHoverPreviewRef.current = () => {};
      ro?.disconnect();
      resolutionQuery?.removeEventListener('change', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('focus', onViewportChange);
      window.visualViewport?.removeEventListener('resize', onViewportChange);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', wrapPointerDown);
      canvas.removeEventListener('pointermove', wrapPointerMove);
      canvas.removeEventListener('pointerup', wrapPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="h-full w-full block touch-none"
      aria-label="记忆关系图谱"
    />
  );
};

export const GraphCanvas = React.memo(GraphCanvasInner);
