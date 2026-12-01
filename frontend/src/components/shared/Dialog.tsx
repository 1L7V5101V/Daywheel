import { useRef, type ComponentPropsWithRef } from 'react';

type Props = ComponentPropsWithRef<'dialog'> & { onDismiss: () => void; dismissDisabled?: boolean };

export default function Dialog({ children, onDismiss, dismissDisabled = false, onPointerDown, onClick, ...props }: Props) {
 const beganOutside = useRef(false);
 const outside = (element: HTMLDialogElement, x: number, y: number) => {
  const rect = element.getBoundingClientRect();
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
 };
 return <dialog {...props} onPointerDown={event => {
  beganOutside.current = event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY);
  onPointerDown?.(event);
 }} onClick={event => {
  onClick?.(event);
  if (beganOutside.current && event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY) && !dismissDisabled) onDismiss();
  beganOutside.current = false;
 }}><div className="dialog-scroll">{children}</div></dialog>;
}
