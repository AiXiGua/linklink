import React, { useEffect, useRef } from 'react';
import {
  GraphData,
  GraphEdge,
  GraphNode,
  GraphQueryResult,
  KIND_META,
  MemoryKind,
  PROJECT_PALETTE,
} from '../types';
import { CANVAS_THEMES, CanvasTheme, ThemeMode, useTheme, rgba as hexA } from '../theme';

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
  // Pill card dimensions in query mode
  pillW: number;
  pillH: number;
  pillTitle: string;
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
}

const FONT_FAMILY =
  '"Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 1) + '…';
}

function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    w += code > 255 ? fontSize * 0.98 : fontSize * 0.56;
  }
  return w;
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

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function lightenHex(hex: string, amount: number): string {
  const clean = hex.replace('#', '');
  const r = Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) + (255 - parseInt(clean.slice(0, 2), 16)) * amount));
  const g = Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) + (255 - parseInt(clean.slice(2, 4), 16)) * amount));
  const b = Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) + (255 - parseInt(clean.slice(4, 6), 16)) * amount));
  return `rgb(${r}, ${g}, ${b})`;
}

// Pre-rendered node circle sprite (soft subtle gradient, thin white ring, gentle shadow)
// Eliminates per-frame shadowBlur for smooth 60fps rendering.
function buildNodeSprite(color: string, radius: number, dpr: number): HTMLCanvasElement {
  const pad = 12;
  const logical = (radius + pad) * 2;
  const off = document.createElement('canvas');
  off.width = Math.ceil(logical * dpr);
  off.height = Math.ceil(logical * dpr);
  const c = off.getContext('2d');
  if (!c) return off;

  c.scale(dpr, dpr);
  const cx = logical / 2;
  const cy = logical / 2;

  // Soft elevation shadow baked once into sprite
  c.save();
  c.shadowColor = 'rgba(15, 23, 42, 0.14)';
  c.shadowBlur = 8;
  c.shadowOffsetY = 2.5;
  c.beginPath();
  c.arc(cx, cy, radius, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
  c.restore();

  // Soft flat / subtle vertical gradient fill (refined, non-glossy)
  const grad = c.createLinearGradient(cx, cy - radius, cx, cy + radius);
  grad.addColorStop(0, lightenHex(color, 0.18));
  grad.addColorStop(1, color);
  c.beginPath();
  c.arc(cx, cy, radius, 0, Math.PI * 2);
  c.fillStyle = grad;
  c.fill();

  // Thin crisp white ring
  c.lineWidth = 2;
  c.strokeStyle = '#FFFFFF';
  c.stroke();

  return off;
}


// ---- V3 流体霓虹 shape helpers -------------------------------------------
function traceShape(c: CanvasRenderingContext2D, kind: MemoryKind, cx: number, cy: number, r: number) {
  c.beginPath();
  if (kind === 'pitfall') {
    // rounded triangle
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
    c.bezierCurveTo(cx - s * 1.15, cy + s * 0.1, cx - s * 0.72, cy - s * 0.95, cx, cy - s * 0.32);
    c.bezierCurveTo(cx + s * 0.72, cy - s * 0.95, cx + s * 1.15, cy + s * 0.1, cx, cy + s * 0.86);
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

function roundedPoly(c: CanvasRenderingContext2D, pts: number[][], rad: number) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
    const a1 = [p1[0] + ((p0[0] - p1[0]) / d1) * rad, p1[1] + ((p0[1] - p1[1]) / d1) * rad];
    const a2 = [p1[0] + ((p2[0] - p1[0]) / d2) * rad, p1[1] + ((p2[1] - p1[1]) / d2) * rad];
    if (i === 0) c.moveTo(a1[0], a1[1]);
    else c.lineTo(a1[0], a1[1]);
    c.quadraticCurveTo(p1[0], p1[1], a2[0], a2[1]);
  }
  c.closePath();
}

function kindGradient(c: CanvasRenderingContext2D, th: CanvasTheme, kind: MemoryKind, cx: number, cy: number, r: number) {
  const g = th.kinds[kind];
  const grad = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  grad.addColorStop(0, g.a);
  grad.addColorStop(1, g.b);
  return grad;
}

// Overview node: gradient ring following the type shape, core in theme colour.
function buildRingSprite(th: CanvasTheme, kind: MemoryKind, radius: number, dpr: number): HTMLCanvasElement {
  const pad = 12;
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
  const lw = Math.max(2.2, radius * 0.34);

  // soft shadow / glow baked once
  c.save();
  if (th.dark) {
    c.shadowColor = hexA(g.a, 0.55);
    c.shadowBlur = 9;
  } else {
    c.shadowColor = 'rgba(20, 20, 40, 0.16)';
    c.shadowBlur = 7;
    c.shadowOffsetY = 2;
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

  // tiny inner tint so the core is not flat
  traceShape(c, kind, cx, cy, Math.max(radius - lw - 0.5, 1));
  c.fillStyle = kindGradient(c, th, kind, cx, cy, radius);
  c.globalAlpha = th.dark ? 0.16 : 0.10;
  c.fill();
  c.globalAlpha = 1;
  return off;
}

// Pre-rendered V3 backdrop: base, colour washes and fluid contour lines.
function buildBackdrop(th: CanvasTheme, W: number, H: number, dpr: number): HTMLCanvasElement {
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
    g.addColorStop(0.55, hexA(color, th.washAlpha * 0.45));
    g.addColorStop(1, hexA(color, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }
  // fluid contour lines
  c.strokeStyle = th.contour;
  c.lineWidth = 1.1;
  const lines = 16;
  for (let i = 0; i < lines; i++) {
    const baseY = (i / (lines - 1)) * (H + 160) - 80;
    c.beginPath();
    for (let x = -20; x <= W + 20; x += 12) {
      const t = x / W;
      const y =
        baseY +
        Math.sin(t * Math.PI * 1.6 + i * 0.42) * 46 +
        Math.sin(t * Math.PI * 3.1 + i * 0.23) * 18 +
        Math.cos(t * Math.PI * 0.9 + i * 0.7) * 22;
      if (x === -20) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  }
  return off;
}

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  graph,
  queryResult,
  selectedId,
  kindFilter,
  projectFilter,
  onSelectNode,
  cameraAction,
}) => {
  const { mode: themeMode } = useTheme();
  const themeRef = useRef<ThemeMode>(themeMode);
  themeRef.current = themeMode;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<SimEdge[]>([]);
  const nodeMapRef = useRef<Map<string, SimNode>>(new Map());
  const projectsRef = useRef<string[]>([]);
  const overviewKeyIdsRef = useRef<Set<string>>(new Set());
  const spriteCacheRef = useRef<Map<string, { canvas: HTMLCanvasElement; pad: number }>>(new Map());
  const backdropRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const prevBackdropRef = useRef<{ canvas: HTMLCanvasElement; since: number } | null>(null);

  // Camera state (world coords at screen center + scale)
  const camRef = useRef({
    x: 0,
    y: 0,
    zoom: 0.9,
    tx: 0,
    ty: 0,
    tz: 0.9,
  });

  // Interaction state
  const hoverIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const isPanningRef = useRef(false);
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const movedDuringDragRef = useRef(false);

  // Active query / chain state
  const queryRef = useRef<GraphQueryResult | null>(null);
  const selectedRef = useRef<string | null>(null);
  const kindFilterRef = useRef<MemoryKind | null>(null);
  const projectFilterRef = useRef<string | null>(null);
  const chainStartTimeRef = useRef<number>(0);

  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    kindFilterRef.current = kindFilter;
    projectFilterRef.current = projectFilter;
  }, [kindFilter, projectFilter]);

  const computeFitBounds = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    opts?: { topPad?: number; botPad?: number; leftPad?: number; rightPad?: number; maxZoom?: number }
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const topPad = opts?.topPad ?? 108;
    const botPad = opts?.botPad ?? 106;
    const leftPad = opts?.leftPad ?? 68;
    const rightPad = opts?.rightPad ?? (selectedRef.current ? 420 : 68);
    const maxZoom = opts?.maxZoom ?? 1.25;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const spanX = Math.max(maxX - minX, 260);
    const spanY = Math.max(maxY - minY, 200);
    const availW = Math.max(rect.width - leftPad - rightPad, 240);
    const availH = Math.max(rect.height - topPad - botPad, 200);
    const zoom = Math.min(Math.max(Math.min(availW / spanX, availH / spanY), 0.35), maxZoom);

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

  // Compute spacious, non-overlapping branching layout for active query chain
  const applyQueryLayout = (qr: GraphQueryResult | null) => {
    const nodes = simNodesRef.current;
    const nodeMap = nodeMapRef.current;

    if (!qr || qr.nodes.length === 0) {
      // Smoothly return all nodes to their organic overview positions
      for (const n of nodes) {
        n.tx = n.homeX;
        n.ty = n.homeY;
      }
      if (nodes.length > 0 && !selectedRef.current) {
        computeFitOverview(nodes);
      }
      return;
    }

    const hopMap = new Map<string, number>();
    for (const qn of qr.nodes) hopMap.set(qn.id, qn.hop);

    // Measure pill card sizes for every chain node
    const activeNodes: SimNode[] = [];
    for (const qn of qr.nodes) {
      const n = nodeMap.get(qn.id);
      if (!n) continue;
      if (qn.hop === 0) {
        n.pillTitle = truncateLabel(n.title, 22);
        const tw = estimateTextWidth(n.pillTitle, 13);
        const badgeW = 36;
        n.pillW = Math.max(165, Math.min(340, tw + badgeW + 40));
        n.pillH = 40;
      } else if (qn.hop === 1) {
        n.pillTitle = truncateLabel(n.title, 20);
        const tw = estimateTextWidth(n.pillTitle, 12);
        n.pillW = Math.max(145, Math.min(295, tw + 36));
        n.pillH = 34;
      } else {
        n.pillTitle = truncateLabel(n.title, 18);
        const tw = estimateTextWidth(n.pillTitle, 11.5);
        n.pillW = Math.max(135, Math.min(265, tw + 32));
        n.pillH = 30;
      }
      activeNodes.push(n);
    }

    // Build parent -> children adjacency from queryResult.edges
    const seedSet = new Set(qr.seeds);
    const childrenMap = new Map<string, string[]>();
    const parentMap = new Map<string, string>();
    for (const e of qr.edges) {
      if (seedSet.has(e.to)) continue; // seed-to-seed link
      if (!parentMap.has(e.to)) {
        parentMap.set(e.to, e.from);
        const list = childrenMap.get(e.from);
        if (list) list.push(e.to);
        else childrenMap.set(e.from, [e.to]);
      }
    }

    // Place seeds near center (0, 0) in a balanced widescreen arrangement
    const idealPos = new Map<string, { x: number; y: number }>();
    const seedAngle = new Map<string, number>();
    const seeds = qr.seeds.filter((id) => nodeMap.has(id));

    if (seeds.length === 1) {
      idealPos.set(seeds[0], { x: 0, y: 0 });
      seedAngle.set(seeds[0], 0);
    } else if (seeds.length === 2) {
      idealPos.set(seeds[0], { x: -165, y: -32 });
      idealPos.set(seeds[1], { x: 165, y: 32 });
      seedAngle.set(seeds[0], Math.PI);
      seedAngle.set(seeds[1], 0);
    } else {
      const rx = 210;
      const ry = 105;
      seeds.forEach((sid, idx) => {
        const a = -Math.PI / 2 + (idx / seeds.length) * Math.PI * 2;
        idealPos.set(sid, { x: Math.cos(a) * rx, y: Math.sin(a) * ry });
        seedAngle.set(sid, a);
      });
    }

    // Place hop-1 children around their parent seed
    const nodeAngle = new Map<string, number>();
    if (seeds.length === 1) {
      const sid = seeds[0];
      const kids = childrenMap.get(sid) || [];
      const count = kids.length;
      if (count === 1) {
        // Balanced horizontal flow when a single seed chains through 1 hop-1 node
        idealPos.set(sid, { x: -320, y: 0 });
        idealPos.set(kids[0], { x: 85, y: 0 });
        nodeAngle.set(kids[0], 0);
      } else if (count === 2) {
        idealPos.set(sid, { x: 0, y: 0 });
        idealPos.set(kids[0], { x: -310, y: -38 });
        idealPos.set(kids[1], { x: 310, y: 38 });
        nodeAngle.set(kids[0], Math.PI);
        nodeAngle.set(kids[1], 0);
      } else {
        // Wide elliptical radial distribution balanced left-to-right
        const rx = 340;
        const ry = 185;
        kids.forEach((cid, idx) => {
          const angle = -Math.PI * 0.5 + (idx / Math.max(count, 1)) * Math.PI * 2;
          const px = Math.cos(angle) * rx;
          const py = Math.sin(angle) * ry;
          idealPos.set(cid, { x: px, y: py });
          nodeAngle.set(cid, angle);
        });
      }
    } else {
      seeds.forEach((sid) => {
        const base = idealPos.get(sid) || { x: 0, y: 0 };
        const baseAng = seedAngle.get(sid) ?? 0;
        const kids = childrenMap.get(sid) || [];
        const spread = Math.min(Math.PI * 0.85, 0.55 + kids.length * 0.32);
        kids.forEach((cid, idx) => {
          const offset =
            kids.length === 1
              ? 0
              : ((idx / (kids.length - 1)) - 0.5) * spread;
          const ang = baseAng + offset;
          const rx = 295;
          const ry = 165;
          idealPos.set(cid, {
            x: base.x + Math.cos(ang) * rx,
            y: base.y + Math.sin(ang) * ry,
          });
          nodeAngle.set(cid, ang);
        });
      });
    }

    // Place hop-2 children extending cleanly outward from their hop-1 parent
    for (const qn of qr.nodes) {
      if (qn.hop !== 2) continue;
      const pid = parentMap.get(qn.id);
      if (!pid) continue;
      const pPos = idealPos.get(pid) || { x: 0, y: 0 };
      const pAng = nodeAngle.get(pid) ?? Math.atan2(pPos.y, pPos.x);
      const siblings = childrenMap.get(pid) || [qn.id];
      const idx = Math.max(0, siblings.indexOf(qn.id));
      const spread = siblings.length > 1 ? 0.92 : 0;
      const ang =
        pAng + (siblings.length === 1 ? 0 : (idx / (siblings.length - 1) - 0.5) * spread);
      const distX = 320;
      const distY = 165;
      idealPos.set(qn.id, {
        x: pPos.x + Math.cos(ang) * distX,
        y: pPos.y + Math.sin(ang) * distY,
      });
    }

    // Fallback for any disconnected chain node
    for (const n of activeNodes) {
      if (!idealPos.has(n.id)) {
        idealPos.set(n.id, { x: n.homeX * 0.4, y: n.homeY * 0.4 });
      }
    }

    // Initialize target positions from idealPos
    const pos = new Map<string, { x: number; y: number }>();
    for (const n of activeNodes) {
      const p = idealPos.get(n.id)!;
      pos.set(n.id, { x: p.x, y: p.y });
    }

    // 2D AABB overlap relaxation so NO two pill cards ever collide
    const padX = 68;
    const padY = 28;
    for (let iter = 0; iter < 48; iter++) {
      for (let i = 0; i < activeNodes.length; i++) {
        const a = activeNodes[i];
        const pa = pos.get(a.id)!;
        for (let j = i + 1; j < activeNodes.length; j++) {
          const b = activeNodes[j];
          const pb = pos.get(b.id)!;
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const minX = (a.pillW + b.pillW) / 2 + padX;
          const minY = (a.pillH + b.pillH) / 2 + padY;
          const ox = minX - Math.abs(dx);
          const oy = minY - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            // Push apart along the axis with smaller penetration (slight preference for vertical separation)
            if (oy * 1.15 < ox) {
              const dir = dy >= 0 ? 1 : -1;
              const shift = oy * 0.54;
              pa.y -= dir * shift;
              pb.y += dir * shift;
            } else {
              const dir = dx >= 0 ? 1 : -1;
              const shift = ox * 0.54;
              pa.x -= dir * shift;
              pb.x += dir * shift;
            }
          }
        }
      }
      // Very gentle spring back toward ideal position to keep tree readable
      for (const n of activeNodes) {
        const p = pos.get(n.id)!;
        const ideal = idealPos.get(n.id)!;
        const pull = hopMap.get(n.id) === 0 ? 0.08 : 0.035;
        p.x += (ideal.x - p.x) * pull;
        p.y += (ideal.y - p.y) * pull;
      }
    }

    // Apply target positions to active nodes; background nodes remain quietly at home
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;

    for (const n of nodes) {
      const p = pos.get(n.id);
      if (p) {
        n.tx = p.x;
        n.ty = p.y;
        minX = Math.min(minX, p.x - n.pillW / 2 - 28);
        maxX = Math.max(maxX, p.x + n.pillW / 2 + 28);
        minY = Math.min(minY, p.y - n.pillH / 2 - 28);
        maxY = Math.max(maxY, p.y + n.pillH / 2 + 28);
      } else {
        n.tx = n.homeX;
        n.ty = n.homeY;
      }
    }

    if (activeNodes.length > 0 && isFinite(minX)) {
      computeFitBounds(minX, maxX, minY, maxY, {
        topPad: 112,
        botPad: 108,
        leftPad: 64,
        rightPad: selectedRef.current ? 420 : 64,
        maxZoom: 1.16,
      });
    }
  };

  // Update queryResult & animate nodes into spacious chain layout
  useEffect(() => {
    queryRef.current = queryResult;
    chainStartTimeRef.current = performance.now();
    applyQueryLayout(queryResult);
  }, [queryResult]);

  // Handle explicit camera actions from toolbar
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
  }, [cameraAction]);

  // Build organic widescreen force layout whenever graph changes
  useEffect(() => {
    const projects = Array.from(
      new Set(graph.nodes.map((n) => n.project || '默认项目'))
    ).sort();
    projectsRef.current = projects;

    // Wide 16:9 organic cluster anchors (not a cramped pentagon)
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

    // Deterministic seeded hash
    const hashStr = (s: string) => {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0) / 4294967295;
    };

    const nodes: SimNode[] = graph.nodes.map((n, i) => {
      const proj = n.project || '默认项目';
      const anchor = projAnchors.get(proj) || { x: 0, y: 0 };
      const a = hashStr(n.id) * Math.PI * 2 + i * 2.39996;
      const r = 28 + Math.pow(hashStr(n.id + '_r'), 0.72) * 145;
      const radius = Math.min(8.5 + Math.sqrt(n.degree + 1) * 2.4, 15.5);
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
        pillTitle: truncateLabel(n.title, 16),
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

    // Organic force-directed warm-up (210 ticks)
    const N = nodes.length;
    for (let tick = 0; tick < 210; tick++) {
      const cooling = Math.pow(1 - tick / 225, 1.15);

      for (let i = 0; i < N; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < N; j++) {
          const b = nodes[j];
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
          const minSep = sameProj ? 68 : 148;
          const repulse = sameProj ? 4800 : 8600;
          if (dist < 360) {
            let force = (repulse / (distSq + 220)) * cooling;
            if (dist < minSep) {
              force += (minSep - dist) * 0.085;
            }
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }
      }

      // Edge springs (pull strongly related nodes naturally closer)
      for (const e of edges) {
        const a = e.sourceNode;
        const b = e.targetNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const sameProj = a.projIndex === b.projIndex;
        const ideal = sameProj ? 88 : 300;
        const strength = (sameProj ? 0.028 : 0.004) * e.weight * cooling;
        const f = (dist - ideal) * strength;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // Gentle anisotropic project gravity (wide organic clouds, not tight balls)
      for (const n of nodes) {
        const anchor = projAnchors.get(n.project || '默认项目') || { x: 0, y: 0 };
        n.vx += (anchor.x - n.x) * 0.017 * cooling;
        n.vy += (anchor.y - n.y) * 0.023 * cooling;
        n.vx *= 0.80;
        n.vy *= 0.80;
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    // Save home positions
    for (const n of nodes) {
      n.homeX = n.x;
      n.homeY = n.y;
      n.tx = n.x;
      n.ty = n.y;
    }

    // Pick top representative nodes per cluster for overview key labels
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

    if (nodes.length > 0) {
      if (queryRef.current && queryRef.current.nodes.length > 0) {
        applyQueryLayout(queryRef.current);
      } else {
        computeFitOverview(nodes);
      }
      camRef.current.x = camRef.current.tx;
      camRef.current.y = camRef.current.ty;
      camRef.current.zoom = camRef.current.tz;
    }
  }, [graph]);

  // Main 60fps Canvas render & pointer loop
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
      const key = `${themeRef.current}:${kind}:${bucket}:${dpr}`;
      const cached = spriteCacheRef.current.get(key);
      if (cached) return cached;
      const spr = {
        canvas: buildRingSprite(CANVAS_THEMES[themeRef.current], kind, bucket, dpr),
        pad: 12,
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

    const hitTestNode = (wx: number, wy: number): SimNode | null => {
      const nodes = simNodesRef.current;
      const qr = queryRef.current;
      const activeSet = qr && qr.nodes.length > 0
        ? new Set(qr.nodes.map((n) => n.id))
        : null;

      // Test active pill cards first when in query mode
      if (activeSet) {
        for (let i = nodes.length - 1; i >= 0; i--) {
          const n = nodes[i];
          if (!activeSet.has(n.id)) continue;
          const hw = n.pillW / 2 + 4;
          const hh = n.pillH / 2 + 4;
          if (
            wx >= n.x - hw &&
            wx <= n.x + hw &&
            wy >= n.y - hh &&
            wy <= n.y + hh
          ) {
            return n;
          }
        }
      }

      // Then test standard circle nodes
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dx = wx - n.x;
        const dy = wy - n.y;
        const hitR = Math.max(n.radius + 6, 15);
        if (dx * dx + dy * dy <= hitR * hitR) {
          return n;
        }
      }
      return null;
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
      const dx = sx - lastPointerRef.current.x;
      const dy = sy - lastPointerRef.current.y;
      lastPointerRef.current = { x: sx, y: sy };

      if (
        Math.hypot(
          sx - pointerDownPosRef.current.x,
          sy - pointerDownPosRef.current.y
        ) > 4
      ) {
        movedDuringDragRef.current = true;
      }

      if (dragNodeRef.current) {
        const world = screenToWorld(sx, sy);
        dragNodeRef.current.x = world.x;
        dragNodeRef.current.y = world.y;
        dragNodeRef.current.tx = world.x;
        dragNodeRef.current.ty = world.y;
        if (!queryRef.current) {
          dragNodeRef.current.homeX = world.x;
          dragNodeRef.current.homeY = world.y;
        }
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (isPanningRef.current) {
        const cam = camRef.current;
        cam.tx -= dx / cam.zoom;
        cam.ty -= dy / cam.zoom;
        cam.x = cam.tx;
        cam.y = cam.ty;
        canvas.style.cursor = 'grabbing';
        return;
      }

      const world = screenToWorld(sx, sy);
      const hit = hitTestNode(world.x, world.y);
      hoverIdRef.current = hit ? hit.id : null;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
    };

    const onPointerUp = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      const wasDraggingNode = dragNodeRef.current;
      dragNodeRef.current = null;
      isPanningRef.current = false;

      if (!movedDuringDragRef.current) {
        if (wasDraggingNode) {
          onSelectNode(wasDraggingNode);
        } else {
          onSelectNode(null);
        }
      }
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
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const render = (now: number) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const cam = camRef.current;
      cam.x += (cam.tx - cam.x) * 0.12;
      cam.y += (cam.ty - cam.y) * 0.12;
      cam.zoom += (cam.tz - cam.zoom) * 0.12;

      const nodes = simNodesRef.current;
      const edges = simEdgesRef.current;

      // Animate node positions smoothly toward target (home or query layout)
      for (const n of nodes) {
        if (dragNodeRef.current === n) continue;
        n.x += (n.tx - n.x) * 0.13;
        n.y += (n.ty - n.y) * 0.13;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const W = rect.width;
      const H = rect.height;

      // 1. V3 fluid backdrop (pre-rendered, rebuilt on resize / theme change)
      const th = CANVAS_THEMES[themeRef.current];
      const bgKey = `${themeRef.current}:${targetW}x${targetH}`;
      if (!backdropRef.current || backdropRef.current.key !== bgKey) {
        const prev = backdropRef.current;
        if (prev && prev.key.endsWith(`:${targetW}x${targetH}`)) {
          // theme changed at same size: cross-fade from the previous backdrop
          prevBackdropRef.current = { canvas: prev.canvas, since: now };
        }
        backdropRef.current = { key: bgKey, canvas: buildBackdrop(th, W, H, dpr) };
      }
      ctx.drawImage(backdropRef.current.canvas, 0, 0, W, H);
      if (prevBackdropRef.current) {
        const t = (now - prevBackdropRef.current.since) / 260;
        if (t >= 1 || reduceMotion) {
          prevBackdropRef.current = null;
        } else {
          ctx.save();
          ctx.globalAlpha = 1 - Math.max(t, 0);
          ctx.drawImage(prevBackdropRef.current.canvas, 0, 0, W, H);
          ctx.restore();
        }
      }

      // World transform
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

      const hopMap = new Map<string, number>();
      const seedOrder = new Map<string, number>();
      const activeEdgeMap = new Map<
        string,
        { hop: number; from: string; to: string; label: string; kind: GraphEdge['kind']; weight: number }
      >();

      if (qr) {
        qr.seeds.forEach((id, idx) => seedOrder.set(id, idx));
        for (const qn of qr.nodes) hopMap.set(qn.id, qn.hop);
        for (const ae of qr.edges) {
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

      const hoverNeighbors = new Set<string>();
      if (hoverId && !hasChain) {
        hoverNeighbors.add(hoverId);
        for (const e of edges) {
          if (e.source === hoverId) hoverNeighbors.add(e.target);
          if (e.target === hoverId) hoverNeighbors.add(e.source);
        }
      }

      // 3. Soft Blurred Cluster Tints (no dashed circles!)
      const projGroups = new Map<string, SimNode[]>();
      for (const n of nodes) {
        const p = n.project || '默认项目';
        const list = projGroups.get(p);
        if (list) list.push(n);
        else projGroups.set(p, [n]);
      }

      const placedOverviewBoxes: Box[] = [];

      projGroups.forEach((group, projName) => {
        if (group.length < 2) return;
        let sumX = 0,
          sumY = 0,
          minY = Infinity;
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
        const idx = Math.max(projectsRef.current.indexOf(projName), 0);
        const dimmed = hasChain || (pFilter && pFilter !== projName);

        // Faint cluster tint (kept very subtle so the V3 washes dominate)
        ctx.save();
        ctx.globalAlpha = dimmed ? 0.18 : 0.55;
        const wash = ctx.createRadialGradient(cx, cy, maxR * 0.08, cx, cy, maxR * 1.18);
        const tint = th.kinds[(['decision', 'todo', 'convention', 'pitfall', 'preference'] as MemoryKind[])[idx % 5]];
        wash.addColorStop(0, hexA(tint.a, th.dark ? 0.07 : 0.06));
        wash.addColorStop(1, hexA(tint.b, 0));
        ctx.fillStyle = wash;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 1.18, 0, Math.PI * 2);
        ctx.fill();

        // Bold cluster name with gradient underline
        if (!hasChain) {
          const fontSize = Math.max(15, Math.min(19, 17 / Math.sqrt(cam.zoom)));
          ctx.font = `800 ${fontSize}px ${FONT_FAMILY}`;
          const headerText = `${projName}`;
          const countText = `${group.length}`;
          const tw = ctx.measureText(headerText).width;
          ctx.font = `600 ${fontSize * 0.66}px ${FONT_FAMILY}`;
          const cw = ctx.measureText(countText).width;
          const pw = tw + cw + 7;
          const hx = cx - pw / 2;
          const baseY = minY - 44;

          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.font = `800 ${fontSize}px ${FONT_FAMILY}`;
          ctx.fillStyle = th.clusterText;
          ctx.fillText(headerText, hx, baseY);
          ctx.font = `600 ${fontSize * 0.66}px ${FONT_FAMILY}`;
          ctx.fillStyle = th.clusterCount;
          ctx.fillText(countText, hx + tw + 7, baseY);

          const ug = ctx.createLinearGradient(hx, 0, hx + Math.max(tw, 40), 0);
          ug.addColorStop(0, tint.a);
          ug.addColorStop(1, tint.b);
          ctx.fillStyle = ug;
          drawRoundedRect(ctx, hx, baseY + 6, Math.max(tw * 0.62, 34), 3, 1.5);
          ctx.fill();

          placedOverviewBoxes.push({ x1: hx, y1: baseY - fontSize, x2: hx + pw, y2: baseY + 10 });
        }
        ctx.restore();
      });

      // 4a. Background Edges (faint, gently curved)
      for (const e of edges) {
        const ae = activeEdgeMap.get(e.id);
        const isHoverEdge =
          !hasChain && hoverId && (e.source === hoverId || e.target === hoverId);
        if (ae || isHoverEdge) continue;

        const s = e.sourceNode;
        const t = e.targetNode;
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
        if (e.kind === 'supersedes') {
          ctx.setLineDash([4, 4]);
        }
        const fadeOut = hasChain || (hoverId && !isHoverEdge);
        ctx.strokeStyle = fadeOut ? th.edgeFaded : sameProj ? th.edge : th.edgeCross;
        ctx.lineWidth = fadeOut ? 0.75 : sameProj ? 1.05 : 0.85;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Collect card AABBs for edge-label collision avoidance
      const cardBoxes: Box[] = [];
      if (hasChain) {
        for (const n of nodes) {
          if (!hopMap.has(n.id)) continue;
          cardBoxes.push({
            x1: n.x - n.pillW / 2 - 4,
            y1: n.y - n.pillH / 2 - 4,
            x2: n.x + n.pillW / 2 + 4,
            y2: n.y + n.pillH / 2 + 4,
          });
        }
      }

      // 4b. Active Chain & Hovered Edges with glowing paths & flowing light comets
      const edgeLabelCandidates: Array<{
        from: SimNode;
        to: SimNode;
        cpx: number;
        cpy: number;
        text: string;
        color: string;
        priority: number;
        isHover: boolean;
      }> = [];

      for (const e of edges) {
        const ae = activeEdgeMap.get(e.id);
        const isHoverEdge =
          !hasChain && hoverId && (e.source === hoverId || e.target === hoverId);
        if (!ae && !isHoverEdge) continue;

        const fromNode = ae
          ? nodeMapRef.current.get(ae.from) || e.sourceNode
          : e.sourceNode;
        const toNode = ae
          ? nodeMapRef.current.get(ae.to) || e.targetNode
          : e.targetNode;

        const mx = (fromNode.x + toNode.x) / 2;
        const my = (fromNode.y + toNode.y) / 2;
        const dx = toNode.x - fromNode.x;
        const dy = toNode.y - fromNode.y;
        const dist = Math.hypot(dx, dy) || 1;
        const curve = Math.sign(e.curveOffset || 1) * Math.min(26, dist * 0.08);
        const cpx = mx - (dy / dist) * curve;
        const cpy = my + (dx / dist) * curve;

        const hop = ae ? ae.hop : 1;
        const edgeDelay = hop === 1 ? 150 : 460;
        const reveal = ae ? Math.min(Math.max((elapsed - edgeDelay) / 340, 0), 1) : 1;
        if (reveal <= 0.01) continue;


        const fromG = th.kinds[fromNode.kind];
        const toG = th.kinds[toNode.kind];
        const band = ctx.createLinearGradient(fromNode.x, fromNode.y, toNode.x, toNode.y);
        band.addColorStop(0, fromG.a);
        band.addColorStop(0.5, fromG.b);
        band.addColorStop(1, toG.b);
        const bandW = ae ? (hop === 1 ? 7.5 : hop === 2 ? 5 : 6.5) : 3;

        ctx.save();
        ctx.lineCap = 'round';
        // Neon glow only in dark theme
        if (th.dark && ae) {
          ctx.beginPath();
          ctx.moveTo(fromNode.x, fromNode.y);
          ctx.quadraticCurveTo(cpx, cpy, toNode.x, toNode.y);
          ctx.strokeStyle = hexA(fromG.a, 0.22);
          ctx.lineWidth = bandW * 2.6;
          ctx.globalAlpha = reveal;
          ctx.stroke();
        }
        // Flowing gradient band
        ctx.beginPath();
        ctx.moveTo(fromNode.x, fromNode.y);
        ctx.quadraticCurveTo(cpx, cpy, toNode.x, toNode.y);
        if (e.kind === 'supersedes') ctx.setLineDash([7, 5]);
        ctx.strokeStyle = band;
        ctx.lineWidth = bandW;
        ctx.globalAlpha = (ae ? (hop === 2 ? 0.72 : 0.92) : 0.7) * reveal;
        ctx.stroke();
        ctx.setLineDash([]);

        // Animated flowing light pulse along the curve
        if (ae && reveal > 0.35 && !reduceMotion) {
          const period = hop === 1 ? 1900 : 2400;
          const t = ((elapsed - edgeDelay) % period) / period;
          const inv = 1 - t;
          const px = inv * inv * fromNode.x + 2 * inv * t * cpx + t * t * toNode.x;
          const py = inv * inv * fromNode.y + 2 * inv * t * cpy + t * t * toNode.y;

          const haloR = hop === 1 ? 10 : 7;
          const pGrad = ctx.createRadialGradient(px, py, 0.5, px, py, haloR);
          pGrad.addColorStop(0, '#FFFFFF');
          pGrad.addColorStop(0.38, fromG.a);
          pGrad.addColorStop(1, hexA(fromG.a, 0));
          ctx.globalAlpha = hop === 1 ? 0.92 : 0.62;
          ctx.fillStyle = pGrad;
          ctx.beginPath();
          ctx.arc(px, py, haloR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(px, py, hop === 1 ? 2.4 : 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
        // White beads riding the gradient band
        if (ae && reveal > 0.5) {
          const beads = hop === 1 ? 3 : 2;
          for (let bi = 1; bi <= beads; bi++) {
            const t = bi / (beads + 1);
            const inv = 1 - t;
            const bx = inv * inv * fromNode.x + 2 * inv * t * cpx + t * t * toNode.x;
            const by = inv * inv * fromNode.y + 2 * inv * t * cpy + t * t * toNode.y;
            ctx.globalAlpha = 0.9 * reveal;
            ctx.fillStyle = th.dark ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.95)';
            ctx.beginPath();
            ctx.arc(bx, by, hop === 1 ? 1.9 : 1.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();

        const isHoveredChainEdge =
          Boolean(hoverId) && (fromNode.id === hoverId || toNode.id === hoverId);
        if (reveal > 0.6 && (hop === 1 || hop === 2 || isHoverEdge || isHoveredChainEdge)) {
          edgeLabelCandidates.push({
            from: fromNode,
            to: toNode,
            cpx,
            cpy,
            text: e.label,
            color: fromG.a,
            priority: isHoveredChainEdge || isHoverEdge ? 3 : hop === 1 ? 2 : 1,
            isHover: Boolean(isHoverEdge || isHoveredChainEdge),
          });
        }
      }

      // 5a. Draw Background / Overview Circle Nodes (using cached sprites!)
      for (const n of nodes) {
        const hop = hopMap.get(n.id);
        if (hasChain && hop !== undefined) continue; // drawn as refined pill cards in 5b

        const isSelected = selected === n.id;
        const isHovered = hoverId === n.id;
        const filterMismatch =
          (kFilter && n.kind !== kFilter) || (pFilter && n.project !== pFilter);

        let targetAlpha = 1;
        if (filterMismatch) {
          targetAlpha = 0.1;
        } else if (hasChain) {
          targetAlpha = 0.09;
        } else if (hoverId && !hoverNeighbors.has(n.id)) {
          targetAlpha = 0.24;
        }
        if (n.status === 'superseded' && !isSelected) {
          targetAlpha *= 0.65;
        }
        n.alpha += (targetAlpha - n.alpha) * 0.14;

        const r = n.radius * (isSelected ? 1.18 : isHovered ? 1.14 : 1);
        const spr = getSprite(n.kind, r, dpr);
        const drawSize = (Math.round(r * 2) / 2 + spr.pad) * 2;

        ctx.save();
        ctx.globalAlpha = n.alpha;

        // Soft hover/selected halo
        if ((isHovered || isSelected) && !hasChain) {
          const haloColor = th.kinds[n.kind].a;
          const haloR = r * 2.6;
          const hGrad = ctx.createRadialGradient(n.x, n.y, r * 0.6, n.x, n.y, haloR);
          hGrad.addColorStop(0, hexA(haloColor, th.dark ? 0.42 : 0.26));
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

      // 5b. Draw Highlighted Chain Nodes as V3 shaped nodes + numbered label pills
      const chainOrder = new Map<string, number>();
      if (qr && hasChain) {
        const ordered = [...qr.nodes].sort((a, b) => a.hop - b.hop || (seedOrder.get(a.id) ?? 99) - (seedOrder.get(b.id) ?? 99));
        ordered.forEach((qn, i) => chainOrder.set(qn.id, i + 1));
      }
      if (hasChain) {
        // Draw hop 2 -> hop 1 -> hop 0 so primary matches sit cleanly on top
        const chainNodes = nodes
          .filter((n) => hopMap.has(n.id))
          .sort((a, b) => (hopMap.get(b.id) ?? 9) - (hopMap.get(a.id) ?? 9));

        for (const n of chainNodes) {
          const hop = hopMap.get(n.id) ?? 2;
          const isSelected = selected === n.id;
          const isHovered = hoverId === n.id;

          let delay = 0;
          if (hop === 0) {
            delay = (seedOrder.get(n.id) ?? 0) * 110;
          } else if (hop === 1) {
            delay = 310;
          } else {
            delay = 600;
          }
          const localT = Math.max(0, elapsed - delay);
          const reveal = Math.min(localT / 300, 1);
          const ease = 1 - Math.pow(1 - reveal, 3);
          if (ease <= 0.01) continue;

          const scale = 0.88 + 0.12 * ease * (isHovered || isSelected ? 1.03 : 1);
          const w = n.pillW;
          const h = n.pillH;
          const x = -w / 2;
          const y = -h / 2;
          const radius = h / 2;

          ctx.save();
          ctx.translate(n.x, n.y);
          ctx.scale(scale, scale);
          ctx.globalAlpha = ease * (hop === 2 && !isHovered && !isSelected ? 0.94 : 1);

          // Expanding soft ripple on initial primary seed reveal
          if (hop === 0 && localT < 900) {
            const prog = localT / 900;
            const pad = 6 + prog * 22;
            drawRoundedRect(ctx, x - pad, y - pad * 0.65, w + pad * 2, h + pad * 1.3, radius + pad * 0.65);
            ctx.strokeStyle = hexA(th.kinds[n.kind].a, (1 - prog) * 0.42);
            ctx.lineWidth = 2;
            ctx.stroke();
          }

          // Feather-soft colored outer glow for primary matches & hovered/selected cards (no shadowBlur!)
          if (hop === 0 || isSelected || isHovered) {
            const breath = 1 + Math.sin(now / 620 + n.projIndex) * 0.04;
            const baseR = h * 1.45 * breath;
            const stretchX = (w * 0.68) / baseR;
            ctx.save();
            ctx.scale(Math.max(stretchX, 1), 1);
            const g = ctx.createRadialGradient(0, 0, h * 0.25, 0, 0, baseR);
            g.addColorStop(0, hexA(th.kinds[n.kind].a, hop === 0 || isSelected ? 0.20 : 0.13));
            g.addColorStop(0.45, hexA(th.kinds[n.kind].a, hop === 0 || isSelected ? 0.08 : 0.04));
            g.addColorStop(1, hexA(th.kinds[n.kind].a, 0));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, baseR, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          // V3 chain label: pill with gradient border + numbered gradient badge
          const kg = th.kinds[n.kind];
          const order = chainOrder.get(n.id) ?? 0;
          const borderGrad = ctx.createLinearGradient(x, y, x + w, y + h);
          borderGrad.addColorStop(0, kg.a);
          borderGrad.addColorStop(1, kg.b);

          if (!th.dark) {
            drawRoundedRect(ctx, x, y + 2.5, w, h, radius);
            ctx.fillStyle = 'rgba(20, 20, 40, 0.07)';
            ctx.fill();
          }

          drawRoundedRect(ctx, x, y, w, h, radius);
          ctx.fillStyle = th.chainLabelBg;
          ctx.fill();

          const bw = hop === 0 || isSelected ? 1.8 : isHovered ? 1.5 : 1.2;
          ctx.lineWidth = bw;
          ctx.strokeStyle = borderGrad;
          ctx.globalAlpha *= hop === 2 && !isHovered && !isSelected ? 0.8 : 1;
          ctx.stroke();

          // Numbered gradient badge
          const badgeR = h * 0.34;
          const badgeX = x + h * 0.5;
          ctx.beginPath();
          ctx.arc(badgeX, 0, badgeR, 0, Math.PI * 2);
          ctx.fillStyle = borderGrad;
          ctx.fill();
          ctx.font = `700 ${Math.round(badgeR * 1.15)}px ${FONT_FAMILY}`;
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(order), badgeX, 0.5);

          // Title text
          const fontSize = hop === 0 ? 13 : hop === 1 ? 12 : 11.5;
          ctx.font = `${hop === 0 ? 650 : 550} ${fontSize}px ${FONT_FAMILY}`;
          ctx.fillStyle = th.chainText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(n.pillTitle, badgeX + badgeR + 8, 0.5);

          // Filled gradient shaped node with white centre dot and outer rings
          {
            const kg0 = th.kinds[n.kind];
            const nr = hop === 0 ? 15 : hop === 1 ? 12.5 : 10.5;
            const nx = -w / 2 - nr - 12;
            ctx.save();
            ctx.globalAlpha = ease;
            const rings = hop === 0 ? 2 : 1;
            for (let ri = rings; ri >= 1; ri--) {
              traceShape(ctx, n.kind, nx, 0, nr + 5 + ri * 5.5);
              ctx.strokeStyle = hexA(kg0.a, ri === 1 ? 0.32 : 0.16);
              ctx.lineWidth = 1.2;
              ctx.stroke();
            }
            if (th.dark) {
              ctx.save();
              ctx.shadowColor = hexA(kg0.b, 0.85);
              ctx.shadowBlur = 18;
              traceShape(ctx, n.kind, nx, 0, nr);
              ctx.fillStyle = kg0.a;
              ctx.fill();
              ctx.restore();
            }
            traceShape(ctx, n.kind, nx, 0, nr);
            ctx.fillStyle = kindGradient(ctx, th, n.kind, nx, 0, nr);
            ctx.fill();
            ctx.beginPath();
            ctx.arc(nx, n.kind === 'pitfall' ? nr * 0.18 : 0, Math.max(2.6, nr * 0.26), 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.restore();
          }


          ctx.restore();
        }
      }

      // 6. Overview Key Labels (non-overlapping, zoom-progressive + hover)
      if (!hasChain) {
        const labelCandidates: Array<{ node: SimNode; priority: number }> = [];
        for (const n of nodes) {
          const isHovered = hoverId === n.id;
          const isSelected = selected === n.id;
          const isNeighbor = hoverId ? hoverNeighbors.has(n.id) : false;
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
          } else {
            labelCandidates.push({ node: n, priority: 5 + n.degree });
          }
        }

        labelCandidates.sort((a, b) => b.priority - a.priority);

        // Add node circle footprints so labels don't sit on top of other circles
        const nodeObstacleBoxes: Box[] = nodes.map((n) => ({
          x1: n.x - n.radius - 2,
          y1: n.y - n.radius - 2,
          x2: n.x + n.radius + 2,
          y2: n.y + n.radius + 2,
        }));

        const fontSize = Math.max(10.5, Math.min(12, 11.2 / Math.sqrt(cam.zoom)));
        const placedCountPerProj = new Map<number, number>();
        const maxPerProj = cam.zoom > 1.25 ? 8 : cam.zoom > 0.95 ? 4 : 3;

        for (const item of labelCandidates) {
          const n = item.node;
          const isForced = item.priority >= 50;
          const pCnt = placedCountPerProj.get(n.projIndex) || 0;
          if (!isForced && pCnt >= maxPerProj) continue;

          const text = truncateLabel(n.title, isForced ? 20 : 15);
          ctx.font = `${isForced ? 600 : 500} ${fontSize}px ${FONT_FAMILY}`;
          const tw = ctx.measureText(text).width;
          const pw = tw + 14;
          const ph = fontSize + 8;

          // Try below, above, right, left
          const offsets = [
            { x: n.x - pw / 2, y: n.y + n.radius + 6 },
            { x: n.x - pw / 2, y: n.y - n.radius - ph - 6 },
            { x: n.x + n.radius + 8, y: n.y - ph / 2 },
            { x: n.x - n.radius - pw - 8, y: n.y - ph / 2 },
          ];

          let chosen: Box | null = null;
          for (const pos of offsets) {
            const box: Box = { x1: pos.x, y1: pos.y, x2: pos.x + pw, y2: pos.y + ph };
            const hitsLabel = placedOverviewBoxes.some((b) => boxesOverlap(box, b, 5));
            if (hitsLabel) continue;
            const hitsNode =
              !isForced &&
              nodeObstacleBoxes.some((b, idx) => nodes[idx].id !== n.id && boxesOverlap(box, b, 2));
            if (hitsNode) continue;
            chosen = box;
            break;
          }

          if (!chosen && isForced) {
            const pos = offsets[0];
            chosen = { x1: pos.x, y1: pos.y, x2: pos.x + pw, y2: pos.y + ph };
          }
          if (!chosen) continue;

          placedOverviewBoxes.push(chosen);
          placedCountPerProj.set(n.projIndex, pCnt + 1);

          ctx.save();
          drawRoundedRect(ctx, chosen.x1, chosen.y1, pw, ph, ph / 2);
          ctx.fillStyle = isForced ? th.chainLabelBg : th.labelBg;
          ctx.fill();
          if (isForced) {
            const lg = ctx.createLinearGradient(chosen.x1, chosen.y1, chosen.x2, chosen.y2);
            lg.addColorStop(0, th.kinds[n.kind].a);
            lg.addColorStop(1, th.kinds[n.kind].b);
            ctx.strokeStyle = lg;
            ctx.lineWidth = 1.3 / cam.zoom;
          } else {
            ctx.strokeStyle = th.panelBorder;
            ctx.lineWidth = 0.9 / cam.zoom;
          }
          ctx.stroke();

          ctx.fillStyle = isForced ? th.chainText : th.labelText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, chosen.x1 + pw / 2, chosen.y1 + ph / 2 + 0.5);
          ctx.restore();
        }
      }

      // 7. Edge Reason Labels (small, light, collision-free against pill cards & each other)
      if (edgeLabelCandidates.length > 0) {
        edgeLabelCandidates.sort((a, b) => b.priority - a.priority);
        const placedEdgeLabels: Box[] = [];
        const tSamples = [0.5, 0.42, 0.58, 0.35, 0.65];

        for (const item of edgeLabelCandidates) {
          if (!item.isHover && placedEdgeLabels.length >= 9) break;
          const fontSize = 10.5;
          ctx.font = `500 ${fontSize}px ${FONT_FAMILY}`;
          const text = truncateLabel(item.text, 15);
          const tw = ctx.measureText(text).width;
          const pw = tw + 14;
          const ph = 19;

          let chosen: Box | null = null;
          for (const t of tSamples) {
            const inv = 1 - t;
            const px = inv * inv * item.from.x + 2 * inv * t * item.cpx + t * t * item.to.x;
            const py = inv * inv * item.from.y + 2 * inv * t * item.cpy + t * t * item.to.y;
            const box: Box = {
              x1: px - pw / 2,
              y1: py - ph / 2,
              x2: px + pw / 2,
              y2: py + ph / 2,
            };
            const hitsCard = cardBoxes.some((cb) => boxesOverlap(box, cb, 4));
            if (hitsCard) continue;
            const hitsLabel = placedEdgeLabels.some((lb) => boxesOverlap(box, lb, 5));
            if (hitsLabel) continue;
            chosen = box;
            break;
          }

          if (!chosen) continue;
          placedEdgeLabels.push(chosen);

          ctx.save();
          drawRoundedRect(ctx, chosen.x1, chosen.y1, pw, ph, ph / 2);
          ctx.fillStyle = th.chainLabelBg;
          ctx.fill();
          ctx.strokeStyle = th.panelBorder;
          ctx.lineWidth = 0.9;
          ctx.stroke();
          // gradient underline accent
          const rg = ctx.createLinearGradient(chosen.x1, 0, chosen.x2, 0);
          rg.addColorStop(0, item.color);
          rg.addColorStop(1, hexA(item.color, 0.35));
          ctx.fillStyle = rg;
          drawRoundedRect(ctx, chosen.x1 + pw * 0.22, chosen.y2 - 2.2, pw * 0.56, 1.8, 0.9);
          ctx.fill();

          ctx.fillStyle = item.isHover ? th.chainText : th.text2;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, chosen.x1 + pw / 2, chosen.y1 + ph / 2 - 0.5);
          ctx.restore();
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [onSelectNode]);

  return (
    <canvas
      ref={canvasRef}
      className="h-full w-full block touch-none"
      aria-label="记忆关系图谱"
    />
  );
};
