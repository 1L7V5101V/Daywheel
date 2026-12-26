import type { OfflineIntentInput, OfflineIntentType, OfflineReplayRequest, OfflineReplayResponse } from '../api/sync';
import type { ActivityRecord, Records } from '../api/timewheel';
import type { TodoResponse } from '../api/todos';
import type { JournalEntry } from '../api/journal';
import { toWholeSecondIso } from '../lib/timewheel';
import { timestampMilliseconds } from '../lib/theme';

export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export function createMemoryStorage(): StorageLike {
 const values = new Map<string, string>();
 return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } };
}
const memoryStorage = createMemoryStorage();
export function defaultStorage(): StorageLike {
 try { if (typeof localStorage !== 'undefined') return localStorage; } catch { /* sandboxed browser */ }
 return memoryStorage;
}
// One wrapper per signed-in server/user keeps pending work out of other accounts.
export function scopedStorage(storage: StorageLike, scope: string): StorageLike {
 const prefix = `daywheel.desktop.${encodeURIComponent(scope)}.`;
 return { getItem: key => storage.getItem(prefix + key), setItem: (key, value) => storage.setItem(prefix + key, value), removeItem: key => storage.removeItem(prefix + key) };
}
export const QUEUE_KEY = 'offline-intents.v1';
const allowed = new Set<OfflineIntentType>(['timewheel.quick', 'timewheel.backfill', 'timewheel.mark_unrecorded', 'todo.complete', 'todo.uncomplete', 'journal.increment', 'journal.clear']);
interface QueueState { client_seq: number; intents: OfflineIntentInput[] }
function state(storage: StorageLike): QueueState {
 const raw = storage.getItem(QUEUE_KEY);
 if (!raw) return { client_seq: 0, intents: [] };
 // Corruption must be visible, never silently discard unsynced work.
 const data = JSON.parse(raw) as QueueState;
 if (!Number.isSafeInteger(data.client_seq) || !Array.isArray(data.intents) || data.intents.some(item => !allowed.has(item.intent_type) || !Number.isSafeInteger(item.client_seq) || !item.intent_id || !Number.isFinite(timestampMilliseconds(item.triggered_at)))) throw new Error('离线队列无法读取，请保留本机数据后重试');
 return data;
}
export function readOfflineQueue(storage = defaultStorage()): OfflineIntentInput[] { return state(storage).intents; }
export function enqueueOfflineIntent(input: Omit<OfflineIntentInput, 'intent_id' | 'client_seq'>, storage = defaultStorage()): OfflineIntentInput {
 if (!allowed.has(input.intent_type)) throw new Error('此操作需要联网');
 if (!Number.isFinite(timestampMilliseconds(input.triggered_at))) throw new RangeError('无效的时间');
 const data = state(storage);
 const seq = Math.max(data.client_seq, ...data.intents.map(item => item.client_seq)) + 1;
 const intent: OfflineIntentInput = { ...input, client_seq: seq, intent_id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${seq}-${Math.random().toString(36).slice(2)}` };
 storage.setItem(QUEUE_KEY, JSON.stringify({ client_seq: seq, intents: [...data.intents, intent] }));
 return intent;
}
function ordered(queue: readonly OfflineIntentInput[]) {
 return [...queue].sort((a, b) => timestampMilliseconds(a.triggered_at) - timestampMilliseconds(b.triggered_at) || a.client_seq - b.client_seq || a.intent_id.localeCompare(b.intent_id));
}
function applyWheelIntent(snapshot: Records, intent: OfflineIntentInput, nowMs: number, latestEnd = -Infinity): { snapshot: Records; preview?: { start_at: string; end_at: string } } {
 let records = snapshot.records.map(record => ({ ...record }));
 let first = snapshot.first_record_start_at;
 const at = Math.floor(Math.min(timestampMilliseconds(intent.triggered_at), nowMs) / 1000) * 1000;
 let span: { start_at: string; end_at: string } | undefined;
 const insert = (start: number, end: number, activity: string | null, unrecorded: boolean, placeholder = false) => {
  if (!(end > start)) return;
  const same = (r: ActivityRecord) => !r.deleted_at && r.activity_type_id === activity && r.is_unrecorded === unrecorded;
  const left = records.find(r => same(r) && Date.parse(r.end_at) === start);
  const right = records.find(r => same(r) && Date.parse(r.start_at) === end);
  const note = typeof intent.payload.note === 'string' ? intent.payload.note : '';
  const record: ActivityRecord = { id: left?.id ?? right?.id ?? `offline:${intent.intent_id}:${start}`, activity_type_id: activity, is_unrecorded: unrecorded,
   start_at: left?.start_at ?? toWholeSecondIso(start), end_at: right?.end_at ?? toWholeSecondIso(end), note: [left?.note, note, right?.note].filter(Boolean).join('\n'), is_placeholder: placeholder, deleted_at: null };
  records = [...records.filter(r => r !== left && r !== right), record];
  span = { start_at: span?.start_at ?? toWholeSecondIso(start), end_at: toWholeSecondIso(end) };
 };
 if (intent.intent_type === 'timewheel.quick' && !first) {
  first = toWholeSecondIso(at);
  insert(at, at + 60_000, String(intent.payload.activity_type_id), false, true);
 } else if (first && intent.intent_type === 'timewheel.mark_unrecorded') {
  let cursor = Date.parse(first);
  for (const record of [...records].filter(r => !r.deleted_at).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))) {
   if (Date.parse(record.start_at) >= at) break;
   if (Date.parse(record.start_at) > cursor) insert(cursor, Date.parse(record.start_at), null, true);
   cursor = Math.max(cursor, Date.parse(record.end_at));
  }
  insert(cursor, at, null, true);
 } else if (first && (intent.intent_type === 'timewheel.quick' || intent.intent_type === 'timewheel.backfill')) {
  const end = intent.intent_type === 'timewheel.quick' ? at : Math.min(at, timestampMilliseconds(intent.payload.end_at as string | number));
  const active = records.filter(r => !r.deleted_at);
  const anchor = Math.max(Date.parse(first), latestEnd, ...active.filter(r => Date.parse(r.start_at) < end).map(r => Date.parse(r.end_at)));
  if (!active.some(r => r.is_placeholder && end < Date.parse(r.end_at))) insert(anchor, end, typeof intent.payload.activity_type_id === 'string' ? intent.payload.activity_type_id : null, intent.payload.is_unrecorded === true);
 }
 records.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
 return { snapshot: { ...snapshot, records, first_record_start_at: first, latest_record_end_at: records.filter(r => !r.deleted_at).at(-1)?.end_at ?? null }, preview: span };
}
export function previewOnlineTimewheelWrite(snapshot: Records, intent_type: OfflineIntentType, payload: Record<string, unknown>, at: number): Records {
 const latestEnd = snapshot.latest_record_end_at ? Date.parse(snapshot.latest_record_end_at) : -Infinity;
 if (latestEnd > at) return snapshot;
 return applyWheelIntent(snapshot, { intent_type, payload, triggered_at: toWholeSecondIso(at), intent_id: 'saving', client_seq: 0 }, at, latestEnd).snapshot;
}
export function computeOfflineTimewheelPreview(snapshot: Records, queue: readonly OfflineIntentInput[], nowMs: number): Records {
 const intents = queue.filter(intent => intent.intent_type.startsWith('timewheel.'));
 if (!intents.length) return snapshot;
 return ordered(intents).reduce((preview, intent) => applyWheelIntent(preview, intent, nowMs).snapshot, snapshot);
}
export function offlineIntentPreview(snapshot: Records, queue: readonly OfflineIntentInput[], intent: OfflineIntentInput, nowMs: number) {
 if (!intent.intent_type.startsWith('timewheel.')) return undefined;
 return applyWheelIntent(computeOfflineTimewheelPreview(snapshot, queue, nowMs), intent, nowMs).preview;
}
export function computeOfflineTodoPreview(todos: readonly TodoResponse[], queue: readonly OfflineIntentInput[]): TodoResponse[] {
 const result = todos.map(todo => ({ ...todo }));
 for (const intent of ordered(queue)) {
  if (intent.intent_type !== 'todo.complete' && intent.intent_type !== 'todo.uncomplete') continue;
  const todo = result.find(item => item.id === intent.payload.todo_id && !item.deleted_at);
  if (!todo) continue;
  const at = toWholeSecondIso(timestampMilliseconds(intent.triggered_at));
  if (intent.intent_type === 'todo.complete' && !todo.completed_at) todo.completed_at = at;
  else if (intent.intent_type === 'todo.uncomplete' && todo.completed_at) { todo.completed_at = null; todo.incomplete_since = at; }
 }
 return result;
}
export function computeOfflineJournalPreview(entries: readonly JournalEntry[], queue: readonly OfflineIntentInput[]): JournalEntry[] {
 let result = entries.map(entry => ({ ...entry }));
 for (const intent of ordered(queue)) {
  if (intent.intent_type !== 'journal.increment' && intent.intent_type !== 'journal.clear') continue;
  const item_id = String(intent.payload.item_id), entry_date = String(intent.payload.entry_date);
  const entry = result.find(item => item.item_id === item_id && item.entry_date === entry_date);
  if (intent.intent_type === 'journal.clear') result = result.filter(item => item !== entry);
  else if (entry) entry.count = Math.min(99, entry.count + 1);
  else { const at = toWholeSecondIso(timestampMilliseconds(intent.triggered_at)); result.push({ id: `offline:${intent.intent_id}`, user_id: '', item_id, entry_date, count: 1, version: 0, created_at: at, updated_at: at }); }
 }
 return result;
}
export function replayNotice(response: OfflineReplayResponse): string {
 if (response.adjusted_count > 0) return `离线期间的 ${response.synced_count} 条操作已同步，部分时间已按其他设备的记录调整`;
 return response.synced_count > 0 ? `离线期间的 ${response.synced_count} 条操作已同步` : '';
}
const flights = new WeakMap<StorageLike, { promise: Promise<string>; isActive: () => boolean }>();
export function replayOfflineQueue({ storage = defaultStorage(), replayFn, onSynced, isActive = () => true }: {
 storage?: StorageLike;
 isActive?: () => boolean;
 replayFn: (request: OfflineReplayRequest) => Promise<OfflineReplayResponse>;
 onSynced?: (notice: string, response: OfflineReplayResponse) => void | Promise<void>;
}): Promise<string> {
 const flight = flights.get(storage);
 if (flight?.isActive()) return flight.promise;
 const run = async () => {
  if (!isActive()) return '';
  // Enqueues during a request survive removal of acknowledged IDs. The server caps batches at 500.
  const intents = ordered(readOfflineQueue(storage)).slice(0, 500);
  if (!intents.length) return '';
  let response: OfflineReplayResponse;
  try { response = await replayFn({ intents }); }
  catch (error) { if ((error as { status?: number })?.status === 0) return ''; throw error; }
  if (!isActive()) return '';
  const sent = new Set(intents.map(item => item.intent_id));
  const resolved = new Set(response.results.filter(item => sent.has(item.intent_id) && ['applied', 'adjusted', 'skipped', 'conflict'].includes(item.status)).map(item => item.intent_id));
  const current = state(storage);
  if (!isActive()) return '';
  storage.setItem(QUEUE_KEY, JSON.stringify({ ...current, intents: current.intents.filter(item => !resolved.has(item.intent_id)) }));
  const notice = replayNotice(response);
  if (!isActive()) return '';
  await onSynced?.(notice, response);
  return notice;
 };
 const promise = Promise.resolve().then(run).finally(() => { if (flights.get(storage)?.promise === promise) flights.delete(storage); });
 flights.set(storage, { promise, isActive });
 return promise;
}
