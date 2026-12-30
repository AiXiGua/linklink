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

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  projIndex: number;
  alpha: number;
  targetAlpha: number;
}

interface SimEdge extends GraphEdge {
  sourceNode: SimNode;
  targetNode: SimNode;
  curveOffset: number;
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

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 1) + '…';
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

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  graph,
  queryResult,
  selectedId,
  kindFilter,
  projectFilter,
  onSelectNode,
  cameraAction,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const simEdgesRef = useRef<SimEdge[]>([]);
  const nodeMapRef = useRef<Map<string, SimNode>>(new Map());
  const projectsRef = useRef<string[]>([]);

  // Camera state (world coords at screen center + scale)
  const camRef = useRef({
    x: 0,
    y: 0,
    zoom: 0.92,
    tx: 0,
    ty: 0,
    tz: 0.92,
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

  // Keep refs synced with props
  useEffect(() => {
    selectedRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    kindFilterRef.current = kindFilter;
    projectFilterRef.current = projectFilter;
  }, [kindFilter, projectFilter]);

  const computeFitCamera = (targetNodes: SimNode[], padding = 130) => {
    const canvas = canvasRef.current;
    if (!canvas || targetNodes.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const n of targetNodes) {
      minX = Math.min(minX, n.x - 40);
      maxX = Math.max(maxX, n.x + 40);
      minY = Math.min(minY, n.y - 40);
      maxY = Math.max(maxY, n.y + 40);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const spanX = Math.max(maxX - minX, 240);
    const spanY = Math.max(maxY - minY, 200);
    const topPad = padding + 46;
    const botPad = padding + 24;
    const availW = Math.max(rect.width - padding * 2, 260);
    const availH = Math.max(rect.height - topPad - botPad, 220);
    const zoom = Math.min(Math.max(Math.min(availW / spanX, availH / spanY), 0.36), 1.38);

    camRef.current.tx = cx;
    camRef.current.ty = cy - (topPad - botPad) / (2 * zoom);
    camRef.current.tz = zoom;
  };

  // Update queryResult & smoothly ease camera to matched chain
  useEffect(() => {
    queryRef.current = queryResult;
    chainStartTimeRef.current = performance.now();

    if (queryResult && queryResult.nodes.length > 0) {
      const focusNodes: SimNode[] = [];
      for (const qn of queryResult.nodes) {
        if (qn.hop <= 1) {
          const sn = nodeMapRef.current.get(qn.id);
          if (sn) focusNodes.push(sn);
        }
      }
      if (focusNodes.length > 0) {
        // Shift slightly left if detail card is open
        computeFitCamera(focusNodes, 155);
      }
    } else if (simNodesRef.current.length > 0 && !selectedId) {
      computeFitCamera(simNodesRef.current, 110);
    }
  }, [queryResult]);

  // Handle explicit camera actions from toolbar
  useEffect(() => {
    if (!cameraAction) return;
    if (cameraAction.type === 'fit') {
      computeFitCamera(simNodesRef.current, 110);
    } else if (cameraAction.type === 'zoom_in') {
      camRef.current.tz = Math.min(camRef.current.tz * 1.28, 2.6);
    } else if (cameraAction.type === 'zoom_out') {
      camRef.current.tz = Math.max(camRef.current.tz / 1.28, 0.32);
    }
  }, [cameraAction]);

  // Build & warm-up clustered force layout whenever graph changes
  useEffect(() => {
    const projects = Array.from(
      new Set(graph.nodes.map((n) => n.project || '默认项目'))
    ).sort();
    projectsRef.current = projects;

    const projAnchors = new Map<string, { x: number; y: number }>();
    const pCount = Math.max(projects.length, 1);
    const ringRadius = pCount === 1 ? 0 : Math.min(410 + pCount * 42, 600);
    projects.forEach((p, idx) => {
      const angle = (idx / pCount) * Math.PI * 2 - Math.PI / 2;
      projAnchors.set(p, {
        x: Math.cos(angle) * ringRadius,
        y: Math.sin(angle) * ringRadius * 0.78,
      });
    });

    // Deterministic seeded layout so graph is stable & harmonious across reloads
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
      const a = hashStr(n.id) * Math.PI * 2 + i * 0.618;
      const r = 45 + hashStr(n.id + '_r') * 125;
      const radius = Math.min(9.5 + Math.sqrt(n.degree + 1) * 2.9, 19);
      return {
        ...n,
        x: anchor.x + Math.cos(a) * r,
        y: anchor.y + Math.sin(a) * r,
        vx: 0,
        vy: 0,
        radius,
        projIndex: Math.max(projects.indexOf(proj), 0),
        alpha: 1,
        targetAlpha: 1,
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
          curveOffset: dir * (14 + hashStr(e.id + '_c') * 18),
        });
      }
    }

    // Synchronous warm-up simulation (150 ticks) so nodes open cleanly separated & clustered
    const N = nodes.length;
    for (let tick = 0; tick < 150; tick++) {
      const cooling = 1 - tick / 165;

      // Pairwise repulsion
      for (let i = 0; i < N; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < N; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let distSq = dx * dx + dy * dy;
          if (distSq < 1) {
            dx = 0.5;
            dy = 0.5;
            distSq = 0.5;
          }
          const dist = Math.sqrt(distSq);
          const sameProj = a.projIndex === b.projIndex;
          const minSep = sameProj ? 86 : 135;
          const repulse = sameProj ? 5600 : 7400;
          if (dist < 340) {
            let force = (repulse / (distSq + 160)) * cooling;
            if (dist < minSep) {
              force += (minSep - dist) * 0.12;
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

      // Edge springs
      for (const e of edges) {
        const a = e.sourceNode;
        const b = e.targetNode;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const sameProj = a.projIndex === b.projIndex;
        const ideal = sameProj ? 105 : 240;
        const strength = (sameProj ? 0.032 : 0.008) * e.weight * cooling;
        const f = (dist - ideal) * strength;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // Project anchor gravity
      for (const n of nodes) {
        const anchor = projAnchors.get(n.project || '默认项目') || { x: 0, y: 0 };
        n.vx += (anchor.x - n.x) * 0.028 * cooling;
        n.vy += (anchor.y - n.y) * 0.028 * cooling;
        n.vx *= 0.82;
        n.vy *= 0.82;
        n.x += n.vx;
        n.y += n.vy;
      }
    }

    simNodesRef.current = nodes;
    simEdgesRef.current = edges;
    nodeMapRef.current = nodeMap;

    if (nodes.length > 0) {
      computeFitCamera(nodes, 110);
      // Snap initial camera slightly faster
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
      // Reverse order so top-rendered nodes hit first
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        const dx = wx - n.x;
        const dy = wy - n.y;
        const hitR = Math.max(n.radius + 6, 16);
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
      const nextZoom = Math.min(Math.max(cam.tz * factor, 0.3), 2.8);
      cam.tz = nextZoom;

      // Zoom smoothly toward cursor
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
      // Smooth exponential camera easing
      cam.x += (cam.tx - cam.x) * 0.11;
      cam.y += (cam.ty - cam.y) * 0.11;
      cam.zoom += (cam.tz - cam.zoom) * 0.11;

      ctx.save();
      ctx.scale(dpr, dpr);
      const W = rect.width;
      const H = rect.height;

      // 1. Porcelain light canvas background
      const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.38, 60, W * 0.5, H * 0.5, Math.max(W, H) * 0.85);
      bgGrad.addColorStop(0, '#FFFFFF');
      bgGrad.addColorStop(0.55, '#F8FAFC');
      bgGrad.addColorStop(1, '#F1F5F9');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // 2. Architectural subtle dot grid in world space
      const gridStep = 38;
      const scaledStep = gridStep * cam.zoom;
      if (scaledStep > 12) {
        const offsetX = (W / 2 - cam.x * cam.zoom) % scaledStep;
        const offsetY = (H / 2 - cam.y * cam.zoom) % scaledStep;
        ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
        for (let gx = offsetX; gx < W; gx += scaledStep) {
          for (let gy = offsetY; gy < H; gy += scaledStep) {
            ctx.fillRect(gx - 0.8, gy - 0.8, 1.6, 1.6);
          }
        }
      }

      // Transform into world coordinates
      ctx.translate(W / 2, H / 2);
      ctx.scale(cam.zoom, cam.zoom);
      ctx.translate(-cam.x, -cam.y);

      const nodes = simNodesRef.current;
      const edges = simEdgesRef.current;
      const qr = queryRef.current;
      const hasChain = Boolean(qr && qr.nodes.length > 0);
      const elapsed = Math.max(0, now - chainStartTimeRef.current);
      const hoverId = hoverIdRef.current;
      const selected = selectedRef.current;
      const kFilter = kindFilterRef.current;
      const pFilter = projectFilterRef.current;

      // Build quick lookup maps for active chain
      const hopMap = new Map<string, number>();
      const seedOrder = new Map<string, number>();
      const activeEdgeMap = new Map<string, { hop: number; from: string; to: string; label: string }>();

      if (qr) {
        qr.seeds.forEach((id, idx) => seedOrder.set(id, idx));
        for (const qn of qr.nodes) hopMap.set(qn.id, qn.hop);
        for (const ae of qr.edges) {
          activeEdgeMap.set(ae.id, {
            hop: ae.hop,
            from: ae.from,
            to: ae.to,
            label: ae.label,
          });
        }
      }

      // Direct neighbors of hovered node (when no search chain is active)
      const hoverNeighbors = new Set<string>();
      if (hoverId && !hasChain) {
        hoverNeighbors.add(hoverId);
        for (const e of edges) {
          if (e.source === hoverId) hoverNeighbors.add(e.target);
          if (e.target === hoverId) hoverNeighbors.add(e.source);
        }
      }

      // 3. Soft Project Territory Clouds
      const projGroups = new Map<string, SimNode[]>();
      for (const n of nodes) {
        const p = n.project || '默认项目';
        const list = projGroups.get(p);
        if (list) list.push(n);
        else projGroups.set(p, [n]);
      }

      projGroups.forEach((group, projName) => {
        if (group.length < 2) return;
        let sumX = 0,
          sumY = 0;
        for (const n of group) {
          sumX += n.x;
          sumY += n.y;
        }
        const cx = sumX / group.length;
        const cy = sumY / group.length;
        let maxR = 75;
        for (const n of group) {
          const d = Math.hypot(n.x - cx, n.y - cy) + 46;
          if (d > maxR) maxR = d;
        }
        const idx = Math.max(projectsRef.current.indexOf(projName), 0);
        const pal = PROJECT_PALETTE[idx % PROJECT_PALETTE.length];
        const dimmed = hasChain || (pFilter && pFilter !== projName);

        ctx.save();
        ctx.globalAlpha = dimmed ? 0.35 : 0.95;
        ctx.beginPath();
        ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
        ctx.fillStyle = pal.fill;
        ctx.fill();
        ctx.lineWidth = 1.2 / cam.zoom;
        ctx.strokeStyle = pal.stroke;
        ctx.setLineDash([6 / cam.zoom, 6 / cam.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Project cluster pill badge at top
        const fontSize = Math.max(11, Math.min(13, 12.5 / Math.sqrt(cam.zoom)));
        ctx.font = `600 ${fontSize}px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const tw = ctx.measureText(projName).width;
        const pw = tw + 18;
        const ph = fontSize + 10;
        const bx = cx - pw / 2;
        const by = cy - maxR - ph / 2;

        drawRoundedRect(ctx, bx, by, pw, ph, ph / 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.fill();
        ctx.strokeStyle = pal.stroke;
        ctx.lineWidth = 1 / cam.zoom;
        ctx.stroke();

        ctx.fillStyle = pal.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(projName, cx, by + ph / 2 + 0.5);
        ctx.restore();
      });

      // 4. Draw Edges (inactive first, then active highlighted edges on top)
      const labelQueue: Array<{ x: number; y: number; text: string; color: string; priority: number }> = [];

      for (const e of edges) {
        const ae = activeEdgeMap.get(e.id);
        const isHoverEdge =
          !hasChain && hoverId && (e.source === hoverId || e.target === hoverId);
        if (ae || isHoverEdge) continue; // draw active edges in second pass

        const s = e.sourceNode;
        const t = e.targetNode;
        const mx = (s.x + t.x) / 2;
        const my = (s.y + t.y) / 2;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.hypot(dx, dy) || 1;
        const cpx = mx - (dy / dist) * e.curveOffset;
        const cpy = my + (dx / dist) * e.curveOffset;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.quadraticCurveTo(cpx, cpy, t.x, t.y);
        if (e.kind === 'supersedes') {
          ctx.setLineDash([5, 4]);
        }
        const fadeOut = hasChain || (hoverId && !isHoverEdge);
        ctx.strokeStyle = fadeOut
          ? 'rgba(148, 163, 184, 0.08)'
          : e.kind === 'same_session'
          ? 'rgba(99, 102, 241, 0.22)'
          : 'rgba(148, 163, 184, 0.24)';
        ctx.lineWidth = fadeOut ? 0.9 : 1.15 + e.weight * 0.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 4b. Active Chain & Hovered Edges with animated traveling light pulses!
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
        const cpx = mx - (dy / dist) * e.curveOffset;
        const cpy = my + (dx / dist) * e.curveOffset;

        const hop = ae ? ae.hop : 1;
        const edgeDelay = hop === 1 ? 180 : 520;
        const reveal = ae ? Math.min(Math.max((elapsed - edgeDelay) / 380, 0), 1) : 1;
        if (reveal <= 0.01) continue;

        const fromColor = KIND_META[fromNode.kind].color;
        const toColor = KIND_META[toNode.kind].color;

        // Soft outer glow stroke (looks crisp and radiant on light background)
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(fromNode.x, fromNode.y);
        ctx.quadraticCurveTo(cpx, cpy, toNode.x, toNode.y);
        ctx.strokeStyle = hop === 1 ? 'rgba(79, 70, 229, 0.16)' : 'rgba(99, 102, 241, 0.09)';
        ctx.lineWidth = hop === 1 ? 7.5 : 4.5;
        ctx.globalAlpha = reveal;
        ctx.stroke();

        // Main colored gradient link
        const grad = ctx.createLinearGradient(fromNode.x, fromNode.y, toNode.x, toNode.y);
        grad.addColorStop(0, fromColor);
        grad.addColorStop(1, toColor);
        ctx.beginPath();
        ctx.moveTo(fromNode.x, fromNode.y);
        ctx.quadraticCurveTo(cpx, cpy, toNode.x, toNode.y);
        if (e.kind === 'supersedes') ctx.setLineDash([6, 4]);
        ctx.strokeStyle = grad;
        ctx.lineWidth = hop === 1 ? 2.5 : 1.7;
        ctx.globalAlpha = (hop === 1 ? 0.92 : 0.56) * reveal;
        ctx.stroke();
        ctx.setLineDash([]);

        // Animated traveling light pulse (comet) along the quadratic bezier!
        if (ae && reveal > 0.4) {
          const period = hop === 1 ? 1750 : 2300;
          const phase = ((elapsed - edgeDelay) % period) / period;
          const t = phase;
          const inv = 1 - t;
          const px = inv * inv * fromNode.x + 2 * inv * t * cpx + t * t * toNode.x;
          const py = inv * inv * fromNode.y + 2 * inv * t * cpy + t * t * toNode.y;

          // Luminous comet halo
          const pGrad = ctx.createRadialGradient(px, py, 0.5, px, py, hop === 1 ? 11 : 7.5);
          pGrad.addColorStop(0, '#FFFFFF');
          pGrad.addColorStop(0.35, fromColor);
          pGrad.addColorStop(1, 'rgba(79, 70, 229, 0)');
          ctx.globalAlpha = hop === 1 ? 0.95 : 0.6;
          ctx.fillStyle = pGrad;
          ctx.beginPath();
          ctx.arc(px, py, hop === 1 ? 11 : 7.5, 0, Math.PI * 2);
          ctx.fill();

          // Bright white core dot
          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          ctx.arc(px, py, hop === 1 ? 2.7 : 2.0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // Queue edge reason pill label at bezier midpoint (t = 0.5)
        const midX = 0.25 * fromNode.x + 0.5 * cpx + 0.25 * toNode.x;
        const midY = 0.25 * fromNode.y + 0.5 * cpy + 0.25 * toNode.y;
        if (reveal > 0.65 && dist >= 115 && (hop === 1 || isHoverEdge)) {
          labelQueue.push({
            x: midX,
            y: midY,
            text: e.label,
            color: fromColor,
            priority: hop === 1 ? 2 : 1,
          });
        }
      }

      // 5. Draw Nodes
      for (const n of nodes) {
        const meta = KIND_META[n.kind];
        const hop = hopMap.get(n.id);
        const isSelected = selected === n.id;
        const isHovered = hoverId === n.id;
        const filterMismatch =
          (kFilter && n.kind !== kFilter) || (pFilter && n.project !== pFilter);

        let targetAlpha = 1;
        if (filterMismatch) {
          targetAlpha = 0.12;
        } else if (hasChain) {
          if (hop === 0) targetAlpha = 1;
          else if (hop === 1) targetAlpha = 0.95;
          else if (hop === 2) targetAlpha = 0.62;
          else targetAlpha = 0.14;
        } else if (hoverId && !hoverNeighbors.has(n.id)) {
          targetAlpha = 0.28;
        }
        if (n.status === 'superseded' && !isSelected && hop !== 0) {
          targetAlpha *= 0.68;
        }

        n.alpha += (targetAlpha - n.alpha) * 0.14;

        // Sequential illumination wave for matched nodes
        let waveGlow = 0;
        let pulseRingProgress = -1;
        if (hasChain && hop !== undefined) {
          if (hop === 0) {
            const idx = seedOrder.get(n.id) ?? 0;
            const localT = elapsed - idx * 130;
            if (localT > 0) {
              waveGlow = Math.min(localT / 320, 1);
              if (localT < 900) {
                pulseRingProgress = localT / 900;
              }
            }
          } else if (hop === 1) {
            const localT = elapsed - 420;
            if (localT > 0) waveGlow = Math.min(localT / 350, 1) * 0.72;
          } else if (hop === 2) {
            const localT = elapsed - 760;
            if (localT > 0) waveGlow = Math.min(localT / 350, 1) * 0.42;
          }
        }

        const r =
          n.radius *
          (isSelected || hop === 0 ? 1.24 : isHovered ? 1.15 : hop === 1 ? 1.08 : 1);

        ctx.save();
        ctx.globalAlpha = n.alpha;

        // Expanding ripple ring on initial seed match
        if (pulseRingProgress >= 0 && pulseRingProgress <= 1) {
          const ringR = r + 8 + pulseRingProgress * 28;
          ctx.beginPath();
          ctx.arc(n.x, n.y, ringR, 0, Math.PI * 2);
          ctx.strokeStyle = meta.color;
          ctx.globalAlpha = (1 - pulseRingProgress) * 0.55;
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.globalAlpha = n.alpha;
        }

        // Soft radiant halo (reads crisply on light porcelain background)
        if (waveGlow > 0.02 || isSelected || isHovered) {
          const breath = 1 + Math.sin(now / 520 + n.projIndex) * 0.08;
          const haloR = r * (hop === 0 || isSelected ? 2.45 : 1.95) * breath;
          const hGrad = ctx.createRadialGradient(n.x, n.y, r * 0.65, n.x, n.y, haloR);
          hGrad.addColorStop(0, meta.glow);
          hGrad.addColorStop(0.55, 'rgba(99, 102, 241, 0.10)');
          hGrad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = hGrad;
          ctx.beginPath();
          ctx.arc(n.x, n.y, haloR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Crisp elevation shadow
        ctx.shadowColor = 'rgba(15, 23, 42, 0.16)';
        ctx.shadowBlur = isSelected || hop === 0 ? 14 : 7;
        ctx.shadowOffsetY = 3;

        // Node body
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = meta.color;
        ctx.fill();

        // Reset shadow for crisp border & label
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        // Crisp white inner rim
        ctx.lineWidth = isSelected || hop === 0 ? 3 : 2.1;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();

        // Outer crisp ring for selected / seed
        if (isSelected || hop === 0) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 3.2, 0, Math.PI * 2);
          ctx.strokeStyle = meta.color;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        } else if (n.status === 'superseded') {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 2.5, 0, Math.PI * 2);
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Subtle inner highlight dot
        ctx.beginPath();
        ctx.arc(n.x - r * 0.28, n.y - r * 0.28, r * 0.24, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
        ctx.fill();

        // Node labels deferred to unified collision-free pass below
        ctx.restore();
      }

      // 5b. Unified Collision-Free Label Pass (Node labels first by priority, then Edge reason pills)
      const occupiedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
      for (const n of nodes) {
        if (n.alpha > 0.45) {
          occupiedBoxes.push({
            x: n.x - n.radius - 4,
            y: n.y - n.radius - 4,
            w: (n.radius + 4) * 2,
            h: (n.radius + 4) * 2,
          });
        }
      }

      const overlaps = (rx: number, ry: number, rw: number, rh: number, pad = 4) =>
        occupiedBoxes.some(
          (b) =>
            rx < b.x + b.w + pad &&
            rx + rw + pad > b.x &&
            ry < b.y + b.h + pad &&
            ry + rh + pad > b.y
        );

      interface NodeLabelCandidate {
        node: SimNode;
        priority: number;
        isEmphasis: boolean;
        r: number;
      }
      const nodeLabels: NodeLabelCandidate[] = [];
      for (const n of nodes) {
        if (n.alpha <= 0.25) continue;
        const hop = hopMap.get(n.id);
        const isSelected = selected === n.id;
        const isHovered = hoverId === n.id;
        const isEmphasis = isSelected || isHovered || hop === 0;
        const showLabel =
          isEmphasis ||
          hop === 1 ||
          (!hasChain && (cam.zoom > 0.85 || n.degree >= 5));
        if (!showLabel) continue;
        const priority = isSelected
          ? 100
          : isHovered
          ? 95
          : hop === 0
          ? 90
          : hop === 1
          ? 70
          : n.degree * 5;
        const r =
          n.radius *
          (isSelected || hop === 0 ? 1.24 : isHovered ? 1.15 : hop === 1 ? 1.08 : 1);
        nodeLabels.push({ node: n, priority, isEmphasis, r });
      }
      nodeLabels.sort((a, b) => b.priority - a.priority);

      for (const item of nodeLabels) {
        const { node: n, isEmphasis, r } = item;
        const meta = KIND_META[n.kind];
        const labelFont = isEmphasis ? 12 : 10.5;
        ctx.font = `${isEmphasis ? '600' : '500'} ${labelFont}px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const text = truncateLabel(n.title, isEmphasis ? 18 : 12);
        const tw = ctx.measureText(text).width;
        const pw = tw + 12;
        const ph = isEmphasis ? 20 : 17;
        const rx = n.x - pw / 2;
        const ry = n.y + r + 5;

        if (!isEmphasis && overlaps(rx, ry, pw, ph, 5)) continue;
        occupiedBoxes.push({ x: rx, y: ry, w: pw, h: ph });

        ctx.save();
        ctx.globalAlpha = Math.min(n.alpha * 1.05, 1);
        drawRoundedRect(ctx, rx, ry, pw, ph, 7);
        ctx.fillStyle = isEmphasis
          ? 'rgba(255, 255, 255, 0.97)'
          : 'rgba(255, 255, 255, 0.86)';
        if (isEmphasis) {
          ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
          ctx.shadowBlur = 8;
          ctx.shadowOffsetY = 2;
        }
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        if (isEmphasis) {
          ctx.strokeStyle = meta.border;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.fillStyle = isEmphasis ? '#0F172A' : '#334155';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, n.x, ry + ph / 2 + 0.5);
        ctx.restore();
      }

      // 6. Draw non-overlapping Edge Reason Pills on top
      labelQueue.sort((a, b) => b.priority - a.priority);
      const usedTexts = new Map<string, number>();
      ctx.font = '500 10px "Inter", "PingFang SC", "Microsoft YaHei", sans-serif';

      for (const lbl of labelQueue.slice(0, 12)) {
        const count = usedTexts.get(lbl.text) ?? 0;
        if (count >= 2) continue;
        const tw = ctx.measureText(lbl.text).width;
        const pw = tw + 14;
        const ph = 18;
        const rx = lbl.x - pw / 2;
        const ry = lbl.y - ph / 2;

        if (overlaps(rx, ry, pw, ph, 5)) continue;
        occupiedBoxes.push({ x: rx, y: ry, w: pw, h: ph });
        usedTexts.set(lbl.text, count + 1);

        ctx.save();
        drawRoundedRect(ctx, rx, ry, pw, ph, 9);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
        ctx.shadowBlur = 6;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = lbl.color;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#334155';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl.text, lbl.x, lbl.y + 0.5);
        ctx.restore();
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
      className="w-full h-full block touch-none select-none"
      aria-label="连连看记忆关系图谱"
    />
  );
};
