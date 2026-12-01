import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';

export type MenuAction = { label: string; icon: ReactNode; disabled?: boolean; danger?: boolean; run: () => void };

export default function ActionMenu({ name, disabled, actions }: { name: string; disabled: boolean; actions: MenuAction[] }) {
 const id = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
 const [open, setOpen] = useState(false);
 function close(restore = true) { panel.current?.hidePopover(); if (restore) trigger.current?.focus(); }
 function show() {
  if (!panel.current || !trigger.current || disabled) return;
  const menu = panel.current, bounds = trigger.current.getBoundingClientRect();
  menu.showPopover();
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(12, Math.min(bounds.right - rect.width, innerWidth - rect.width - 12)) + 'px';
  menu.style.top = Math.max(12, Math.min(bounds.bottom + 6 + rect.height <= innerHeight - 12 ? bounds.bottom + 6 : bounds.top - rect.height - 6, innerHeight - rect.height - 12)) + 'px';
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
 }
 useEffect(() => {
  if (!open) return;
  const dismiss = (event: Event) => { if (!(event.target instanceof Node) || !panel.current?.contains(event.target)) close(false); };
  window.addEventListener('scroll', dismiss, true); window.addEventListener('resize', dismiss);
  return () => { window.removeEventListener('scroll', dismiss, true); window.removeEventListener('resize', dismiss); };
 }, [open]);
 return <>
  <button ref={trigger} className="action-menu-trigger" type="button" disabled={disabled} aria-label={'更多操作 ' + name} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => open ? close() : show()} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); show(); } }}><MoreHorizontal size={20}/></button>
  <div ref={panel} id={id} popover="auto" className="action-menu" onToggle={event => setOpen(event.newState === 'open')}>
   <div role="menu" aria-label={name + '的操作'} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') close();
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
     event.preventDefault();
     const buttons = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')), index = buttons.indexOf(document.activeElement as HTMLButtonElement);
     buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
   }}>{actions.map(action => <button key={action.label} role="menuitem" type="button" disabled={action.disabled || disabled} className={action.danger ? 'is-danger' : undefined} onClick={() => { close(); action.run(); }}>{action.icon}<span>{action.label}</span></button>)}</div>
  </div>
 </>;
}
