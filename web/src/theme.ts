import { useSyncExternalStore } from 'react';
import type { MemoryKind } from './types';

export type ThemePref = 'light' | 'dark' | 'system';
export type ThemeMode = 'light' | 'dark';
export type PaletteId = 'a' | 'b' | 'c';
export type ChainLayoutMode = 'radial' | 'horizontal';

const THEME_KEY = 'linklink_theme';
const PALETTE_KEY = 'linklink_palette';
const LAYOUT_KEY = 'linklink_chain_layout';

export interface KindGradient {
  a: string;
  b: string;
}

export interface CanvasTheme {
  dark: boolean;
  base: string;
  wash: Array<[string, number, number, number]>;
  washAlpha: number;
  contour: string;
  text: string;
  text2: string;
  text3: string;
  accentA: string;
  accentB: string;
  kinds: Record<MemoryKind, KindGradient>;
  edge: string;
  edgeCross: string;
  edgeFaded: string;
  panel: string;
  panelBorder: string;
  labelBg: string;
  labelText: string;
  chainLabelBg: string;
  chainText: string;
  ringCore: string;
  clusterText: string;
  clusterCount: string;
  shadow: string;
}

export const PALETTE_META: Record<PaletteId, { name: string; tagline: string }> = {
  a: { name: '极简电光', tagline: 'Linear/Vercel 风格 · 克制冷灰底配单一电光靛蓝主色' },
  b: { name: '雾光虹彩', tagline: 'Arc/Raycast 风格 · 暖炭/柔白底配低饱和柔和粉彩' },
  c: { name: '深海珊瑚', tagline: '墨蓝海雾底配海玻青与暖珊瑚点缀，层次沉稳' },
};

