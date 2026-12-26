import assert from 'node:assert/strict';
import { load } from './desktop-test-modules.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { desktopDataFixture } from './desktop-data-fixture.mjs';

const { desktopNextEvent, desktopTodos, desktopWheelDay, historyActionNotice, unrecordedMinutes } = await load('../src/desktop/widgetModel.ts');
const { http, setApiTransport, resetApiTransport } = await load('../src/api/client.ts');
const { syncApi } = await load('../src/api/sync.ts');
const { feedRealtimeEvent } = await load('../src/api/realtime.ts');
const day = '2026-11-30', zone = 'Asia/Hong_Kong', now = Date.parse(day + 'T12:00:00+08:00');
const timed = (id, delta, length = 60) => ({ id, event_id: id, occurrence_date: day, is_all_day: false, start_at: new Date(now + delta * 60000).toISOString(), end_at: new Date(now + (delta + length) * 60000).toISOString() });
const allDay = { id: 'all-day', event_id: 'all-day', occurrence_date: day, is_all_day: true, start_at: null, end_at: null, start_date: day, end_date: day };
for (const minutes of [0.5, 1, 29, 29.99]) assert.equal(desktopNextEvent([timed('soon', minutes)], day, now, zone).mode, 'upcoming');
for (const minutes of [30, 31, 1440]) assert.equal(desktopNextEvent([timed('later', minutes)], day, now, zone), null);
assert.equal(desktopNextEvent([allDay], day, now, zone), null);
assert.equal(desktopNextEvent([timed('ended', -61)], day, now, zone), null);
assert.equal(desktopNextEvent([allDay, timed('active', -10), timed('later', 40)], day, now, zone).mode, 'in_progress');
assert.equal(desktopNextEvent([timed('active', -10), timed('soon', 10)], day, now, zone).occurrence.id, 'active');
const late = Date.parse(day + 'T23:50:00+08:00');
const tomorrow = { ...timed('tomorrow', 0), occurrence_date: '2026-12-01', start_at: '2026-12-01T00:10:00+08:00', end_at: '2026-12-01T01:00:00+08:00' };
assert.equal(desktopNextEvent([tomorrow], day, late, zone).minutes, 20);
console.log('PASS: next event strictly <30 min, active priority, all-day/ended exclusions.');

const todo = (id, completed_at = null) => ({ id, title: id, created_at: '2026-11-29T00:00:00Z', incomplete_since: '2026-11-29T00:00:00Z', completed_at, deleted_at: null });
const incomplete = Array.from({ length: 20 }, (_, i) => todo('open-' + i));
const completed = Array.from({ length: 7 }, (_, i) => todo('done-' + i, `2026-11-${String(21 + i).padStart(2, '0')}T00:00:00Z`));
const visible = desktopTodos([...completed, ...incomplete, { ...todo('deleted'), deleted_at: '2026-11-29T00:00:00Z' }]);
assert.equal(visible.length, 23); assert.equal(visible.filter(t => !t.completed_at).length, 20); assert.deepEqual(visible.slice(-3).map(t => t.id), ['done-6', 'done-5', 'done-4']);
assert.equal(desktopTodos([todo('only')]).length, 1);
assert.equal(historyActionNotice(true), '当前离线，编辑或新增历史区间需要联网'); assert.equal(historyActionNotice(false), null);
assert.equal(unrecordedMinutes({ first_record_start_at: null, records: [] }, day, now), null);
assert.equal(unrecordedMinutes({ first_record_start_at: day + 'T11:00:00+08:00', records: [{ start_at: day + 'T11:10:00+08:00', end_at: day + 'T11:30:00+08:00' }] }, day, now), 40);
console.log('PASS: all incomplete todos + three latest completed, offline history guard, unrecorded gaps.');

const { default: TimeWheelSvg } = await load('../src/components/shared/TimeWheelSvg.tsx');
const { wheelBoundaries } = await load('../src/components/shared/timewheelGeometry.ts');
const midnight = +new Date(day + 'T00:00:00');
const hour = h => new Date(midnight + h * 3_600_000).toISOString();
const row = (id, from, to) => ({ id, start_at: hour(from), end_at: hour(to), is_unrecorded: true });
const history = {
 first_record_start_at: hour(-90),
 records: Object.freeze([
  row('night', 23, 26), row('old', -90, -80), row('morning', -2, 1),
  row('after', 30, 31), row('before', -6, -3), row('distant', 41, 42),
  row('middle', 5, 6), { ...row('deleted', 44, 45), deleted_at: hour(46) },
 ]),
};
const { wheel: daily, latestEnd } = desktopWheelDay(history, day);
assert.deepEqual(daily.records.map(record => record.id).sort(), ['after', 'before', 'middle', 'morning', 'night']);
assert.equal(latestEnd, Date.parse(hour(42)));
assert.equal(history.records.length, 8);
const at = Date.parse(hour(23.5));
assert.equal(unrecordedMinutes(daily, day, at), unrecordedMinutes(history, day, at));
const draw = snapshot => renderToStaticMarkup(createElement(TimeWheelSvg, {
 day, now: at, records: snapshot.records, anchor: snapshot.first_record_start_at, categories: { categories: [] },
}));
assert.equal(draw(daily), draw(history));
const isolated = { ...history, records: history.records.filter(record => !['night', 'morning'].includes(record.id)) };
const handles = snapshot => wheelBoundaries(snapshot.records, midnight, Date.parse(hour(24)), snapshot.first_record_start_at, Date.parse(hour(40)));
assert.deepEqual(handles(desktopWheelDay(isolated, day).wheel), handles(isolated));
console.log('PASS: bounded desktop wheel retains crossing intervals, adjacent drag limits, global backfill start and SVG output.');

