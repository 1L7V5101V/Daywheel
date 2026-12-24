import { useEffect, type RefObject } from 'react';

/**
 * D3 Motion Pro — Zero-dependency Spring Physics & Deterministic Easing Kit
 * Ported from REFFERENCE/d3motion-pro/scripts/d3motion-core.js for Daywheel.
 */

export const clamp = (x: number, a = 0, b = 1): number => Math.min(b, Math.max(a, x));
export const mix = (a: number, b: number, p: number): number => a + (b - a) * p;

// From-rest damped spring (zeta ~0.55, ~12% overshoot, normalized to 1 at p=1)
const sprRaw = (p: number) =>
  1 - Math.exp(-6.5 * p) * (Math.cos(9.86 * p) + (6.5 / 9.86) * Math.sin(9.86 * p));
export const spring = (p: number): number => (p <= 0 ? 0 : p >= 1 ? 1 : sprRaw(p) / sprRaw(1));

// Critically damped (zero overshoot, zero initial velocity — ideal for crossfades & color mixes)
export const soft = (p: number): number => {
  const f = (q: number) => 1 - Math.exp(-7 * q) * (1 + 7 * q);
  return p <= 0 ? 0 : p >= 1 ? 1 : f(p) / f(1);
};

// Ease-out expo (use for small opacity reveals, never large color fills)
export const expo = (p: number): number =>
  p <= 0 ? 0 : p >= 1 ? 1 : (1 - Math.pow(2, -10 * p)) / (1 - Math.pow(2, -10));

// Quintic in-out (long travel)
export const io = (p: number): number => {
  const c = clamp(p);
  return c < 0.5 ? 16 * c ** 5 : 1 - Math.pow(-2 * c + 2, 5) / 2;
};

export interface SpringConfig {
  stiffness: number;
  damping: number;
}

export const SPRING_PRESETS = {
  follow: { stiffness: 900, damping: 50 },
  settle: { stiffness: 280, damping: 22 },
  soft:   { stiffness: 260, damping: 24 },
  lead:   { stiffness: 620, damping: 36 },
  trail:  { stiffness: 190, damping: 19 },
  pop:    { stiffness: 520, damping: 16 },
  fade:   { stiffness: 420, damping: 32 },
} as const satisfies Record<string, SpringConfig>;

export type SpringPresetName = keyof typeof SPRING_PRESETS;

export interface SpringInstance {
  readonly value: number;
  readonly velocity: number;
  setTarget(next: number, overridePreset?: SpringPresetName | SpringConfig): void;
  snap(next: number): void;
  step(dt?: number): number;
  isSettled(eps?: number): boolean;
}

export function createSpring(
  initial = 0,
  preset: SpringPresetName | SpringConfig = 'settle',
): SpringInstance {
  const base = typeof preset === 'string' ? SPRING_PRESETS[preset] : preset;
  const cfg = { stiffness: base.stiffness, damping: base.damping };
  let x = initial;
  let v = 0;
  let target = initial;

  return {
    get value() {
      return x;
    },
    get velocity() {
      return v;
    },
    setTarget(next, overridePreset) {
      target = next;
      if (overridePreset) {
        const c = typeof overridePreset === 'string' ? SPRING_PRESETS[overridePreset] : overridePreset;
        cfg.stiffness = c.stiffness;
        cfg.damping = c.damping;
      }
    },
    snap(next) {
      x = next;
      target = next;
      v = 0;
    },
    step(dt = 1 / 60) {
      const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const force = -cfg.stiffness * (x - target) - cfg.damping * v;
        v += force * h;
        x += v * h;
      }
      return x;
    },
    isSettled(eps = 0.001) {
      return Math.abs(x - target) < eps && Math.abs(v) < eps;
    },
  };
}

export interface MotionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Pre-samples D3 Motion's dual-edge Rubber Dock spring (`lead: 620/36`, `trail: 190/19`)
 * into GPU-composited WAAPI keyframes so MotionNav gets true liquid stretch while
 * remaining 100% compatible with `element.getAnimations()` and compositor scheduling.
 */