export const PALETTES: Record<PaletteId, Record<ThemeMode, CanvasTheme>> = {
  // Palette A: Monochrome-cool with a single electric indigo accent (Linear/Vercel)
  a: {
    light: {
      dark: false,
      base: '#F6F7FA',
      wash: [
        ['#DDE1FA', 0.18, 0.16, 0.42],
        ['#DCEBF5', 0.84, 0.82, 0.40],
        ['#E8E3F8', 0.60, 0.28, 0.30],
      ],
      washAlpha: 0.42,
      contour: 'rgba(18, 22, 38, 0.038)',
      text: '#101218',
      text2: 'rgba(22, 26, 40, 0.72)',
      text3: 'rgba(22, 26, 40, 0.45)',
      accentA: '#4F5AE6',
      accentB: '#7A6FF0',
      kinds: {
        decision: { a: '#4F5AE6', b: '#6E79F5' },
        pitfall: { a: '#C94A6A', b: '#DF6E7E' },
        convention: { a: '#2F878B', b: '#52A4A6' },
        preference: { a: '#B5833B', b: '#CE9F58' },
        todo: { a: '#735FD4', b: '#9482E6' },
      },
      edge: 'rgba(30, 36, 58, 0.13)',
      edgeCross: 'rgba(30, 36, 58, 0.065)',
      edgeFaded: 'rgba(30, 36, 58, 0.038)',
      panel: 'rgba(255, 255, 255, 0.88)',
      panelBorder: 'rgba(18, 22, 38, 0.08)',
      labelBg: 'rgba(248, 249, 252, 0.86)',
      labelText: 'rgba(22, 26, 40, 0.82)',
      chainLabelBg: 'rgba(255, 255, 255, 0.95)',
      chainText: '#101218',
      ringCore: '#FFFFFF',
      clusterText: '#141722',
      clusterCount: 'rgba(22, 26, 40, 0.44)',
      shadow: 'rgba(16, 20, 36, 0.09)',
    },
    dark: {
      dark: true,
      base: '#090A0F',
      wash: [
        ['#1E244D', 0.20, 0.16, 0.44],
        ['#12243A', 0.84, 0.82, 0.42],
        ['#231B42', 0.62, 0.28, 0.30],
      ],
      washAlpha: 0.50,
      contour: 'rgba(255, 255, 255, 0.028)',
      text: '#F2F4F8',
      text2: 'rgba(218, 222, 236, 0.74)',
      text3: 'rgba(182, 188, 208, 0.46)',
      accentA: '#6E7BFF',
      accentB: '#9B8CFF',
      kinds: {
        decision: { a: '#7B8BFF', b: '#9DA9FF' },
        pitfall: { a: '#E06E86', b: '#EE8F9B' },
        convention: { a: '#52B4B8', b: '#78CED0' },
        preference: { a: '#D6AA68', b: '#E6C38A' },
        todo: { a: '#9D89F5', b: '#BCAEFF' },
      },
      edge: 'rgba(196, 204, 230, 0.12)',
      edgeCross: 'rgba(196, 204, 230, 0.055)',
      edgeFaded: 'rgba(196, 204, 230, 0.032)',
      panel: 'rgba(17, 19, 27, 0.84)',
      panelBorder: 'rgba(255, 255, 255, 0.09)',
      labelBg: 'rgba(13, 15, 22, 0.74)',
      labelText: 'rgba(218, 222, 236, 0.82)',
      chainLabelBg: 'rgba(17, 19, 28, 0.94)',
      chainText: '#F5F7FB',
      ringCore: '#0D0E15',
      clusterText: 'rgba(242, 244, 248, 0.90)',
      clusterCount: 'rgba(182, 188, 208, 0.46)',
      shadow: 'rgba(0, 0, 0, 0.55)',
    },
  },

  // Palette B: Soft iridescent pastel on warm charcoal / alabaster (Arc/Raycast)
  b: {
    light: {
      dark: false,
      base: '#F8F7F4',
      wash: [
        ['#DCD9FC', 0.18, 0.18, 0.42],
        ['#D7EFEA', 0.84, 0.82, 0.40],
        ['#F7DCE6', 0.64, 0.30, 0.32],
      ],
      washAlpha: 0.48,
      contour: 'rgba(30, 26, 40, 0.038)',
      text: '#16141C',
      text2: 'rgba(30, 26, 40, 0.72)',
      text3: 'rgba(30, 26, 40, 0.46)',
      accentA: '#6874EE',
      accentB: '#C87CB6',
      kinds: {
        decision: { a: '#5A73E8', b: '#8698F5' },
        pitfall: { a: '#D46B84', b: '#E68E98' },
        convention: { a: '#3E9A8C', b: '#68B8A7' },
        preference: { a: '#CA8B52', b: '#DFA870' },
        todo: { a: '#8E6BD8', b: '#B390E8' },
      },
      edge: 'rgba(38, 34, 52, 0.13)',
      edgeCross: 'rgba(38, 34, 52, 0.065)',
      edgeFaded: 'rgba(38, 34, 52, 0.038)',
      panel: 'rgba(255, 255, 255, 0.86)',
      panelBorder: 'rgba(30, 26, 40, 0.08)',
      labelBg: 'rgba(250, 249, 246, 0.86)',
      labelText: 'rgba(30, 26, 40, 0.82)',
      chainLabelBg: 'rgba(255, 255, 255, 0.94)',
      chainText: '#16141C',
      ringCore: '#FFFFFF',
      clusterText: '#1A1822',
      clusterCount: 'rgba(30, 26, 40, 0.46)',
      shadow: 'rgba(30, 24, 44, 0.09)',
    },
    dark: {
      dark: true,
      base: '#111116',
      wash: [
        ['#2D2554', 0.22, 0.18, 0.44],
        ['#19393E', 0.82, 0.80, 0.42],
        ['#45233E', 0.62, 0.30, 0.32],
      ],
      washAlpha: 0.48,
      contour: 'rgba(255, 255, 255, 0.030)',
      text: '#F5F3F8',
      text2: 'rgba(226, 222, 236, 0.74)',
      text3: 'rgba(190, 184, 206, 0.48)',
      accentA: '#8697FF',
      accentB: '#E296B8',
      kinds: {
        decision: { a: '#859CFF', b: '#A8B8FF' },
        pitfall: { a: '#EB8FA3', b: '#F4AEA8' },
        convention: { a: '#6FCBB8', b: '#94DFCE' },
        preference: { a: '#E6B37C', b: '#F2CB9E' },
        todo: { a: '#B896F5', b: '#D2B7FF' },
      },
      edge: 'rgba(210, 204, 228, 0.12)',
      edgeCross: 'rgba(210, 204, 228, 0.055)',
      edgeFaded: 'rgba(210, 204, 228, 0.032)',
      panel: 'rgba(24, 23, 32, 0.84)',
      panelBorder: 'rgba(255, 255, 255, 0.095)',
      labelBg: 'rgba(18, 17, 24, 0.74)',
      labelText: 'rgba(226, 222, 236, 0.84)',
      chainLabelBg: 'rgba(24, 23, 33, 0.94)',
      chainText: '#F8F6FB',
      ringCore: '#15141C',
      clusterText: 'rgba(245, 243, 248, 0.90)',
      clusterCount: 'rgba(190, 184, 206, 0.48)',
      shadow: 'rgba(0, 0, 0, 0.55)',
    },
  },

  // Palette C: Deep ocean / teal-ink with warm coral accent
  c: {
    light: {
      dark: false,
      base: '#F2F6F8',
      wash: [
        ['#CBE8EE', 0.18, 0.16, 0.44],
        ['#D2E6F2', 0.84, 0.82, 0.42],
        ['#F6DDD7', 0.66, 0.30, 0.30],
      ],
      washAlpha: 0.46,
      contour: 'rgba(12, 36, 48, 0.040)',
      text: '#0E1C24',
      text2: 'rgba(14, 34, 44, 0.72)',
      text3: 'rgba(14, 34, 44, 0.46)',
      accentA: '#0E7490',
      accentB: '#16989D',
      kinds: {
        decision: { a: '#246B9C', b: '#4090C2' },
        pitfall: { a: '#D95D52', b: '#EA806B' },
        convention: { a: '#15808A', b: '#30A8A8' },
        preference: { a: '#B88B44', b: '#D3AA64' },
        todo: { a: '#586A9C', b: '#798CBF' },
      },
      edge: 'rgba(16, 46, 62, 0.13)',
      edgeCross: 'rgba(16, 46, 62, 0.065)',
      edgeFaded: 'rgba(16, 46, 62, 0.038)',
      panel: 'rgba(255, 255, 255, 0.88)',
      panelBorder: 'rgba(14, 36, 48, 0.09)',
      labelBg: 'rgba(244, 248, 250, 0.86)',
      labelText: 'rgba(14, 34, 44, 0.82)',
      chainLabelBg: 'rgba(255, 255, 255, 0.95)',
      chainText: '#0E1C24',
      ringCore: '#FFFFFF',
      clusterText: '#10222C',
      clusterCount: 'rgba(14, 34, 44, 0.46)',
      shadow: 'rgba(12, 34, 46, 0.09)',
    },
    dark: {
      dark: true,
      base: '#071117',
      wash: [
        ['#0C3848', 0.20, 0.18, 0.44],
        ['#0B2C42', 0.84, 0.80, 0.42],
        ['#3D1E24', 0.66, 0.28, 0.30],
      ],
      washAlpha: 0.52,
      contour: 'rgba(200, 235, 245, 0.032)',
      text: '#EEF5F8',
      text2: 'rgba(206, 224, 234, 0.74)',
      text3: 'rgba(164, 192, 206, 0.48)',
      accentA: '#22B8CF',
      accentB: '#38D9A9',
      kinds: {
        decision: { a: '#52A6DB', b: '#7AC2EE' },
        pitfall: { a: '#F0786B', b: '#F79A85' },
        convention: { a: '#36C2C4', b: '#62DED8' },
        preference: { a: '#DFB572', b: '#EED09B' },
        todo: { a: '#8496CC', b: '#A4B4E4' },
      },
      edge: 'rgba(176, 214, 230, 0.12)',
      edgeCross: 'rgba(176, 214, 230, 0.055)',
      edgeFaded: 'rgba(176, 214, 230, 0.032)',
      panel: 'rgba(11, 23, 31, 0.84)',
      panelBorder: 'rgba(190, 230, 245, 0.10)',
      labelBg: 'rgba(9, 20, 27, 0.76)',
      labelText: 'rgba(206, 224, 234, 0.84)',
      chainLabelBg: 'rgba(11, 24, 33, 0.94)',
      chainText: '#F0F7FA',
      ringCore: '#0A1720',
      clusterText: 'rgba(238, 245, 248, 0.90)',
      clusterCount: 'rgba(164, 192, 206, 0.48)',
      shadow: 'rgba(0, 0, 0, 0.58)',
    },
  },
};

