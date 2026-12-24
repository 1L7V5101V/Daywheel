import { test as base, expect } from '@playwright/test';

const day = '2026-11-23';
const now = day + 'T00:00:00Z';
const source = { id: 'local', name: '个人日程', source_type: 'local', read_only: false, is_selected: true, is_primary_local: true, color: '#A3B8D1' };
const occurrence = (id, hour, extra = {}) => ({
 id, event_id: id, master_id: null, occurrence_date: day, is_recurring: false, is_exception: false,
 read_only: false, calendar_id: 'local', calendar_name: '个人日程', calendar_source_type: 'local',
 title: id, color: source.color, description: '', location: '', is_all_day: false,
 start_at: `${day}T${String(hour).padStart(2, '0')}:00:00Z`, end_at: `${day}T${String(hour + 1).padStart(2, '0')}:00:00Z`,
 start_date: null, end_date: null, event_timezone: 'Asia/Hong_Kong', recurrence: null, reminders: [],
 display_from_at: null, display_from_date: null, external_html_link: null, version: 1, ...extra,
});
const deferred = () => {
 let resolve;
 const promise = new Promise(done => { resolve = done; });
 return { promise, resolve };
};

// Exercise the shipped views and editing module against their real HTTP adapter.
// Only the remote endpoint is replaced; React, queries, forms and dialogs stay real.
const test = base.extend({
 model: async ({ page }, use) => {
  const model = {
   events: [occurrence('普通日程', 1), occurrence('重复日程', 2, { is_recurring: true, master_id: '重复日程', recurrence: { freq: 'weekly', interval: 1, end_type: 'count', count: 10 } }),
    occurrence('Google 只读日程', 3, { read_only: true, calendar_id: 'google', calendar_name: 'Google', calendar_source_type: 'google', external_html_link: 'https://calendar.google.com/calendar/event?eid=test' })],
   writes: [], calendarReads: 0, comparisonReads: 0, failures: 0, writeGate: null, refreshGate: null, errors: [],
  };
  page.on('pageerror', error => model.errors.push(error.message));
  await page.clock.setFixedTime(new Date(now));
  await page.routeWebSocket('**/api/v1/ws', socket => {
   socket.onMessage(raw => { if (JSON.parse(raw).type === 'ping') socket.send(JSON.stringify({ type: 'pong' })); });
  });
  await page.route('**/api/v1/**', async route => {
   const request = route.request(), url = new URL(request.url()), path = decodeURIComponent(url.pathname.slice('/api/v1'.length)), method = request.method();
   const detail = event => ({ ...event, color: event.storedColor ?? null, user_id: 'u', calendar_id: event.calendar_id, recurring_master_id: null, original_occurrence_date: null, is_cancelled_exception: false, created_at: now, updated_at: now });
   let data;
   if (path === '/auth/status') data = { initialized: true, user: { id: 'u', username: 'test', totp_enabled: false } };
   else if (path === '/settings') data = { primary_timezone: 'Asia/Hong_Kong', theme: 'light', first_record_start_at: now, timewheel_reminder_enabled: false, journal_reminder_enabled: false, version: 1 };
   else if (path === '/calendar/calendars') data = [source, { ...source, id: 'google', name: 'Google', source_type: 'google', read_only: true, is_primary_local: false }];
   else if (path === '/calendar/events' && method === 'GET') {
    model.calendarReads++;
    const gate = model.refreshGate; model.refreshGate = null;
    if (gate) await gate.promise;
    data = { occurrences: model.events, range_start: url.searchParams.get('from'), range_end: url.searchParams.get('to'), timezone: 'Asia/Hong_Kong' };
   } else if (path === '/calendar/comparison') {
    model.comparisonReads++;
    data = { tz: 'Asia/Hong_Kong', summary: { planned_seconds: 0, actual_recorded_seconds: 0, overlap_recorded_seconds: 0, unplanned_actual_seconds: 0, coverage_ratio: null }, days: [] };
   } else if (path.startsWith('/calendar/events/') && method === 'GET') {
    const event = model.events.find(event => event.event_id === path.slice('/calendar/events/'.length));
    if (!event) { await route.fulfill({ status: 404, json: { detail: 'Event not found' } }); return; }
    data = detail(event);
   }
   else if ((path === '/calendar/events' || path.startsWith('/calendar/events/')) && method !== 'GET') {
    const body = request.postDataJSON(), params = Object.fromEntries(url.searchParams);
    model.writes.push({ path, method, body, params });
    const gate = model.writeGate; model.writeGate = null;
    if (gate) await gate.promise;
    if (model.failures) {
     model.failures--;
     await route.fulfill({ status: 503, json: { detail: 'Temporarily unavailable' } });
     return;
    }
    const id = path.slice('/calendar/events/'.length);
    if (method === 'DELETE') {
     model.events = model.events.filter(event => event.event_id !== id);
     await route.fulfill({ status: 204 });
     return;
    }
    if (method === 'POST') {
     const event = occurrence('created-' + model.writes.length, 1, { ...body, storedColor: body.color, color: body.color ?? source.color });
     model.events.push(event); data = detail(event);
    } else {
     const event = model.events.find(event => event.event_id === id);
     Object.assign(event, body, { storedColor: body.color, color: body.color ?? source.color });
     if (Object.hasOwn(body, 'recurrence')) event.is_recurring = body.recurrence !== null;
     data = detail(event);
    }
   } else if (path === '/timewheel/categories') data = { categories: [], display_order: [] };
   else if (path === '/timewheel/records') data = { records: [], first_record_start_at: now, latest_record_end_at: now, server_now: now };
   else if (path === '/push/vapid-public-key') data = { configured: false, public_key: null };
   else throw new Error(`Unexpected request ${method} ${path}`);
   await route.fulfill({ json: data });
  });
  await use(model);
  expect(model.errors).toEqual([]);
 },
});
test.setTimeout(30_000);

