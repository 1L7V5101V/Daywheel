import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';
import { motionAllowed } from './motion';

type Rect = { x: number; y: number; width: number; height: number };
// Module view headers remount on navigation. Retain only their last indicator geometry.
const positions = new Map<string, { selected: string; rect: Rect }>();

export default function MotionNav({ as: Element = 'nav', selected, memoryKey, className = '', children, ...props }: HTMLAttributes<HTMLElement> & { as?: 'nav' | 'div'; selected: string; memoryKey?: string }) {
 const root = useRef<HTMLElement>(null), indicator = useRef<HTMLSpanElement>(null);
 const animation = useRef<Animation | null>(null);
 const previous = useRef<{ selected: string; rect: Rect } | undefined>(memoryKey ? positions.get(memoryKey) : undefined);
 useLayoutEffect(() => () => { animation.current?.cancel(); }, []);
 useLayoutEffect(() => {
  const nav = root.current!, plate = indicator.current!;
  const measure = (animate: boolean) => {
   const target = nav.querySelector<HTMLElement>(':scope > .active, :scope > [aria-pressed="true"], :scope > [aria-selected="true"]');
   if (!target || !target.offsetWidth || !nav.offsetWidth) return;
   const next = { x: target.offsetLeft, y: target.offsetTop, width: target.offsetWidth, height: target.offsetHeight };
   const old = previous.current;
   if (!animate && old && Object.keys(next).every(key => next[key as keyof Rect] === old.rect[key as keyof Rect])) return;
   const live = plate.getBoundingClientRect(), bounds = nav.getBoundingClientRect();
   const from = plate.hasAttribute('data-ready') ? { x: live.left - bounds.left - nav.clientLeft, y: live.top - bounds.top - nav.clientTop, width: live.width, height: live.height } : old?.rect;
   animation.current?.cancel();
   Object.assign(plate.style, { width: next.width + 'px', height: next.height + 'px', transform: `translate(${next.x}px, ${next.y}px)` });
   plate.dataset.ready = 'true';
   nav.dataset.motionReady = 'true';
   if (animate && old && old.selected !== selected && from && motionAllowed()) {
    animation.current = plate.animate([
     { transform: `translate(${from.x}px, ${from.y}px) scale(${from.width / next.width}, ${from.height / next.height})` },
     { transform: `translate(${next.x}px, ${next.y}px) scale(1, 1)` },
    ], { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
   }
   previous.current = { selected, rect: next };
   if (memoryKey) positions.set(memoryKey, previous.current);
  };
  measure(true);
  const observer = new ResizeObserver(() => measure(false));
  observer.observe(nav);
  Array.from(nav.children).filter(child => child !== plate).forEach(child => observer.observe(child));
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const cancel = () => animation.current?.cancel();
  media.addEventListener('change', cancel);
  return () => { observer.disconnect(); media.removeEventListener('change', cancel); };
 }, [selected, memoryKey]);
 return <Element {...props} ref={element => { root.current = element; }} className={'motion-nav ' + className}><span ref={indicator} className="motion-nav-indicator" aria-hidden="true"/>{children}</Element>;
}
