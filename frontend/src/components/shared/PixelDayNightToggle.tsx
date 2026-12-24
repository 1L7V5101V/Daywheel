import { useEffect, useRef } from 'react';
import { motionAllowed } from './motion';

/**
 * Pixel day/night morphing toggle adapted from
 * open-motion/demos/22-pixel-toggle (MIT).
 *
 * A compact pill switch where a pixel sun scatters and reforms into a crescent moon
 * with a warm-gold to blue-violet perimeter shimmer.
 */

type Dot = {
  from: [number, number, number];
  to: [number, number, number];
  dx: number;
  dy: number;
  spin: number;
};

const DOTS: Dot[] = (() => {
  const sun: [number, number, number][] = [];
  const moon: [number, number, number][] = [];
  for (let y = -6; y <= 6; y++) {
    for (let x = -6; x <= 6; x++) {
      const a = Math.abs(x);
      const b = Math.abs(y);
      if (x * x + y * y <= 7 || (a + b >= 5 && (!a || !b)) || (a === b && a === 4)) {
        sun.push([x, y, 1]);
      }
      if (x * x + y * y <= 24) {
        const cut = (x - 2.6) ** 2 + (y + 2.6) ** 2 < 21;
        if (!cut || (x + y) % 2 === 0) moon.push([x, y, cut ? 0.14 : 1]);
      }
    }
  }
  moon.push([5, -5, 1], [4, -5, 0.45], [6, -5, 0.45], [5, -6, 0.45], [5, -4, 0.45]);

  let seed = 202612;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  return Array.from({ length: Math.max(sun.length, moon.length) }, (_, i) => ({
    from: sun[i] ?? [0, 0, 0],
    to: moon[i] ?? [0, 0, 0],
    dx: (rand() - 0.5) * 18,
    dy: (rand() - 0.5) * 18,
    spin: rand() * 5,
  }));
})();

type Props = {
  dark: boolean;
  disabled?: boolean;
  onToggle: (nextDark: boolean, button: HTMLButtonElement) => void;
  onWarm?: () => void;
};

export default function PixelDayNightToggle({ dark, disabled, onToggle, onWarm }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const targetRef = useRef(dark ? 1 : 0);
  const stateRef = useRef({ p: dark ? 1 : 0, pixels: dark ? 1 : 0 });

  useEffect(() => {
    targetRef.current = dark ? 1 : 0;
  }, [dark]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = 56;
    const height = 28;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    let raf = 0;
    let last = performance.now();

    const draw = (nowMs: number) => {
      const dt = Math.min(60, nowMs - last);
      last = nowMs;
      const target = targetRef.current;
      const s = stateRef.current;
      const reduced = !motionAllowed();

      if (reduced) {
        s.p = target;
        s.pixels = target;
      } else {
        const approach = (from: number, to: number, ms: number) =>
          from + Math.sign(to - from) * Math.min(Math.abs(to - from), dt / ms);
        s.p = approach(s.p, target, 190);
        s.pixels = approach(s.pixels, target, 320);
      }

      const u = s.p * s.p * (3 - 2 * s.p);
      const burst = Math.sin(Math.PI * s.pixels);
      const knobX = 14 + 28 * u;
      const knobY = height / 2;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Ambient perimeter halo inside the pill
      const rCol = Math.round(245 - 125 * u);
      const gCol = Math.round(168 - 30 * u);
      const bCol = Math.round(30 + 225 * u);
      const glow = ctx.createRadialGradient(knobX, knobY, 2, knobX, knobY, 16);
      glow.addColorStop(0, `rgba(${rCol},${gCol},${bCol},0.28)`);
      glow.addColorStop(1, `rgba(${rCol},${gCol},${bCol},0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Knob capsule
      const kw = 22 + 3.2 * Math.sin(Math.PI * s.p);
      const kh = 22;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(knobX - kw / 2, knobY - kh / 2, kw, kh, 11);
      ctx.fillStyle = u > 0.5 ? `rgb(${Math.round(44 - 14 * u)}, ${Math.round(50 - 12 * u)}, ${Math.round(68 - 8 * u)})` : '#ffffff';
      ctx.shadowColor = u > 0.5 ? 'rgba(92, 146, 255, 0.35)' : 'rgba(245, 166, 35, 0.32)';
      ctx.shadowBlur = 6;
      ctx.fill();
      ctx.restore();

      // Pixel sun <-> moon dots
      ctx.save();
      ctx.translate(knobX, knobY);
      const dotR = Math.round(230 - 30 * (1 - u) + 20 * u);
      const dotG = Math.round(145 + 75 * u);
      const dotB = Math.round(24 + 228 * u);
      ctx.fillStyle = u > 0.45 ? `rgb(${dotR},${dotG},${dotB})` : '#e08b14';

      for (const { from: a, to: b, dx, dy, spin } of DOTS) {
        const alpha = (a[2] * (1 - s.pixels) + b[2] * s.pixels) * (1 - 0.38 * burst);
        if (alpha < 0.04) continue;
        ctx.save();
        const px = (a[0] * (1 - s.pixels) + b[0] * s.pixels) * 1.15 + dx * burst * 0.55;
        const py = (a[1] * (1 - s.pixels) + b[1] * s.pixels) * 1.15 + dy * burst * 0.55;
        ctx.translate(px, py);
        if (burst > 0.01) ctx.rotate(spin * burst);
        ctx.globalAlpha = alpha;
        const sz = 1.45 - burst * 0.35;
        ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
        ctx.restore();
      }
      ctx.restore();

      if (!reduced && (Math.abs(s.p - target) > 0.002 || Math.abs(s.pixels - target) > 0.002)) {
        raf = requestAnimationFrame(draw);
      } else {
        raf = 0;
      }
    };

    raf = requestAnimationFrame(draw);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [dark]);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={dark ? '切换到浅色外观' : '切换到深色外观'}
      title={dark ? '切换到浅色外观' : '切换到深色外观'}
      disabled={disabled}
      className={`pixel-theme-toggle${dark ? ' is-dark' : ''}`}
      onPointerEnter={onWarm}
      onFocus={onWarm}
      onClick={event => onToggle(!dark, event.currentTarget)}
    >
      <canvas ref={canvasRef} className="pixel-theme-canvas" aria-hidden="true" />
    </button>
  );
}