export function sampleDualEdgeSpringKeyframes(
  from: MotionRect,
  to: MotionRect,
  options: { durationMs?: number; frames?: number; segmented?: boolean } = {},
): Keyframe[] {
  const { durationMs = 340, frames = 28, segmented = false } = options;
  const movingRight = to.x >= from.x;
  const movingDown = to.y >= from.y;
  const horizontalDominant = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);

  const leadCfg = segmented ? { stiffness: 640, damping: 38 } : SPRING_PRESETS.lead;
  const trailCfg = segmented ? { stiffness: 185, damping: 19 } : SPRING_PRESETS.trail;
  const crossCfg = SPRING_PRESETS.soft;

  const leftSpring = createSpring(
    from.x,
    horizontalDominant ? (movingRight ? trailCfg : leadCfg) : crossCfg,
  );
  const rightSpring = createSpring(
    from.x + from.width,
    horizontalDominant ? (movingRight ? leadCfg : trailCfg) : crossCfg,
  );
  const topSpring = createSpring(
    from.y,
    !horizontalDominant ? (movingDown ? trailCfg : leadCfg) : crossCfg,
  );
  const bottomSpring = createSpring(
    from.y + from.height,
    !horizontalDominant ? (movingDown ? leadCfg : trailCfg) : crossCfg,
  );

  leftSpring.setTarget(to.x);
  rightSpring.setTarget(to.x + to.width);
  topSpring.setTarget(to.y);
  bottomSpring.setTarget(to.y + to.height);

  const dt = durationMs / 1000 / frames;
  const safeW = Math.max(1, to.width);
  const safeH = Math.max(1, to.height);
  const keyframes: Keyframe[] = [];

  for (let i = 0; i <= frames; i++) {
    if (i > 0) {
      leftSpring.step(dt);
      rightSpring.step(dt);
      topSpring.step(dt);
      bottomSpring.step(dt);
    }
    if (i === frames) {
      keyframes.push({
        transform: `translate(${to.x.toFixed(2)}px, ${to.y.toFixed(2)}px) scale(1, 1)`,
      });
      break;
    }
    const x = leftSpring.value;
    const y = topSpring.value;
    const w = Math.max(4, rightSpring.value - leftSpring.value);
    const h = Math.max(4, bottomSpring.value - topSpring.value);
    const sx = w / safeW;
    const sy = h / safeH;
    // Subtle volume-preserving vertical squash when stretching horizontally on segmented tabs
    const squashY = segmented && horizontalDominant ? clamp(1 - Math.max(0, sx - 1) * 0.14, 0.92, 1) : 1;
    const syFinal = sy * squashY;
    const yOffset = segmented && horizontalDominant ? ((1 - squashY) * safeH) / 2 : 0;
    keyframes.push({
      transform: `translate(${x.toFixed(2)}px, ${(y + yOffset).toFixed(2)}px) scale(${sx.toFixed(4)}, ${syFinal.toFixed(4)})`,
    });
  }
  return keyframes;
}

/**
 * Pre-samples a single 1D spring transition into normalized progress values in [0..~1.12]
 * for WAAPI content/dialog transitions.
 */
export function sampleSpringProgress(
  preset: SpringPresetName | SpringConfig = 'soft',
  durationMs = 280,
  frames = 22,
): number[] {
  const s = createSpring(0, preset);
  s.setTarget(1);
  const dt = durationMs / 1000 / frames;
  const out: number[] = [0];
  for (let i = 1; i < frames; i++) {
    out.push(s.step(dt));
  }
  out.push(1);
  return out;
}

/**
 * D3 Motion Recipe #1 — Magnetic Button (fine pointer only).
 * Tracks pointer offset with `follow (900, 50)` and snaps back with `settle (280, 22)`.
 * Applies subtle parallax to inner label when `labelRef` is provided.
 */
export function useMagneticButton(
  buttonRef: RefObject<HTMLButtonElement | null>,
  labelRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): void {
  useEffect(() => {
    const el = buttonRef.current;
    if (!enabled || !el || typeof window === 'undefined') return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;

    const sx = createSpring(0, 'follow');
    const sy = createSpring(0, 'follow');
    let rafId = 0;
    let lastTime = 0;

    const tick = (now: number) => {
      const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 1 / 60;
      lastTime = now;
      const x = sx.step(dt);
      const y = sy.step(dt);
      el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
      if (labelRef.current) {
        labelRef.current.style.transform = `translate3d(${(x * 0.42).toFixed(2)}px, ${(y * 0.42).toFixed(2)}px, 0)`;
      }
      if (!sx.isSettled(0.05) || !sy.isSettled(0.05)) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
        lastTime = 0;
        if (Math.abs(sx.value) < 0.08 && Math.abs(sy.value) < 0.08) {
          el.style.removeProperty('transform');
          labelRef.current?.style.removeProperty('transform');
        }
      }
    };

    const start = () => {
      if (!rafId) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (el.disabled || e.pointerType !== 'mouse') return;
      const rect = el.getBoundingClientRect();
      const dx = clamp(e.clientX - (rect.left + rect.width / 2), -24, 24);
      const dy = clamp(e.clientY - (rect.top + rect.height / 2), -16, 16);
      sx.setTarget(dx * 0.18, 'follow');
      sy.setTarget(dy * 0.18, 'follow');
      start();
    };

    const onLeave = () => {
      sx.setTarget(0, 'settle');
      sy.setTarget(0, 'settle');
      start();
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('pointerdown', onLeave);

    return () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('pointerdown', onLeave);
      if (rafId) cancelAnimationFrame(rafId);
      el.style.removeProperty('transform');
      labelRef.current?.style.removeProperty('transform');
    };
  }, [buttonRef, labelRef, enabled]);
}
