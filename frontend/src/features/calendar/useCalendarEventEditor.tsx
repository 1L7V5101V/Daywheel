import { useRef, useState } from 'react';
import { calendarApi, calendarFailure, type CalendarEventCreateInput, type CalendarEventUpdateInput, type CalendarOccurrence, type CalendarSource } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { occurrenceKey } from '../../lib/calendarGrid';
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
   running.current = false; setBusy(false);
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
  void mutate(() => item
   ? calendarApi.updateEvent(item.event_id, updatePayload(item, update, scope, recurrenceModified, recurrenceEndModified))
   : calendarApi.createEvent(patch), () => setEditor(null));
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
  void mutate(() => calendarApi.deleteEvent(item.event_id, item.is_recurring ? { scope, occurrence_date: item.occurrence_date } : {}),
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
