import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Clock3 } from 'lucide-react';
import DateReel, { type DateMode } from './DateReel';
import GlassSurface from './GlassSurface';
import { createPortal } from 'react-dom';
import { monthRange, shiftDate, shiftMonth, validDate } from '../../lib/calendar';
import { localDate } from '../../lib/timewheel';

type DateInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { type?: DateMode };

/** The native input retains validation, keyboard entry, form names and ISO values. */
export default function DateInput({ type = 'date', className = '', onChange, onKeyDown, ...props }: DateInputProps) {
 const input = useRef<HTMLInputElement>(null), panel = useRef<HTMLDivElement>(null), root = useRef<HTMLSpanElement>(null);
 const id = useId(), [open, setOpen] = useState(false), [month, setMonth] = useState(localDate().slice(0, 7));
 const [choosingMonth, setChoosingMonth] = useState(type === 'month');
 const [reel, setReel] = useState(type === 'time'), [draft, setDraft] = useState('');
 const [popoverHost, setPopoverHost] = useState<HTMLElement | null>(null);
 const [inputLabel, setInputLabel] = useState(props['aria-label']);
 useLayoutEffect(() => setPopoverHost(root.current?.closest('dialog') ?? document.body), []);
 useLayoutEffect(() => {
  if (props['aria-label'] || props['aria-labelledby']) return;
  const outerLabel = root.current?.closest('label');
  if (!outerLabel) return;
  const text = Array.from(outerLabel.childNodes).filter(node => node !== root.current).map(node => node.textContent).join('').trim();
  if (text) setInputLabel(previous => previous === text ? previous : text);
 });
 const value = String(props.value ?? props.defaultValue ?? '');
 const today = localDate(), selected = value.slice(0, 10);
 const minimum = String(props.min ?? ''), maximum = String(props.max ?? '');
 const year = Number(month.slice(0, 4));
 const title = type === 'time' ? '选择时间' : type === 'month' ? '选择月份' : '选择日期';
 const label = !value ? title : type === 'time' ? value : `${value.slice(0, 4)}年${Number(value.slice(5, 7))}月${type === 'month' ? '' : `${Number(value.slice(8, 10))}日`}${type === 'datetime-local' ? ' ' + value.slice(11) : ''}`;
 const seconds = Number(props.step) === 1 || (type === 'datetime-local' && value.length >= 19);
 const full = (iso: string) => seconds && iso && iso.length === (type === 'time' ? 5 : 16) ? iso + ':00' : iso;
 const fullTime = (time: string) => seconds && time && time.length === 5 ? time + ':00' : time;
 const activeDay = validDate(selected) ? selected : today;
 const timeMin = type === 'time' ? full(minimum) : minimum && activeDay === minimum.slice(0, 10) ? fullTime(minimum.slice(11)) : '';
 const timeMax = type === 'time' ? full(maximum) : maximum && activeDay === maximum.slice(0, 10) ? fullTime(maximum.slice(11)) : '';
 function bounded(iso: string) {
  if (minimum && full(iso) < full(minimum)) return full(minimum);
  if (maximum && full(iso) > full(maximum)) return full(maximum);
  return full(iso);
 }
 function boundedTime(time: string) {
  const normalized = fullTime(time);
  if (timeMin && normalized < timeMin) return timeMin;
  if (timeMax && normalized > timeMax) return timeMax;
  return normalized;
 }
 function openTimeReel() {
  const current = type === 'time' ? value || '09:00' : value.slice(11) || '09:00';
  setDraft(boundedTime(current));
  setReel(true);
 }
 function close(restoreFocus = true) { panel.current?.hidePopover(); if (restoreFocus) input.current?.focus(); }
 function show() {
  if (!input.current || input.current.matches(':disabled')) return;
  setMonth(type === 'time' ? today.slice(0, 7) : value.slice(0, 7) || today.slice(0, 7)); setChoosingMonth(type === 'month');
  if (type === 'time') openTimeReel();
  else setReel(false);
  panel.current?.showPopover();
 }
 function commit(next: string, finish = type !== 'datetime-local') {
  if (!input.current || input.current.matches(':disabled')) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input.current, next);
  input.current.dispatchEvent(new Event('input', { bubbles: true }));
  input.current.dispatchEvent(new Event('change', { bubbles: true }));
  if (finish) close();
 }
 function selectDay(day: string) { commit(type === 'datetime-local' ? day + 'T' + (value.slice(11) || '09:00') : day); }
 function unavailable(day: string) {
  const length = type === 'month' ? 7 : 10;
  return (!!minimum && day.slice(0, length) < minimum.slice(0, length)) || (!!maximum && day.slice(0, length) > maximum.slice(0, length));
 }
 useEffect(() => { if (open && input.current?.matches(':disabled')) close(false); });
 useEffect(() => {
  const element = panel.current;
  if (!element) return;
  const toggle = (event: Event) => setOpen((event as ToggleEvent).newState === 'open');
  element.addEventListener('toggle', toggle);
  return () => element.removeEventListener('toggle', toggle);
 }, [popoverHost]);
 useLayoutEffect(() => {
  if (!open) return;
  const position = () => {
   const element = panel.current!, bounds = root.current!.getBoundingClientRect();
   const width = Math.min(type === 'time' ? 246 : 336, innerWidth - 24);
   element.style.width = width + 'px';
   const height = element.offsetHeight;
   const left = Math.max(12, Math.min(bounds.left, innerWidth - width - 12));
   const below = innerHeight - bounds.bottom - 12;
   const top = Math.max(12, below >= height || bounds.top < height ? Math.min(bounds.bottom + 8, innerHeight - height - 12) : bounds.top - height - 8);
   element.style.left = left + 'px';
   element.style.top = top + 'px';
   element.style.setProperty('--anchor-x', bounds.left - left + 'px');
   element.style.setProperty('--anchor-y', bounds.top - top + 'px');
  };
  position(); window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
  return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
 }, [open, choosingMonth, month, reel, type]);
 useEffect(() => {
  if (!open) return;
  if (reel) { panel.current?.querySelector<HTMLElement>('[role=spinbutton]')?.focus({ preventScroll: true }); return; }
  if (choosingMonth) return;
  (panel.current?.querySelector<HTMLButtonElement>('[data-selected=true]:not(:disabled)') ?? panel.current?.querySelector<HTMLButtonElement>('[data-in-month=true]:not(:disabled)'))?.focus({ preventScroll: true });
 }, [open, choosingMonth, reel]);
 const first = month + '-01', offset = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
 const days = Array.from({ length: 42 }, (_, index) => shiftDate(first, index - offset));
 function navigateDay(event: KeyboardEvent<HTMLButtonElement>, day: string) {
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  let next = delta ? shiftDate(day, delta) : '';
  if (event.key === 'Home') next = shiftDate(day, -(new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7);
  if (event.key === 'End') next = shiftDate(day, 6 - (new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7);
  if (event.key === 'PageUp' || event.key === 'PageDown') {
   const target = shiftMonth(day.slice(0, 7), event.key === 'PageUp' ? -1 : 1);
   next = target + '-' + String(Math.min(Number(day.slice(8)), Number(monthRange(target)[1].slice(8)))).padStart(2, '0');
  }
  if (!next || unavailable(next)) return;
  event.preventDefault();
  const focusNext = () => panel.current?.querySelector<HTMLButtonElement>(`[data-date="${next}"]`)?.focus({ preventScroll: true });
  if (next.slice(0, 7) !== month) { setMonth(next.slice(0, 7)); requestAnimationFrame(focusNext); }
  else focusNext();
 }
 return <span ref={root} className={'date-field ' + className}>
  <input {...props} ref={input} type={type} aria-label={props['aria-label'] ?? inputLabel} onChange={onChange} onClick={event => { event.preventDefault(); show(); }}
   onKeyDown={event => { onKeyDown?.(event); if (!event.defaultPrevented && (event.key === 'Enter' || (event.altKey && event.key === 'ArrowDown'))) { event.preventDefault(); show(); } }}/>
  <span className={'date-field-value' + (!value ? ' is-empty' : '')} aria-hidden="true">{label}</span>
  <button type="button" className="date-field-trigger" disabled={props.disabled} aria-label={type === 'time' ? '打开时间选择器' : type === 'month' ? '打开月份选择器' : '打开日期选择器'} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => open ? close() : show()}>{type === 'time' ? <Clock3 size={17}/> : <CalendarDays size={17}/>}</button>
  {popoverHost && createPortal(<div id={id} ref={panel} popover="auto" role="dialog" aria-label={title} data-glass-host="" className="date-popover" onClick={event => event.stopPropagation()} onKeyDown={event => {
   if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
   if (event.key === 'Enter' && (event.target as HTMLElement).matches('[role=spinbutton]')) { event.preventDefault(); commit(type === 'time' ? draft : bounded(activeDay + 'T' + draft), true); }
  }}>
   {open && <GlassSurface tint={0.65} blur={10.25}/>}
   <div className="date-popover-scroll">
   {reel ? <>
    <div className="reel-heading">{type === 'time' ? '选择时间' : '修改时间'}{type === 'datetime-local' && <span>{activeDay}</span>}</div>
    {open && <DateReel type="time" value={draft} min={timeMin} max={timeMax} seconds={seconds} onChange={time => setDraft(boundedTime(time))}/>}
    <div className="date-picker-footer">{type === 'time' ? <button type="button" onClick={() => close()}>取消</button> : <button type="button" onClick={() => { commit(bounded(activeDay + 'T' + draft), false); setReel(false); }}>返回月历</button>}
     <button type="button" onClick={() => commit(type === 'time' ? draft : bounded(activeDay + 'T' + draft), true)}>完成</button></div>
   </> : <>
   <div className="date-picker-heading"><button type="button" className="date-picker-title" onClick={() => { if (type !== 'month') setChoosingMonth(!choosingMonth); }}>{year}年{!choosingMonth && `${Number(month.slice(5))}月`}</button><div><button type="button" aria-label={choosingMonth ? '上一年' : '上一月'} title={choosingMonth ? '上一年' : '上一月'} onClick={() => setMonth(shiftMonth(month, choosingMonth ? -12 : -1))}><ChevronLeft size={18}/></button><button type="button" aria-label={choosingMonth ? '下一年' : '下一月'} title={choosingMonth ? '下一年' : '下一月'} onClick={() => setMonth(shiftMonth(month, choosingMonth ? 12 : 1))}><ChevronRight size={18}/></button></div></div>
   {choosingMonth ? <div className="date-picker-months">{Array.from({ length: 12 }, (_, index) => {
    const target = `${year}-${String(index + 1).padStart(2, '0')}`;
    return <button type="button" key={target} disabled={!!minimum && target < minimum.slice(0, 7) || !!maximum && target > maximum.slice(0, 7)} aria-pressed={selected.slice(0, 7) === target} onClick={() => { if (type === 'month') commit(target); else { setMonth(target); setChoosingMonth(false); } }}>{index + 1}月</button>;
   })}</div> : <><div className="date-picker-weekdays" aria-hidden="true">{[...'一二三四五六日'].map(day => <span key={day}>{day}</span>)}</div><div className="date-picker-days">{days.map(day => <button type="button" key={day} data-date={day} data-in-month={day.slice(0, 7) === month} data-selected={day === selected} className={day.slice(0, 7) !== month ? 'is-outside' : ''} disabled={unavailable(day)} aria-label={day} aria-pressed={day === selected} aria-current={day === today ? 'date' : undefined} onClick={() => selectDay(day)} onKeyDown={event => navigateDay(event, day)}>{Number(day.slice(8))}</button>)}</div></>}
   {type === 'datetime-local' && <div className="date-picker-time"><span>时间</span><button type="button" className="date-picker-time-trigger" onClick={openTimeReel}><Clock3 size={15}/><span>{fullTime(value.slice(11) || '09:00')}</span></button></div>}
   <div className="date-picker-footer">{!props.required && <button type="button" onClick={() => commit('', true)}>清除</button>}<button type="button" disabled={unavailable(type === 'month' ? today.slice(0, 7) : today)} onClick={() => type === 'month' ? commit(today.slice(0, 7)) : selectDay(today)}>{type === 'month' ? '本月' : '今天'}</button><button type="button" onClick={() => close()}>完成</button></div>
   </>}
  </div></div>, popoverHost)}
 </span>;
}
