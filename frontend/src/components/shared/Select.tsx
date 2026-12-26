import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import GlassSurface from './GlassSurface';

type Choice = { color?: string; value: string; label: string; disabled: boolean; group: string };

/** Keep native form values and validation; render the menu in the shared visual language. */
export default function Select({ children, className = '', onChange, onKeyDown, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
 const field = useRef<HTMLSelectElement>(null), panel = useRef<HTMLDivElement>(null), root = useRef<HTMLSpanElement>(null);
 const id = useId(), [host, setHost] = useState<HTMLElement | null>(null), [open, setOpen] = useState(false);
 const [choices, setChoices] = useState<Choice[]>([]), [selected, setSelected] = useState('');
 const [label, setLabel] = useState(props['aria-label']);
 const search = useRef(''), searchAt = useRef(0);
 useLayoutEffect(() => setHost(root.current?.closest('dialog') ?? document.body), []);
 useLayoutEffect(() => {
  if (props['aria-label'] || props['aria-labelledby']) return;
  const outer = root.current?.closest('label');
  const text = outer && Array.from(outer.childNodes).filter(node => node !== root.current).map(node => node.textContent).join('').trim();
  if (text) setLabel(previous => previous === text ? previous : text);
 });
 function close(restore = true) { panel.current?.hidePopover(); setOpen(false); if (restore) field.current?.focus(); }
 function show() {
  const element = field.current;
  if (!element || element.matches(':disabled')) return;
  setChoices(Array.from(element.options).map(option => ({ value: option.value, color: option.dataset.color, label: option.label, disabled: option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled), group: option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : '' })));
  setSelected(element.value); panel.current?.showPopover(); setOpen(true);
 }
 function commit(value: string) {
  if (!field.current || field.current.matches(':disabled')) return;
  field.current.value = value;
  field.current.dispatchEvent(new Event('change', { bubbles: true }));
  close();
 }
 useLayoutEffect(() => {
  if (!open) return;
  const element = panel.current!, native = field.current!;
  const position = () => {
   const bounds = native.getBoundingClientRect(), width = Math.min(Math.max(bounds.width, 180), innerWidth - 24);
   element.style.width = width + 'px';
   const left = Math.max(12, Math.min(bounds.left, innerWidth - width - 12));
   element.style.left = left + 'px';
   const below = innerHeight - bounds.bottom - 20, above = bounds.top - 20, down = below >= Math.min(element.scrollHeight, 240) || below >= above;
   element.style.setProperty('--menu-height', Math.max(48, Math.min(320, down ? below : above)) + 'px');
   const height = element.offsetHeight;
   const top = Math.max(12, down ? bounds.bottom + 6 : bounds.top - height - 6);
   element.style.top = top + 'px';
   // Grow the popup from the actual field, including when it opens above or near a screen edge.
   element.style.setProperty('--anchor-x', bounds.left - left + 'px');
   element.style.setProperty('--anchor-y', bounds.top - top + 'px');
   element.style.setProperty('--anchor-width', String(bounds.width / width));
   element.style.setProperty('--anchor-height', String(bounds.height / Math.max(height, 1)));
  };
  position();
  const option = element.querySelector<HTMLElement>('[aria-selected=true]:not(:disabled)') ?? element.querySelector<HTMLElement>('[role=option]:not(:disabled)');
  option?.focus({ preventScroll: true }); option?.scrollIntoView({ block: 'nearest' });
  window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
  return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
 }, [open, choices]);
 return <span ref={root} className={'select-field ' + className}>
  <select {...props} ref={field} aria-label={props['aria-label'] ?? label} aria-haspopup="listbox" aria-expanded={open} aria-controls={id} onPointerDown={event => { event.preventDefault(); field.current?.focus(); }} onMouseDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); if (open) close(); else show(); }} onChange={onChange} onKeyDown={event => {
   onKeyDown?.(event);
   if (!event.defaultPrevented && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show(); }
  }}>{children}</select><ChevronDown size={17} aria-hidden="true"/>
  {host && createPortal(<div ref={panel} id={id} popover="auto" data-glass-host="" className="select-popover" onToggle={event => setOpen(event.newState === 'open')} onClick={event => event.stopPropagation()}>
   {open && <GlassSurface tint={0.65} blur={10.25}/>}
   <div className="select-options" role="listbox" aria-label={(props['aria-label'] ?? label ?? '') + '选项'} onKeyDown={event => {
    const options = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>('[role=option]:not(:disabled)')), index = options.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') close();
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
     event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
     options[next]?.focus();
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && event.key !== ' ') {
     event.preventDefault(); search.current = (Date.now() - searchAt.current > 700 ? '' : search.current) + event.key.toLocaleLowerCase(); searchAt.current = Date.now();
     options.find(option => option.textContent?.trim().toLocaleLowerCase().startsWith(search.current))?.focus();
    }
   }}>{choices.map((option, index) => <div key={index}>{option.group && option.group !== choices[index - 1]?.group && <div className="select-group">{option.group}</div>}<button type="button" role="option" data-themed={option.color ? true : undefined} style={{ '--option-color': option.color, '--glass-i': Math.min(index, 12) } as CSSProperties} aria-selected={option.value === selected} disabled={option.disabled} tabIndex={option.value === selected ? 0 : -1} onClick={() => commit(option.value)}><span>{option.label}</span>{option.value === selected && <Check size={17} aria-hidden="true"/>}</button></div>)}</div>
  </div>, host)}
 </span>;
}
