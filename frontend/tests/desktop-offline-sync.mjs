import assert from 'node:assert/strict';
import { load } from './desktop-test-modules.mjs';
import { applied, deferred, desktopDataFixture, until } from './desktop-data-fixture.mjs';

const { createOfflineIntentSync } = await load('../src/desktop/offlineIntentSync.ts');
let checks = 0;
async function check(name, test) { await test(); checks++; console.log('PASS: ' + name); }

await check('A complete sync drains 501 intents and concurrent callers share one flight', async () => {
 const fixture = desktopDataFixture({ pending: 501 });
 try {
  const flight = fixture.start();
  assert.equal(fixture.session.sync(), flight);
  await flight;
  assert.deepEqual(fixture.requests.filter(r => r.path === '/sync/replay').map(r => r.body.intents.length), [500, 1]);
  assert.deepEqual(fixture.queue(), []);
  assert.deepEqual(fixture.session.getState().queue, []);
 } finally { fixture.close(); }
});

await check('Last unsubscribe cancels work; resubscribing cannot revive the old generation', async () => {
 const fixture = desktopDataFixture(), oldGate = deferred(), nextGate = deferred();
 try {
  let reads = 0;
  fixture.state.onRequest = request => {
   if (request.path === '/settings') return ++reads === 1 ? oldGate.promise : nextGate.promise;
  };
  const old = fixture.start();
  await until(() => reads === 1);
  fixture.stop();
  const next = fixture.start();
  await until(() => reads === 2);
  oldGate.resolve({ ...fixture.snapshot.settings, primary_timezone: 'Asia/Tokyo' });
  await old;
  assert.equal(fixture.session.sync(), next);
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.connections, []);
  nextGate.resolve(fixture.snapshot.settings);
  await next;
  assert.equal(fixture.session.getState().snapshot.settings.primary_timezone, 'UTC');
  assert.deepEqual(fixture.connections, [true]);
 } finally { fixture.close(); }
});

await check('Independent subscriptions using the same callback keep the lifecycle alive', async () => {
 const fixture = desktopDataFixture(), gate = deferred();
 try {
  fixture.state.onRequest = request => request.path === '/settings' ? gate.promise : undefined;
  const listener = () => {};
  const stopFirst = fixture.session.subscribe(listener), stopSecond = fixture.session.subscribe(listener);
  const flight = fixture.session.sync();
  stopFirst(); stopFirst();
  gate.resolve(fixture.snapshot.settings);
  await flight;
  assert.deepEqual(fixture.connections, [true]);
  stopSecond();
  assert.equal(await fixture.session.act('todo.complete', { todo_id: 'todo' }), false);
 } finally { fixture.close(); }
});

await check('Offline previews survive recreation while authoritative storage and other identities stay separate', async () => {
 const fixture = desktopDataFixture({ offline: true });
 try {
  await fixture.start();
  const raw = fixture.scoped().getItem('snapshot.v1');
  assert.equal(await fixture.session.act('journal.increment', { item_id: 'water', entry_date: '2026-11-30' }), true);
  assert.equal(fixture.session.preview(Date.now()).journal.entries[0].count, 1);
  assert.deepEqual(fixture.session.getState().snapshot.journal.entries, []);
  assert.equal(fixture.scoped().getItem('snapshot.v1'), raw);
  fixture.stop();
  const create = (serverUrl, userId) => createOfflineIntentSync({ serverUrl, userId, storage: fixture.storage, onConnection() {}, notice() {} });
  assert.equal(create(fixture.props.serverUrl, 'one').preview(Date.now()).journal.entries[0].count, 1);
  assert.equal(create(fixture.props.serverUrl, 'two').preview(Date.now()), null);
  assert.equal(create('https://two.example', 'one').preview(Date.now()), null);
 } finally { fixture.close(); }
});

await check('Clock ticks reuse stable previews without freezing future actions or new queue entries', async () => {
 const at = Date.parse('2026-11-30T13:00:00Z');
 const fixture = desktopDataFixture({ offline: true, clock: () => at });
 try {
  await fixture.start();
  const session = fixture.session;
  assert.equal(session.preview(at), session.getState().snapshot);
  await session.act('timewheel.quick', { activity_type_id: 'a' });
  const settled = session.preview(at);
  assert.equal(session.preview(at + 1000), settled);
  for (const earlier of [at - 2000, at - 1000]) {
   assert.equal(Date.parse(session.preview(earlier).wheel.first_record_start_at), earlier);
  }
  assert.equal(session.preview(at).wheel.first_record_start_at, '2026-11-30T13:00:00Z');
  await session.act('journal.increment', { item_id: 'water', entry_date: '2026-11-30' });
  assert.equal(session.preview(at).journal.entries[0].count, 1);
  assert.deepEqual(settled.journal.entries, []);
  assert.deepEqual(session.getState().snapshot.wheel.records, []);
 } finally { fixture.close(); }
});