const hosts = [
 { name: 'calendar', path: `/calendar?view=day&date=${day}`, add: '+ 新建日程', items: '.calendar-event-body' },
 { name: 'timewheel', path: `/timewheel?date=${day}`, add: '+ 添加日程', items: '.wheel-schedule-list button' },
];
const form = page => page.getByRole('dialog', { name: /^(编辑|新建)日程/ });
async function open(page, host, title) {
 await page.locator(host.items).filter({ hasText: title }).click();
}
async function editSeries(page, host, scope = '此次及以后') {
 await open(page, host, '重复日程');
 await page.getByRole('dialog', { name: '编辑重复日程' }).getByRole('button', { name: scope, exact: true }).click();
 await expect(form(page).getByRole('button', { name: '保存日程', exact: true })).toBeEnabled();
}
async function save(page) {
 await form(page).getByRole('button', { name: '保存日程', exact: true }).click();
 await expect(page.getByRole('dialog')).toHaveCount(0);
}

for (const width of [1440, 390]) for (const host of hosts) {
 test.describe(`${host.name} event editing at ${width}px`, () => {
  test.use({ viewport: { width, height: 1000 }, timezoneId: 'Asia/Hong_Kong' });

  test('create keeps its draft on failure, blocks duplicate submissions and waits for refresh', async ({ page, model }) => {
   await page.goto('http://127.0.0.1:5174' + host.path);
   await page.getByRole('button', { name: host.add, exact: true }).click();
   await form(page).getByLabel('标题', { exact: true }).fill('保留草稿');
   const failedWrite = deferred(); model.writeGate = failedWrite; model.failures = 1;
   await form(page).getByRole('button', { name: '保存日程', exact: true }).click();
   await expect.poll(() => model.writes.length).toBe(1);
   await form(page).locator('form').evaluate(element => { element.requestSubmit(); element.requestSubmit(); });
   await expect(form(page).getByRole('button', { name: '保存中…', exact: true })).toBeDisabled();
   const preview = page.locator(host.items).filter({ hasText: '保留草稿' });
   await expect(preview).toHaveCount(1);
   await page.keyboard.press('Escape');
   await expect(form(page)).toBeVisible();
   await page.mouse.click(2, 2);
   await expect(form(page)).toBeVisible();
   expect(model.writes).toHaveLength(1);
   failedWrite.resolve();
   await expect(form(page).getByRole('alert')).toContainText('未保存');
   await expect(preview).toHaveCount(0);
   await expect(form(page).getByLabel('标题', { exact: true })).toHaveValue('保留草稿');

   const refreshed = deferred(); model.refreshGate = refreshed;
   const reads = model.calendarReads, comparisons = model.comparisonReads;
   await form(page).getByRole('button', { name: '保存日程', exact: true }).click();
   await expect.poll(() => model.calendarReads).toBeGreaterThan(reads);
   await expect(form(page)).toBeVisible();
   await expect(form(page).getByRole('button', { name: '保存中…', exact: true })).toBeDisabled();
   refreshed.resolve();
   await expect(page.getByRole('dialog')).toHaveCount(0);
   expect(model.writes).toHaveLength(2);
   expect(model.writes[1].body).toMatchObject({ title: '保留草稿', calendar_id: 'local', event_timezone: 'Asia/Hong_Kong', color: null, start_at: day + 'T01:00:00Z', end_at: day + 'T02:00:00Z' });
   await expect(page.locator(host.items).filter({ hasText: '保留草稿' })).toBeVisible();
   if (host.name === 'timewheel') expect(model.comparisonReads).toBeGreaterThan(comparisons);
  });

  test('recurring edits preserve omitted end conditions and support single, explicit end and clear', async ({ page, model }) => {
   await page.goto('http://127.0.0.1:5174' + host.path);
   await open(page, host, '重复日程');
   await page.getByRole('dialog', { name: '编辑重复日程' }).getByRole('button', { name: '取消', exact: true }).click();
   expect(model.writes).toHaveLength(0);
   await editSeries(page, host);
   await form(page).getByLabel('地点（选填）', { exact: true }).fill('会议室');
   await save(page);
   expect(model.writes.at(-1).body).toMatchObject({ scope: 'this_and_following', occurrence_date: day, location: '会议室', color: null });
   expect(model.writes.at(-1).body).not.toHaveProperty('recurrence');
   expect(model.writes.at(-1).body).not.toHaveProperty('calendar_id');
   expect(model.writes.at(-1).body).not.toHaveProperty('event_timezone');

   await editSeries(page, host);
   await form(page).getByRole('combobox', { name: '重复', exact: true }).selectOption('daily');
   await save(page);
   expect(model.writes.at(-1).body.recurrence).toEqual({ freq: 'daily', interval: 1 });

   await editSeries(page, host);
   await form(page).getByRole('combobox', { name: '结束条件', exact: true }).selectOption('count');
   await form(page).getByLabel('次数', { exact: true }).fill('7');
   await save(page);
   expect(model.writes.at(-1).body.recurrence).toEqual({ freq: 'daily', interval: 1, end_type: 'count', count: 7 });

   await editSeries(page, host, '仅此次');
   await expect(form(page).getByRole('combobox', { name: '重复', exact: true })).toHaveCount(0);
   await save(page);
   expect(model.writes.at(-1).body.scope).toBe('single');
   expect(model.writes.at(-1).body).not.toHaveProperty('recurrence');

   await editSeries(page, host);
   await form(page).getByRole('combobox', { name: '重复', exact: true }).selectOption('');
   await save(page);
   expect(model.writes.at(-1).body.recurrence).toBeNull();
  });

  test('delete cancellation preserves the editor draft, failure can retry, Google remains read-only', async ({ page, model }) => {
   await page.goto('http://127.0.0.1:5174' + host.path);
   await open(page, host, '普通日程');
   await expect(form(page).getByRole('button', { name: '保存日程', exact: true })).toBeEnabled();
   await form(page).getByLabel('标题', { exact: true }).fill('未保存的标题');
   await form(page).getByRole('button', { name: '删除日程', exact: true }).click();
   const confirmation = page.getByRole('dialog', { name: '删除日程', exact: true });
   await confirmation.getByRole('button', { name: '取消', exact: true }).click();
   await expect(form(page).getByLabel('标题', { exact: true })).toHaveValue('未保存的标题');
   expect(model.writes).toHaveLength(0);
   await form(page).getByRole('button', { name: '删除日程', exact: true }).click();
   const failedWrite = deferred(); model.writeGate = failedWrite; model.failures = 1;
   await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
   await expect.poll(() => model.writes.length).toBe(1);
   await page.keyboard.press('Escape');
   await expect(confirmation).toBeVisible();
   await expect(confirmation.getByRole('button', { name: '确认删除', exact: true })).toBeDisabled();
   failedWrite.resolve();
   await expect(confirmation.getByRole('alert')).toContainText('未保存');
   await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
   await expect(page.getByRole('dialog')).toHaveCount(0);
   await expect(page.locator(host.items).filter({ hasText: '普通日程' })).toHaveCount(0);
   expect(model.writes.map(write => write.method)).toEqual(['DELETE', 'DELETE']);
   expect(model.writes[1].params).toEqual({});

   await open(page, host, 'Google 只读日程');
   const readOnly = page.getByRole('dialog', { name: 'Google 只读日程', exact: true });
   await expect(readOnly.getByRole('link', { name: '在 Google Calendar 打开' })).toHaveAttribute('href', 'https://calendar.google.com/calendar/event?eid=test');
   await expect(readOnly.getByRole('button', { name: /保存|删除/ })).toHaveCount(0);
   await readOnly.getByRole('button', { name: '关闭', exact: true }).click();
   expect(model.writes).toHaveLength(2);
  });

  test('recurring delete keeps its scope dialog on failure and retries with the selected occurrence', async ({ page, model }) => {
   await page.goto('http://127.0.0.1:5174' + host.path);
   await editSeries(page, host);
   await form(page).getByRole('button', { name: '删除日程', exact: true }).click();
   const scope = page.getByRole('dialog', { name: '删除重复日程', exact: true });
   await scope.getByRole('button', { name: '取消', exact: true }).click();
   await expect(form(page)).toBeVisible();
   await form(page).getByRole('button', { name: '删除日程', exact: true }).click();
   model.failures = 1;
   await scope.getByRole('button', { name: '仅此次', exact: true }).click();
   await expect(scope.getByRole('alert')).toContainText('未保存');
   await scope.getByRole('button', { name: '仅此次', exact: true }).click();
   await expect(page.getByRole('dialog')).toHaveCount(0);
   expect(model.writes.map(write => write.params)).toEqual([{ scope: 'single', occurrence_date: day }, { scope: 'single', occurrence_date: day }]);
  });
 });
}

