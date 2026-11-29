import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64');
const clientUrl = moduleUrl((await read('../src/api/client.ts')).replace("'@tanstack/react-query'", JSON.stringify(import.meta.resolve('@tanstack/react-query'))));
const timeUrl = moduleUrl(await read('../src/lib/timewheel.ts'));
const { calendarApi, calendarFailure } = await import(moduleUrl((await read('../src/api/calendar.ts')).replace("'./client'", JSON.stringify(clientUrl)).replace("'../lib/timewheel'", JSON.stringify(timeUrl))));
const dateUrl = moduleUrl(await read('../src/lib/calendar.ts'));
const { weekBounds, groupOccurrencesByDay } = await import(moduleUrl((await read('../src/lib/calendarEvents.ts')).replace("'./calendar'", JSON.stringify(dateUrl)).replace("'./timewheel'", JSON.stringify(timeUrl))));
const id = 'a /&中', encoded = encodeURIComponent(id), item = { id, title: '日程' };
const create = { title: '日程', start_at: '2026-11-23T01:00:00Z', end_at: '2026-11-23T02:00:00Z', event_timezone: 'Asia/Hong_Kong', recurrence: { freq: 'weekly', interval: 2, end_type: 'count', count: 3 } };
const update = { title: '修改', scope: 'single', occurrence_date: '2026-11-23' };
const params = { from: '2026-11-23T00:00:00Z', to: '2026-11-30T00:00:00Z', tz: 'Asia/Hong_Kong', calendar_id: id, include_unselected: false };
const scope = { scope: 'this_and_following', occurrence_date: '2026-11-23' };
const comparisonParams = { from_date: '2026-11-23', to_date: '2026-11-29', tz: 'Asia/Hong_Kong', calendar_id: id };
const reminder = { id: 'r1', user_id: 'u1', event_id: id, occurrence_date: '2026-11-29', occurrence_start_at: '2026-11-29T07:00:00Z', occurrence_end_at: '2026-11-29T08:00:00Z', trigger_at: '2026-11-29T06:00:00Z', snoozed_from_id: null, status: 'pending', sent_at: null, created_at: '2026-11-29T05:00:00Z', updated_at: '2026-11-29T05:00:00Z' };
for (const [call, path, method, body, result] of [
 [() => calendarApi.calendars(), '/calendar/calendars', 'GET', undefined, [item]],
 [() => calendarApi.reminders(), '/calendar/reminders', 'GET', undefined, [reminder]],
 [() => calendarApi.reminders('pending'), '/calendar/reminders?status=pending', 'GET', undefined, [reminder]],
 [() => calendarApi.snoozeReminder('r /1', { minutes: 10 }), '/calendar/reminders/r%20%2F1/snooze', 'POST', { minutes: 10 }, { ...reminder, snoozed_from_id: 'r /1' }],
 [() => calendarApi.snoozeReminder('r1', { snooze_until: '2026-11-29T06:00:00.999Z' }), '/calendar/reminders/r1/snooze', 'POST', { snooze_until: '2026-11-29T06:00:00Z' }, reminder],
 [() => calendarApi.snoozeReminder('r1', { snooze_until: '2026-11-29T14:00:00.999+08:00' }), '/calendar/reminders/r1/snooze', 'POST', { snooze_until: '2026-11-29T06:00:00Z' }, reminder],
 [() => calendarApi.comparison(), '/calendar/comparison', 'GET', undefined, { days: [] }],
 [() => calendarApi.comparison({ date: '2026-11-23', tz: 'Asia/Hong_Kong' }), '/calendar/comparison?' + new URLSearchParams({ date: '2026-11-23', tz: 'Asia/Hong_Kong' }), 'GET', undefined, { days: [] }],
 [() => calendarApi.comparison(comparisonParams), '/calendar/comparison?' + new URLSearchParams(comparisonParams), 'GET', undefined, { days: [] }],
 [() => calendarApi.comparison({ date: '2026-11-23', tz: null, calendar_id: null, from_date: undefined, to_date: undefined }), '/calendar/comparison?date=2026-11-23', 'GET', undefined, { days: [] }],
 [() => calendarApi.updateCalendar(id, { is_selected: false }), '/calendar/calendars/' + encoded, 'PATCH', { is_selected: false }, item],
 [() => calendarApi.events(params), '/calendar/events?' + new URLSearchParams(Object.entries(params).map(([k,v]) => [k,String(v)])), 'GET', undefined, { occurrences: [] }],
 [() => calendarApi.events({ from: params.from, to: params.to, tz: null, calendar_id: undefined, include_unselected: null }), '/calendar/events?' + new URLSearchParams({ from: params.from, to: params.to }), 'GET', undefined, { occurrences: [] }],
 [() => calendarApi.event(id), '/calendar/events/' + encoded, 'GET', undefined, item],
 [() => calendarApi.createEvent(create), '/calendar/events', 'POST', create, item],
 [() => calendarApi.updateEvent(id, update), '/calendar/events/' + encoded, 'PATCH', update, item],
 [() => calendarApi.deleteEvent(id), '/calendar/events/' + encoded, 'DELETE', undefined, undefined],
 [() => calendarApi.deleteEvent(id, scope), '/calendar/events/' + encoded + '?' + new URLSearchParams(scope), 'DELETE', undefined, undefined],
 [() => calendarApi.deleteEvent(id, { scope: 'single' }), '/calendar/events/' + encoded + '?scope=single', 'DELETE', undefined, undefined],
]) {
 globalThis.fetch = async (url, options) => {
  assert.equal(url, '/api/v1' + path); assert.equal(options.method, method); assert.equal(options.credentials, 'include'); assert.equal(options.cache, 'no-store');
  assert.equal(options.body, body === undefined ? undefined : JSON.stringify(body));
  assert.deepEqual(options.headers, body === undefined ? undefined : { 'Content-Type': 'application/json' });
  return result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
 };
 assert.deepEqual(await call(), result);
}
for (const [code, message] of [['REMINDER_NOT_SNOOZABLE', '未保存：该提醒已取消或已跳过，无法延后。'], ['EVENT_UNAVAILABLE', '未保存：关联日程已删除或未显示，无法延后。']]) {
 globalThis.fetch = async () => Response.json({ detail: { code, message: 'internal' } }, { status: 409 });
 await assert.rejects(calendarApi.snoozeReminder('r1', { minutes: 10 }), error => { assert.equal(calendarFailure(error), message); return true; });
}
for (const [code, status, match] of [['CALENDAR_READ_ONLY',403,/未保存：.*只读/], ['RECURRENCE_SCOPE_REQUIRED',400,/未保存：.*仅此次/], ['OTHER',503,/未保存：.*服务器/]]) {
 globalThis.fetch = async () => Response.json({ detail: { code, message: 'internal' } }, { status });
 await assert.rejects(calendarApi.createEvent(create), error => { assert.match(calendarFailure(error), match); return true; });
}
globalThis.fetch = async () => { throw new Error('offline'); };
await assert.rejects(calendarApi.createEvent(create), error => { assert.match(calendarFailure(error), /未保存：.*网络/); return true; });
const week = weekBounds('2026-11-29', '+08:00');
assert.equal(week.monday, '2026-11-23'); assert.equal(week.sunday, '2026-11-29'); assert.equal(week.days.length, 7);
assert.equal(week.fromUtc, '2026-11-22T16:00:00Z'); assert.equal(week.toUtc, '2026-11-29T16:00:00Z');
assert.equal(weekBounds('2026-11-23', 'Z').monday, week.monday);
assert.equal(weekBounds('2027-01-01', 'Z').monday, '2026-12-28');
assert.throws(() => weekBounds('2026-02-30'), RangeError);
const originalZone = process.env.TZ;
process.env.TZ = 'America/New_York';
const spring = weekBounds('2026-03-08');
assert.equal(spring.fromUtc, '2026-03-02T05:00:00Z');
assert.equal(spring.toUtc, '2026-03-09T04:00:00Z');
if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone;
for (const zone of ['UTC', 'Asia/Hong_Kong', 'America/New_York']) {
 const before = process.env.TZ; process.env.TZ = zone;
 const local = weekBounds('2026-11-29');
 assert.equal(local.fromUtc, new Date('2026-11-23T00:00:00').toISOString().replace('.000Z','Z'));
 assert.equal(local.toUtc, new Date('2026-11-30T00:00:00').toISOString().replace('.000Z','Z'));
 if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
}
const allDay = { id: 'all', is_all_day: true, start_date: '2026-11-23', end_date: '2026-11-24' };
const timed = { id: 'timed', is_all_day: false, start_at: '2026-11-23T15:00:00Z', end_at: '2026-11-23T17:00:00Z' };
for (const tz of ['UTC', 'Asia/Hong_Kong', 'America/Los_Angeles']) {
 const groups = groupOccurrencesByDay([allDay], week.days, tz);
 assert.deepEqual(week.days.filter(day => groups[day].length), ['2026-11-23','2026-11-24']);
}
const daysWith = (event, tz) => { const groups = groupOccurrencesByDay([event], week.days, tz); return week.days.filter(day => groups[day].length); };
assert.deepEqual(daysWith(timed,'Asia/Hong_Kong'), ['2026-11-23','2026-11-24']);
assert.deepEqual(daysWith(timed,'UTC'), ['2026-11-23']);
assert.deepEqual(daysWith({ ...timed, end_at: '2026-11-23T16:00:00Z' },'Asia/Hong_Kong'), ['2026-11-23']);
assert.deepEqual(daysWith({ ...timed, display_from_at: '2026-11-23T16:00:00Z' },'Asia/Hong_Kong'), ['2026-11-24']);
assert.deepEqual(daysWith({ ...timed, display_from_at: timed.end_at },'UTC'), []);
assert.deepEqual(daysWith({ ...allDay, display_from_date: '2026-11-24' },'UTC'), ['2026-11-24']);
assert.deepEqual(daysWith({ ...allDay, start_date: '2026-11-21', end_date: '2026-12-01' },'UTC'), week.days);
console.log('Calendar contracts passed: 10 endpoints, reminder filters/snooze/UTC normalization, comparison date/range/optional queries, encoding, bodies, 204, failures, week bounds and occurrence visibility.');
