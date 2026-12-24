import { flushSync } from 'react-dom';
import type { Theme } from '../../api/types';
import { motionAllowed } from './motion';

// Tuned theme sweep constants from liquid-glass (glimm's "Toggle the theme" demo, MIT).
const THEME_TURN = {
 look: 'band' as const,
 gather: 460,
 hold: 1,
 strike: 1,
 snap: 340,
 release: 200,
 run: 1650,
 tight: 28,
 curve: 0.12,
 alpha: 1.1,
 brightness: 1.15,
 dim: 1.15,
 swell: 0.15,
 tones: 0,
 soft: 1.2,
 dusk: 0.09,
};

const THEME_PALETTE = {
 dark: { a: [0.6845, 0.4668, 0.5485], b: [0.3523, 0.3275, 0.4449], c: [0.5, 0.5, 0.5], d: [0.8777, 0.2144, 0.525] },
 light: { a: [0.2145, 0.5587, 0.8347], b: [0.258, 0.2285, 0.173], c: [0.5, 0.5, 0.5], d: [0.3511, 0.9302, 0.6401] },
};

const LOGIN_COLORS = ['#0a66dc', '#2f80ff', '#6eb5ff', '#e6f0ff'];

const loadSweep = () => import('../../vendor/liquid-glass/glass-sweep');
const loadGather = () => import('../../vendor/liquid-glass/glass-gather');

export function warmThemeSweep() {
 if (!motionAllowed()) return;
 void loadSweep().catch(() => {});
}

function resolveDark(theme: Theme): 'dark' | 'light' {
 return theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}

/**
 * Transitions the document theme behind a WebGL2 sweep band from the pressed control.
 * Falls back immediately to `apply()` if reduced motion, WebGL2, or View Transitions are unavailable.
 */
export function turnThemeWithSweep(theme: Theme, control: Element | null, apply: () => void) {
 const nextMode = resolveDark(theme);
 const currentMode = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
 if (!control || nextMode === currentMode || !motionAllowed() || !('startViewTransition' in document)) {
  apply();
  return;
 }
 void loadSweep().then(({ sweepFrom, sweepPage }) => {
  const { at, keep, above } = sweepFrom(control, 'center');
  const played = sweepPage({
   at,
   keep,
   above,
   from: 'top',
   colors: null,
   tune: { ...THEME_TURN, palette: THEME_PALETTE[nextMode] },
   work: Promise.resolve(),
   change: () => {
    apply();
    // Finish any theme-color CSS transitions immediately so old/new surfaces swap cleanly.
    const swap = new ResizeObserver(() => {
     swap.disconnect();
     for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) animation.finish();
     }
    });
    swap.observe(document.documentElement);
   },
  });
  if (!played) apply();
 }, () => apply());
}

/**
 * Reveals the workspace behind a WebGL2 distortion wave expanding from the login button.
 */
export function sweepLoginTransition(control: Element | null, commit: () => void) {
 const flush = () => flushSync(commit);
 if (!control || !motionAllowed() || !('startViewTransition' in document)) {
  commit();
  return;
 }
 void loadSweep().then(({ sweepFrom, sweepPage }) => {
  const from = sweepFrom(control, 'center');
  const played = sweepPage({
   ...from,
   colors: LOGIN_COLORS,
   tune: { gather: 220, hold: 1, strike: 1.35, snap: 280, beat: 0 },
   work: Promise.resolve(),
   change: flush,
  });
  if (!played) commit();
 }, () => commit());
}

/**
 * Gathers the page slightly toward a newly arrived toast/reminder and releases a WebGL2 ripple.
 */
export function triggerGather(element: Element | null, haze = 36): () => void {
 if (!element || !motionAllowed()) return () => {};
 let cancelled = false;
 let stopGather: (() => void) | null = null;
 const timer = window.setTimeout(() => {
  if (cancelled || !element.isConnected) return;
  void loadGather().then(({ canGather, gatherPage }) => {
   if (cancelled || !element.isConnected || !canGather()) return;
   const rect = element.getBoundingClientRect();
   if (rect.width < 2 || rect.height < 2) return;
   stopGather = gatherPage({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, { haze, keep: element });
  }).catch(() => {});
 }, 48);
 return () => {
  cancelled = true;
  window.clearTimeout(timer);
  stopGather?.();
 };
}
