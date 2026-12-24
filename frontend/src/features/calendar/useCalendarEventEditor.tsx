import { useRef, useState } from 'react';
import { calendarApi, calendarFailure, type CalendarEventCreateInput, type CalendarEventUpdateInput, type CalendarOccurrence, type CalendarSource } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { occurrenceKey } from '../../lib/calendarGrid';
import { localDate } from '../../lib/timewheel';
import EventModal, { CalendarDialog, ReadOnlyDetailModal, RecurrenceScopeDialog, type EventPrefill, type EventScope } from './EventModal';

export type { EventPrefill } from './EventModal';

type Editor = { item?: CalendarOccurrence; scope?: EventScope; prefill: EventPrefill };
type PendingDrop = { item: CalendarOccurrence; patch: Pick<CalendarEventUpdateInput, 'start_at' | 'end_at'> };
type ScopeAction = { kind: 'edit' | 'drop' | 'delete'; item: CalendarOccurrence };

function updatePayload(item: CalendarOccurrence, patch: CalendarEventUpdateInput, scope?: EventScope,
 recurrenceModified = false, recurrenceEndModified = true): CalendarEventUpdateInput {
 if (!item.is_recurring) return patch;
 const payload = { ...patch, scope, occurrence_date: item.occurrence_date };
 if (scope === 'single' || !recurrenceModified) delete payload.recurrence;
 else if (!recurrenceEndModified && payload.recurrence && item.recurrence) {
  payload.recurrence = { freq: payload.recurrence.freq, interval: payload.recurrence.interval };
 }
 return payload;
}

/**
 * Views supply selection context and render feedback/dialogs once.
 * Scope, writes, failure recovery and refresh stay inside this module.
 * busy includes refresh; preview projects an uncommitted reschedule.
 */