const body = { intents: [{ intent_id: 'one', client_seq: 1, intent_type: 'journal.increment', triggered_at: '2026-11-30T04:00:00Z', payload: { item_id: 'water', entry_date: day } }] };
const response = { synced_count: 1, adjusted_count: 0, affected_modules: ['journal'], results: [] };
setApiTransport(async (url, init) => { assert.equal(url, '/api/v1/sync/replay'); assert.equal(init.method, 'POST'); assert.equal(init.credentials, 'include'); assert.equal(init.cache, 'no-store'); assert.equal(init.headers['Content-Type'], 'application/json'); assert.deepEqual(JSON.parse(init.body), body); return Response.json(response); });
assert.deepEqual(await syncApi.replay(body), response); resetApiTransport();
const invalidations = [], reminders = [];
feedRealtimeEvent({ type: 'sync.changed', module: 'todo' }, { invalidateQueries: value => invalidations.push(value) }, value => reminders.push(value));
assert.deepEqual(invalidations, [{ queryKey: ['todos'] }]);
feedRealtimeEvent({ type: 'notification.reminder', reminder_type: 'calendar_event', title: '会议', body: '即将开始', target_path: '/calendar', timestamp: '2026-11-30T04:00:00Z', reminder_id: 'r', snooze_options: [5] }, { invalidateQueries() {} }, value => reminders.push(value));
assert.equal(reminders[0].reminder_id, 'r'); assert.equal(feedRealtimeEvent('invalid', { invalidateQueries() {} }, () => {}), false);
console.log('PASS: syncApi HTTP contract and parsed native realtime event delivery.');

const { default: TodoWidget } = await load('../src/desktop/DesktopTodoWidget.tsx');
const todoHtml = renderToStaticMarkup(createElement(TodoWidget, { todos: [...incomplete, ...completed], offline: true, busy: false, onToggle() {}, onAdd: async () => false, onOpen() {}, notice() {} }));
assert.equal((todoHtml.match(/role="checkbox"/g) ?? []).length, 23);
assert.equal((todoHtml.match(/aria-checked="true"/g) ?? []).length, 3);
assert.ok(todoHtml.includes('当前离线，新增待办需要联网'));
assert.match(todoHtml, /aria-label="新增待办"[^>]*disabled=""/);
const { default: JournalWidget } = await load('../src/desktop/DesktopJournalWidget.tsx');
const journalHtml = renderToStaticMarkup(createElement(JournalWidget, { items: [{ id: 'a', name: '喝水', archived_at: null, color: '#A3B8D1', display_order: 0 }, { id: 'b', name: '归档项目', archived_at: '2026-11-01', display_order: 1 }], entries: [{ item_id: 'a', entry_date: day, count: 2 }], date: day, busy: false, onIncrement() {}, onClear() {}, onOpen() {} }));
assert.ok(journalHtml.includes('aria-label="喝水 +1"')); assert.match(journalHtml, /aria-label="清空喝水"[^>]*><span>2<\/span><\/button>/); assert.ok(!journalHtml.includes('归档项目'));
console.log('PASS: actual todo and journal component markup, completed cap, offline quick-add guard and active counts.');

const { default: WheelWidget } = await load('../src/desktop/DesktopWheelWidget.tsx');
const activeType = { id: 'active', category_id: 'active-category', name: '当前活动', archived_at: null, archived_with_category: false };
const archivedType = { id: 'archived', category_id: 'archived-category', name: '以前的阅读', archived_at: '2026-11-01T00:00:00Z', archived_with_category: false };
const categoryArchivedType = { id: 'category-archived', category_id: 'archived-category', name: '归档分类中的活动', archived_at: null, archived_with_category: true };
const categories = { categories: [
 { id: 'active-category', name: '日常', color: '#A3B8D1', archived_at: null, types: [activeType] },
 { id: 'archived-category', name: '旧分类', color: '#C76543', archived_at: '2026-11-01T00:00:00Z', types: [archivedType, categoryArchivedType] },
], display_order: [activeType, archivedType, categoryArchivedType] };
const archivedRecord = { id: 'history', activity_type_id: 'archived', is_unrecorded: false, start_at: day + 'T08:00:00+08:00', end_at: day + 'T09:00:00+08:00', deleted_at: null, note: '' };
const fixture = desktopDataFixture({ categories, records: [archivedRecord], cached: false });
try {
 await fixture.start();
 const request = fixture.requests.find(request => request.path === '/timewheel/categories');
 assert.equal(new URL(request.url, 'https://one.example').searchParams.get('include_archived'), 'true');
 const data = fixture.session.preview(now);
 const html = renderToStaticMarkup(createElement(WheelWidget, { snapshot: data.wheel, categories: data.categories, occurrences: [], now, busy: false, onIntent: async () => true, onHistory() {}, onOpenCalendar() {}, notice() {} }));
 assert.match(html, /fill="#C76543"[^>]*aria-label="以前的阅读 /);
 assert.ok(!html.includes('已归档活动'));
 const grid = html.split('aria-label="快捷活动"')[1].split('</div>')[0];
 assert.ok(grid.includes('当前活动')); assert.ok(!grid.includes('以前的阅读')); assert.ok(!grid.includes('归档分类中的活动'));
 console.log('PASS: desktop refresh requests archived categories; historical arcs retain names/colors and quick buttons stay active-only.');
} finally { fixture.close(); }
