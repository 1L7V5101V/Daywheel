import { api } from '../api';
import { ApiError } from '../api/client';
import { timewheelApi, type Categories, type Records, type Selection } from '../api/timewheel';
import { todosApi, type TodoResponse } from '../api/todos';
import { journalApi, type JournalEntries, type JournalItem } from '../api/journal';
import { calendarApi, type CalendarOccurrence } from '../api/calendar';
import { syncApi, type OfflineIntentInput, type OfflineIntentType } from '../api/sync';
import type { Settings } from '../api/types';
import { localDate, dayRange, toWholeSecondIso } from '../lib/timewheel';
import { deviceTimezone, timestampMilliseconds } from '../lib/theme';
import { applyJournalEntry } from '../lib/journal';
import { previewNewTodo } from '../lib/todo';
import {
 computeOfflineJournalPreview, computeOfflineTimewheelPreview, computeOfflineTodoPreview,
 defaultStorage, enqueueOfflineIntent, offlineIntentPreview, readOfflineQueue, replayOfflineQueue,
 previewOnlineTimewheelWrite, scopedStorage, type StorageLike,
} from './offlineQueue';

export interface DesktopSnapshot {
 settings: Settings;
 wheel: Records;
 categories: Categories;
 todos: TodoResponse[];
 journalItems: JournalItem[];
 journal: JournalEntries;
 occurrences: CalendarOccurrence[];
}
interface SyncState {
 snapshot: DesktopSnapshot | null;
 queue: OfflineIntentInput[];
 busy: boolean;
 preview?: { version: number; patch: Partial<Pick<DesktopSnapshot, 'wheel' | 'todos' | 'journal'>> };
}
export function journalDateAt(now: number, timeZone: string): string {
 const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
 return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)!.value).join('-');
}

/** One server/account owns its queue, authoritative snapshot and complete sync lifecycle.
 * Subscribing starts it; removing the last subscriber invalidates every in-flight operation.
 * Network variation uses the existing HTTP transport adapter, storage can be local or in memory.
 */
