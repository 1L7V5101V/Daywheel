import { useRef, type ComponentPropsWithRef } from 'react';
import GlassSurface from './GlassSurface';

type Props = ComponentPropsWithRef<'dialog'> & { onDismiss: () => void; dismissDisabled?: boolean };

export default function Dialog({ children, onDismiss, dismissDisabled = false, onPointerDown, onClick, ...props }: Props) {
 const beganOutside = useRef(false);
 const outside = (element: HTMLDialogElement, x: number, y: number) => {
  const rect = element.getBoundingClientRect();
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
 };
 return <dialog {...props} data-glass-host="" onKeyDown={event => {
  props.onKeyDown?.(event);
  if (event.defaultPrevented || dismissDisabled || !event.metaKey || event.key !== '.') return;
  if (event.currentTarget.querySelector(':popover-open')) return;
  event.preventDefault();
  onDismiss();
 }} onPointerDown={event => {
  beganOutside.current = event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY);
  onPointerDown?.(event);
 }} onClick={event => {
  onClick?.(event);
  if (beganOutside.current && event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY) && !dismissDisabled) onDismiss();
  beganOutside.current = false;
 }}><GlassSurface tint={0.68} blur={10.25}/><div className="dialog-scroll">{children}</div></dialog>;
}