function readPref(): ThemePref {
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('theme');
    if (q === 'dark' || q === 'light' || q === 'system') return q;
    const v = localStorage.getItem(THEME_KEY);
    if (v === 'dark' || v === 'system' || v === 'light') return v;
  } catch {
    /* ignore */
  }
  return 'light';
}

function readPalette(): PaletteId {
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('palette');
    if (q === 'a' || q === 'b' || q === 'c') return q;
    const v = localStorage.getItem(PALETTE_KEY);
    if (v === 'a' || v === 'b' || v === 'c') return v;
  } catch {
    /* ignore */
  }
  return 'a';
}

function readChainLayout(): ChainLayoutMode {
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('layout');
    if (q === 'radial' || q === 'horizontal') return q;
    const v = localStorage.getItem(LAYOUT_KEY);
    if (v === 'radial' || v === 'horizontal') return v;
  } catch {
    /* ignore */
  }
  return 'radial';
}

let pref: ThemePref = readPref();
let palette: PaletteId = readPalette();
let chainLayout: ChainLayoutMode = readChainLayout();
const listeners = new Set<() => void>();

function systemDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

export function resolveMode(p: ThemePref): ThemeMode {
  if (p === 'system') return systemDark() ? 'dark' : 'light';
  return p;
}

export function getThemePref(): ThemePref {
  return pref;
}

export function getThemeMode(): ThemeMode {
  return resolveMode(pref);
}

export function getPaletteId(): PaletteId {
  return palette;
}