export function createOfflineIntentSync({ serverUrl, userId, storage = defaultStorage(), offline = false,
 onConnection, notice, clock = Date.now,
}: {
 serverUrl: string;
 userId: string;
 storage?: StorageLike;
 offline?: boolean;
 onConnection: (connected: boolean) => void;
 notice: (message: string) => void;
 clock?: () => number;
}) {
 const scoped = scopedStorage(storage, `${serverUrl}|${userId}`);
 const cachedState = (): SyncState => {
  let snapshot: DesktopSnapshot | null = null;
  let queue: OfflineIntentInput[] = [];
  try { snapshot = JSON.parse(scoped.getItem('snapshot.v1') ?? 'null'); } catch { /* no usable snapshot */ }
  try { queue = readOfflineQueue(scoped); } catch { /* sync reports corruption without discarding storage */ }
  return { snapshot, queue, busy: false };
 };
 let state = cachedState();
 let cachedPreview: { validFrom: number; value: DesktopSnapshot } | undefined;
 let active = false, generation = 0, writeVersion = 0;
 let syncFlight: Promise<void> | null = null;
 const listeners = new Set<() => void>();
 const captureActive = () => {
  const run = generation;
  return () => active && generation === run;
 };
 const publish = (patch: Partial<SyncState>) => {
  cachedPreview = undefined;
  state = { ...state, ...patch };
  listeners.forEach(listener => listener());
 };
 const networkError = (error: unknown) => { if ((error as ApiError).status === 0) onConnection(false); };
 const background = (flight: Promise<unknown>, isActive = captureActive()) => {
  void flight.catch(error => { if (isActive()) notice((error as Error).message); });
 };
 const save = (snapshot: DesktopSnapshot) => {
  scoped.setItem('snapshot.v1', JSON.stringify(snapshot));
  const preview = state.preview;
  publish({ snapshot, preview: preview?.version === writeVersion ? preview : undefined });
 };
 const reconcileQueue = () => {
  const queue = readOfflineQueue(scoped);
  publish({ queue });
  return queue;
 };

 async function refresh(isActive: () => boolean): Promise<void> {
  // sync() serializes reads and replays. Only writes may invalidate a read.
  while (isActive()) {
   const version = writeVersion;
   const isCurrent = () => isActive() && version === writeVersion;
   try {
    const settings = await api.settings();
    if (!isCurrent()) continue;
    const at = clock(), day = localDate(new Date(at)), [start, end] = dayRange(day);
    const journalDay = journalDateAt(at, settings.primary_timezone);
    // Include older gaps so mark-unrecorded previews cover the full elapsed timeline.
    const first = settings.first_record_start_at;
    const from = first == null ? start : typeof first === 'number' ? (Math.abs(first) < 1e12 ? first * 1000 : first) : Date.parse(first);
    const [wheel, categories, todos, journalItems, journal, events] = await Promise.all([
     timewheelApi.records(Math.min(from, start), end), timewheelApi.categories(true), todosApi.list(), journalApi.items(), journalApi.entries(journalDay, journalDay),
     calendarApi.events({ from: toWholeSecondIso(start), to: toWholeSecondIso(Math.max(end, at + 30 * 60_000)), tz: deviceTimezone() }),
    ]);
    if (!isCurrent()) continue;
    save({ settings, wheel, categories, todos: [...todos.incomplete, ...todos.completed], journalItems, journal, occurrences: events.occurrences });
    if (isCurrent()) onConnection(true);
    return;
   } catch (error) {
    // Discard obsolete failures as well as obsolete data, then read after the write.
    if (!isCurrent()) continue;
    networkError(error);
    throw error;
   }
  }
 }

 function sync(): Promise<void> {
  const isActive = captureActive();
  if (!isActive()) return Promise.resolve();
  if (syncFlight) return syncFlight;
  const run = async () => {
   while (isActive()) {
    const pending = readOfflineQueue(scoped);
    let sentIds: string[] = [];
    if (pending.length) {
     await replayOfflineQueue({ storage: scoped, isActive, replayFn: async request => {
      sentIds = request.intents.map(intent => intent.intent_id);
      try { return await syncApi.replay(request); }
      catch (error) {
       if (!isActive()) return { synced_count: 0, adjusted_count: 0, affected_modules: [], results: [] };
       networkError(error);
       throw error;
      }
     }, onSynced: message => { if (isActive() && message) notice(message); } });
     if (!isActive()) return;
    }
    const remaining = reconcileQueue();
    const remainingIds = new Set(remaining.map(intent => intent.intent_id));
    const progressed = sentIds.some(id => !remainingIds.has(id));
    if (progressed) writeVersion++;
    await refresh(isActive);
    if (!isActive()) return;
    // Enqueues during the final refresh must be drained before sync resolves.
    const afterRefresh = reconcileQueue();
    if (!afterRefresh.length || (pending.length > 0 && !progressed)) return;
   }
  };
  const flight = Promise.resolve().then(run).finally(() => {
   if (syncFlight === flight) syncFlight = null;
   // Acknowledgements are durable even if the subsequent snapshot read fails.
   if (isActive()) reconcileQueue();
  });
  syncFlight = flight;
  return flight;
 }

 async function write(action: (isActive: () => boolean) => Promise<void>): Promise<boolean> {
  const isActive = captureActive();
  if (!isActive() || state.busy) return false;
  publish({ busy: true });
  try {
   if (!isActive()) return false;
   await action(isActive);
   return isActive();
  } catch (error) {
   if (!isActive()) return false;
   networkError(error);
   notice((error as Error).message);
   return false;
  } finally { if (isActive()) publish({ busy: false, preview: undefined }); }
 }

 function stage(patch: NonNullable<SyncState['preview']>['patch']) {
  publish({ preview: { version: writeVersion, patch } });
 }

 const act = (type: OfflineIntentType, payload: Record<string, unknown>): Promise<boolean> => {
  if (!state.snapshot) return Promise.resolve(false);
  return write(async isActive => {
   if (offline || readOfflineQueue(scoped).length || syncFlight) {
    const at = clock(), input = { intent_type: type, triggered_at: toWholeSecondIso(at), payload };
    const preview = offlineIntentPreview(state.snapshot!.wheel, readOfflineQueue(scoped), { ...input, intent_id: 'preview', client_seq: Number.MAX_SAFE_INTEGER }, at);
    enqueueOfflineIntent({ ...input, preview }, scoped);
    reconcileQueue();
    notice('已保存在本机，联网后自动同步');
    if (!offline) background(sync(), isActive);
    return;
   }
   const base = state.snapshot!;
   const at = clock();
   const intent = { intent_type: type, triggered_at: toWholeSecondIso(at), payload, intent_id: 'saving', client_seq: 0 };
   if (type === 'timewheel.quick' || type === 'timewheel.backfill' || type === 'timewheel.mark_unrecorded')
    stage({ wheel: previewOnlineTimewheelWrite(base.wheel, type, payload, at) });
   else if (type === 'todo.complete' || type === 'todo.uncomplete')
    stage({ todos: computeOfflineTodoPreview(base.todos, [intent]) });
   else stage({ journal: { ...base.journal, entries: computeOfflineJournalPreview(base.journal.entries, [intent]) } });
   if (type === 'timewheel.quick') await timewheelApi.quick(String(payload.activity_type_id));
   else if (type === 'timewheel.backfill') await timewheelApi.backfill(payload as unknown as Selection & { end_at: string });
   else if (type === 'timewheel.mark_unrecorded') await timewheelApi.markUnrecorded();
   else if (type === 'todo.complete' || type === 'todo.uncomplete') {
    const request = type === 'todo.complete' ? todosApi.complete : todosApi.uncomplete;
    const result = await request(String(payload.todo_id));
    if (!isActive()) return;
    writeVersion++;
    const current = state.snapshot!;
    save({ ...current, todos: [...current.todos.filter(todo => todo.id !== result.id), result] });
    await sync();
    return;
   }
   else {
    const item = String(payload.item_id), date = String(payload.entry_date);
    const result = type === 'journal.increment' ? await journalApi.increment(item, date) : await journalApi.clear(item, date);
    if (!isActive()) return;
    writeVersion++;
    save({ ...state.snapshot!, journal: applyJournalEntry(state.snapshot!.journal, result) });
    await sync();
    return;
   }
   if (!isActive()) return;
   writeVersion++;
   await sync();
  });
 };
 const addTodo = (title: string): Promise<boolean> => {
  if (!active) return Promise.resolve(false);
  if (offline) { notice('当前离线，新增待办需要联网'); return Promise.resolve(false); }
  return write(async isActive => {
   if (state.snapshot) stage({ todos: [...computeOfflineTodoPreview(state.snapshot.todos, state.queue), previewNewTodo(title, toWholeSecondIso(clock()))] });
   const result = await todosApi.create(title);
   if (!isActive()) return;
   writeVersion++;
   if (state.snapshot) save({ ...state.snapshot, todos: [...state.snapshot.todos.filter(todo => todo.id !== result.id), result] });
   await sync();
  });
 };
 const dateKey = (now: number) => localDate(new Date(now)) + '|' + (state.snapshot ? journalDateAt(now, state.snapshot.settings.primary_timezone) : '');
 let lastDate = dateKey(clock());

 return {
  getState: () => state,
  subscribe(listener: () => void) {
   const notify = () => listener();
   listeners.add(notify);
   if (listeners.size === 1) {
    generation++;
    active = true;
    publish(cachedState());
    lastDate = dateKey(clock());
    background(sync());
   }
   return () => {
    if (!listeners.delete(notify)) return;
    if (!listeners.size) {
     active = false;
     generation++;
     syncFlight = null;
    }
   };
  },
  updateContext(context: { offline: boolean; now: number }) {
   offline = context.offline;
   const nextDate = dateKey(context.now);
   if (nextDate !== lastDate) {
    lastDate = nextDate;
    if (active && !offline) background(sync());
   }
  },
  preview(now: number): DesktopSnapshot | null {
   const { snapshot, queue, preview } = state;
   if (!snapshot) return null;
   if (!queue.length) return preview ? { ...snapshot, ...preview.patch } : snapshot;
   if (cachedPreview && now >= cachedPreview.validFrom) return cachedPreview.value;
   const value = {
    ...snapshot,
    wheel: preview?.patch.wheel ?? computeOfflineTimewheelPreview(snapshot.wheel, queue, now),
    todos: preview?.patch.todos ?? computeOfflineTodoPreview(snapshot.todos, queue),
    journal: preview?.patch.journal ?? { ...snapshot.journal, entries: computeOfflineJournalPreview(snapshot.journal.entries, queue) },
   };
   // Wheel intents clamp future timestamps to the clock. Once all have elapsed,
   // the same overlay is valid across ticks until the next state change.
   const validFrom = queue.reduce((latest, intent) => intent.intent_type.startsWith('timewheel.')
    ? Math.max(latest, timestampMilliseconds(intent.triggered_at)) : latest, -Infinity);
   if (now >= validFrom) cachedPreview = { validFrom, value };
   return value;
  },
  act, addTodo, sync,
 };
}
