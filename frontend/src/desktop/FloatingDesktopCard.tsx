import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { Bug, GripHorizontal, GripVertical, MoveUpRight } from 'lucide-react';
import type { DesktopBridge } from './desktopBridge';
import { cardReducer, cardVisual, createCardModel, hotzoneRect, nearestEdge, HIDE_DELAY, type CardEvent, type Rect } from './floatingCardModel';
import './floating-card.css';

const contains = (rect: Rect, point: { x: number; y: number }) => point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
const browserViewport = () => ({ width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) });

/**
 * One controller owns pointer capture, the hide timer and animation. Both visual layers
 * consume the same animated rect; content is never a descendant of the SVG filter.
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
 const [visual, setVisual] = useState(() => cardVisual(model));
 const rendered = useRef(visual);
 const [nativeReady, setNativeReady] = useState(!bridge.isNative);
 const [backdropUrl, setBackdropUrl] = useState('');
 const [backdropInfo, setBackdropInfo] = useState('waiting');
 const backdropTarget = useRef({ rect: visual, active: true });
 backdropTarget.current = { rect: visual, active: model.state !== 'DOCKED_AUTO_HIDDEN' && !faded && nativeReady };
 useEffect(() => {
  if (!bridge.isNative || !nativeReady) return;
  let disposed = false, timer = 0, url = '', failed = false;
  const capture = async () => {
   try {
    if (backdropTarget.current.active) {
     const r = backdropTarget.current.rect;
     const frame = await bridge.captureCardBackdrop({ x: r.x - 32, y: r.y - 32, width: r.width + 64, height: r.height + 64 }, !url);
     setBackdropInfo(`frame ${frame.byteLength} bytes`);
     if (disposed) return;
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
 const reduced = useRef(window.matchMedia('(prefers-reduced-motion: reduce)').matches);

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
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const update = () => { reduced.current = media.matches; };
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
 }, []);

 useEffect(() => {
  let disposed = false, polling = false;
  const initialize = async () => {
   if (!bridge.isNative) return;
   try {
    const geometry = await bridge.initializeCardSurface();
    if (disposed) return;
    const initial = createCardModel(geometry.viewport, geometry.card);
    current.current = initial; setModel(initial); rendered.current = cardVisual(initial); setVisual(rendered.current); setNativeReady(true);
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
  const target = cardVisual(model);
  let last = performance.now();
  const animate = (now: number) => {
   // Direct manipulation follows the pointer; only settling/morphing uses easing.
   const immediate = reduced.current || (!!model.drag && model.state !== 'DOCKED_COLLAPSED');
   const t = immediate ? 1 : 1 - Math.exp(-Math.min(64, now - last) / 58);
   last = now;
   const prev = rendered.current;
   const next = Object.fromEntries((['x', 'y', 'width', 'height'] as const).map(key => [key, prev[key] + (target[key] - prev[key]) * t])) as unknown as Rect;
   const done = Object.keys(target).every(key => Math.abs(next[key as keyof Rect] - target[key as keyof Rect]) < .15);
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
   dispatch({ type: 'MOVE', point: pointer.current, pointerId: event.pointerId });
  };
  const finish = (event: PointerEvent) => {
   const dragging = current.current.drag;
   if (!dragging || dragging.pointerId !== event.pointerId) return;
   dispatch({ type: event.type === 'pointerup' ? 'END' : 'CANCEL', pointerId: event.pointerId });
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

 const hidden = model.state === 'DOCKED_AUTO_HIDDEN', collapsed = model.state === 'DOCKED_COLLAPSED';
 const hotzone = hotzoneRect(model);
 // IPC is serialized and coalesced: slow native calls cannot replay stale animation frames.
 const nativePending = useRef<{ regions: Rect[]; dragging: boolean } | null>(null), nativeBusy = useRef(false);
 useEffect(() => {
  if (!bridge.isNative || !nativeReady) return;
  const pad = 3;
  const cardRegion = { x: visual.x - pad, y: visual.y - pad, width: visual.width + 2 * pad, height: visual.height + 2 * pad };
  const regions = [cardRegion, ...(hidden ? [hotzone] : []), { x: Math.max(0, model.viewport.width - (debug ? 318 : 42)), y: 8, width: debug ? 310 : 34, height: debug ? 154 : 30 }];
  if (model.state === 'MAGNETIC_PREVIEW' && model.edge) {
   const side = model.edge === 'left' || model.edge === 'right';
   regions.push(side ? { x: model.edge === 'left' ? 0 : model.viewport.width - 56, y: visual.y + visual.height / 2 - 100, width: 56, height: 200 } : { x: visual.x + visual.width / 2 - 100, y: model.edge === 'top' ? 0 : model.viewport.height - 56, width: 200, height: 56 });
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
 }, [bridge, debug, hidden, faded, opacity, hotzone.x, hotzone.y, hotzone.width, hotzone.height, model.edge, model.state, !!model.drag, model.viewport.width, model.viewport.height, nativeReady, onError, visual]);

 const begin = (event: ReactPointerEvent<HTMLElement>) => {
  if (!enabled || event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  pointer.current = { x: event.clientX, y: event.clientY };
  dispatch({ type: 'BEGIN', point: pointer.current, pointerId: event.pointerId });
 };
 const nearest = nearestEdge(model.rect, model.viewport, model.edge);
 const side = model.edge === 'left' || model.edge === 'right';
 const preview = model.state === 'MAGNETIC_PREVIEW';
 const strength = preview ? 1 - nearest.distance / 32 : 0;
 const cx = visual.x + visual.width / 2, cy = visual.y + visual.height / 2;
 // The card itself stretches to a flat screen boundary. There is no separate
 // circle/bubble growing out of the screen: this neck is the same material.
 const neck = 34 + strength * 18, shoulder = 72 + strength * 18;
 const bridgePath = model.edge === 'left'
  ? `M ${visual.x + 9} ${cy - shoulder} C ${visual.x + 9} ${cy - neck},0 ${cy - neck - 12},0 ${cy - neck} L 0 ${cy + neck} C 0 ${cy + neck + 12},${visual.x + 9} ${cy + neck},${visual.x + 9} ${cy + shoulder} Z`
  : model.edge === 'right'
  ? `M ${visual.x + visual.width - 9} ${cy - shoulder} C ${visual.x + visual.width - 9} ${cy - neck},${model.viewport.width} ${cy - neck - 12},${model.viewport.width} ${cy - neck} L ${model.viewport.width} ${cy + neck} C ${model.viewport.width} ${cy + neck + 12},${visual.x + visual.width - 9} ${cy + neck},${visual.x + visual.width - 9} ${cy + shoulder} Z`
  : model.edge === 'top'
  ? `M ${cx - shoulder} ${visual.y + 9} C ${cx - neck} ${visual.y + 9},${cx - neck - 12} 0,${cx - neck} 0 L ${cx + neck} 0 C ${cx + neck + 12} 0,${cx + neck} ${visual.y + 9},${cx + shoulder} ${visual.y + 9} Z`
  : `M ${cx - shoulder} ${visual.y + visual.height - 9} C ${cx - neck} ${visual.y + visual.height - 9},${cx - neck - 12} ${model.viewport.height},${cx - neck} ${model.viewport.height} L ${cx + neck} ${model.viewport.height} C ${cx + neck + 12} ${model.viewport.height},${cx + neck} ${visual.y + visual.height - 9},${cx + shoulder} ${visual.y + visual.height - 9} Z`;
 const edgeRadius = collapsed ? 14 : model.state.startsWith('DOCKED') ? 0 : preview ? 28 * (1 - strength) : 28;
 const radius = collapsed ? 14 : 28;
 const tl = model.edge === 'left' || model.edge === 'top' ? edgeRadius : radius;
 const tr = model.edge === 'right' || model.edge === 'top' ? edgeRadius : radius;
 const br = model.edge === 'right' || model.edge === 'bottom' ? edgeRadius : radius;
 const bl = model.edge === 'left' || model.edge === 'bottom' ? edgeRadius : radius;
 const { x, y, width: w, height: h } = visual;
 const backgroundPath = `M ${x + tl} ${y} H ${x + w - tr} Q ${x + w} ${y} ${x + w} ${y + tr} V ${y + h - br} Q ${x + w} ${y + h} ${x + w - br} ${y + h} H ${x + bl} Q ${x} ${y + h} ${x} ${y + h - bl} V ${y + tl} Q ${x} ${y} ${x + tl} ${y} Z`;
 const rectStyle = { left: visual.x, top: visual.y, width: visual.width, height: visual.height };
 return <div className="floating-desktop" data-card-state={model.state} data-card-edge={model.edge ?? 'none'} data-card-dragging={!!model.drag} style={{ visibility: nativeReady ? 'visible' : 'hidden' }}>
  <div className={'card-frost-layer' + (bridge.isNative ? ' is-native' : '')} aria-hidden="true" style={{ ...rectStyle, opacity: faded ? .08 : 1 }}>
   {bridge.isNative && backdropUrl && <img className="card-live-backdrop" src={backdropUrl} alt="" style={{ width: w + 64, height: h + 64 }} onLoad={e => setBackdropInfo(`decoded ${e.currentTarget.naturalWidth}x${e.currentTarget.naturalHeight}`)} onError={() => setBackdropInfo('image decode failed')}/ >}
  </div>
  <svg className="card-fluid-layer" width={model.viewport.width} height={model.viewport.height} aria-hidden="true" style={{ opacity: faded ? .08 : 1 }}>
   <defs>
    <linearGradient id="card-material" gradientUnits="userSpaceOnUse" x1={x} y1={y} x2={x} y2={y + h}>
     {Array.from({ length: 25 }, (_, i) => {
      const t = i / 24;
      return <stop key={i} offset={`${t * 100}%`} stopColor="var(--bg)" stopOpacity={Math.pow((1 + Math.cos(Math.PI * t)) / 2, 1 + (1 - opacity) * 2)}/>;
     })}
    </linearGradient>
    <filter id="gooey-edge" x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
    <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur"/>
    <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8"/>
   </filter>
   <mask id="card-silhouette" maskUnits="userSpaceOnUse" x="0" y="0" width={model.viewport.width} height={model.viewport.height}>
   <g filter={preview ? 'url(#gooey-edge)' : undefined} className="card-fluid-shapes">
    <path d={backgroundPath}/>
    {preview && <path className="card-fluid-bridge" d={bridgePath}/>}
   </g>
   </mask></defs>
   <rect width={model.viewport.width} height={model.viewport.height} fill="url(#card-material)" mask="url(#card-silhouette)"/>
  </svg>
  <div ref={content} className="card-content-layer" style={rectStyle} inert={hidden || collapsed} aria-hidden={hidden || collapsed || undefined}
   onPointerDown={event => {
    const target = event.target as HTMLElement;
    if (target.closest('button, input, textarea, select, a, [role=tab], svg')) return;
    if (target.closest('.desktop-drag-handle') || target.classList.contains('desktop-app')) begin(event);
   }}
   onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
   onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
   onLostPointerCapture={event => { if (current.current.drag?.pointerId === event.pointerId) dispatch({ type: 'CANCEL', pointerId: event.pointerId }); }}>
   {children}
  </div>
  {collapsed && <button className={'card-collapsed-handle' + (side ? ' is-vertical' : '')} style={rectStyle} aria-label="展开 Daywheel 悬浮卡片" title="点击展开，或向屏幕内侧拖动" onPointerDown={begin}
   onKeyDown={event => { if (event.key === 'Escape') dispatch({ type: 'DETACH' }); }}
   onClick={event => { if (event.detail === 0) dispatch({ type: 'EXPAND' }); }}>
   {side ? <GripVertical size={18}/> : <GripHorizontal size={18}/>}
  </button>}
  {hidden && <button className="card-edge-hotzone" style={{ left: hotzone.x, top: hotzone.y, width: hotzone.width, height: hotzone.height }} aria-label="显示 Daywheel 悬浮卡片" onPointerEnter={() => { setHovered(true); dispatch({ type: 'REVEAL' }); }} onFocus={() => dispatch({ type: 'REVEAL' })} onClick={() => dispatch({ type: 'REVEAL' })}/>}
  <aside className="card-debug" aria-label="悬浮卡片调试">
   <button className="card-debug-toggle" title={`磨砂背景：${backdropInfo}`} aria-label="切换悬浮卡片状态条" aria-expanded={debug} onClick={() => setDebug(value => !value)}><Bug size={16}/></button>
   {debug && <div className="card-debug-details"><output>{model.state}</output><span>最近边缘 {nearest.distance.toFixed(1)} px · 吸附 {model.edge ?? '无'}</span><span>左 {nearest.distances.left.toFixed(0)} / 右 {nearest.distances.right.toFixed(0)} / 上 {nearest.distances.top.toFixed(0)} / 下 {nearest.distances.bottom.toFixed(0)}</span><button onClick={() => dispatch({ type: 'DETACH' })}><MoveUpRight size={13}/>恢复自由悬浮</button></div>}
  </aside>
 </div>;
}