export function getChainLayout(): ChainLayoutMode {
  return chainLayout;
}

export function getCanvasTheme(mode: ThemeMode = getThemeMode(), pal: PaletteId = palette): CanvasTheme {
  return PALETTES[pal][mode];
}

// Legacy alias kept for compatibility
export const CANVAS_THEMES = PALETTES.a;

function applyDom() {
  const mode = getThemeMode();
  const th = PALETTES[palette][mode];
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.dataset.palette = palette;
  root.style.colorScheme = mode;
  root.style.backgroundColor = th.base;
  if (document.body) document.body.style.backgroundColor = th.base;
}

function emit() {
  applyDom();
  listeners.forEach((l) => l());
}

let transitionTimer: number | undefined;
let appearanceChanged = false;
let saveQueue: Promise<unknown> = Promise.resolve();

function saveAppearance(changedPalette: boolean) {
  const body = JSON.stringify({
    theme: pref,
    resolved: getThemeMode(),
    ...(changedPalette ? { palette } : {}),
  });
  saveQueue = saveQueue.catch(() => {}).then(() =>
    fetch('/api/settings/theme', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body,
    }).catch(() => {})
  );
}

function beginAppearanceTransition() {
  appearanceChanged = true;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const root = document.documentElement;
  root.classList.add('appearance-transition');
  window.clearTimeout(transitionTimer);
  transitionTimer = window.setTimeout(() => root.classList.remove('appearance-transition'), 260);
}

function clearQueryOverride(name: string) {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has(name)) {
      url.searchParams.delete(name);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    /* ignore */
  }
}

export function setThemePref(next: ThemePref) {
  beginAppearanceTransition();
  pref = next;
  clearQueryOverride('theme');
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* ignore */
  }
  emit();
  saveAppearance(false);
}

export function setPaletteId(next: PaletteId) {
  beginAppearanceTransition();
  palette = next;
  clearQueryOverride('palette');
  try {
    localStorage.setItem(PALETTE_KEY, next);
  } catch {
    /* ignore */
  }
  emit();
  saveAppearance(true);
}

export function setChainLayout(next: ChainLayoutMode) {
  if (chainLayout === next) return;
  chainLayout = next;
  clearQueryOverride('layout');
  try {
    localStorage.setItem(LAYOUT_KEY, next);
  } catch {
    /* ignore */
  }
  emit();
}

export function cycleThemePref() {
  const order: ThemePref[] = ['light', 'dark', 'system'];
  const idx = order.indexOf(pref);
  setThemePref(order[(idx + 1) % order.length]);
}

if (typeof window !== 'undefined' && window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => {
    if (pref === 'system') emit();
  };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  fetch('/api/settings/theme')
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { theme?: string; palette?: string } | null) => {
      if (!d) return;
      try {
        const qs = new URLSearchParams(window.location.search);
        const saved = localStorage.getItem(PALETTE_KEY);
        if (d.palette && ['a', 'b', 'c'].includes(d.palette) && !saved && !qs.has('palette') && !appearanceChanged) {
          palette = d.palette as PaletteId;
          localStorage.setItem(PALETTE_KEY, palette);
          emit();
        } else if (!d.palette && saved && ['a', 'b', 'c'].includes(saved)) {
          const body = JSON.stringify({ theme: pref, resolved: getThemeMode(), palette: saved });
          saveQueue = saveQueue.catch(() => {}).then(() =>
            fetch('/api/settings/theme', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body,
            }).catch(() => {})
          );
        }
      } catch {
        /* ignore */
      }
      if (!d.theme || appearanceChanged) return;
      const t = d.theme as ThemePref;
      let stored: string | null = null;
      try {
        const q = new URLSearchParams(window.location.search).get('theme');
        stored = q || localStorage.getItem(THEME_KEY);
      } catch {
        /* ignore */
      }
      if (!stored && (t === 'dark' || t === 'light' || t === 'system') && t !== pref) {
        pref = t;
        try {
          localStorage.setItem(THEME_KEY, t);
        } catch {
          /* ignore */
        }
        emit();
      }
    })
    .catch(() => {});
  applyDom();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useTheme(): { pref: ThemePref; mode: ThemeMode; palette: PaletteId; chainLayout: ChainLayoutMode } {
  const p = useSyncExternalStore(subscribe, getThemePref, () => 'light' as ThemePref);
  const m = useSyncExternalStore(subscribe, getThemeMode, () => 'light' as ThemeMode);
  const pal = useSyncExternalStore(subscribe, getPaletteId, () => 'a' as PaletteId);
  const layout = useSyncExternalStore(subscribe, getChainLayout, () => 'radial' as ChainLayoutMode);
  return { pref: p, mode: m, palette: pal, chainLayout: layout };
}

export function rgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}
