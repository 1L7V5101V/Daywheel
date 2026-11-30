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
 const lock = useRef(false), mounted = useRef(false), activeRun = useRef(0);
 const identity = useRef(storage);
 identity.current = storage;
 const captureActive = useCallback(() => {
  const epoch = activeRun.current;
  return () => mounted.current && activeRun.current === epoch && identity.current === storage;
 }, [storage]);
 const current = useRef({ snapshot, queue, offline, now });
 current.current = { snapshot, queue, offline, now };
 const refreshFlight = useRef<Promise<void> | null>(null);
 const save = useCallback((data: DesktopSnapshot, isActive = captureActive()) => {
  if (!isActive()) return;
  storage.setItem('snapshot.v1', JSON.stringify(data));
  current.current.snapshot = data;
  setSnapshot(data);
 }, [storage, captureActive]);
 const refresh = useCallback((isActive = captureActive()): Promise<void> => {
  if (!isActive()) return Promise.resolve();
  if (refreshFlight.current) return refreshFlight.current;
  const run = async () => {
   if (!isActive()) return;
   const settings = await api.settings();
   if (!isActive()) return;
   const at = Date.now(), day = localDate(new Date(at)), [start, end] = dayRange(day);
   const journalDay = journalDateAt(at, settings.primary_timezone);
   // Load from the first anchor so mark-unrecorded previews also preserve older gaps.
   const first = settings.first_record_start_at;
   const from = first == null ? start : typeof first === 'number' ? (Math.abs(first) < 1e12 ? first * 1000 : first) : Date.parse(first);
   const [wheel, categories, todos, journalItems, journal, events] = await Promise.all([
    timewheelApi.records(Math.min(from, start), end), timewheelApi.categories(true), todosApi.list(), journalApi.items(), journalApi.entries(journalDay, journalDay),
    calendarApi.events({ from: toWholeSecondIso(start), to: toWholeSecondIso(Math.max(end, at + 30 * 60_000)), tz: deviceTimezone() }),
   ]);
   if (!isActive()) return;
   save({ settings, wheel, categories, todos: [...todos.incomplete, ...todos.completed], journalItems, journal, occurrences: events.occurrences }, isActive);
   if (isActive()) onConnection(true);
  };
  const flight = run().catch(error => { if (!isActive()) return; if ((error as ApiError).status === 0) onConnection(false); throw error; }).finally(() => { if (refreshFlight.current === flight) refreshFlight.current = null; });
  refreshFlight.current = flight;
  return flight;
 }, [save, onConnection, captureActive]);
 const syncFlight = useRef<Promise<void> | null>(null);
 const sync = useCallback((): Promise<void> => {
  const isActive = captureActive();
  if (!isActive()) return Promise.resolve();
  if (syncFlight.current) return syncFlight.current;
  const run = async () => {
   while (isActive()) {
    const pending = readOfflineQueue(storage);
    let sentIds: string[] = [];
    if (pending.length) {
     await replayOfflineQueue({ storage, isActive, replayFn: async request => {
      if (!isActive()) return { synced_count: 0, adjusted_count: 0, affected_modules: [], results: [] };
      sentIds = request.intents.map(intent => intent.intent_id);
      try { return await syncApi.replay(request); }
      catch (error) { if (!isActive()) return { synced_count: 0, adjusted_count: 0, affected_modules: [], results: [] }; if ((error as ApiError).status === 0) onConnection(false); throw error; }
     }, onSynced: message => { if (isActive() && message) notice(message); } });
     if (!isActive()) return;
    }
    const remaining = readOfflineQueue(storage);
    current.current.queue = remaining; setQueue(remaining);
    const remainingIds = new Set(remaining.map(intent => intent.intent_id));
    const progressed = sentIds.some(id => !remainingIds.has(id));
    await refresh(isActive);
    if (!isActive()) return;
    // act() may have appended work while the authoritative refresh was in flight.
    const afterRefresh = readOfflineQueue(storage);
    current.current.queue = afterRefresh; setQueue(afterRefresh);
    if (!afterRefresh.length || (pending.length > 0 && !progressed)) return;
   }
  };
  const flight = run().finally(() => {
   if (syncFlight.current === flight) syncFlight.current = null;
   // Replay acknowledgements are durable even if the subsequent snapshot read fails.
   // Always reconcile, including the next sync after an empty persisted queue.
   if (!isActive()) return;
   const pending = readOfflineQueue(storage);
   current.current.queue = pending; setQueue(pending);
  });
  syncFlight.current = flight;
  return flight;
 }, [storage, refresh, onConnection, notice, captureActive]);
 useEffect(() => {
  activeRun.current++;
  mounted.current = true;
  lock.current = false; setBusy(false);
  let cached: DesktopSnapshot | null = null;
  try { cached = JSON.parse(storage.getItem('snapshot.v1') ?? 'null'); } catch { /* no usable cached snapshot */ }
  current.current.snapshot = cached; setSnapshot(cached);
  let pending: OfflineIntentInput[] = [];
  try { pending = readOfflineQueue(storage); } catch { /* sync reports corrupt queues without discarding storage */ }
  current.current.queue = pending; setQueue(pending);
  const isActive = captureActive();
  void sync().catch(error => { if (isActive()) notice((error as Error).message); });
  return () => { mounted.current = false; activeRun.current++; refreshFlight.current = null; syncFlight.current = null; };
 }, [sync, notice, storage, captureActive]);
 const dateKey = localDate(new Date(now)) + '|' + (snapshot ? journalDateAt(now, snapshot.settings.primary_timezone) : '');
 const lastDate = useRef(dateKey);
 useEffect(() => { if (lastDate.current !== dateKey) { lastDate.current = dateKey; const isActive = captureActive(); if (!offline) void refresh(isActive).catch(error => { if (isActive()) notice((error as Error).message); }); } }, [dateKey, offline, refresh, notice, captureActive]);
 const act = useCallback(async (type: OfflineIntentType, payload: Record<string, unknown>): Promise<boolean> => {
  const isActive = captureActive();
  if (!isActive() || lock.current || !current.current.snapshot) return false;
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
    if (!data.offline) void sync().catch(error => { if (isActive()) notice((error as Error).message); });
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
    if (!isActive()) return false;
    save({ ...data.snapshot!, journal: applyJournalEntry(data.snapshot!.journal, result) }, isActive);
   }
   if (!isActive()) return false;
   await refresh(isActive);
   return isActive();
  } catch (error) {
   if (!isActive()) return false;
   if ((error as ApiError).status === 0) onConnection(false);
   notice((error as Error).message); return false;
  } finally { if (isActive()) { lock.current = false; setBusy(false); } }
 }, [storage, notice, refresh, save, sync, onConnection, captureActive]);
 const addTodo = async (title: string): Promise<boolean> => {
  const isActive = captureActive();
  if (!isActive()) return false;
  if (current.current.offline) { notice('当前离线，新增待办需要联网'); return false; }
  if (lock.current) return false;
  lock.current = true; setBusy(true);
  try { await todosApi.create(title); if (!isActive()) return false; await refresh(isActive); return isActive(); }
  catch (error) { if (!isActive()) return false; if ((error as ApiError).status === 0) onConnection(false); notice((error as Error).message); return false; }
  finally { if (isActive()) { lock.current = false; setBusy(false); } }
 };
 const preview = useMemo(() => snapshot ? {
  ...snapshot, wheel: computeOfflineTimewheelPreview(snapshot.wheel, queue, now), todos: computeOfflineTodoPreview(snapshot.todos, queue),
  journal: { ...snapshot.journal, entries: computeOfflineJournalPreview(snapshot.journal.entries, queue) },
 } : null, [snapshot, queue, now]);
 return { snapshot: preview, queue, busy, act, addTodo, refresh, sync };
}
