import { lazy, Suspense, useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from 'react';
import { motionAllowed } from './motion';
import { sampleDualEdgeSpringKeyframes } from './d3motion';

const GlassLens = lazy(() => import('../../vendor/liquid-glass/glass-lens')
 .then(module => ({ default: module.GlassLens }))
 .catch(() => ({ default: () => <></> })));

type Rect = { x: number; y: number; width: number; height: number };
// Module view headers remount on navigation. Retain only their last indicator geometry.
const positions = new Map<string, { selected: string; rect: Rect }>();

// The lens uses these selectors for closest() and matches() as well as querying the track.
const ITEM_SELECTOR = 'a, button';
const SELECTED_SELECTOR = '.active, [aria-pressed="true"], [aria-selected="true"], [aria-current="date"], [aria-current="true"]';

export default function MotionNav({ as: Element = 'nav', selected, memoryKey, segmented = false, liquidGlass = segmented, navRef, className = '', children, ...props }: HTMLAttributes<HTMLElement> & { as?: 'nav' | 'div'; selected: string; memoryKey?: string; segmented?: boolean; liquidGlass?: boolean; navRef?: RefObject<HTMLElement | null> }) {
 const root = useRef<HTMLElement>(null), indicator = useRef<HTMLSpanElement>(null);
 const animation = useRef<Animation | null>(null);
 const initial = useRef(memoryKey ? positions.get(memoryKey) : undefined);
 const previous = useRef(initial.current);
 useLayoutEffect(() => {
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stop = () => animation.current?.cancel();
  preference.addEventListener('change', stop);
  return () => { preference.removeEventListener('change', stop); stop(); };
 }, []);
 useLayoutEffect(() => {
  const nav = root.current!, plate = indicator.current!;
  const measure = (animate: boolean) => {
   const target = nav.querySelector<HTMLElement>(SELECTED_SELECTOR);
   if (!target) {
    // A custom reminder interval can leave all presets unselected.
    animation.current?.cancel();
    delete plate.dataset.ready;
    delete nav.dataset.motionReady;
    previous.current = undefined;
    return;
   }
   if (!target.offsetWidth || !nav.offsetWidth) return;
   const bounds = nav.getBoundingClientRect();
   const targetBounds = target.getBoundingClientRect();
   const next = {
    x: targetBounds.left - bounds.left - nav.clientLeft + nav.scrollLeft,
    y: targetBounds.top - bounds.top - nav.clientTop + nav.scrollTop,
    width: targetBounds.width,
    height: targetBounds.height,
   };
   const old = previous.current;
   if (!animate && old && Object.keys(next).every(key => next[key as keyof Rect] === old.rect[key as keyof Rect])) return;
   const live = plate.getBoundingClientRect();
   const from = plate.hasAttribute('data-ready') ? {
    x: live.left - bounds.left - nav.clientLeft + nav.scrollLeft,
    y: live.top - bounds.top - nav.clientTop + nav.scrollTop,
    width: live.width,
    height: live.height,
   } : old?.rect;
   animation.current?.cancel();
   Object.assign(plate.style, { width: next.width + 'px', height: next.height + 'px', transform: `translate(${next.x}px, ${next.y}px)` });
   plate.dataset.ready = 'true';
   nav.dataset.motionReady = 'true';
   if (animate && old && old.selected !== selected && from && motionAllowed()) {
    // D3 Motion Rubber Dock: dual-edge lead (620/36) + trail (190/19) spring stretch.
    const duration = segmented ? 340 : 320;
    const keyframes = sampleDualEdgeSpringKeyframes(from, next, { durationMs: duration, frames: 26, segmented });
    animation.current = plate.animate(keyframes, { duration, easing: 'linear' });
   }
   previous.current = { selected, rect: next };
   if (memoryKey) positions.set(memoryKey, previous.current);
  };
  measure(true);
  const observer = new ResizeObserver(() => measure(false));
  observer.observe(nav);
  nav.querySelectorAll<HTMLElement>(ITEM_SELECTOR).forEach(child => observer.observe(child));
  return () => { observer.disconnect(); };
 }, [selected, memoryKey, segmented]);
 return <Element {...props} ref={element => { root.current = element; if (navRef) (navRef as { current: HTMLElement | null }).current = element; }} className={'motion-nav ' + (segmented ? 'segmented ' : '') + className}
  onKeyDown={event => {
   props.onKeyDown?.(event);
   if (!segmented || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
   const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
   if (!step && event.key !== 'Home' && event.key !== 'End') return;
   const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(':scope > :is(a,button:not(:disabled))'));
   const current = tabs.indexOf(event.target as HTMLElement);
   if (current < 0) return;
   event.preventDefault();
   const next = tabs[step ? (current + step + tabs.length) % tabs.length : event.key === 'Home' ? 0 : tabs.length - 1];
   next.focus({ preventScroll: true });
   next.click();
  }}>
  {liquidGlass && (
   <Suspense fallback={null}>
    <GlassLens
     value={selected}
     initialRect={initial.current?.selected !== selected ? initial.current?.rect : undefined}
     itemSelector={ITEM_SELECTOR}
     selectedSelector={SELECTED_SELECTOR}
     highlightSelector=".motion-nav-indicator"
    />
   </Suspense>
  )}
  <span ref={indicator} className="motion-nav-indicator" data-glass-lens-skip="" aria-hidden="true"/>
  {children}
 </Element>;
}
