import { useEffect, useRef, type ComponentPropsWithoutRef, type PointerEvent } from 'react';
import { Check } from 'lucide-react';
import { drawTrack, roundRect, scaleOptics } from '../../vendor/liquid-glass/controls/glass/draw';
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from '../../vendor/liquid-glass/controls/glass/physics';
import { useGlassCanvas } from '../../vendor/liquid-glass/controls/glass/useGlassCanvas';

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'role' | 'defaultChecked'> & { checked: boolean };

// Checkbox glass cap geometry (adapted from liquid-glass/controls/Checkbox.tsx, MIT).
const CHECK_BOX = 100;
const CHECK_PX = 22;
const CHECK_UNIT = CHECK_PX / CHECK_BOX;
const CHECK_MARGIN = { x: 26, top: 24, bottom: 64 };
const CHECK_CAP = 1.2;
const CHECK_REST_BEND = 0.55;
const CHECK_SWELL = 1.18;

export function Checkbox({ checked, ...props }: Props) {
 const pressed = useRef(false);
 const sim = useRef({ fill: { x: checked ? 1 : 0, v: 0 } as Spring, press: { x: 0, v: 0 } as Spring });
 const size = {
  width: (CHECK_BOX + CHECK_MARGIN.x * 2) * CHECK_UNIT,
  height: (CHECK_BOX + CHECK_MARGIN.top + CHECK_MARGIN.bottom) * CHECK_UNIT,
 };
 const { canvasRef, invalidate, ready } = useGlassCanvas({
  ...size,
  unit: CHECK_UNIT,
  cursorLight: true,
  step(dt, reduced) {
   const s = sim.current;
   if (reduced) {
    s.fill = { x: checked ? 1 : 0, v: 0 };
    s.press = { x: pressed.current ? 1 : 0, v: 0 };
    return false;
   }
   const a = stepSpring(s.fill, checked ? 1 : 0, 18, 1, dt);
   const b = stepSpring(s.press, pressed.current ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
   return a || b;
  },
  draw(bg, _fg, tokens, theme) {
   const s = sim.current;
   const x = CHECK_MARGIN.x * CHECK_UNIT;
   const y = CHECK_MARGIN.top * CHECK_UNIT;
   const radius = 32;
   const r = (radius / CHECK_BOX) * CHECK_PX;
   roundRect(bg, x, y, CHECK_PX, CHECK_PX, r);
   bg.fillStyle = tokens.well;
   bg.fill();
   bg.save();
   bg.lineWidth = 1.4;
   bg.strokeStyle = theme === 'dark' ? 'rgba(255,255,255,0.28)' : 'rgba(100,104,115,0.42)';
   bg.stroke();
   bg.restore();
   const p = saturate(s.fill.x);
   if (p > 0.01) {
    bg.save();
    bg.globalAlpha = p;
    roundRect(bg, x, y, CHECK_PX, CHECK_PX, r);
    bg.fillStyle = theme === 'dark' ? '#1672ec' : '#0a66dc';
    bg.fill();
    const cx = x + CHECK_PX / 2;
    const cy = y + CHECK_PX / 2;
    const pts = [[-0.27, 0.02], [-0.08, 0.2], [0.29, -0.2]].map(([px, py]) => [cx + px * CHECK_PX, cy + py * CHECK_PX]);
    const l1 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    const l2 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
    bg.strokeStyle = '#ffffff';
    bg.lineWidth = CHECK_PX * 0.13;
    bg.lineCap = 'round';
    bg.lineJoin = 'round';
    bg.setLineDash([l1 + l2, l1 + l2]);
    bg.lineDashOffset = (l1 + l2) * (1 - p);
    bg.beginPath();
    bg.moveTo(pts[0][0], pts[0][1]);
    bg.lineTo(pts[1][0], pts[1][1]);
    bg.lineTo(pts[2][0], pts[2][1]);
    bg.stroke();
    bg.restore();
   }
   const scaled = scaleOptics(sliderOptics, (CHECK_BOX * CHECK_CAP * CHECK_SWELL) / 120);
   const o = { ...scaled, restRefraction: scaled.refraction * CHECK_REST_BEND, cornerRadius: radius * CHECK_CAP * CHECK_SWELL };
   const lens = pressedLens(s.press.x, { w: CHECK_BOX * CHECK_CAP, h: CHECK_BOX * CHECK_CAP }, { w: CHECK_BOX * CHECK_CAP * CHECK_SWELL, h: CHECK_BOX * CHECK_CAP * CHECK_SWELL }, 0, o);
   lens.radius = radius * (lens.hy / (CHECK_BOX / 2));
   return { ...lens, x: CHECK_MARGIN.x + CHECK_BOX / 2, y: CHECK_MARGIN.top + CHECK_BOX / 2, stretchX: 1, stretchY: 1, shiftX: 0 };
  },
 });

 useEffect(() => { invalidate(); }, [checked, invalidate]);

 return <span className={'check-control' + (ready ? ' is-glass' : '')}>
  <input
   {...props}
   type="checkbox"
   checked={checked}
   data-glass-canvas={ready ? '' : undefined}
   onPointerDown={event => { pressed.current = true; invalidate(); props.onPointerDown?.(event); }}
   onPointerUp={event => { pressed.current = false; invalidate(); props.onPointerUp?.(event); }}
   onPointerLeave={event => { pressed.current = false; invalidate(); props.onPointerLeave?.(event); }}
   onPointerCancel={event => { pressed.current = false; invalidate(); props.onPointerCancel?.(event); }}
  />
  <Check size={16} strokeWidth={3} aria-hidden="true"/>
  <canvas
   ref={canvasRef}
   aria-hidden="true"
   className="glass-control-canvas"
   style={{ left: -CHECK_MARGIN.x * CHECK_UNIT, top: -CHECK_MARGIN.top * CHECK_UNIT, ...size }}
  />
 </span>;
}

// Switch glass track & refracting knob (adapted from liquid-glass/controls/Switch.tsx, MIT).
const flick = { speed: 0.11, window: 80 };
const SW_TRACK = { w: 99, h: 60 };
const SW_KNOB = { w: 54, h: 51 };
const SW_PAD = (SW_TRACK.h - SW_KNOB.h) / 2;
const SW_TRAVEL = SW_TRACK.w - SW_KNOB.w - SW_PAD * 2;
const SW_MARGIN = { x: 46, top: 36, bottom: 88 };
const SW_UNIT = 31 / SW_TRACK.h;
const SW_LENS_SCALE = 1.48;

export function Switch({ checked, ...props }: Props) {
 const drag = useRef<{ id: number; x: number; travel: number; moved: boolean; trail: { x: number; t: number }[] } | null>(null);
 const skip = useRef(false);
 const sim = useRef({
  pos: { x: checked ? 1 : 0, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  pressed: false,
  dragPos: null as number | null,
 });
 const size = {
  width: (SW_TRACK.w + SW_MARGIN.x * 2) * SW_UNIT,
  height: (SW_TRACK.h + SW_MARGIN.top + SW_MARGIN.bottom) * SW_UNIT,
 };
 const { canvasRef, invalidate, ready } = useGlassCanvas({
  ...size,
  unit: SW_UNIT,
  cursorLight: true,
  step(dt, reduced) {
   const s = sim.current;
   const target = s.dragPos ?? (checked ? 1 : 0);
   if (reduced) {
    s.pos = { x: target, v: 0 };
    s.press = { x: s.pressed ? 1 : 0, v: 0 };
    return false;
   }
   const travelling = s.dragPos === null && Math.abs(s.pos.x - target) > 0.08;
   const a = s.dragPos !== null ? stepSpring(s.pos, target, 40, 1, dt) : stepSpring(s.pos, target, 15, 0.7, dt);
   const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
   return a || b;
  },
  draw(bg, _fg, tokens, theme) {
   const s = sim.current;
   drawTrack(bg, {
    x: SW_MARGIN.x * SW_UNIT,
    y: (SW_MARGIN.top + SW_TRACK.h / 2) * SW_UNIT,
    length: SW_TRACK.w * SW_UNIT,
    height: SW_TRACK.h * SW_UNIT,
    fillEnd: (SW_MARGIN.x + SW_TRACK.w) * SW_UNIT,
    track: tokens.track,
    accent: theme === 'dark' ? '#30d158' : '#2fb350',
    fillOpacity: saturate(s.pos.x),
   });
   const k = (SW_KNOB.h * SW_LENS_SCALE) / 120;
   const o = { ...scaleOptics(sliderOptics, k), refraction: 26, cornerRadius: 999 };
   const lens = pressedLens(s.press.x, SW_KNOB, { w: SW_KNOB.w * SW_LENS_SCALE, h: SW_KNOB.h * SW_LENS_SCALE }, 1, o);
   return {
    ...lens,
    x: SW_MARGIN.x + SW_PAD + SW_KNOB.w / 2 + s.pos.x * SW_TRAVEL,
    y: SW_MARGIN.top + SW_TRACK.h / 2,
    stretchX: 1,
    stretchY: 1,
    shiftX: 0,
    frostCenter: '#ffffff',
    frostEdge: '#e9ebef',
   };
  },
 });

 useEffect(() => { invalidate(); }, [checked, invalidate]);

 function end(event: PointerEvent<HTMLInputElement>) {
  const d = drag.current;
  if (!d || d.id !== event.pointerId) return;
  drag.current = null;
  sim.current.pressed = false;
  sim.current.dragPos = null;
  invalidate();
  const input = event.currentTarget;
  input.style.removeProperty('--position');
  input.removeAttribute('data-dragging');
  if (!d.moved || event.type !== 'pointerup') return;
  const first = d.trail[0], span = event.timeStamp - first.t;
  const speed = span > 0 && span <= flick.window * 2 ? (event.clientX - first.x) / span : 0;
  const next = Math.abs(speed) >= flick.speed ? speed > 0 : Number(checked) + (event.clientX - d.x) / d.travel > 0.5;
  // The captured pointer also produces a native click. Suppress it only for a drag back to the same state.
  skip.current = next === checked;
 }

 return <span className={'switch-wrap' + (ready ? ' is-glass' : '')}>
  <input
   {...props}
   className="switch-control"
   type="checkbox"
   role="switch"
   checked={checked}
   data-glass-canvas={ready ? '' : undefined}
   onPointerDown={event => {
    if (event.button !== 0 || drag.current || event.currentTarget.matches(':disabled')) return;
    skip.current = false;
    sim.current.pressed = true;
    invalidate();
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    drag.current = {
     id: event.pointerId,
     x: event.clientX,
     travel: el.offsetWidth - el.offsetHeight,
     moved: false,
     trail: [{ x: event.clientX, t: event.timeStamp }],
    };
   }}
   onPointerMove={event => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const dx = event.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    d.trail.push({ x: event.clientX, t: event.timeStamp });
    while (d.trail.length > 2 && event.timeStamp - d.trail[0].t > flick.window) d.trail.shift();
    const ratio = saturate(Number(checked) + dx / Math.max(1, d.travel));
    sim.current.dragPos = ratio;
    invalidate();
    event.currentTarget.dataset.dragging = '';
    event.currentTarget.style.setProperty('--position', ratio * d.travel + 'px');
   }}
   onPointerUp={end}
   onPointerCancel={end}
   onLostPointerCapture={end}
   onChange={event => {
    if (!event.nativeEvent.defaultPrevented) props.onChange?.(event);
   }}
   onClick={event => {
    if (skip.current && event.detail) event.preventDefault();
    skip.current = false;
    props.onClick?.(event);
   }}
  />
  <canvas
   ref={canvasRef}
   aria-hidden="true"
   className="glass-control-canvas"
   style={{ left: -SW_MARGIN.x * SW_UNIT, top: -SW_MARGIN.top * SW_UNIT, ...size }}
  />
 </span>;
}
