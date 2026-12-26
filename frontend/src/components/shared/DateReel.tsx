// Drum projection, flick and edge resistance adapted from liquid-glass/glass-date-reel.tsx.
// MIT, see public/liquid-glass-LICENSE.txt. Daywheel owns the ISO draft and form validation.
import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent } from 'react';
import { rubberBand, stepSpring } from './glassMotion';
import { motionAllowed } from './motion';

export type DateMode = 'month' | 'date' | 'datetime-local' | 'time';
const units = ['年', '月', '日', '时', '分', '秒'];
const fields = ['year', 'month', 'day', 'hour', 'minute', 'second'];
const row = 36, angle = Math.PI / 9, radius = 3.36 * row, stride = 42, friction = 3;
const slots = Array.from({ length: 11 }, (_, i) => i - 5);
const mod = (x: number, n: number) => ((x % n) + n) % n;
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
// Date.UTC interprets 0..99 as 1900..1999. Gregorian leap years repeat every 400 years.
const daysIn = (year: number, month: number) => new Date(Date.UTC(year + 400, month, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, '0');

type ColumnProps = {
 index: number; order: number; value: number; min: number; max: number; cyclic: boolean;
 onChange: (next: number) => void;
};

function Column({ index, order, value, min, max, cyclic, onChange }: ColumnProps) {
 const node = useRef<HTMLDivElement>(null);
 const motion = useRef({ x: value, v: 0, target: value, raf: 0, intro: false });
 const mounted = useRef(false);
 const drag = useRef<{ id: number; y: number; x: number; moved: boolean; samples: { t: number; y: number }[] } | null>(null);
 const remainder = useRef({ t: 0, dy: 0 });
 const count = max - min + 1;
 const normalize = (n: number) => cyclic ? min + mod(n - min, count) : clamp(n, min, max);
 const label = (n: number) => index === 0 ? String(n).padStart(4, '0') : index < 3 ? n + units[index] : pad(n);

 function draw() {
  const x = motion.current.x;
  const base = Math.round(x);
  for (const k of slots) {
   const i = base + k, theta = (i - x) * angle;
   const visible = Math.abs(theta) < Math.PI / 2 && (cyclic || (i >= min && i <= max));
   const item = node.current!.children[mod(i, slots.length)] as HTMLElement;
   if (item.hidden === visible) item.hidden = !visible;
   if (!visible) continue;
   const text = label(normalize(i));
   if (item.textContent !== text) item.textContent = text;
   const cos = Math.cos(theta), p = 4 / (5 - cos);
   item.style.transform = `translate3d(0,${radius * Math.sin(theta)}px,0) scale(${p},${p * cos})`;
   item.style.opacity = String(Math.pow(cos, 1.5) * (k === 0 ? 1 : 0.53));
  }
 }

 function settle(target: number, spring = { omega: 22, zeta: 1.04 }, delay = 0) {
  const s = motion.current;
  cancelAnimationFrame(s.raf);
  s.target = target;
  if (!motionAllowed()) { s.x = target; s.v = 0; s.intro = false; draw(); return; }
  let last = performance.now();
  let wait = delay;
  const frame = (now: number) => {
   const dt = clamp((now - last) / 1000, 0, 0.05);
   last = now;
   if (wait > 0) {
    wait -= dt;
    s.raf = requestAnimationFrame(frame);
    return;
   }
   // Integrate relative to the target so years and seconds settle to the same precision.
   s.x -= target;
   const moving = stepSpring(s, 0, spring, dt);
   s.x += target;
   draw();
   if (moving) s.raf = requestAnimationFrame(frame);
   else s.intro = false;
  };
  s.raf = requestAnimationFrame(frame);
 }

 function land(at: number) {
  motion.current.intro = false;
  const target = cyclic ? Math.round(at) : clamp(Math.round(at), min, max);
  settle(target);
  onChange(normalize(target));
 }

 useLayoutEffect(() => {
  const s = motion.current;
  if (drag.current) return;
  cancelAnimationFrame(s.raf);
  if (!mounted.current) {
   mounted.current = true;
   if (motionAllowed()) {
    // Staggered drum intro from liquid-glass/glass-date-reel.tsx (DATE_REEL).
    const span = 5 + order;
    const startAt = cyclic ? value - span : clamp(value - span, min, max);
    if (startAt !== value) {
     s.x = startAt;
     s.v = 0;
     s.target = value;
     s.intro = true;
     draw();
     settle(value, { omega: 17.5, zeta: 1.04 }, order * 0.07 + 0.08);
     return;
    }
   }
  }
  const diff = value - normalize(s.target);
  const next = cyclic ? s.target + (Math.abs(diff) > count / 2 ? diff - Math.sign(diff) * count : diff) : value;
  draw();
  if (s.x !== next || s.target !== next) settle(next);
 }, [value, min, max, cyclic]);

 useLayoutEffect(() => {
  const s = motion.current;
  return () => cancelAnimationFrame(s.raf);
 }, []);

 useLayoutEffect(() => {
  const el = node.current!;
  function wheel(event: WheelEvent) {
   if (event.ctrlKey) return;
   event.preventDefault();
   if (drag.current) return;
   const accum = remainder.current;
   if (event.timeStamp - accum.t > 160 || accum.dy * event.deltaY < 0) accum.dy = 0;
   accum.t = event.timeStamp;
   accum.dy += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1);
   const steps = Math.trunc(accum.dy / 48);
   accum.dy -= steps * 48;
   if (steps) land(motion.current.target + steps);
  }
  el.addEventListener('wheel', wheel, { passive: false });
  return () => el.removeEventListener('wheel', wheel);
 });

 function release(event: PointerEvent<HTMLDivElement>) {
  const d = drag.current;
  if (!d || d.id !== event.pointerId) return;
  drag.current = null;
  const s = motion.current;
  if (event.type !== 'pointerup') { settle(s.target); return; }
  if (!d.moved) {
   const rect = event.currentTarget.getBoundingClientRect();
   const y = (event.clientY - rect.top - rect.height / 2) / radius;
   const base = s.intro ? s.target : s.x;
   land(base + Math.asin(clamp(y, -1, 1)) / angle);
   return;
  }
  const recent = d.samples.filter(sample => event.timeStamp - sample.t <= 60);
  if (recent.length > 1) {
   const first = recent[0], last = recent[recent.length - 1];
   s.v = clamp((first.y - last.y) * 1000 / (stride * Math.max(5, last.t - first.t)), -36, 36);
  }
  land(s.x + s.v / friction);
 }

 return <div ref={node} role="spinbutton" tabIndex={0} data-reel={fields[index]} style={{ '--reel-order': order } as CSSProperties} aria-label={units[index]}
  aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={value + units[index]}
  onKeyDown={event => {
   const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[event.key];
   if (!by && event.key !== 'Home' && event.key !== 'End') return;
   event.preventDefault();
   land(by ? motion.current.target + by : event.key === 'Home' ? min : max);
  }}
  onPointerDown={event => {
   if (event.button !== 0 || drag.current) return;
   event.preventDefault();
   event.currentTarget.focus({ preventScroll: true });
   event.currentTarget.setPointerCapture(event.pointerId);
   const s = motion.current;
   cancelAnimationFrame(s.raf);
   s.v = 0;
   drag.current = { id: event.pointerId, y: event.clientY, x: s.x, moved: false, samples: [{ t: event.timeStamp, y: event.clientY }] };
  }}
  onPointerMove={event => {
   const d = drag.current;
   if (!d || d.id !== event.pointerId) return;
   const dy = d.y - event.clientY;
   if (Math.abs(dy) >= 4) d.moved = true;
   d.samples.push({ t: event.timeStamp, y: event.clientY });
   if (d.samples.length > 8) d.samples.shift();
   const raw = d.x + dy / stride, edge = clamp(raw, min, max);
   motion.current.x = cyclic ? raw : edge + rubberBand(raw - edge, 3, 0.5);
   draw();
  }} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
  {slots.map(k => <span key={k} aria-hidden="true"/>)}
 </div>;
}

