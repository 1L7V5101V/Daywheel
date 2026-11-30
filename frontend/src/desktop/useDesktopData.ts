import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ApiError } from '../api/client';
import { timewheelApi, type Categories, type Records, type Selection } from '../api/timewheel';
import { todosApi, type TodoResponse } from '../api/todos';
import { journalApi, type JournalEntries, type JournalItem } from '../api/journal';
import { calendarApi, type CalendarOccurrence } from '../api/calendar';
import { syncApi, type OfflineIntentInput, type OfflineIntentType } from '../api/sync';
import type { Settings, User } from '../api/types';
import { localDate, dayRange, toWholeSecondIso } from '../lib/timewheel';
import { deviceTimezone } from '../lib/theme';
import { applyJournalEntry } from '../lib/journal';
import { computeOfflineJournalPreview, computeOfflineTimewheelPreview, computeOfflineTodoPreview, defaultStorage, enqueueOfflineIntent, offlineIntentPreview, readOfflineQueue, replayOfflineQueue, scopedStorage } from './offlineQueue';

export interface DesktopSnapshot {
 settings: Settings;
 wheel: Records;
 categories: Categories;
 todos: TodoResponse[];
 journalItems: JournalItem[];
 journal: JournalEntries;
 occurrences: CalendarOccurrence[];
}
export function journalDateAt(now: number, timeZone: string): string {
 const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
 return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)!.value).join('-');
}
export function useDesktopData({ user, serverUrl, offline, onConnection, notice, now }: {
 user: User; serverUrl: string; offline: boolean; onConnection: (connected: boolean) => void; notice: (message: string) => void; now: number;
}) {
 const storage = useMemo(() => scopedStorage(defaultStorage(), `${serverUrl}|${user.id}`), [serverUrl, user.id]);
 const [snapshot, setSnapshot] = useState<DesktopSnapshot | null>(() => {
  try { return JSON.parse(storage.getItem('snapshot.v1') ?? 'null'); } catch { return null; }
 });
 const [queue, setQueue] = useState<OfflineIntentInput[]>(() => { try { return readOfflineQueue(storage); } catch { return []; } });
 const [busy, setBusy] = useState(false);
 const lock = useRef(false), mounted = useRef(true);
 const current = useRef({ snapshot, queue, offline, now });
 current.current = { snapshot, queue, offline, now };
 const refreshFlight = useRef<Promise<void> | null>(null);
 const save = useCallback((data: DesktopSnapshot) => {
  if (!mounted.current) return;
  storage.setItem('snapshot.v1', JSON.stringify(data));
  current.current.snapshot = data;
  setSnapshot(data);
 }, [storage]);
 const refresh = useCallback((): Promise<void> => {
  if (refreshFlight.current) return refreshFlight.current;
  const run = async () => {
   const settings = await api.settings();
   const at = Date.now(), day = localDate(new Date(at)), [start, end] = dayRange(day);
   const journalDay = journalDateAt(at, settings.primary_timezone);
   // Load from the first anchor so mark-unrecorded previews also preserve older gaps.
   const first = settings.first_record_start_at;
   const from = first == null ? start : typeof first === 'number' ? (Math.abs(first) < 1e12 ? first * 1000 : first) : Date.parse(first);
   const [wheel, categories, todos, journalItems, journal, events] = await Promise.all([
    timewheelApi.records(Math.min(from, start), end), timewheelApi.categories(), todosApi.list(), journalApi.items(), journalApi.entries(journalDay, journalDay),
    calendarApi.events({ from: toWholeSecondIso(start), to: toWholeSecondIso(Math.max(end, at + 30 * 60_000)), tz: deviceTimezone() }),
   ]);
   save({ settings, wheel, categories, todos: [...todos.incomplete, ...todos.completed], journalItems, journal, occurrences: events.occurrences });
   if (mounted.current) onConnection(true);
  };
  refreshFlight.current = run().catch(error => { if ((error as ApiError).status === 0 && mounted.current) onConnection(false); throw error; }).finally(() => { refreshFlight.current = null; });
  return refreshFlight.current;
 }, [save, onConnection]);
 const syncFlight = useRef<Promise<void> | null>(null);
 const sync = useCallback((): Promise<void> => {
  if (syncFlight.current) return syncFlight.current;
  const run = async () => {
   let pending = readOfflineQueue(storage);
   while (pending.length) {
    const before = pending.length;
    await replayOfflineQueue({ storage, replayFn: async request => {
     try { return await syncApi.replay(request); }
     catch (error) { if ((error as ApiError).status === 0) onConnection(false); throw error; }
    }, onSynced: async message => { if (message) notice(message); await refresh(); } });
    pending = readOfflineQueue(storage);
    if (mounted.current) { current.current.queue = pending; setQueue(pending); }
    if (pending.length >= before) return;
   }
   await refresh();
  };
  syncFlight.current = run().finally(() => {
   syncFlight.current = null;
   // Replay acknowledgements are durable even if the subsequent snapshot read fails.
   // Always reconcile, including the next sync after an empty persisted queue.
   const pending = readOfflineQueue(storage);
   if (mounted.current) { current.current.queue = pending; setQueue(pending); }
  });
  return syncFlight.current;
 }, [storage, refresh, onConnection, notice]);
 useEffect(() => {
  mounted.current = true;
  void sync().catch(error => notice((error as Error).message));
  return () => { mounted.current = false; };
 }, [sync, notice]);
 const dateKey = localDate(new Date(now)) + '|' + (snapshot ? journalDateAt(now, snapshot.settings.primary_timezone) : '');
 const lastDate = useRef(dateKey);
 useEffect(() => { if (lastDate.current !== dateKey) { lastDate.current = dateKey; if (!offline) void refresh().catch(error => notice((error as Error).message)); } }, [dateKey, offline, refresh, notice]);
 const act = useCallback(async (type: OfflineIntentType, payload: Record<string, unknown>): Promise<boolean> => {
  if (lock.current || !current.current.snapshot) return false;
  lock.current = true; setBusy(true);
  try {
   const data = current.current;
   if (data.offline || readOfflineQueue(storage).length || syncFlight.current) {
    const input = { intent_type: type, triggered_at: toWholeSecondIso(Date.now()), payload };
    const preview = offlineIntentPreview(data.snapshot!.wheel, data.queue, { ...input, intent_id: 'preview', client_seq: Number.MAX_SAFE_INTEGER }, Date.now());
    enqueueOfflineIntent({ ...input, preview }, storage);
    const pending = readOfflineQueue(storage);
    current.current.queue = pending; setQueue(pending);
    notice('已保存在本机，联网后自动同步');
    if (!data.offline) void sync().catch(error => notice((error as Error).message));
    return true;
   }
   if (type === 'timewheel.quick') await timewheelApi.quick(String(payload.activity_type_id));
   else if (type === 'timewheel.backfill') await timewheelApi.backfill(payload as unknown as Selection & { end_at: string });
   else if (type === 'timewheel.mark_unrecorded') await timewheelApi.markUnrecorded();
   else if (type === 'todo.complete') await todosApi.complete(String(payload.todo_id));
   else if (type === 'todo.uncomplete') await todosApi.uncomplete(String(payload.todo_id));
   else {
    const item = String(payload.item_id), date = String(payload.entry_date);
    const result = type === 'journal.increment' ? await journalApi.increment(item, date) : await journalApi.clear(item, date);
    save({ ...data.snapshot!, journal: applyJournalEntry(data.snapshot!.journal, result) });
   }
   await refresh();
   return true;
  } catch (error) {
   if ((error as ApiError).status === 0) onConnection(false);
   notice((error as Error).message); return false;
  } finally { lock.current = false; if (mounted.current) setBusy(false); }
 }, [storage, notice, refresh, save, sync, onConnection]);
 const addTodo = async (title: string): Promise<boolean> => {
  if (current.current.offline) { notice('当前离线，新增待办需要联网'); return false; }
  if (lock.current) return false;
  lock.current = true; setBusy(true);
  try { await todosApi.create(title); await refresh(); return true; }
  catch (error) { if ((error as ApiError).status === 0) onConnection(false); notice((error as Error).message); return false; }
  finally { lock.current = false; setBusy(false); }
 };
 const preview = useMemo(() => snapshot ? {
  ...snapshot, wheel: computeOfflineTimewheelPreview(snapshot.wheel, queue, now), todos: computeOfflineTodoPreview(snapshot.todos, queue),
  journal: { ...snapshot.journal, entries: computeOfflineJournalPreview(snapshot.journal.entries, queue) },
 } : null, [snapshot, queue, now]);
 return { snapshot: preview, queue, busy, act, addTodo, refresh, sync };
}
