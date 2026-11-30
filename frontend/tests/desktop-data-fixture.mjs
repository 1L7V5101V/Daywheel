import assert from 'node:assert/strict';
import { createLoader } from './desktop-test-modules.mjs';
import { createHookHarness } from './desktop-hook-harness.mjs';

const load = createLoader({ react: new URL('./desktop-hook-harness.mjs', import.meta.url).href });
const { useDesktopData } = await load('../src/desktop/useDesktopData.ts');
const { setApiTransport, resetApiTransport } = await load('../src/api/client.ts');
const { createMemoryStorage, scopedStorage, enqueueOfflineIntent, readOfflineQueue } = await load('../src/desktop/offlineQueue.ts');
export function deferred() {
 let resolve, reject;
 const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
 return { promise, resolve, reject };
}
export async function until(predicate) {
 for (let i = 0; i < 200; i++) {
  if (predicate()) return;
  await new Promise(resolve => setImmediate(resolve));
 }
 assert.fail('Desktop data operation did not reach the expected checkpoint');
}
export const applied = intents => ({ synced_count: intents.length, adjusted_count: 0, affected_modules: ['todo'], results: intents.map(intent => ({ intent_id: intent.intent_id, intent_type: intent.intent_type, status: 'applied' })) });
export function desktopDataFixture({ pending = 0, categories = { categories: [], display_order: [] }, records = [], cached = true } = {}) {
 const storage = createMemoryStorage(), requests = [], notices = [], connections = [];
 const props = { user: { id: 'one' }, serverUrl: 'https://one.example', offline: false, onConnection: value => connections.push(value), notice: message => notices.push(message), now: Date.now() };
 const snapshot = {
  settings: { primary_timezone: 'UTC', first_record_start_at: null },
  wheel: { records, server_now: new Date().toISOString(), first_record_start_at: records[0]?.start_at ?? null, latest_record_end_at: records.at(-1)?.end_at ?? null },
  categories, todos: [], journalItems: [], journal: { entries: [] }, occurrences: [],
 };
 const scoped = (server = props.serverUrl, user = props.user.id) => scopedStorage(storage, `${server}|${user}`);
 const enqueue = (target = scoped()) => enqueueOfflineIntent({ intent_type: 'todo.complete', triggered_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), payload: { todo_id: 'todo' } }, target);
 if (cached) scoped().setItem('snapshot.v1', JSON.stringify(snapshot));
 for (let i = 0; i < pending; i++) enqueue();
 const state = { onRequest: null };
 globalThis.localStorage = storage;
 setApiTransport(async (url, init) => {
  const request = { path: new URL(url, props.serverUrl).pathname.replace('/api/v1', ''), url, body: init.body ? JSON.parse(init.body) : null };
  requests.push(request);
  const override = await state.onRequest?.(request);
  if (override !== undefined) return Response.json(override);
  if (request.path === '/settings') return Response.json(snapshot.settings);
  if (request.path === '/timewheel/records') return Response.json(snapshot.wheel);
  if (request.path === '/timewheel/categories') return Response.json(categories);
  if (request.path === '/todos') return Response.json({ incomplete: [], completed: [] });
  if (request.path === '/journal/items') return Response.json([]);
  if (request.path === '/journal/entries') return Response.json(snapshot.journal);
  if (request.path === '/calendar/events') return Response.json({ occurrences: [] });
  if (request.path === '/sync/replay') return Response.json(applied(request.body.intents));
  throw new Error('Unexpected request: ' + url);
 });
 const hook = createHookHarness(useDesktopData, props);
 return {
  hook, props, snapshot, state, storage, scoped, enqueue, requests, notices, connections,
  queue: (target = scoped()) => readOfflineQueue(target),
  start() { hook.render(); return hook.value.sync(); },
  close() { hook.unmount(); resetApiTransport(); delete globalThis.localStorage; },
 };
}