type ReelProps = {
 type: DateMode; value: string; min: string; max: string; seconds: boolean; onChange: (iso: string) => void;
};

export default function DateReel({ type, value, min, max, seconds, onChange }: ReelProps) {
 const start = type === 'time' ? 3 : 0;
 const end = type === 'month' ? 2 : type === 'date' ? 3 : seconds ? 6 : 5;
 const parse = (iso: string) => [...Array(start), ...iso.split(/[-T:]/).map(Number)];
 const parts = parse(value), low = min ? parse(min) : [], high = max ? parse(max) : [];
 const lower = [1, 1, 1, 0, 0, 0], upper = [9999, 12, start === 0 ? daysIn(parts[0], parts[1]) : 31, 23, 59, 59];
 const matches = (bound: number[], index: number) => parts.slice(start, index).every((n, i) => n === bound[start + i]);
 function change(index: number, next: number) {
  const updated = [...parts];
  updated[index] = next;
  if (start === 0 && end >= 3) updated[2] = Math.min(updated[2], daysIn(updated[0], updated[1]));
  const date = [String(updated[0]).padStart(4, '0'), pad(updated[1]), pad(updated[2])].slice(0, end).join('-');
  const time = updated.slice(3, end).map(pad).join(':');
  onChange(type === 'time' ? time : type === 'datetime-local' ? date + 'T' + time : date);
 }
 return <div className="date-reel" role="group" aria-label="滚轮选择">
  {fields.map((name, i) => {
   if (i < start || i >= end) return null;
   const first = matches(low, i) ? low[i] ?? lower[i] : lower[i];
   const last = matches(high, i) ? high[i] ?? upper[i] : upper[i];
   return <Column key={name} index={i} order={i - start} value={parts[i]} min={first} max={last}
    cyclic={i !== 0 && first === lower[i] && last === upper[i]} onChange={next => change(i, next)}/>;
  })}
 </div>;
}
