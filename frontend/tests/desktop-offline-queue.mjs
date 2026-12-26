import assert from 'node:assert/strict';
import { load } from './desktop-test-modules.mjs';
import { applied, deferred, desktopDataFixture, until } from './desktop-data-fixture.mjs';

const { http, setApiTransport, resetApiTransport, ApiError } = await load('../src/api/client.ts');
const queue = await load('../src/desktop/offlineQueue.ts');
const { createDesktopBridge, installDesktopTransport, normalizeServerUrl, desktopWebsocketUrl, desktopWebUrl } = await load('../src/desktop/desktopBridge.ts');
const { createMemoryStorage, enqueueOfflineIntent, readOfflineQueue, computeOfflineTimewheelPreview, computeOfflineTodoPreview, computeOfflineJournalPreview, replayOfflineQueue, offlineIntentPreview, scopedStorage } = queue;
let checks = 0;
async function check(name, test) { await test(); checks++; console.log('PASS: ' + name); }
const iso = minute => new Date(Date.UTC(2026, 10, 30, 0, minute)).toISOString().replace('.000Z', 'Z');
const ms = minute => Date.parse(iso(minute));
const intent = (type, minute, payload = {}, seq = minute) => ({ intent_id: `${type}-${seq}`, client_seq: seq, intent_type: type, triggered_at: iso(minute), payload });
const record = (id, start, end, type = 'a', extra = {}) => ({ id, activity_type_id: type, is_unrecorded: false, start_at: iso(start), end_at: iso(end), note: '', is_placeholder: false, deleted_at: null, ...extra });
const snapshot = (records = [], anchor = 0) => ({ records, first_record_start_at: anchor === null ? null : iso(anchor), server_now: iso(120), latest_record_end_at: records.at(-1)?.end_at ?? null });

