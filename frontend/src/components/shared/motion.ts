import { useLayoutEffect, useRef, type RefObject } from 'react';
import { mix, sampleSpringProgress } from './d3motion';

const reducedMotion = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
export const motionAllowed = () => !reducedMotion?.matches;

/** Replace an in-flight transition so rapid navigation always follows the latest action. */
export function useContentMotion(
 ref: RefObject<HTMLElement | null>,
 key: string,
 order = 0,
 axis: 'x' | 'y' | 'auto' = 'auto',
) {
 const previous = useRef({ key, order });
 useLayoutEffect(() => {
  const old = previous.current;
  previous.current = { key, order };
  if (old.key === key || !ref.current || !motionAllowed()) return;
  const mobile = window.matchMedia('(max-width: 900px), (pointer: coarse)').matches;
  const dirAxis = axis === 'auto' ? (mobile ? 'x' : 'y') : axis;
  const distance = (order < old.order ? -1 : 1) * (mobile ? 10 : 12);
  const duration = mobile ? 220 : 260;
  const samples = sampleSpringProgress('soft', duration, 18);
  const keyframes: Keyframe[] = samples.map(p => {
   const offset = mix(distance, 0, p).toFixed(2);
   return {
    transform: dirAxis === 'y'
     ? `translate3d(0, ${offset}px, 0)`
     : `translate3d(${offset}px, 0, 0)`,
   };
  });
  const animation = ref.current.animate(keyframes, { duration, easing: 'linear' });
  const cancel = () => animation.cancel();
  reducedMotion?.addEventListener('change', cancel);
  return () => { cancel(); reducedMotion?.removeEventListener('change', cancel); };
 }, [ref, key, order, axis]);
}

/** Keep the native dialog open through its exit, then restore focus before unmounting. */
export function useDialogClose(ref: RefObject<HTMLDialogElement | null>, onClose: () => void) {
 const exiting = useRef(false);
 const animation = useRef<Animation | null>(null);
 useLayoutEffect(() => () => { animation.current?.cancel(); }, []);
 return () => {
  if (exiting.current) return;
  const dialog = ref.current;
  if (!dialog?.open || !motionAllowed()) { dialog?.close(); onClose(); return; }
  exiting.current = true;
  const content = dialog.querySelector<HTMLElement>('.dialog-scroll');
  if (content) content.inert = true;
  dialog.tabIndex = -1;
  dialog.focus({ preventScroll: true });
  dialog.dataset.exiting = 'true';
  animation.current = dialog.animate([
   { opacity: 1, transform: 'translateY(0) scale(1)' },
   { opacity: 0, transform: 'translateY(8px) scale(0.98)' },
  ], { duration: 140, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
  const finish = () => animation.current?.finish();
  reducedMotion?.addEventListener('change', finish);
  void animation.current.finished.then(() => { dialog.close(); onClose(); }, () => {})
   .finally(() => reducedMotion?.removeEventListener('change', finish));
 };
}
