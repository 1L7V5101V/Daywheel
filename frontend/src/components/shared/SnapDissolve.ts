import { motionAllowed } from './motion';

/**
 * Telegram-inspired particle dust dissolve effect adapted from
 * open-motion/demos/19-snap-dissolve-webgl (MIT).
 *
 * Captures the target row's bounding box, background color, and text before removal,
 * rasterizes it offscreen, and plays a 620ms left-to-right dust disintegration burst
 * on a transient pointer-events-none overlay canvas.
 */

type DustParticle = {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  a: number;
  delay: number;
  vx: number;
  vy: number;
  swirl: number;
  phase: number;
  size: number;
  life: number;
};

function parseRgba(color: string, fallback: [number, number, number, number]): [number, number, number, number] {
  const m = color.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
  if (!m) return fallback;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
}

export function dissolveElement(el: HTMLElement | null): void {
  if (!el || typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!motionAllowed()) return;

  const rect = el.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return;

  const style = window.getComputedStyle(el);
  const dark = document.documentElement.classList.contains('dark');
  const bg = parseRgba(style.backgroundColor, dark ? [26, 28, 33, 1] : [255, 255, 255, 1]);
  const fg = parseRgba(style.color, dark ? [241, 243, 247, 1] : [23, 24, 28, 1]);
  const accent = dark ? [110, 181, 255] : [10, 102, 220];
  const radius = Math.min(parseFloat(style.borderRadius) || 12, rect.height / 2);
  const titleText = (el.querySelector('.todo-title')?.textContent ?? el.textContent ?? '').trim().slice(0, 64);

  // Offscreen rasterization at compact resolution for crisp, silky 60fps particles
  const scale = 0.5;
  const offW = Math.max(24, Math.round(rect.width * scale));
  const offH = Math.max(12, Math.round(rect.height * scale));
  const off = document.createElement('canvas');
  off.width = offW;
  off.height = offH;
  const offCtx = off.getContext('2d', { willReadFrequently: true });
  if (!offCtx) return;

  // Draw rounded card surface
  offCtx.fillStyle = `rgba(${bg[0]}, ${bg[1]}, ${bg[2]}, ${bg[3] < 0.05 ? 0.92 : bg[3]})`;
  offCtx.beginPath();
  offCtx.roundRect(0, 0, offW, offH, radius * scale);
  offCtx.fill();

  // Subtle accent dot on the left (matching todo check circle)
  offCtx.fillStyle = `rgba(${accent[0]}, ${accent[1]}, ${accent[2]}, 0.72)`;
  offCtx.beginPath();
  offCtx.arc(14, offH / 2, 4.5, 0, Math.PI * 2);
  offCtx.fill();

  // Draw text silhouette so text pixels burst in contrasting ink color
  if (titleText) {
    offCtx.fillStyle = `rgba(${fg[0]}, ${fg[1]}, ${fg[2]}, 0.92)`;
    offCtx.font = `500 ${Math.max(8, Math.round(14 * scale))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    offCtx.textBaseline = 'middle';
    offCtx.fillText(titleText, 26, offH / 2, Math.max(20, offW - 36));
  }

  const img = offCtx.getImageData(0, 0, offW, offH).data;
  const particles: DustParticle[] = [];
  const step = offW * offH > 3200 ? 2 : 1;
  let seed = (Math.round(rect.top * 31 + rect.left * 17) ^ 0x5f3759df) >>> 0;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let py = 0; py < offH; py += step) {
    for (let px = 0; px < offW; px += step) {
      const idx = (py * offW + px) * 4;
      const a = img[idx + 3] / 255;
      if (a < 0.15) continue;
      // Thin out background particles slightly while keeping text/accent dense
      const isInk = Math.abs(img[idx] - bg[0]) + Math.abs(img[idx + 1] - bg[1]) > 42;
      if (!isInk && rand() > 0.42) continue;

      const nx = px / offW;
      const ny = py / offH;
      particles.push({
        x: rect.left + px / scale,
        y: rect.top + py / scale,
        r: img[idx],
        g: img[idx + 1],
        b: img[idx + 2],
        a,
        delay: nx * 0.28 + rand() * 0.12,
        vx: 42 + rand() * 95 + nx * 38,
        vy: -24 - rand() * 68 + (ny - 0.5) * 34,
        swirl: (rand() - 0.5) * 28,
        phase: rand() * Math.PI * 2,
        size: (isInk ? 1.8 : 1.5) + rand() * 1.4,
        life: 0.42 + rand() * 0.24,
      });
    }
  }

  if (particles.length === 0) return;

  const padX = 140;
  const padY = 90;
  const left = Math.max(0, Math.floor(rect.left - 24));
  const top = Math.max(0, Math.floor(rect.top - padY));
  const width = Math.min(window.innerWidth - left, Math.ceil(rect.width + padX + 24));
  const height = Math.min(window.innerHeight - top, Math.ceil(rect.height + padY * 1.6));
  if (width <= 0 || height <= 0) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.className = 'snap-dissolve-layer';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${width}px;height:${height}px;pointer-events:none;z-index:80;`;
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  ctx.scale(dpr, dpr);

  const start = performance.now();
  const totalDuration = 0.72;

  function frame(nowMs: number) {
    const elapsed = (nowMs - start) / 1000;
    if (elapsed >= totalDuration || !canvas.isConnected) {
      canvas.remove();
      return;
    }

    ctx!.clearRect(0, 0, width, height);

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const local = elapsed - p.delay;
      if (local <= 0) {
        // Not yet detonated: draw at original position
        ctx!.fillStyle = `rgba(${p.r},${p.g},${p.b},${p.a * 0.88})`;
        ctx!.fillRect(p.x - left, p.y - top, p.size, p.size);
        continue;
      }
      const progress = local / p.life;
      if (progress >= 1) continue;

      const easeOut = 1 - Math.pow(1 - progress, 2.2);
      const x = p.x - left + p.vx * easeOut + Math.sin(progress * 6 + p.phase) * p.swirl * progress;
      const y = p.y - top + p.vy * easeOut - 18 * progress * progress;
      // Subtle white flash right at liftoff (Telegram dust shimmer)
      const flash = Math.max(0, 1 - progress * 5.2) * 0.55;
      const r = Math.min(255, Math.round(p.r + (255 - p.r) * flash));
      const g = Math.min(255, Math.round(p.g + (255 - p.g) * flash));
      const b = Math.min(255, Math.round(p.b + (255 - p.b) * flash));
      const alpha = p.a * (1 - progress * progress);
      const s = p.size * (1 - progress * 0.45);

      ctx!.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
      ctx!.fillRect(x, y, s, s);
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