for (const width of [1440, 390]) {
 test.describe(`calendar rescheduling at ${width}px`, () => {
  test.use({ viewport: { width, height: 1000 }, timezoneId: 'Asia/Hong_Kong' });
  test('recurring drag previews while choosing scope and rolls back on cancellation or failure', async ({ page, model }) => {
   await page.goto('http://127.0.0.1:5174' + hosts[0].path);
   const item = page.locator('.calendar-event-body').filter({ hasText: '重复日程' });
   const drag = async () => {
    await item.scrollIntoViewIfNeeded();
    const box = await item.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 16);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 72, { steps: 6 });
    await page.mouse.up();
   };
   const scope = page.getByRole('dialog', { name: '改期重复日程', exact: true });
   await drag();
   await expect(scope).toBeVisible();
   expect(model.writes).toHaveLength(0);
   await expect(item).toHaveAttribute('aria-label', /11:00/);
   await scope.getByRole('button', { name: '取消', exact: true }).click();
   await expect(item).toHaveAttribute('aria-label', /10:00/);

   await drag(); model.failures = 1;
   await scope.getByRole('button', { name: '仅此次', exact: true }).click();
   await expect(scope).toHaveCount(0);
   await expect(page.getByRole('alert')).toContainText('未保存');
   await expect(item).toHaveAttribute('aria-label', /10:00/);
   await drag();
   await scope.getByRole('button', { name: '此次及以后', exact: true }).click();
   await expect(scope).toHaveCount(0);
   await expect(item).toHaveAttribute('aria-label', /11:00/);
   expect(model.writes.at(-1).body).toEqual({ scope: 'this_and_following', occurrence_date: day, start_at: day + 'T03:00:00Z', end_at: day + 'T04:00:00Z' });
  });
 });
}