await check('API transport override/reset retains default fetch URL, credentials and cache contract', async () => {
 globalThis.fetch = async (url, init) => { assert.equal(url, '/api/v1/settings'); assert.equal(init.credentials, 'include'); assert.equal(init.cache, 'no-store'); return Response.json({ default: true }); };
 await assert.doesNotReject(http('/settings'));
 setApiTransport(async (url, init) => { assert.equal(url, '/api/v1/sync/replay'); assert.equal(init.method, 'POST'); assert.deepEqual(JSON.parse(init.body), { intents: [] }); return Response.json({ adapted: true }); });
 assert.deepEqual(await http('/sync/replay', 'POST', { intents: [] }), { adapted: true });
 resetApiTransport(); assert.deepEqual(await http('/settings'), { default: true });
});
await check('Browser and native bridge commands, request envelopes and network error normalization', async () => {
 const storage = createMemoryStorage();
 const bridge = createDesktopBridge({ storage });
 await bridge.setServerUrl('http://127.0.0.1:8000/');
 globalThis.fetch = async (url, init) => { assert.equal(url, 'http://127.0.0.1:8000/api/v1/settings'); assert.equal(init.credentials, 'include'); assert.equal(init.cache, 'no-store'); return Response.json({ ok: true }); };
 const restore = installDesktopTransport(bridge);
 assert.deepEqual(await http('/settings'), { ok: true });
 let mode;
 const stop = await bridge.listen('daywheel://mode-changed', payload => { mode = payload.mode; });
 await bridge.setWindowMode('display'); assert.equal(mode, 'display'); stop();
 await bridge.setOpacity(.1); assert.equal((await bridge.getDesktopState()).opacity, .35);
 await bridge.setAlwaysOnTop(true); await bridge.setAutostart(true);
 assert.equal((await createDesktopBridge({ storage }).getDesktopState()).autostart, true);
 globalThis.fetch = async () => { throw new TypeError('offline'); };
 await assert.rejects(http('/settings'), error => error instanceof ApiError && error.status === 0);
 restore();
 const calls = [];
 const native = createDesktopBridge({ storage: createMemoryStorage(), invoke: async (cmd, args) => { calls.push([cmd, args]); if (cmd === 'api_request') return { status: 204, body: '' }; if (cmd === 'get_desktop_state') return { serverUrl: 'https://example.com', mode: 'interactive' }; return null; } });
 assert.equal((await native.apiRequest({ path: '/settings', method: 'GET' })).status, 204);
 assert.deepEqual(calls[0], ['api_request', { request: { path: '/settings', method: 'GET' } }]);
 await native.getDesktopState(); await native.setServerUrl('https://example.com'); await native.setWindowMode('interactive'); await native.setOpacity(.7); await native.setAlwaysOnTop(true); await native.setAutostart(true); await native.openWebUrl('/todo'); await native.startDragging(); await native.wsReconnect(); await native.notifyReminder({ title: '提醒' }); await native.clearSession();
 assert.deepEqual(calls.map(([cmd]) => cmd), ['api_request', 'get_desktop_state', 'set_server_url', 'set_window_mode', 'set_opacity', 'set_always_on_top', 'set_autostart', 'plugin:opener|open_url', 'start_dragging', 'ws_reconnect', 'notify_reminder', 'clear_session']);
 assert.deepEqual(calls.find(([cmd]) => cmd === 'plugin:opener|open_url')[1], { url: 'https://example.com/todo', with: null });
 assert.throws(() => normalizeServerUrl('javascript:alert(1)'));
 assert.throws(() => normalizeServerUrl('https://user:pass@example.com'));
 assert.equal(desktopWebsocketUrl('https://example.com/daywheel', 'http://localhost:5174'), 'wss://example.com/daywheel/api/v1/ws');
 assert.equal(desktopWebsocketUrl('', 'http://localhost:5174'), 'ws://localhost:5174/api/v1/ws');
});
await check('Web links use the local frontend without changing API routing or deployed base paths', async () => {
 for (const path of ['/journal', '/todo', '/calendar', '/timewheel', '/']) assert.equal(desktopWebUrl('http://127.0.0.1:8000', 'http://localhost:5173', path), 'http://127.0.0.1:5173' + path);
 assert.equal(desktopWebUrl('http://127.0.0.1:8000', 'http://127.0.0.1:5174', '/journal'), 'http://127.0.0.1:5174/journal');
 assert.equal(desktopWebUrl('https://example.com/base/', 'http://localhost:5173', '/journal'), 'https://example.com/base/journal');
 assert.equal(desktopWebUrl('http://remote.example:8000', 'http://localhost:5173', '/journal'), 'http://remote.example:8000/journal');
 assert.equal(desktopWebUrl('http://127.0.0.1:8000', 'tauri://localhost', '/journal'), 'http://127.0.0.1:8000/journal');
 for (const path of ['//evil.com', '/\\evil.com', '/../journal', '/%2e%2e/journal', '/%2f%2fevil.com', '/x#y', '/ x']) assert.equal(desktopWebUrl('https://example.com/base', 'http://localhost:5173', path), 'https://example.com/base/timewheel');
 const oldWindow = globalThis.window;
 try {
  globalThis.window = { location: { origin: 'http://localhost:5173' } };
  const calls = [], bridge = createDesktopBridge({ storage: createMemoryStorage(), invoke: async (cmd, args) => { calls.push([cmd, args]); return null; } });
  await bridge.setServerUrl('http://127.0.0.1:8000');
  await bridge.openWebUrl('/journal');
  await bridge.apiRequest({ path: '/settings', method: 'GET' }).catch(() => {});
  assert.deepEqual(calls.find(([cmd]) => cmd === 'plugin:opener|open_url')[1], { url: 'http://127.0.0.1:5173/journal', with: null });
  assert.equal((await bridge.getDesktopState()).serverUrl, 'http://127.0.0.1:8000');
 } finally { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow; }
});
await check('Persistent allowlisted intents have unique IDs and monotonic client_seq across reload/replay', async () => {
 const storage = createMemoryStorage();
 for (const type of ['timewheel.quick', 'timewheel.backfill', 'timewheel.mark_unrecorded', 'todo.complete', 'todo.uncomplete', 'journal.increment', 'journal.clear']) enqueueOfflineIntent({ intent_type: type, triggered_at: iso(30), payload: { value: type }, preview: { start_at: iso(10), end_at: iso(30) } }, storage);
 const saved = readOfflineQueue(storage);
 assert.equal(saved.length, 7); assert.equal(new Set(saved.map(i => i.intent_id)).size, 7); assert.deepEqual(saved.map(i => i.client_seq), [1, 2, 3, 4, 5, 6, 7]);
 assert.deepEqual(saved[0].preview, { start_at: iso(10), end_at: iso(30) });
 assert.throws(() => enqueueOfflineIntent({ intent_type: 'timewheel.delete', triggered_at: iso(0), payload: {} }, storage), /需要联网/);
 await replayOfflineQueue({ storage, replayFn: async () => ({ synced_count: 7, adjusted_count: 0, affected_modules: [], results: saved.map(i => ({ ...i, status: 'applied' })) }) });
 assert.equal(readOfflineQueue(storage).length, 0);
 assert.equal(enqueueOfflineIntent({ intent_type: 'journal.clear', triggered_at: iso(40), payload: {} }, storage).client_seq, 8);
 const one = scopedStorage(storage, 'server|one'), two = scopedStorage(storage, 'server|two');
 enqueueOfflineIntent({ intent_type: 'journal.clear', triggered_at: iso(40), payload: {} }, one); assert.equal(readOfflineQueue(two).length, 0);
});
await check('Timewheel preview quick, same-type merge, backfill clamp and server snapshot immutability', () => {
 const base = snapshot([record('r', 0, 10)]), original = structuredClone(base);
 const actions = [intent('timewheel.backfill', 40, { activity_type_id: 'b', end_at: iso(30) }), intent('timewheel.quick', 20, { activity_type_id: 'a' })];
 const preview = computeOfflineTimewheelPreview(base, actions, ms(50));
 assert.deepEqual(preview.records.map(r => [r.activity_type_id, r.start_at, r.end_at]), [['a', iso(0), iso(20)], ['b', iso(20), iso(30)]]);
 assert.deepEqual(base, original);
 const clamp = computeOfflineTimewheelPreview(base, [intent('timewheel.backfill', 40, { activity_type_id: 'b', end_at: iso(55) })], ms(35));
 assert.equal(clamp.records.at(-1).end_at, iso(35));
 assert.deepEqual(offlineIntentPreview(base, [], intent('timewheel.quick', 20, { activity_type_id: 'a' }), ms(50)), { start_at: iso(10), end_at: iso(20) });
});
await check('Unrelated intents skip wheel replay and mixed queues keep the same history', () => {
 const base = snapshot([record('one', 0, 10), record('two', 20, 30)]);
 const other = [intent('journal.increment', 15), intent('todo.complete', 25)];
 const wheel = [intent('timewheel.mark_unrecorded', 40)];
 assert.equal(computeOfflineTimewheelPreview(base, [], ms(60)), base);
 assert.equal(computeOfflineTimewheelPreview(base, other, ms(60)), base);
 assert.equal(offlineIntentPreview(base, wheel, other[0], ms(60)), undefined);
 assert.deepEqual(computeOfflineTimewheelPreview(base, [...other, ...wheel], ms(60)), computeOfflineTimewheelPreview(base, wheel, ms(60)));
});
await check('First-quick placeholder, occupied intervals, numeric timestamps, mark-unrecorded gaps and deleted rows', () => {
 const first = computeOfflineTimewheelPreview(snapshot([], null), [intent('timewheel.quick', 10, { activity_type_id: 'a' })], ms(20));
 assert.equal(first.first_record_start_at, iso(10)); assert.equal(first.records[0].end_at, iso(11)); assert.equal(first.records[0].is_placeholder, true);
 const occupied = computeOfflineTimewheelPreview(first, [intent('timewheel.quick', 10, { activity_type_id: 'b' })], ms(20)); assert.equal(occupied.records.length, 1);
 const numeric = { ...intent('timewheel.quick', 20, { activity_type_id: 'a' }), triggered_at: ms(20) / 1000 };
 assert.equal(computeOfflineTimewheelPreview(first, [numeric], ms(30)).records[0].is_placeholder, false);
 const base = snapshot([record('one', 10, 20), record('two', 30, 40), record('deleted', 0, 10, 'c', { deleted_at: iso(50) })]);
 const preview = computeOfflineTimewheelPreview(base, [intent('timewheel.mark_unrecorded', 50)], ms(60));
 assert.deepEqual(preview.records.filter(r => r.is_unrecorded).map(r => [r.start_at, r.end_at]), [[iso(0), iso(10)], [iso(20), iso(30)], [iso(40), iso(50)]]);
 assert.equal(base.records.length, 3);
});
await check('Todo toggles and per-date journal increment/clear overlays leave inputs untouched, count capped at 99', () => {
 const todos = [{ id: 'todo', completed_at: null, incomplete_since: iso(0), deleted_at: null }];
 const completed = computeOfflineTodoPreview(todos, [intent('todo.complete', 10, { todo_id: 'todo' })]); assert.equal(completed[0].completed_at, iso(10));
 const undone = computeOfflineTodoPreview(todos, [intent('todo.complete', 10, { todo_id: 'todo' }), intent('todo.uncomplete', 20, { todo_id: 'todo' })]); assert.equal(undone[0].completed_at, null); assert.equal(undone[0].incomplete_since, iso(20)); assert.equal(todos[0].incomplete_since, iso(0));
 const payload = { item_id: 'water', entry_date: '2026-11-30' };
 const entries = [{ ...payload, count: 98, id: 'entry' }];
 assert.equal(computeOfflineJournalPreview(entries, [intent('journal.increment', 10, payload), intent('journal.increment', 20, payload)])[0].count, 99);
 assert.equal(computeOfflineJournalPreview(entries, [intent('journal.clear', 30, payload)]).length, 0);
 const result = computeOfflineJournalPreview(entries, [intent('journal.clear', 30, payload), intent('journal.increment', 40, payload)]); assert.equal(result[0].count, 1); assert.equal(entries[0].count, 98);
 assert.equal(computeOfflineJournalPreview(entries, [intent('journal.increment', 10, { ...payload, entry_date: '2026-12-01' })]).length, 2);
});
await check('Replay exact adjusted/unadjusted notices, all terminal results removed, unresolved retained', async () => {
 for (const adjusted of [0, 1]) {
  const storage = createMemoryStorage(); const item = enqueueOfflineIntent({ intent_type: 'todo.complete', triggered_at: iso(30), payload: {} }, storage);
  let notified;
  const message = await replayOfflineQueue({ storage, replayFn: async body => { assert.equal(body.intents[0].intent_id, item.intent_id); return { synced_count: 1, adjusted_count: adjusted, affected_modules: ['todo'], results: [{ ...item, status: adjusted ? 'conflict' : 'applied' }] }; }, onSynced: value => { notified = value; } });
  assert.equal(message, '离线期间的 1 条操作已同步' + (adjusted ? '，部分时间已按其他设备的记录调整' : '')); assert.equal(notified, message); assert.equal(readOfflineQueue(storage).length, 0);
 }
 const storage = createMemoryStorage(); enqueueOfflineIntent({ intent_type: 'todo.complete', triggered_at: iso(30), payload: {} }, storage);
 await replayOfflineQueue({ storage, replayFn: async () => ({ synced_count: 0, adjusted_count: 0, affected_modules: [], results: [] }) }); assert.equal(readOfflineQueue(storage).length, 1);
});
await check('Network failure retains work, concurrent replay shares lock, enqueues during flight survive, lock releases', async () => {
 const storage = createMemoryStorage(); const first = enqueueOfflineIntent({ intent_type: 'journal.increment', triggered_at: iso(30), payload: {} }, storage);
 await replayOfflineQueue({ storage, replayFn: async () => { throw new ApiError(0, 'network'); } }); assert.equal(readOfflineQueue(storage).length, 1);
 let release, calls = 0;
 const replayFn = async () => { calls++; return new Promise(resolve => { release = resolve; }); };
 const a = replayOfflineQueue({ storage, replayFn }), b = replayOfflineQueue({ storage, replayFn }); assert.equal(a, b);
 await Promise.resolve(); assert.equal(calls, 1);
 const next = enqueueOfflineIntent({ intent_type: 'journal.clear', triggered_at: iso(31), payload: {} }, storage);
 release({ synced_count: 1, adjusted_count: 0, affected_modules: ['journal'], results: [{ ...first, status: 'skipped' }] }); await a;
 assert.deepEqual(readOfflineQueue(storage).map(i => i.intent_id), [next.intent_id]);
 await assert.rejects(replayOfflineQueue({ storage, replayFn: async () => { throw new ApiError(401, 'expired'); } })); assert.equal(readOfflineQueue(storage).length, 1);
 await replayOfflineQueue({ storage, replayFn: async () => ({ synced_count: 1, adjusted_count: 0, affected_modules: [], results: [{ ...next, status: 'adjusted' }] }) }); assert.equal(readOfflineQueue(storage).length, 0);
});
await check('Acknowledgements remain resolved if post-replay refresh fails; batch caps and chronological selection', async () => {
 const storage = createMemoryStorage();
 const item = enqueueOfflineIntent({ intent_type: 'journal.increment', triggered_at: iso(30), payload: {} }, storage);
 await assert.rejects(replayOfflineQueue({ storage, replayFn: async () => ({ synced_count: 1, adjusted_count: 0, affected_modules: ['journal'], results: [{ ...item, status: 'applied' }] }), onSynced: async () => { throw new ApiError(0, 'snapshot read failed'); } }), /snapshot read failed/);
 assert.equal(readOfflineQueue(storage).length, 0);
 for (let i = 0; i < 501; i++) enqueueOfflineIntent({ intent_type: 'journal.clear', triggered_at: iso(600 - i), payload: {} }, storage);
 await replayOfflineQueue({ storage, replayFn: async body => {
  assert.equal(body.intents.length, 500); assert.equal(body.intents[0].triggered_at, iso(100));
  return { synced_count: 500, adjusted_count: 0, affected_modules: ['journal'], results: body.intents.map(intent => ({ ...intent, status: 'applied' })) };
 } });
 assert.equal(readOfflineQueue(storage).length, 1); assert.equal(readOfflineQueue(storage)[0].triggered_at, iso(600));
});
await check('Inactive replay neither sends requests nor removes acknowledged work or calls onSynced', async () => {
 const storage = createMemoryStorage();
 const item = enqueueOfflineIntent({ intent_type: 'todo.complete', triggered_at: iso(30), payload: {} }, storage);
 let active = false, calls = 0, notices = 0;
 const gate = deferred();
 const options = { storage, isActive: () => active, replayFn: async () => { calls++; return gate.promise; }, onSynced: () => { notices++; } };
 assert.equal(await replayOfflineQueue(options), ''); assert.equal(calls, 0);
 active = true;
 const flight = replayOfflineQueue(options);
 await until(() => calls === 1);
 active = false; gate.resolve(applied([item]));
 assert.equal(await flight, ''); assert.equal(notices, 0); assert.deepEqual(readOfflineQueue(storage), [item]);
});
await check('Disposal, server change and account change stop a 501-intent replay after batch one', async () => {
 for (const change of ['unmount', 'server', 'account']) {
  const fixture = desktopDataFixture({ pending: 501 }), gate = deferred();
  try {
   const originalStorage = fixture.scoped(), original = fixture.queue(), cached = originalStorage.getItem('snapshot.v1');
   const batches = [];
   fixture.state.onRequest = request => { if (request.path === '/sync/replay') { batches.push(request.body.intents); return gate.promise; } };
   const flight = fixture.start();
   await until(() => batches.length === 1); assert.equal(batches[0].length, 500);
   if (change === 'unmount') fixture.stop();
   else {
    await fixture.switchIdentity({ ...fixture.props, ...(change === 'server' ? { serverUrl: 'https://two.example' } : { user: { id: 'two' } }) });
   }
   const notices = [...fixture.notices], connections = [...fixture.connections];
   gate.resolve(applied(batches[0])); await flight;
   assert.equal(batches.length, 1); assert.deepEqual(fixture.queue(originalStorage), original);
   assert.equal(originalStorage.getItem('snapshot.v1'), cached);
   assert.deepEqual(fixture.notices, notices); assert.deepEqual(fixture.connections, connections);
  } finally { fixture.close(); }
 }
});
await check('A new active replay replaces an invalidated flight without losing its own replay lock', async () => {
 const storage = createMemoryStorage(), oldGate = deferred(), nextGate = deferred();
 const item = enqueueOfflineIntent({ intent_type: 'todo.complete', triggered_at: iso(30), payload: {} }, storage);
 let active = true, oldCalls = 0, nextCalls = 0;
 const old = replayOfflineQueue({ storage, isActive: () => active, replayFn: () => { oldCalls++; return oldGate.promise; } });
 await until(() => oldCalls === 1); active = false;
 const replayFn = () => { nextCalls++; return nextGate.promise; };
 const next = replayOfflineQueue({ storage, replayFn });
 await until(() => nextCalls === 1);
 oldGate.resolve(applied([item])); await old;
 assert.deepEqual(readOfflineQueue(storage), [item]);
 assert.equal(replayOfflineQueue({ storage, replayFn }), next);
 nextGate.resolve(applied([item])); await next;
 assert.equal(nextCalls, 1); assert.deepEqual(readOfflineQueue(storage), []);
});
await check('Stale settings and snapshot responses cannot launch follow-up reads or write storage', async () => {
 for (const stage of ['settings', 'snapshot']) {
  const fixture = desktopDataFixture(), gate = deferred();
  try {
   fixture.state.onRequest = request => request.path === (stage === 'settings' ? '/settings' : '/timewheel/records') ? gate.promise : undefined;
   const before = fixture.scoped().getItem('snapshot.v1'), flight = fixture.start();
   await until(() => fixture.requests.some(request => request.path === (stage === 'settings' ? '/settings' : '/timewheel/records')));
   fixture.stop();
   const count = fixture.requests.length;
   gate.resolve(stage === 'settings' ? fixture.snapshot.settings : fixture.snapshot.wheel); await flight;
   assert.equal(fixture.requests.length, count); assert.equal(fixture.scoped().getItem('snapshot.v1'), before);
   assert.deepEqual(fixture.connections, []);
  } finally { fixture.close(); }
 }
});
await check('sync drains intents queued by act during the final refresh before resolving', async () => {
 for (const pending of [0, 1]) {
  const fixture = desktopDataFixture({ pending }), gate = deferred();
  try {
   const batches = [];
   let held = false;
   fixture.state.onRequest = request => {
    if (request.path === '/sync/replay') batches.push(request.body.intents);
    if (request.path === '/settings' && !held) { held = true; return gate.promise; }
   };
   const flight = fixture.start();
   await until(() => held);
   assert.equal(await fixture.session.act('todo.complete', { todo_id: 'during-refresh' }), true);
   const added = fixture.queue().at(-1);
   gate.resolve(fixture.snapshot.settings); await flight;
   assert.equal(batches.length, pending + 1);
   assert.equal(batches.at(-1)[0].intent_id, added.intent_id); assert.deepEqual(fixture.queue(), []);
  } finally { fixture.close(); }
 }
});
await check('Replay makes progress by removed sent IDs even when concurrent enqueues keep queue length unchanged', async () => {
 const fixture = desktopDataFixture({ pending: 1 });
 try {
  const batches = [];
  fixture.state.onRequest = request => {
   if (request.path !== '/sync/replay') return;
   batches.push(request.body.intents);
   if (batches.length === 1) fixture.enqueue();
  };
  await fixture.start();
  assert.equal(batches.length, 2); assert.notEqual(batches[0][0].intent_id, batches[1][0].intent_id);
  assert.deepEqual(fixture.queue(), []);
 } finally { fixture.close(); }
});
await check('Unresolved server results stop sync without looping or losing the intent', async () => {
 const fixture = desktopDataFixture({ pending: 1 });
 try {
  fixture.state.onRequest = request => request.path === '/sync/replay' ? { synced_count: 0, adjusted_count: 0, affected_modules: [], results: [] } : undefined;
  await fixture.start();
  assert.equal(fixture.requests.filter(request => request.path === '/sync/replay').length, 1); assert.equal(fixture.queue().length, 1);
 } finally { fixture.close(); }
});
console.log(`PASS: ${checks} desktop transport / offline queue groups.`);
