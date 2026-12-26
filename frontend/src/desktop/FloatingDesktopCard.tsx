import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { Bug, GripHorizontal, GripVertical, Minimize2, MoveUpRight } from 'lucide-react';
import type { DesktopBridge } from './desktopBridge';
import { cardReducer, cardVisual, createCardModel, hotzoneRect, isCapsule, nearestEdge, HIDE_DELAY, MAGNET_DISTANCE, DETACH_THRESHOLD, type CardEvent, type CardModel, type Rect } from './floatingCardModel';
import { createLiquidDockRenderer } from './liquidDockRenderer';
import { motionAllowed } from '../components/shared/motion';
import './floating-card.css';

const contains = (rect: Rect, point: { x: number; y: number }) => point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
const browserViewport = () => ({ width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) });

const clampUnit = (value: number) => Math.max(0, Math.min(1, value));
const visualTarget = (model: CardModel) => {
 const rect = cardVisual(model);
 const capsule = isCapsule(model);
 const pull = model.drag?.edge && model.state.startsWith('DOCKED')
  ? Math.max(0, model.drag.edge === 'left' ? model.drag.current.x - model.drag.start.x
   : model.drag.edge === 'right' ? model.drag.start.x - model.drag.current.x
   : model.drag.edge === 'top' ? model.drag.current.y - model.drag.start.y
   : model.drag.start.y - model.drag.current.y)
  : 0;
 const pullProgress = clampUnit(pull / DETACH_THRESHOLD);
 const dockedK = MAGNET_DISTANCE * .62;
 return { ...rect, open: capsule ? 0 : 1,
  radius: capsule ? model.edge ? 13 + 5 * clampUnit((pullProgress - .35) / .65) : 18 : 24,
  liquid: model.state === 'MAGNETIC_PREVIEW' || capsule || pull > 0 ? 1 : 0,
  smoothK: model.state === 'MAGNETIC_PREVIEW' ? MAGNET_DISTANCE
   : model.edge ? dockedK + (MAGNET_DISTANCE * 1.06 - dockedK) * clampUnit(pullProgress * 1.35) : 0 };
};

/**
 * One controller owns pointer capture, the hide timer and animation. The WebGL material
 * and sharp content layer consume the same animated rect as separate sibling layers.
 * Native Windows uses this same viewport FSM and routes native mouse input only to visible UI.
 */
