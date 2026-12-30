import { useSyncExternalStore } from 'react';
import type { MemoryKind } from './types';

export type ThemePref = 'light' | 'dark' | 'system';
export type ThemeMode = 'light' | 'dark';

const KEY = 'linklink_theme';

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

export const CANVAS_THEMES: Record<ThemeMode, CanvasTheme> = {
  light: {
    dark: false,
    base: '#F6F5F2',
    wash: [
      ['#CFC4FF', 0.2, 0.16, 0.4],
      ['#BFEAF2', 0.84, 0.82, 0.4],
      ['#FFD1E6', 0.62, 0.3, 0.3],
    ],
    washAlpha: 0.55,
    contour: 'rgba(20,20,40,.045)',
    text: '#111116',
    text2: 'rgba(24,24,34,.72)',
    text3: 'rgba(24,24,34,.46)',
    kinds: {
      decision: { a: '#3D6BFF', b: '#8A4DFF' },
      pitfall: { a: '#F23D66', b: '#FF7A3D' },
      convention: { a: '#00A88E', b: '#5CB82E' },
      preference: { a: '#F0A000', b: '#F25C3D' },
      todo: { a: '#A43DF2', b: '#F23DB8' },
    },
    edge: 'rgba(30,30,50,.15)',
    edgeCross: 'rgba(30,30,50,.08)',
    edgeFaded: 'rgba(30,30,50,.05)',
    panel: 'rgba(255,255,255,.86)',
    panelBorder: 'rgba(20,20,30,.08)',
    labelBg: 'rgba(246,245,242,.78)',
    labelText: 'rgba(30,30,44,.80)',
    chainLabelBg: 'rgba(255,255,255,.92)',
    chainText: '#0C0C12',
    ringCore: '#FFFFFF',
    clusterText: '#111116',
    clusterCount: 'rgba(24,24,34,.46)',
    shadow: 'rgba(20,20,40,.10)',
  },
  dark: {
    dark: true,
    base: '#08080C',
    wash: [
      ['#3B1E78', 0.22, 0.18, 0.42],
      ['#0E4E6E', 0.82, 0.8, 0.4],
      ['#6E1E5A', 0.62, 0.3, 0.3],
    ],
    washAlpha: 0.55,
    contour: 'rgba(255,255,255,.035)',
    text: '#F6F5FA',
    text2: 'rgba(226,224,240,.72)',
    text3: 'rgba(190,188,210,.46)',
    kinds: {
      decision: { a: '#5B8CFF', b: '#9B6BFF' },
      pitfall: { a: '#FF5E7E', b: '#FF9A5A' },
      convention: { a: '#1FD1B0', b: '#7BE07A' },
      preference: { a: '#FFC24D', b: '#FF7E6B' },
      todo: { a: '#C46BFF', b: '#FF6BD6' },
    },
    edge: 'rgba(200,198,225,.14)',
    edgeCross: 'rgba(200,198,225,.07)',
    edgeFaded: 'rgba(200,198,225,.04)',
    panel: 'rgba(18,18,26,.78)',
    panelBorder: 'rgba(255,255,255,.10)',
    labelBg: 'rgba(8,8,12,.55)',
    labelText: 'rgba(214,212,230,.80)',
    chainLabelBg: 'rgba(18,18,26,.90)',
    chainText: '#FFFFFF',
    ringCore: '#0C0C12',
    clusterText: 'rgba(246,245,250,.92)',
    clusterCount: 'rgba(190,188,210,.5)',
    shadow: 'rgba(0,0,0,.6)',
  },
};

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'dark' || v === 'system' || v === 'light') return v;
  } catch {
    /* ignore */
  }
  return 'light';
}

let pref: ThemePref = readPref();
const listeners = new Set<() => void>();

function systemDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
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

function applyDom() {
  const mode = getThemeMode();
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  root.style.backgroundColor = CANVAS_THEMES[mode].base;
  if (document.body) document.body.style.backgroundColor = CANVAS_THEMES[mode].base;
}

function emit() {
  applyDom();
  listeners.forEach((l) => l());
}

export function setThemePref(next: ThemePref) {
  pref = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* ignore */
  }
  emit();
  // Mirror to the local backend so the native window can pick the right
  // background colour before the page paints on the next launch.
  fetch('/api/settings/theme', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: next, resolved: getThemeMode() }),
  }).catch(() => {});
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
  // Sync with backend copy (covers cleared localStorage).
  fetch('/api/settings/theme')
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { theme?: string } | null) => {
      if (!d || !d.theme) return;
      const t = d.theme as ThemePref;
      let stored: string | null = null;
      try {
        stored = localStorage.getItem(KEY);
      } catch {
        /* ignore */
      }
      if (!stored && (t === 'dark' || t === 'light' || t === 'system') && t !== pref) {
        pref = t;
        try {
          localStorage.setItem(KEY, t);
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

export function useTheme(): { pref: ThemePref; mode: ThemeMode } {
  const p = useSyncExternalStore(subscribe, getThemePref, () => 'light' as ThemePref);
  const m = useSyncExternalStore(subscribe, getThemeMode, () => 'light' as ThemeMode);
  return { pref: p, mode: m };
}

export function rgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}