export function useCalendarEventEditor({ sources, disabled = false }: { sources: CalendarSource[]; disabled?: boolean }) {
 const [editor, setEditor] = useState<Editor | null>(null);
 const [detail, setDetail] = useState<CalendarOccurrence | null>(null);
 const [scopeAction, setScopeAction] = useState<ScopeAction | null>(null);
 const [deleting, setDeleting] = useState<CalendarOccurrence | null>(null);
 const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null);
 const [pendingEvent, setPendingEvent] = useState<{ original?: string; occurrence?: CalendarOccurrence; savedId?: string }>();
 const [busy, setBusy] = useState(false), running = useRef(false);
 const [failure, setFailure] = useState('');
 const canCreate = sources.some(source => source.source_type === 'local' && !source.read_only);
 const locked = busy || !!scopeAction || !!pendingDrop;
 const unavailable = () => disabled || running.current;

 async function mutate(action: () => Promise<unknown>, done: () => void, rollback?: () => void) {
  if (unavailable()) return;
  running.current = true; setBusy(true); setFailure('');
  try {
   await action();
   await queryClient.invalidateQueries({ queryKey: ['calendar'] });
   done();
  } catch (error) {
   rollback?.();
   setFailure(calendarFailure(error));
  } finally {
   running.current = false; setBusy(false); setPendingEvent(undefined);
  }
 }
 function open(item: CalendarOccurrence) {
  if (unavailable() || locked) return;
  setFailure('');
  if (item.read_only) setDetail(item);
  else if (item.is_recurring) setScopeAction({ kind: 'edit', item });
  else setEditor({ item, prefill: {} });
 }
 function create(prefill: EventPrefill) {
  if (unavailable() || locked || !canCreate) return;
  setFailure(''); setEditor({ prefill });
 }
 function save(patch: CalendarEventCreateInput, recurrenceModified: boolean, recurrenceEndModified: boolean) {
  if (!editor) return;
  const { item, scope } = editor;
  const { calendar_id, event_timezone, ...update } = patch;
  void mutate(async () => {
   const source = sources.find(candidate => candidate.id === calendar_id);
   if (item && (!item.is_recurring && !patch.recurrence || scope === 'single')) {
    setPendingEvent({ original: occurrenceKey(item), occurrence: {
     ...item, title: patch.title, description: patch.description ?? '', location: patch.location ?? '',
     color: patch.color ?? sources.find(candidate => candidate.id === item.calendar_id)?.color ?? item.color,
     is_all_day: !!patch.is_all_day, start_at: patch.start_at ?? null, end_at: patch.end_at ?? null,
     start_date: patch.start_date ?? null, end_date: patch.end_date ?? null,
    } });
   } else if (!item && source?.is_selected && !patch.recurrence) {
    const id = 'pending:event';
    setPendingEvent({ occurrence: {
     id, event_id: id, master_id: null, occurrence_date: patch.start_date ?? localDate(new Date(patch.start_at!)),
     is_recurring: false, is_exception: false, read_only: false, calendar_id: source.id, calendar_name: source.name,
     calendar_source_type: source.source_type, color: patch.color ?? source.color, title: patch.title,
     description: patch.description ?? '', location: patch.location ?? '', is_all_day: !!patch.is_all_day,
     start_at: patch.start_at ?? null, end_at: patch.end_at ?? null, start_date: patch.start_date ?? null, end_date: patch.end_date ?? null,
     event_timezone: event_timezone ?? 'UTC', recurrence: null, reminders: patch.reminders ?? [],
     display_from_at: null, display_from_date: null, external_html_link: null, version: 0,
    } });
   }
   const saved = await (item
    ? calendarApi.updateEvent(item.event_id, updatePayload(item, update, scope, recurrenceModified, recurrenceEndModified))
    : calendarApi.createEvent(patch));
   setPendingEvent(current => current && { ...current, savedId: saved?.id });
  }, () => setEditor(null));
 }
 function clearDrop() { setPendingDrop(null); setScopeAction(null); }
 function commitDrop(drop: PendingDrop, scope?: EventScope) {
  void mutate(() => calendarApi.updateEvent(drop.item.event_id, updatePayload(drop.item, drop.patch, scope)), clearDrop, clearDrop);
 }
 function reschedule(item: CalendarOccurrence, patch: PendingDrop['patch']) {
  if (unavailable() || locked || item.read_only) return;
  const drop = { item, patch };
  setFailure(''); setPendingDrop(drop);
  if (item.is_recurring) setScopeAction({ kind: 'drop', item });
  else commitDrop(drop);
 }
 function requestDelete(item: CalendarOccurrence) {
  if (unavailable() || item.read_only) return;
  setFailure('');
  if (item.is_recurring) setScopeAction({ kind: 'delete', item });
  else setDeleting(item);
 }
 function remove(item: CalendarOccurrence, scope?: EventScope) {
  if (item.read_only) return;
  void mutate(() => {
   if (!item.is_recurring || scope === 'single') setPendingEvent({ original: occurrenceKey(item) });
   return calendarApi.deleteEvent(item.event_id, item.is_recurring ? { scope, occurrence_date: item.occurrence_date } : {});
  },
   () => { setEditor(null); setScopeAction(null); setDeleting(null); });
 }
 function chooseScope(scope: EventScope) {
  if (unavailable() || !scopeAction) return;
  if (scopeAction.kind === 'drop' && pendingDrop) commitDrop(pendingDrop, scope);
  else if (scopeAction.kind === 'delete') remove(scopeAction.item, scope);
  else { setEditor({ item: scopeAction.item, scope, prefill: {} }); setScopeAction(null); }
 }
 function cancelScope() {
  if (running.current) return;
  if (scopeAction?.kind === 'drop') { setPendingDrop(null); setFailure('未保存：已取消改期。'); }
  setScopeAction(null);
 }
 function closeEditor() { if (!running.current) { setEditor(null); setFailure(''); } }
 function closeDelete() { if (!running.current) { setDeleting(null); setFailure(''); } }
 function preview(occurrences: CalendarOccurrence[]) {
  if (pendingEvent) {
   if (pendingEvent.occurrence && pendingEvent.savedId && occurrences.some(item => item.event_id === pendingEvent.savedId &&
    (!pendingEvent.original || occurrenceKey(item) !== pendingEvent.original))) return occurrences;
   const unchanged = occurrences.filter(item => occurrenceKey(item) !== pendingEvent.original);
   return pendingEvent.occurrence ? [...unchanged, pendingEvent.occurrence] : unchanged;
  }
  return pendingDrop ? occurrences.map(item => occurrenceKey(item) === occurrenceKey(pendingDrop.item) ? { ...item, ...pendingDrop.patch } : item) : occurrences;
 }
 const feedback = <>
  {failure && !editor && !scopeAction && !deleting && <p className="feedback error" role="alert">{failure}</p>}
  {busy && <p className="feedback action-toast action-toast-delayed" role="status">保存中…</p>}
 </>;
 const dialogs = <>
  {editor && <EventModal key={editor.item ? occurrenceKey(editor.item) + ':' + (editor.scope ?? '') : 'create'} {...editor} sources={sources} busy={busy} failure={failure} onSave={save} onDelete={requestDelete} onClose={closeEditor}/>}
  {detail && <ReadOnlyDetailModal item={detail} onClose={() => setDetail(null)}/>}
  {scopeAction && <RecurrenceScopeDialog item={scopeAction.item} action={{ edit: '编辑', drop: '改期', delete: '删除' }[scopeAction.kind]} busy={busy} failure={failure} onChoose={chooseScope} onClose={cancelScope}/>}
  {deleting && <CalendarDialog title="删除日程" busy={busy} onClose={closeDelete}>{dismiss => <>
   <p>确认删除「{deleting.title}」？</p>{failure && <p role="alert" className="feedback error">{failure}</p>}
   <div className="actions"><button className="danger" disabled={busy} onClick={() => remove(deleting)}>确认删除</button><button disabled={busy} onClick={dismiss}>取消</button></div>
  </>}</CalendarDialog>}
 </>;
 return { open, create, reschedule, preview, canCreate, busy, locked, feedback, dialogs };
}