export default function FloatingDesktopCard({ bridge, enabled, opacity, faded = false, onError, children }: {
 bridge: DesktopBridge; enabled: boolean; opacity: number; faded?: boolean; onError: (message: string) => void; children: ReactNode;
}) {
 const [model, setModel] = useState(() => {
  const viewport = browserViewport();
  const width = viewport.width <= 420 ? viewport.width : 340, height = viewport.height <= 700 ? viewport.height : 540;
  return createCardModel(viewport, { x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height });
 });
 const current = useRef(model);
 const dispatch = useCallback((event: CardEvent) => {
  const next = cardReducer(current.current, event);
  current.current = next; setModel(next);
 }, []);
 const [visual, setVisual] = useState(() => visualTarget(model));
 const rendered = useRef(visual);
 const springVelocity = useRef({ x: 0, y: 0, width: 0, height: 0, open: 0, radius: 0, liquid: 0, smoothK: 0 });
 const fluidCanvas = useRef<HTMLCanvasElement>(null);
 const fluidRenderer = useRef<ReturnType<typeof createLiquidDockRenderer> | undefined>(undefined);
 const [webglActive, setWebglActive] = useState(false);
 const [nativeReady, setNativeReady] = useState(!bridge.isNative);
 const [backdropUrl, setBackdropUrl] = useState('');
 const [backdropInfo, setBackdropInfo] = useState('waiting');
 const backdropTarget = useRef({ rect: visual, active: true });
 backdropTarget.current = { rect: visual, active: visual.open > .02 && model.state !== 'DOCKED_AUTO_HIDDEN' && !faded && nativeReady };
 useEffect(() => {
  if (!bridge.isNative || !nativeReady) return;
  let disposed = false, timer = 0, url = '', failed = false;
  const capture = async () => {
   try {
    if (backdropTarget.current.active) {
     const r = backdropTarget.current.rect;
     const frame = await bridge.captureCardBackdrop({ x: r.x - 32, y: r.y - 32, width: r.width + 64, height: r.height + 64 }, !url);
     if (disposed) return;
     setBackdropInfo(`frame ${frame.byteLength} bytes`);
     if (frame.byteLength) {
      const next = URL.createObjectURL(new Blob([frame], { type: 'image/bmp' }));
      if (url) URL.revokeObjectURL(url);
      url = next; setBackdropUrl(next);
     }
    }
    failed = false;
   } catch (error) { if (!disposed && !failed) { failed = true; onError((error as Error).message); } }
   if (!disposed) timer = window.setTimeout(capture, 120);
  };
  void capture();
  return () => { disposed = true; clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
 }, [bridge, nativeReady, onError]);
 const [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false), [debug, setDebug] = useState(false);
 const content = useRef<HTMLDivElement>(null);
 const pointer = useRef({ x: -1, y: -1 });
 const frame = useRef(0);

 useEffect(() => {
  // A passthrough window may not receive the first DOM pointerenter until the
  // pointer moves again. Native hit transitions reveal the 10px strip immediately.
  if (!bridge.isNative) return;
  let disposed = false;
  let stop: (() => void) | undefined;
  void bridge.listen('daywheel://card-pointer', point => {
   const latest = current.current;
   setHovered(point.inside && contains(cardVisual(latest), point));
   if (enabled && latest.state === 'DOCKED_AUTO_HIDDEN' && point.inside && contains(hotzoneRect(latest), point)) {
    setHovered(true); dispatch({ type: 'REVEAL' });
   }
  }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(error => onError(error.message));
  return () => { disposed = true; stop?.(); };
 }, [bridge, dispatch, enabled, onError]);

 useEffect(() => {
  let disposed = false, polling = false;
  const initialize = async () => {
   if (!bridge.isNative) return;
   try {
    const geometry = await bridge.initializeCardSurface();
    if (disposed) return;
    const initial = createCardModel(geometry.viewport, geometry.card);
    current.current = initial; setModel(initial); rendered.current = visualTarget(initial); setVisual(rendered.current); setNativeReady(true);
   } catch (error) { if (!disposed) onError((error as Error).message); }
  };
  void initialize();
  const resize = () => { if (!bridge.isNative) dispatch({ type: 'RESIZE', viewport: browserViewport() }); };
  window.addEventListener('resize', resize);
  // Monitor work-area/DPI changes do not necessarily generate a DOM resize event.
  const timer = bridge.isNative ? window.setInterval(async () => {
   if (polling || disposed) return;
   polling = true;
   try {
    const viewport = await bridge.refreshCardViewport();
    if (!disposed && (viewport.width !== current.current.viewport.width || viewport.height !== current.current.viewport.height)) dispatch({ type: 'RESIZE', viewport });
   } catch (error) { if (!disposed) onError((error as Error).message); }
   finally { polling = false; }
  }, 1000) : undefined;
  return () => { disposed = true; clearInterval(timer); window.removeEventListener('resize', resize); };
 }, [bridge, dispatch, onError]);

 useEffect(() => {
  const target = visualTarget(model);
  let last = performance.now();
  const animate = (now: number) => {
   // Direct manipulation follows the pointer; release and docking settle with a damped spring.
   const elasticDetach = !!model.drag && model.drag.initialState.startsWith('DOCKED') && model.drag.state === 'FLOATING';
   const immediate = !motionAllowed() || (!!model.drag && !isCapsule(model) && !elasticDetach);
   const dt = Math.min(48, now - last) / 1000;
   last = now;
   const prev = rendered.current;
   const next = { ...prev };
   let done = true;
   const keys = ['x', 'y', 'width', 'height', 'open', 'radius', 'liquid', 'smoothK'] as const;
   if (immediate) {
    for (const key of keys) {
     next[key] = target[key];
     springVelocity.current[key] = 0;
    }
   } else {
    // Substeps keep the spring stable across slow frames and high-refresh displays.
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const step = dt / steps;
    for (let i = 0; i < steps; i++) for (const key of keys) {
     const velocity = springVelocity.current[key];
     const acceleration = 360 * (target[key] - next[key]) - 27 * velocity;
     const nextVelocity = velocity + acceleration * step;
     next[key] += nextVelocity * step;
     springVelocity.current[key] = nextVelocity;
    }
    for (const key of keys) {
     const unit = key === 'open' || key === 'liquid';
     if (Math.abs(next[key] - target[key]) < (unit ? .002 : .12) && Math.abs(springVelocity.current[key]) < (unit ? .02 : .8)) {
      next[key] = target[key];
      springVelocity.current[key] = 0;
     } else done = false;
    }
   }
   rendered.current = done ? target : next; setVisual(rendered.current);
   if (!done) frame.current = requestAnimationFrame(animate);
  };
  frame.current = requestAnimationFrame(animate);
  return () => cancelAnimationFrame(frame.current);
 }, [model]);

 useEffect(() => {
  if (enabled && model.state === 'DOCKED_EXPANDED' && !model.drag && !hovered && !focused) {
   const timer = setTimeout(() => dispatch({ type: 'HIDE' }), HIDE_DELAY);
   return () => clearTimeout(timer);
  }
 }, [dispatch, enabled, model.state, model.drag, hovered, focused]);

 useEffect(() => {
  const move = (event: PointerEvent) => {
   pointer.current = { x: event.clientX, y: event.clientY };
   dispatch({ type: 'MOVE', point: pointer.current, pointerId: event.pointerId, time: performance.now() });
  };
  const finish = (event: PointerEvent) => {
   const dragging = current.current.drag;
   if (!dragging || dragging.pointerId !== event.pointerId) return;
   if (event.type === 'pointerup') {
    const time = performance.now();
    dispatch({ type: 'MOVE', point: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, time });
    dispatch({ type: 'END', pointerId: event.pointerId, time });
   } else dispatch({ type: 'CANCEL', pointerId: event.pointerId });
   setHovered(contains(cardVisual(current.current), { x: event.clientX, y: event.clientY }));
   if (bridge.isNative) void bridge.saveCardPosition(current.current.rect).catch(error => onError(error.message));
  };
  const cancel = () => { dispatch({ type: 'CANCEL' }); setHovered(false); setFocused(false); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  window.addEventListener('blur', cancel);
  return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish); window.removeEventListener('blur', cancel); };
 }, [bridge, dispatch, onError]);

 useEffect(() => { if (!enabled) { dispatch({ type: 'CANCEL' }); dispatch({ type: 'REVEAL' }); } }, [dispatch, enabled]);

 const hidden = model.state === 'DOCKED_AUTO_HIDDEN', collapsed = isCapsule(model);
 const hotzone = hotzoneRect(model);
 const debugWidth = debug ? 310 : 34, debugHeight = debug ? 154 : 30;
 const debugX = Math.max(0, model.viewport.width - debugWidth - 8);
 const debugBelowCardHeader = visual.y < debugHeight + 8
  && visual.y + visual.height > 8 && visual.x + visual.width > debugX;
 const debugY = debugBelowCardHeader ? Math.max(8, model.viewport.height - debugHeight - 8) : 8;
 // IPC is serialized and coalesced: slow native calls cannot replay stale animation frames.
 const nativePending = useRef<{ regions: Rect[]; dragging: boolean } | null>(null), nativeBusy = useRef(false);
 useEffect(() => {
  if (!bridge.isNative || !nativeReady) return;
  const pad = 3;
  const cardRegion = { x: visual.x - pad, y: visual.y - pad, width: visual.width + 2 * pad, height: visual.height + 2 * pad };
  const regions = [cardRegion, ...(hidden ? [hotzone] : []), { x: debugX, y: debugY, width: debugWidth, height: debugHeight }];
  const edge = model.edge;
  if (visual.liquid > .01 && edge && visual.smoothK > 1) {
   // Only bridge across gaps the SDF can actually span; the rest of the desktop remains clickable.
   const gap = edge === 'left' ? visual.x : edge === 'right' ? model.viewport.width - visual.x - visual.width
    : edge === 'top' ? visual.y : model.viewport.height - visual.y - visual.height;
   if (gap <= visual.smoothK / 2) {
    const span = Math.max(0, gap) + visual.smoothK / 4 + pad;
    const edgeWidth = Math.min(visual.width + 2 * pad, Math.max(8, visual.width * .36 + visual.smoothK));
    const edgeHeight = Math.min(visual.height + 2 * pad, Math.max(8, visual.height * .36 + visual.smoothK));
    regions.push(edge === 'left' || edge === 'right'
     ? { x: edge === 'left' ? 0 : model.viewport.width - span, y: visual.y + (visual.height - edgeHeight) / 2, width: span, height: edgeHeight }
     : { x: visual.x + (visual.width - edgeWidth) / 2, y: edge === 'top' ? 0 : model.viewport.height - span, width: edgeWidth, height: span });
   }
  }
  nativePending.current = { regions, dragging: !!model.drag };
  const flush = async () => {
   if (nativeBusy.current) return;
   nativeBusy.current = true;
   try {
    while (nativePending.current) {
     const next = nativePending.current; nativePending.current = null;
     await bridge.setCardRegions(next.regions, next.dragging);
    }
   } catch (error) { nativePending.current = null; onError((error as Error).message); }
   finally { nativeBusy.current = false; }
  };
  void flush();
 }, [bridge, debugX, debugY, debugWidth, debugHeight, hidden, hotzone.x, hotzone.y, hotzone.width, hotzone.height, model.edge, model.state, !!model.drag, model.viewport.width, model.viewport.height, nativeReady, onError, visual]);

 const begin = (event: ReactPointerEvent<HTMLElement>) => {
  if (!enabled || event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  pointer.current = { x: event.clientX, y: event.clientY };
  dispatch({ type: 'BEGIN', point: pointer.current, pointerId: event.pointerId, time: performance.now() });
 };
 const nearest = nearestEdge(model.rect, model.viewport, model.edge);
 const side = model.edge === 'left' || model.edge === 'right';
 const { x, y, width: w, height: h } = visual;
 const open = clampUnit(visual.open);
 const panelAlpha = Math.min(1, open * 4.2);
 const capsuleAlpha = Math.max(0, 1 - open * 3.8);
 const liquid = clampUnit(visual.liquid) * (capsuleAlpha + (1 - capsuleAlpha) * opacity);
 const contentAlpha = clampUnit((open - .14) / .42);
 const radius = Math.max(0, visual.radius + Math.sin(open * Math.PI) * 14);
 const rectStyle = { left: x, top: y, width: w, height: h, borderRadius: radius };
 const panelTint = 'color-mix(in srgb, var(--bg) ' + opacity * 100 + '%, transparent)';
 const tint = 'color-mix(in srgb, var(--text) ' + capsuleAlpha * 100 + '%, var(--bg))';
 const separation = model.edge ? nearestEdge(visual, model.viewport, model.edge).distances[model.edge] : Infinity;
 const bridgeSpan = separation < visual.smoothK / 2 ? Math.max(0, separation) + visual.smoothK / 3 : 0;
 // The floating window needs no full-screen GPU buffer. Start it on demand
 // during an idle frame, with the existing SVG handling the first drag.
 const needsFluid = !!model.drag || liquid > .001;
 useEffect(() => {
  if (!needsFluid || fluidRenderer.current !== undefined) return;
  const start = () => {
   if (!fluidCanvas.current) return;
   fluidRenderer.current = createLiquidDockRenderer(fluidCanvas.current);
   setWebglActive(!!fluidRenderer.current);
  };
  if (typeof requestIdleCallback === 'function') {
   const id = requestIdleCallback(start);
   return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(start, 0);
  return () => clearTimeout(timer);
 }, [needsFluid]);
 useEffect(() => () => { fluidRenderer.current?.dispose(); fluidRenderer.current = undefined; }, []);
 useLayoutEffect(() => {
  const renderer = fluidRenderer.current;
  if (!renderer || liquid <= .001) return;
  renderer.render(visual, model.viewport, liquid, radius, visual.smoothK, capsuleAlpha);
 }, [visual, model.viewport, liquid, radius, capsuleAlpha, webglActive]);
 return <div className="floating-desktop" data-card-state={model.state} data-card-edge={model.edge ?? 'none'} data-card-dragging={!!model.drag} style={{ visibility: nativeReady ? 'visible' : 'hidden' }}>
  <canvas ref={fluidCanvas} className="card-fluid-layer card-sdf-canvas" aria-hidden="true" style={{ opacity: faded ? .08 : 1, visibility: webglActive && liquid > .001 ? 'visible' : 'hidden' }}/>
  {!webglActive && liquid > .001 && <svg className="card-fluid-layer" width={model.viewport.width} height={model.viewport.height} aria-hidden="true" style={{ opacity: liquid * (faded ? .08 : 1), fill: tint }}>
   <defs><filter id="gooey-edge" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
    <feGaussianBlur stdDeviation="3" result="blur"/>
    <feColorMatrix in="blur" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9"/>
   </filter></defs>
   <g filter={bridgeSpan > 0 ? 'url(#gooey-edge)' : undefined}>
    <rect x={x} y={y} width={w} height={h} rx={radius}/>
    {bridgeSpan > 0 && <rect
     x={side ? model.edge === 'left' ? -6 : model.viewport.width - bridgeSpan : x + w * .22}
     y={side ? y + h * .22 : model.edge === 'top' ? -6 : model.viewport.height - bridgeSpan}
     width={side ? bridgeSpan + 6 : w * .56} height={side ? h * .56 : bridgeSpan + 6} rx={5}/>}
   </g>
  </svg>}
  {panelAlpha > 0 && <div className={'card-frost-layer' + (bridge.isNative ? ' is-native' : '')} aria-hidden="true"
   style={{ ...rectStyle, backgroundColor: panelTint, opacity: panelAlpha * (faded ? .08 : 1) }}>
   {bridge.isNative && backdropUrl && <img className="card-live-backdrop" src={backdropUrl} alt="" style={{ width: w + 64, height: h + 64 }}
    onLoad={e => setBackdropInfo(`decoded ${e.currentTarget.naturalWidth}x${e.currentTarget.naturalHeight}`)} onError={() => setBackdropInfo('image decode failed')}/>}
  </div>}
  <div ref={content} className="card-content-layer" style={{ ...rectStyle, opacity: contentAlpha }} inert={hidden || collapsed || open < .72} aria-hidden={hidden || collapsed || open < .72 || undefined}
   onPointerDown={event => {
    const target = event.target as HTMLElement;
    if (target.closest('button, input, textarea, select, a, [role=tab], svg')) return;
    if (target.closest('.desktop-drag-handle') || target.classList.contains('desktop-app')) begin(event);
   }}
   onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
   onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
   onLostPointerCapture={event => { if (current.current.drag?.pointerId === event.pointerId) dispatch({ type: 'CANCEL', pointerId: event.pointerId }); }}>
   {children}
   {model.state === 'DOCKED_EXPANDED' && enabled && <button className="card-collapse-button" aria-label="收起为胶囊" title="收起为胶囊"
    onClick={() => { setFocused(false); dispatch({ type: 'COLLAPSE' }); }}><Minimize2 size={14}/></button>}
  </div>
  {(collapsed || capsuleAlpha > .01) && <button className={'card-collapsed-handle' + (side ? ' is-vertical' : '')} style={{ ...rectStyle, opacity: capsuleAlpha }} inert={!collapsed || !enabled} aria-label="展开 Daywheel 悬浮卡片" title="点击展开，或向屏幕内侧拖动" onPointerDown={begin}
   onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
   onKeyDown={event => { if (event.key === 'Escape') dispatch({ type: 'DETACH' }); }}
   onClick={event => { if (event.detail === 0) { setHovered(true); dispatch({ type: 'EXPAND' }); } }}>
   {side ? <GripVertical size={18}/> : <GripHorizontal size={18}/>}
  </button>}
  {hidden && <button className="card-edge-hotzone" style={{ left: hotzone.x, top: hotzone.y, width: hotzone.width, height: hotzone.height }} aria-label="显示 Daywheel 悬浮卡片" onPointerEnter={() => { setHovered(true); dispatch({ type: 'REVEAL' }); }} onFocus={() => dispatch({ type: 'REVEAL' })} onClick={() => dispatch({ type: 'REVEAL' })}/>}
  <aside className="card-debug" style={{ top: debugY }} aria-label="悬浮卡片调试">
   <button className="card-debug-toggle" title={`磨砂背景：${backdropInfo}`} aria-label="切换悬浮卡片状态条" aria-expanded={debug} onClick={() => setDebug(value => !value)}><Bug size={16}/></button>
   {debug && <div className="card-debug-details"><output>{model.state}</output><span>最近边缘 {nearest.distance.toFixed(1)} px · 吸附 {model.edge ?? '无'}</span><span>左 {nearest.distances.left.toFixed(0)} / 右 {nearest.distances.right.toFixed(0)} / 上 {nearest.distances.top.toFixed(0)} / 下 {nearest.distances.bottom.toFixed(0)}</span><button onClick={() => dispatch({ type: 'DETACH' })}><MoveUpRight size={13}/>恢复自由悬浮</button></div>}
  </aside>
 </div>;
}
