import { useLayoutEffect, useRef, type RefObject } from 'react';

export const motionAllowed = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Replace an in-flight transition so rapid navigation always follows the latest action. */
export function useContentMotion(ref: RefObject<HTMLElement | null>, key: string, order = 0) {
 const previous = useRef({ key, order });
 useLayoutEffect(() => {
  const old = previous.current;
  previous.current = { key, order };
  if (old.key === key || !ref.current || !motionAllowed()) return;
  const mobile = window.matchMedia('(pointer: coarse)').matches;
  const distance = (order < old.order ? -1 : 1) * (mobile ? 10 : 20);
  const animation = ref.current.animate([
   { opacity: 0.3, transform: `translateX(${distance}px)` },
   { opacity: 1, transform: 'translateX(0)' },
  ], { duration: mobile ? 200 : 280, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const cancel = () => animation.cancel();
  media.addEventListener('change', cancel);
  return () => { animation.cancel(); media.removeEventListener('change', cancel); };
 }, [ref, key, order]);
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
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finish = () => animation.current?.finish();
  media.addEventListener('change', finish);
  void animation.current.finished.then(() => { dialog.close(); onClose(); }, () => {}).finally(() => media.removeEventListener('change', finish));
 };
}