await check('Confirmed replay survives a failed refresh and retry never resends acknowledged intents', async () => {
 const fixture = desktopDataFixture({ pending: 1 });
 try {
  fixture.state.onRequest = request => { if (request.path === '/settings') throw new TypeError('offline'); };
  await assert.rejects(fixture.start());
  assert.deepEqual(fixture.session.getState().queue, []);
  assert.deepEqual(fixture.queue(), []);
  fixture.state.onRequest = null;
  await fixture.session.sync();
  assert.equal(fixture.requests.filter(r => r.path === '/sync/replay').length, 1);
  assert.equal(fixture.connections.at(-1), true);
 } finally { fixture.close(); }
});

await check('Online writes with unknown outcomes never become automatic offline retries', async () => {
 const fixture = desktopDataFixture();
 try {
  await fixture.start();
  fixture.state.onRequest = request => { if (request.path === '/journal/entries/increment') throw new TypeError('connection lost after write'); };
  assert.equal(await fixture.session.act('journal.increment', { item_id: 'water', entry_date: '2026-11-30' }), false);
  assert.equal(fixture.session.getState().busy, false);
  assert.deepEqual(fixture.queue(), []);
  fixture.state.onRequest = null;
  await fixture.session.sync();
  assert.equal(fixture.requests.filter(r => r.method === 'POST').length, 1);
  fixture.session.updateContext({ offline: true, now: Date.now() });
  assert.equal(await fixture.session.addTodo('requires connection'), false);
  assert.equal(fixture.requests.filter(r => r.method === 'POST').length, 1);
 } finally { fixture.close(); }
});

await check('A write invalidates older settings/snapshot reads and stale read failures do not mask success', async () => {
 for (const stage of ['settings', 'snapshot', 'failed-snapshot']) {
  const fixture = desktopDataFixture(), gate = deferred();
  const todo = { id: 'new', title: 'saved', completed_at: null };
  try {
   let held = false, created = false;
   fixture.state.onRequest = request => {
    const heldPath = stage === 'settings' ? '/settings' : '/todos';
    if (!held && request.method === 'GET' && request.path === heldPath) { held = true; return gate.promise; }
    if (request.method === 'POST' && request.path === '/todos') { created = true; return todo; }
    if (request.method === 'GET' && request.path === '/todos') return { incomplete: created ? [todo] : [], completed: [] };
   };
   const read = fixture.start();
   await until(() => held);
   const write = fixture.session.addTodo('saved');
   await until(() => created);
   assert.equal(await fixture.session.addTodo('duplicate'), false);
   assert.equal(await fixture.session.act('todo.complete', { todo_id: 'new' }), false);
   // Allow the confirmed write to join the held refresh before releasing it.
   await until(() => fixture.requests.some(r => r.method === 'POST'));
   await new Promise(resolve => setImmediate(resolve));
   if (stage === 'failed-snapshot') gate.reject(new TypeError('old read lost connection'));
   else gate.resolve(stage === 'settings' ? fixture.snapshot.settings : { incomplete: [], completed: [] });
   assert.equal(await write, true);
   await read;
   assert.deepEqual(fixture.session.getState().snapshot.todos, [todo]);
   assert.deepEqual(JSON.parse(fixture.scoped().getItem('snapshot.v1')).todos, [todo]);
   assert.equal(fixture.requests.filter(r => r.path === '/settings').length, 2);
   assert.deepEqual(fixture.connections, [true]);
   assert.deepEqual(fixture.notices, []);
  } finally { fixture.close(); }
 }
});

await check('Disposed online writes cannot refresh, notify or save into a replacement identity', async () => {
 const fixture = desktopDataFixture(), gate = deferred();
 try {
  await fixture.start();
  fixture.state.onRequest = request => request.path === '/journal/entries/increment' ? gate.promise : undefined;
  const originalStorage = fixture.scoped(), cached = originalStorage.getItem('snapshot.v1');
  const write = fixture.session.act('journal.increment', { item_id: 'water', entry_date: '2026-11-30' });
  await until(() => fixture.requests.some(r => r.path === '/journal/entries/increment'));
  await fixture.switchIdentity({ ...fixture.props, user: { id: 'two' } });
  const count = fixture.requests.length;
  gate.resolve({ item_id: 'water', entry_date: '2026-11-30', count: 1 });
  assert.equal(await write, false);
  assert.equal(fixture.requests.length, count);
  assert.equal(originalStorage.getItem('snapshot.v1'), cached);
  assert.deepEqual(fixture.session.getState().snapshot.journal.entries, []);
  assert.deepEqual(fixture.notices, []);
 } finally { fixture.close(); }
});

await check('Day rollover refreshes journal dates using the primary timezone and the injected clock', async () => {
 let now = Date.parse('2026-11-30T23:59:00Z');
 const fixture = desktopDataFixture({ clock: () => now });
 try {
  await fixture.start();
  const journalDays = () => fixture.requests.filter(r => r.path === '/journal/entries').map(r => new URL(r.url, fixture.props.serverUrl).searchParams.get('from_date'));
  assert.deepEqual(journalDays(), ['2026-11-30']);
  now += 120_000;
  fixture.session.updateContext({ offline: false, now });
  await fixture.session.sync();
  assert.deepEqual(journalDays(), ['2026-11-30', '2026-12-01']);
 } finally { fixture.close(); }
});

console.log(`PASS: ${checks} offline intent sync groups through the real module interface.`);
