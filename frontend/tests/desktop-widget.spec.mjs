import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:5174';
const day = '2026-11-30', now = Date.parse(day + 'T12:00:00+08:00');
const iso = minutes => new Date(now + minutes * 60_000).toISOString().replace('.000Z', 'Z');
const user = { id: 'u', username: 'owner', totp_enabled: 0, created_at: iso(-100), updated_at: iso(-100) };
async function fixture(browser, { totp = false, initialized = true } = {}) {
 const context = await browser.newContext({ viewport: { width: 340, height: 540 }, timezoneId: 'Asia/Hong_Kong' });
 const page = await context.newPage();
 await page.clock.setFixedTime(new Date(now));
 const errors = []; page.on('pageerror', error => errors.push(error.message));
 const state = { authenticated: false, down: false, failAfterReplay: false, eventMode: 'soon', totp, initialized, replayCalls: 0, replayed: [], quickCalls: 0, editCalls: 0, snoozed: [], replayGate: null, replayFinished: 0 };
 const types = Array.from({ length: 16 }, (_, index) => ({ id: 'a' + index, name: ['科研', '阅读', '吃饭', '睡觉'][index] ?? '活动 ' + index, category_id: 'c', category_sort_order: 0, display_order: index, archived_at: null, archived_with_category: false }));
 const categories = { categories: [{ id: 'c', name: '日常', color: '#9CB7A0', sort_order: 0, archived_at: null, types }], display_order: types };
 const settings = { user_id: 'u', primary_timezone: 'Asia/Hong_Kong', theme: 'light', version: 1, updated_at: iso(-100), first_record_start_at: iso(-240), timewheel_reminder_enabled: 0, timewheel_reminder_interval_min: 60, dnd_enabled: 0, dnd_start_hhmm: '23:00', dnd_end_hhmm: '07:00', journal_reminder_enabled: 0, journal_reminder_time_hhmm: '21:00' };
 const records = [{ id: 'r', activity_type_id: 'a0', is_unrecorded: false, start_at: iso(-240), end_at: iso(-180), note: '', is_placeholder: false, deleted_at: null }];
 const todo = (id, completed) => ({ id, user_id: 'u', title: completed ? '已完成 ' + id : '待办 ' + id, normalized_title: id, created_at: iso(-500), completed_at: completed ? iso(-10 - Number(id)) : null, incomplete_since: iso(-100), updated_at: iso(-10), deleted_at: null, version: 1 });
 const todos = [todo('1', false), todo('2', false), ...['3', '4', '5', '6', '7'].map(id => todo(id, true))];
 const journalItem = { id: 'water', user_id: 'u', name: '喝水', normalized_name: '喝水', icon: '💧', color: '#A3B8D1', display_order: 0, archived_at: null, created_at: iso(-500), updated_at: iso(-500), version: 1, has_entries: true };
 let journalCount = 1;
 const entry = () => ({ id: 'j', user_id: 'u', item_id: 'water', entry_date: day, count: journalCount, created_at: iso(-500), updated_at: iso(0), version: 1 });
 const event = (id, start, end, extra = {}) => ({ id, event_id: id, master_id: null, occurrence_date: day, is_recurring: false, is_exception: false, read_only: false, calendar_id: 'c', calendar_name: '个人', calendar_source_type: 'local', color: '#D8A5AC', title: id, description: '', location: '', is_all_day: false, start_at: iso(start), end_at: iso(end), start_date: null, end_date: null, event_timezone: 'Asia/Hong_Kong', recurrence: null, reminders: [], display_from_at: null, display_from_date: null, external_html_link: null, version: 1, ...extra });
 await context.routeWebSocket('**/api/v1/ws', socket => { socket.onMessage(message => { if (JSON.parse(message).type === 'ping') socket.send(JSON.stringify({ type: 'pong' })); }); });
 await context.route('**/api/v1/**', async route => {
  if (state.down) { await route.abort('internetdisconnected'); return; }
  const request = route.request(), url = new URL(request.url()), path = url.pathname.slice('/api/v1'.length), method = request.method();
  const json = value => route.fulfill({ json: value });
  if (state.actionGate?.path === path && method !== 'GET') {
   const accepted = await state.actionGate.promise;
   if (!accepted) return route.fulfill({ status: 409, json: { detail: '保存失败' } });
  }
  if (path === '/auth/status') return json({ initialized: state.initialized, user: state.authenticated ? user : null });
  if (path === '/auth/login') {
   expect(request.postDataJSON()).toEqual({ username: 'owner', password: 'password123', remember_me: true });
   if (state.totp) return json({ totp_required: true, totp_challenge_token: 'challenge' });
   state.authenticated = true; return json({ totp_required: false, user });
  }
  if (path === '/auth/login/totp') { expect(request.postDataJSON()).toEqual({ totp_challenge_token: 'challenge', code: '123456' }); state.authenticated = true; return json({ user }); }
  if (path === '/auth/logout') { state.authenticated = false; return route.fulfill({ status: 204 }); }
  if (path === '/settings') { if (state.failAfterReplay && state.replayCalls) return route.abort('internetdisconnected'); if (method === 'PATCH') Object.assign(settings, request.postDataJSON()); return json(settings); }
  if (path === '/timewheel/categories') return json(categories);
  if (path === '/timewheel/records') return json({ records, first_record_start_at: settings.first_record_start_at, latest_record_end_at: records.at(-1)?.end_at ?? null, server_now: iso(0) });
  if (path === '/timewheel/records/quick') {
   state.quickCalls++;
   if (await state.quickGate === false) return route.fulfill({ status: 409, json: { detail: '保存失败' } });
   const body = request.postDataJSON(); const r = { ...records[0], id: 'quick', activity_type_id: body.activity_type_id, start_at: records.at(-1).end_at, end_at: iso(0) }; records.push(r); return json(r);
  }
  if (path === '/timewheel/records/backfill') { const body = request.postDataJSON(); const r = { ...records[0], id: 'backfill', ...body, start_at: records.at(-1).end_at }; records.push(r); return json(r); }
  if (path === '/timewheel/records/mark-unrecorded') return json([]);
  if (path === '/timewheel/records/r' && method === 'PATCH') { state.editCalls++; Object.assign(records[0], request.postDataJSON()); return json(records[0]); }
  if (path === '/calendar/calendars') return json([]);
  if (path === '/calendar/comparison') return json({ from_date: day, to_date: day, tz: settings.primary_timezone, server_now: iso(0), summary: { planned_seconds: 0, actual_recorded_seconds: 3600, overlap_recorded_seconds: 0, unplanned_actual_seconds: 3600, coverage_ratio: null }, days: [{ date: day, all_day_events: [], timed_items: [] }] });
  if (path === '/todos' && method === 'GET') return json({ incomplete: todos.filter(todo => !todo.completed_at), completed: todos.filter(todo => todo.completed_at), completed_total: 5, has_more_completed: false });
  if (path === '/todos' && method === 'POST') { const item = { ...todo('new', false), title: request.postDataJSON().title }; todos.push(item); return json(item); }
  if (/^\/todos\/[^/]+\/(complete|uncomplete)$/.test(path)) { const id = path.split('/')[2], item = todos.find(todo => todo.id === id); item.completed_at = path.endsWith('/uncomplete') ? null : iso(0); return json(item); }
  if (path === '/journal/items') return json([journalItem, { ...journalItem, id: 'archived', name: '已归档', archived_at: iso(-10) }]);
  if (path === '/journal/entries/increment') { journalCount++; return json(entry()); }
  if (path === '/journal/entries') {
   if (method === 'DELETE') { journalCount = 0; return json({ item_id: 'water', entry_date: day, count: 0 }); }
   return json({ from_date: day, to_date: day, server_today: day, primary_timezone: settings.primary_timezone, entries: journalCount ? [entry()] : [], recorded_dates: journalCount ? [day] : [] });
  }
  if (path === '/calendar/events') {
   const allDay = event('全天事项', 0, 60, { is_all_day: true, start_at: null, end_at: null, start_date: day, end_date: day });
   const occurrences = state.eventMode === 'soon' ? [event('即将开会', 29, 60), allDay] : state.eventMode === 'boundary' ? [event('半小时后', 30, 60), allDay] : state.eventMode === 'active' ? [event('进行中的会议', -5, 10), event('很晚的会议', 40, 80)] : [allDay];
   return json({ occurrences, range_start: iso(-720), range_end: iso(720), timezone: 'Asia/Hong_Kong' });
  }
  if (/^\/calendar\/reminders\/.+\/snooze$/.test(path)) { state.snoozed.push(request.postDataJSON()); return json({ id: 'reminder', status: 'snoozed' }); }
  if (path === '/sync/replay') {
   state.replayCalls++;
   const intents = request.postDataJSON().intents; state.replayed.push(...intents);
   await state.replayGate;
   for (const intent of intents) {
    if (intent.intent_type === 'todo.complete') todos.find(todo => todo.id === intent.payload.todo_id).completed_at = iso(0);
    if (intent.intent_type === 'journal.increment') journalCount++;
    if (intent.intent_type === 'journal.clear') journalCount = 0;
    if (intent.intent_type === 'timewheel.quick') records.push({ ...records[0], id: intent.intent_id, activity_type_id: intent.payload.activity_type_id, start_at: records.at(-1).end_at, end_at: iso(-1) });
   }
   state.replayFinished++;
   return json({ synced_count: intents.length, adjusted_count: 1, affected_modules: ['timewheel', 'todo', 'journal'], results: intents.map((intent, index) => ({ intent_id: intent.intent_id, intent_type: intent.intent_type, status: index === 0 ? 'adjusted' : 'applied', adjusted: index === 0, code: null, message: null, record: null, records: null, todo: null, journal_entry: null })) });
  }
  throw new Error('Unexpected desktop request: ' + method + ' ' + path);
 });
 const emit = (event, detail) => page.evaluate(({ event, detail }) => window.dispatchEvent(new CustomEvent(event, { detail })), { event, detail });
 const refresh = async mode => { state.eventMode = mode; await emit('daywheel://realtime', { type: 'sync.changed', module: 'calendar' }); };
 const login = async () => {
  await page.goto(origin + '/desktop.html');
  await page.getByLabel('服务器地址').fill(origin);
  await page.getByLabel('用户名', { exact: true }).fill('owner');
  await page.getByLabel('密码', { exact: true }).fill('password123');
  await page.getByLabel('记住此设备').check();
  await page.getByRole('button', { name: '登录', exact: true }).click();
 };
 return { context, page, state, errors, login, emit, refresh, settings, todos };
}

for (const surface of ['desktop', 'web mobile', 'web desktop']) {
 test(`${surface} fills the wheel before quick save responds and rolls back on failure`, async ({ browser }) => {
  const { context, page, state, login } = await fixture(browser);
  let release;
  try {
   await page.emulateMedia({ reducedMotion: 'no-preference' });
   await login();
   await expect(page.locator('.timewheel-svg')).toBeVisible();
   if (surface !== 'desktop') {
    await page.setViewportSize({ width: surface === 'web mobile' ? 390 : 1440, height: 960 });
    await page.goto(`${origin}/timewheel?date=${day}`);
   }
   const quick = page.getByRole('button', { name: '阅读', exact: true });
   const preview = page.locator('[data-wheel-record^="offline:saving:"]');
   state.quickGate = new Promise(resolve => { release = resolve; });
   await quick.click();
   await expect(preview).toHaveAttribute('data-wheel-filling', '');
   await expect.poll(() => state.quickCalls).toBe(1);
   await expect(quick).toBeDisabled();
   release(false);
   await expect(preview).toHaveCount(0);
   await expect(quick).toBeEnabled();

   state.quickGate = new Promise(resolve => { release = resolve; });
   await quick.click();
   await expect(preview).toHaveCount(1);
   await expect(preview).not.toHaveAttribute('data-wheel-filling', '');
   release(true);
   await expect(page.locator('[data-wheel-record="quick"]')).toHaveCount(1);
   await expect(page.locator('[data-wheel-record="quick"]')).not.toHaveAttribute('data-wheel-filling', '');
   await expect(preview).toHaveCount(0);
   expect(state.quickCalls).toBe(2);
  } finally { release?.(false); await context.close(); }
 });
}

for (const desktop of [false, true]) {
 test(`${desktop ? 'desktop' : 'web'} previews todo completion and journal counts before acknowledging writes`, async ({ browser }) => {
  const { context, page, login, state } = await fixture(browser);
  let release;
  const gate = path => { state.actionGate = { path, promise: new Promise(resolve => { release = resolve; }) }; };
  try {
   await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
   if (desktop) await page.getByRole('tab', { name: '待办', exact: true }).click();
   else await page.goto(origin + '/todo');
   const todo = page.getByRole(desktop ? 'checkbox' : 'button', { name: /待办 1/ });
   gate('/todos/1/complete');
   await todo.click();
   await expect(todo).toHaveAttribute(desktop ? 'aria-checked' : 'aria-pressed', 'true');
   release(false);
   await expect(todo).toHaveAttribute(desktop ? 'aria-checked' : 'aria-pressed', 'false');
   await expect(todo).toBeEnabled();

   if (desktop) await page.getByRole('tab', { name: '日志', exact: true }).click();
   else await page.goto(origin + '/journal?date=' + day);
   const increment = page.getByRole('button', { name: desktop ? '喝水 +1' : /喝水.*点击加一次/ });
   const count = page.getByRole('button', { name: desktop ? '清空喝水' : /清空 喝水/ });
   gate('/journal/entries/increment');
   await increment.click();
   await expect(count).toHaveText('2');
   release(false);
   await expect(count).toHaveText('1');
   await expect(increment).toBeEnabled();
   gate('/journal/entries/increment');
   await increment.click();
   await expect(count).toHaveText('2');
   release(true);
   await expect(increment).toBeEnabled();
   await expect(count).toHaveText('2');
  } finally { release?.(false); await context.close(); }
 });
}

test('web todo toggles resolve independently when the first request fails last', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 let release;
 try {
  state.authenticated = true;
  state.actionGate = { path: '/todos/1/complete', promise: new Promise(resolve => { release = resolve; }) };
  await page.goto(origin + '/todo');
  const first = page.locator('#todo-1'), second = page.locator('#todo-2');
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toBeDisabled();
  await expect(second).toBeEnabled();
  await second.press('Shift+F10');
  await expect(page.getByRole('group', { name: '待办操作' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(second).toBeFocused();
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(second).toBeEnabled();
  await expect(first).toBeDisabled();
  release(false);
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await expect(first).toBeEnabled();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.todo-feedback')).toContainText('未保存');
  await expect(page.locator('.todo-list')).toHaveAttribute('aria-busy','false');
  expect(errors).toEqual([]);
 } finally { release?.(false); await context.close(); }
});

test('web todo undo remains available until its own deadline', async ({ browser }) => {
 const { context, page, state, todos, errors } = await fixture(browser);
 try {
  state.authenticated = true;
  await page.route('**/api/v1/todos/1', route => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/todos/1/restore', route => route.fulfill({ json: todos[0] }));
  await page.goto(origin + '/todo');
  const row = page.locator('#todo-1'), undo = page.getByRole('button', { name: /撤销 待办 1/ });
  const remove = async () => {
   await row.press('Shift+F10');
   await page.getByRole('button', { name: '删除', exact: true }).click();
   await expect(row).toHaveCount(0);
   await expect(undo).toBeEnabled();
  };
  await remove();
  await page.clock.setFixedTime(new Date(now + 6500));
  await expect(page.locator('.todo-undo')).toContainText('2s');
  await undo.click();
  await expect(row).toBeEnabled();
  await remove();
  await page.clock.setFixedTime(new Date(now + 14500));
  await expect(undo).toHaveCount(0);
  expect(errors).toEqual([]);
 } finally { await context.close(); }
});

test('web journal accepts a new count while an older weekly refresh is delayed', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 let release;
 try {
  state.authenticated = true;
  await page.goto(origin + '/journal?date=' + day);
  const increment = page.getByRole('button', { name: /喝水.*点击加一次/ });
  await expect(increment).toBeEnabled();
  const gate = new Promise(resolve => { release = resolve; });
  let reads = 0;
  await page.route('**/api/v1/journal/entries?*', async route => {
   if (++reads > 1) return route.fallback();
   await gate;
   return route.fulfill({ json: { entries: [{ item_id: 'water', count: 2, entry_date: day }], recorded_dates: [day], server_today: day } });
  });
  await increment.click();
  await expect.poll(() => reads).toBe(1);
  await expect(increment).toBeEnabled();
  await increment.click();
  await expect(increment).toHaveAccessibleName('喝水，3 次，点击加一次');
  await expect.poll(() => reads).toBe(2);
  await expect(page.locator('.journal-page')).toHaveAttribute('aria-busy', 'false');
  const done = page.waitForEvent('requestfinished', request => request.url().includes('/journal/entries?'));
  release();
  await done;
  await expect(increment).toHaveAccessibleName('喝水，3 次，点击加一次');
  expect(errors).toEqual([]);
 } finally { release?.(); await context.close(); }
});

test('web date change loads the schedule and comparison in parallel and keeps the old day until records arrive', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 let release;
 try {
  state.authenticated = true;
  await page.goto(origin + '/timewheel?date=' + day);
  await expect(page.locator('.wheel-schedule-list')).toContainText('即将开会');
  await expect(page.locator('.comparison-summary')).toBeVisible();
  const gate = new Promise(resolve => { release = resolve; });
  const requests = [];
  await page.route('**/api/v1/**', async route => {
   const url = new URL(route.request().url()), path = url.pathname.slice('/api/v1'.length);
   requests.push(path);
   if (path === '/timewheel/records') await gate;
   if (path === '/calendar/events') return route.fulfill({ json: {
    occurrences: [], range_start: url.searchParams.get('from'), range_end: url.searchParams.get('to'), timezone: 'Asia/Hong_Kong',
   } });
   return route.fallback();
  });
  await page.getByRole('button', { name: '上一天', exact: true }).click();
  await expect.poll(() => requests.slice().sort()).toEqual(['/calendar/comparison', '/calendar/events', '/timewheel/records']);
  await expect(page.locator('.timewheel-svg')).toHaveAttribute('aria-label', day + ' 24 小时时间轮');
  await expect(page.locator('.wheel-schedule-list')).toContainText('即将开会');
  await expect(page.locator('.quick-activity').first()).toBeDisabled();
  release();
  await expect(page.locator('.timewheel-svg')).toHaveAttribute('aria-label', '2026-11-29 24 小时时间轮');
  await expect(page.locator('.wheel-schedules')).toContainText('当天还没有日程');
  await expect(page.locator('.quick-activity').first()).toBeEnabled();
  expect(requests).toHaveLength(3);
  expect(errors).toEqual([]);
 } finally { release?.(); await context.close(); }
});

test('a slow first comparison cannot overwrite a freshly saved activity', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 let release;
 try {
  state.authenticated = true;
  const gate = new Promise(resolve => { release = resolve; });
  let reads = 0;
  await page.route('**/api/v1/calendar/comparison?*', async route => {
   const first = ++reads === 1;
   if (first) await gate;
   const seconds = first ? 3600 : 14400;
   await route.fulfill({ json: {
    summary: { planned_seconds: 0, actual_recorded_seconds: seconds, overlap_recorded_seconds: 0, unplanned_actual_seconds: seconds, coverage_ratio: null },
    days: [],
   } });
  });
  await page.goto(origin + '/timewheel?date=' + day);
  await expect.poll(() => reads).toBe(1);
  const quick = page.getByRole('button', { name: '阅读', exact: true });
  await quick.click();
  await expect(quick).toBeEnabled();
  await expect(page.locator('.comparison-summary')).toContainText('4 小时');
  const done = page.waitForEvent('requestfinished', request => request.url().includes('/calendar/comparison?'));
  release();
  await done;
  await expect(page.locator('.comparison-summary')).toContainText('4 小时');
  expect(reads).toBe(2);
  expect(errors).toEqual([]);
 } finally { release?.(); await context.close(); }
});

test('web wheel hover leaves unchanged paths intact and an in-day gap opens without a history fetch', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 try {
  state.authenticated = true;
  await page.goto(origin + '/timewheel?date=' + day);
  const record = page.locator('[data-wheel-record="r"]');
  await expect(record).toBeVisible();
  const reads = [];
  page.on('request', request => {
   if (new URL(request.url()).pathname.startsWith('/api/v1/timewheel/')) reads.push(request.url());
  });
  await record.evaluate(path => {
   window.wheelWrites = 0;
   new MutationObserver(changes => { window.wheelWrites += changes.length; }).observe(path, { attributes: true, attributeFilter: ['d'] });
  });
  await record.dispatchEvent('mouseover');
  await expect(page.locator('.wheel-detail')).toContainText('科研');
  await page.getByRole('button', { name: '新增空缺记录' }).press('Enter');
  await expect(page.getByRole('dialog', { name: '在空缺内新增记录' })).toBeVisible();
  await expect(page.getByLabel('开始日期与时间', { exact: true })).toHaveValue(/^2026-11-30T09:00/);
  await expect(page.getByLabel('结束日期与时间', { exact: true })).toHaveValue(/^2026-11-30T12:00/);
  expect(await page.evaluate(() => window.wheelWrites)).toBe(0);
  expect(reads).toEqual([]);
  expect(errors).toEqual([]);
 } finally { await context.close(); }
});

test('a delayed cross-day gap lookup never opens an editor on a different day', async ({ browser }) => {
 const { context, page, state, errors } = await fixture(browser);
 let release;
 try {
  state.authenticated = true;
  const gate = new Promise(resolve => { release = resolve; });
  const anchor = iso(-48 * 60);
  await page.route('**/api/v1/timewheel/records?*', async route => {
   const from = new URL(route.request().url()).searchParams.get('from');
   if (from === anchor) await gate;
   await route.fulfill({ json: { records: [], first_record_start_at: anchor, latest_record_end_at: null, server_now: iso(0) } });
  });
  await page.goto(origin + '/timewheel?date=' + day);
  await page.getByRole('button', { name: '新增空缺记录' }).press('Enter');
  await expect(page.getByText('正在读取相邻记录…')).toBeVisible();
  await page.getByRole('button', { name: '上一天', exact: true }).click();
  await expect(page.locator('.timewheel-svg')).toHaveAttribute('aria-label', '2026-11-29 24 小时时间轮');
  await expect(page.locator('.quick-activity').first()).toBeEnabled();
  const done = page.waitForEvent('requestfinished', request => new URL(request.url()).searchParams.get('from') === anchor);
  release();
  await done;
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: '新增空缺记录' }).press('Enter');
  await expect(page.getByLabel('开始日期与时间', { exact: true })).toHaveValue(/^2026-11-28T12:00/);
  await expect(page.getByLabel('结束日期与时间', { exact: true })).toHaveValue(/^2026-11-30T12:00/);
  expect(errors).toEqual([]);
 } finally { release?.(); await context.close(); }
});

test('manual wheel edits preview while saving and reopen the draft after rejection', async ({ browser }) => {
 const { context, page, login, state } = await fixture(browser);
 let release;
 try {
  await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
  await page.goto(origin + '/timewheel?date=' + day);
  const record = page.locator('[data-wheel-record="r"]');
  await record.click();
  const input = page.getByLabel('结束日期与时间', { exact: true });
  await input.fill(day + 'T08:30:00');
  const draft = await input.inputValue();
  state.actionGate = { path: '/timewheel/records/r', promise: new Promise(resolve => { release = resolve; }) };
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(record).toHaveAttribute('data-wheel-end', String(8.5 / 24 * Math.PI * 2));
  await expect(page.getByRole('dialog')).toBeHidden();
  release(false);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(input).toHaveValue(draft);
  await expect(record).toHaveAttribute('data-wheel-end', String(9 / 24 * Math.PI * 2));
 } finally { release?.(false); await context.close(); }
});

for (const reducedMotion of ['no-preference', 'reduce']) {
 test(`desktop press, sliding tabs, confirmation and wheel fill respect ${reducedMotion}`, async ({ browser }) => {
  const { context, page, state, errors, login } = await fixture(browser);
  const watch = async (targetPage, selector) => targetPage.evaluate(selector => {
   window.motionSamples = { animated: false, filling: false, paths: [] };
   const end = performance.now() + 1600;
   const sample = () => {
    const element = document.querySelector(selector);
    if (element) {
     window.motionSamples.animated ||= element.getAnimations({ subtree: true }).length > 0;
     window.motionSamples.filling ||= element.hasAttribute('data-wheel-filling');
     const d = element.getAttribute('d');
     if (d && !window.motionSamples.paths.includes(d)) window.motionSamples.paths.push(d);
    }
    if (performance.now() < end) requestAnimationFrame(sample);
   };
   requestAnimationFrame(sample);
  }, selector);
  const sampled = async (targetPage, field) => {
   if (reducedMotion === 'no-preference') await expect.poll(() => targetPage.evaluate(field => field === 'paths' ? window.motionSamples.paths.length : Number(window.motionSamples[field]), field)).toBeGreaterThan(field === 'paths' ? 1 : 0);
   else expect(await targetPage.evaluate(field => window.motionSamples[field], field)).toBe(field === 'paths' ? [] : false);
  };
  const settled = targetPage => targetPage.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))));
  try {
   await page.emulateMedia({ reducedMotion });
   await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
   await watch(page, '.desktop-tabs .motion-nav-indicator');
   await page.getByRole('tab', { name: '待办', exact: true }).click();
   await sampled(page, 'animated'); await settled(page);
   const nav = page.getByRole('tablist', { name: '桌面模块' });
   expect(await nav.evaluate(element => {
    const selected = element.querySelector('[aria-selected=true]').getBoundingClientRect(), plate = element.querySelector('.motion-nav-indicator').getBoundingClientRect();
    return Math.max(Math.abs(selected.left - plate.left), Math.abs(selected.width - plate.width));
   })).toBeLessThan(1);
   // Completion remains a single write, and the check confirms the saved result.
   await watch(page, '.desktop-todos');
   await page.getByRole('checkbox', { name: /待办 1/ }).click();
   await expect(page.getByRole('checkbox', { name: /待办 1/ })).toBeChecked();
   await sampled(page, 'animated');
   await page.getByRole('tab', { name: '日志', exact: true }).click(); await settled(page);
   await watch(page, '.desktop-journal-count');
   await page.getByRole('button', { name: '喝水 +1' }).click();
   await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('2');
   await sampled(page, 'animated');
   await page.getByRole('tab', { name: '时间轮', exact: true }).click(); await settled(page);
   const quick = page.getByRole('button', { name: '科研', exact: true });
   await quick.hover(); await page.mouse.down();
   if (reducedMotion === 'no-preference') await expect.poll(() => quick.evaluate(element => Number(getComputedStyle(element).scale))).toBeLessThan(1);
   else await expect(quick).toHaveCSS('scale', 'none');
   await watch(page, '[data-wheel-record="quick"]');
   await page.mouse.up();
   await expect.poll(() => state.quickCalls).toBe(1);
   if (reducedMotion === 'no-preference') { await sampled(page, 'filling'); await sampled(page, 'paths'); }
   else expect(await page.locator('[data-wheel-filling]').count()).toBe(0);
   await expect(page.locator('[data-wheel-filling]')).toHaveCount(0);
   // The same SVG also animates a real Web record edit after server confirmation.
   const web = await context.newPage(); web.on('pageerror', error => errors.push(error.message));
   await web.clock.setFixedTime(new Date(now));
   await web.emulateMedia({ reducedMotion }); await web.setViewportSize({ width: 1440, height: 1000 });
   await web.goto(origin + '/timewheel?date=' + day);
   const record = web.locator('[data-wheel-record="r"]');
   await expect(record).toBeVisible(); await record.click();
   await expect(web.getByRole('dialog', { name: '编辑记录' })).toBeVisible();
   await web.getByLabel('结束日期与时间', { exact: true }).fill(day + 'T08:30:00');
   await watch(web, '[data-wheel-record="r"]');
   await web.getByRole('button', { name: '保存', exact: true }).click();
   await expect.poll(() => state.editCalls).toBe(1);
   if (reducedMotion === 'no-preference') { await sampled(web, 'filling'); await sampled(web, 'paths'); }
   await expect(web.locator('[data-wheel-filling]')).toHaveCount(0);
   await expect(record).toHaveAttribute('data-wheel-end', String(8.5 / 24 * Math.PI * 2));
   await expect(web.getByRole('dialog')).toHaveCount(0);
   // A runtime preference change completes a partially rendered sector immediately.
   if (reducedMotion === 'no-preference') {
    await web.evaluate(() => fetch('/api/v1/timewheel/records/r', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ end_at: '2026-11-30T00:45:00Z' }) }));
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('daywheel://realtime', { detail: { type: 'sync.changed', module: 'timewheel' } })));
    await expect(page.locator('[data-wheel-record="r"][data-wheel-filling]')).toHaveCount(1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    await expect(page.locator('[data-wheel-filling]')).toHaveCount(0);
   }
   expect(errors).toEqual([]);
  } finally { await context.close(); }
 });
}

for (const viewport of [{ width: 340, height: 540 }, { width: 420, height: 700 }]) {
 test(`desktop components share Web light/dark colors and rounded controls at ${viewport.width}px`, async ({ browser }) => {
  const { context, page, state, errors, login, emit, settings, todos } = await fixture(browser);
  try {
   await page.setViewportSize(viewport);
   await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
   await page.goto(origin + '/desktop.html');
   await expect(page.getByLabel('服务器地址')).toBeVisible();
   await page.screenshot({ path: `test-results/desktop-login-light-${viewport.width}.png` });
   todos[0].title = '把今天的阅读笔记整理到项目文档，再核对明天的会议安排';
   await login();
   await expect(page.locator('.timewheel-svg')).toBeVisible();
   const web = await context.newPage();
   web.on('pageerror', error => errors.push(error.message));
   await web.setViewportSize({ width: 1440, height: 1000 });
   const fits = async () => expect(await page.evaluate(() => {
    const app = document.querySelector('.desktop-app');
    return document.documentElement.scrollWidth <= innerWidth && app.scrollWidth <= app.clientWidth && app.scrollHeight <= app.clientHeight;
   })).toBe(true);
   const webColors = () => web.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return Object.fromEntries(['--bg', '--surface', '--text', '--muted', '--accent', '--field', '--focus', '--danger'].map(key => [key, root.getPropertyValue(key)]));
   });
   for (const theme of ['light', 'dark']) {
    settings.theme = theme;
    await emit('daywheel://realtime', { type: 'sync.changed', module: 'settings' });
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);
    await web.goto(origin + '/todo');
    await expect(web.locator('.todo-row').first()).toBeVisible();
    await expect(web.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^$/);
    const expected = await webColors();
    expect(await page.evaluate(keys => {
     const css = getComputedStyle(document.querySelector('.desktop-app'));
     return Object.fromEntries(keys.map(key => [key, css.getPropertyValue(key)]));
    }, Object.keys(expected))).toEqual(expected);
    await page.getByRole('tab', { name: '时间轮', exact: true }).click();
    // Pastel activity colors still need readable labels in either theme.
    expect(await page.locator('.desktop-quick-activity').evaluateAll(buttons => {
     const canvas = document.createElement('canvas');
     canvas.width = canvas.height = 1;
     const ctx = canvas.getContext('2d', { willReadFrequently: true });
     const luminance = color => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
      const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => { const x = value / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; });
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
     };
     return buttons.every(button => {
      // A mounted glass canvas takes over the fill and makes its host transparent.
      // Read the color the renderer samples without disturbing the live canvas.
      const sample = button.cloneNode(false);
      sample.removeAttribute('data-glass-ready');
      sample.style.cssText += ';position:absolute;visibility:hidden';
      button.parentElement.append(sample);
      const a = luminance(getComputedStyle(button).color), b = luminance(getComputedStyle(sample).backgroundColor);
      sample.remove();
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5;
     });
    })).toBe(true);
    for (const [tab, name] of [['待办', 'todo'], ['日志', 'journal'], ['时间轮', 'wheel']]) {
     await page.getByRole('tab', { name: tab, exact: true }).click();
     await fits();
     await page.screenshot({ path: `test-results/desktop-${name}-${theme}-${viewport.width}.png` });
    }
    await page.getByRole('tab', { name: '待办', exact: true }).click();
    // Web groups adjoining rows. The compact widget keeps separate 18px rows with an 8px gap.
    const webTodo = web.locator('.todo-row').first();
    await expect(webTodo).toHaveCSS('border-radius', '16px 16px 0px 0px');
    await expect(webTodo).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(20, 20, 23)');
    const compactTodo = page.locator('.desktop-todos li:not(.is-completed) button').first();
    await expect(compactTodo).toHaveCSS('border-radius', '18px');
    await expect(compactTodo).toHaveCSS('background-color', theme === 'light' ? 'rgb(247, 247, 245)' : 'rgb(9, 9, 11)');
    await expect(page.locator('.desktop-todos')).toHaveCSS('row-gap', '8px');
    await page.getByLabel('新增待办', { exact: true }).focus();
    await expect(page.locator('.desktop-todo-add')).not.toHaveCSS('box-shadow', 'none');
    await page.getByRole('button', { name: '桌面设置', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '桌面设置' })).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(32, 33, 36)');
    await fits();
    await page.screenshot({ path: `test-results/desktop-settings-${theme}-${viewport.width}.png` });
    await page.keyboard.press('Escape');
    await emit('daywheel://realtime', { type: 'notification.reminder', reminder_type: 'calendar_event', title: '会议提醒', body: '还有五分钟，请准备阅读笔记', target_path: '/calendar', timestamp: iso(0), reminder_id: 'theme-reminder', snooze_options: [5, 10] });
    await expect(page.locator('.desktop-reminder')).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(32, 33, 36)');
    await page.screenshot({ path: `test-results/desktop-reminder-${theme}-${viewport.width}.png` });
    await page.getByRole('button', { name: '关闭会议提醒' }).click();
   }
   // Explicit preference survives OS changes and a disconnected reload.
   await page.emulateMedia({ colorScheme: 'light' });
   await expect(page.locator('html')).toHaveClass(/dark/);
   state.down = true;
   await page.reload();
   await expect(page.locator('.desktop-connection')).toHaveText('离线');
   await expect(page.locator('html')).toHaveClass(/dark/);
   state.down = false;
   settings.theme = 'system';
   await page.evaluate(() => window.dispatchEvent(new Event('online')));
   await expect(page.locator('html')).not.toHaveClass(/dark/);
   await page.emulateMedia({ colorScheme: 'dark' });
   await expect(page.locator('html')).toHaveClass(/dark/);
   await page.emulateMedia({ colorScheme: 'light' });
   await expect(page.locator('html')).not.toHaveClass(/dark/);
   await emit('daywheel://unauthorized', {});
   await expect(page.getByLabel('服务器地址')).toBeVisible();
   await page.emulateMedia({ colorScheme: 'dark' });
   await expect(page.locator('html')).toHaveClass(/dark/);
   await page.screenshot({ path: `test-results/desktop-login-dark-${viewport.width}.png` });
   expect(errors).toEqual([]);
  } finally { await context.close(); }
 });
}

test('desktop 340x540 login, wheel, queue previews and adjusted replay recovery', async ({ browser }) => {
 const { context, page, state, errors, login, refresh } = await fixture(browser);
 await login();
 await expect(page.locator('.timewheel-svg')).toBeVisible();
 await expect(page.getByTestId('next-event')).toContainText('即将开会');
 await expect(page.getByTestId('unrecorded')).toHaveText('待记录 180m');
 const grid = page.getByLabel('快捷活动');
 expect(await grid.evaluate(element => { const css = getComputedStyle(element); return css.overflowY === 'auto' && css.gridTemplateColumns.split(' ').length === 2 && element.scrollHeight > element.clientHeight; })).toBe(true);
 await grid.hover(); await page.mouse.wheel(0, 350); await expect.poll(() => grid.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
 await expect(page.getByRole('button', { name: '未记录', exact: true })).toBeVisible();
 await grid.evaluate(element => { element.scrollTop = 0; });
 await page.getByRole('button', { name: '科研', exact: true }).focus(); await page.keyboard.press('Shift+Enter');
 await expect(page.getByLabel('补录截至')).toBeVisible(); await page.getByRole('button', { name: '取消', exact: true }).click();
 const quick = page.getByRole('button', { name: '科研', exact: true });
 await quick.hover(); await page.mouse.down(); await page.waitForTimeout(500); await page.mouse.up();
 await expect(page.getByLabel('补录截至')).toBeVisible(); await page.getByRole('button', { name: '取消', exact: true }).click();
 expect(state.quickCalls).toBe(0);
 await refresh('boundary'); await expect(page.getByTestId('next-event')).toHaveCount(0);
 await refresh('active'); await expect(page.getByTestId('next-event')).toContainText('正在进行'); await expect(page.getByTestId('next-event')).toContainText('进行中的会议');
 await refresh('all-day'); await expect(page.getByTestId('next-event')).toHaveCount(0);
 await page.getByRole('tab', { name: '待办', exact: true }).click();
 await expect(page.getByRole('checkbox')).toHaveCount(5); await expect(page.locator('.desktop-todos .is-completed')).toHaveCount(3);
 await expect(page.getByRole('checkbox', { name: /已完成 6/ })).toHaveCount(0);
 await page.getByLabel('新增待办', { exact: true }).fill('桌面新增'); await page.getByRole('button', { name: '添加待办', exact: true }).click();
 await expect(page.getByRole('checkbox', { name: /桌面新增/ })).toBeVisible();
 await page.getByRole('tab', { name: '日志', exact: true }).click();
 await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('1');
 await page.getByRole('button', { name: '喝水 +1' }).click(); await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('2');
 await page.getByRole('button', { name: '清空喝水' }).click(); await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('0');
 await expect(page.getByRole('button', { name: '已归档 +1' })).toHaveCount(0);
 state.down = true;
 await page.evaluate(() => window.dispatchEvent(new Event('offline')));
 await expect(page.locator('.desktop-connection')).toHaveText('离线');
 await page.getByRole('button', { name: '桌面设置', exact: true }).click(); await page.getByLabel('窗口透明度', { exact: true }).fill('0.80'); await expect(page.locator('.desktop-connection')).toHaveText('离线'); await page.keyboard.press('Escape');
 await page.getByRole('tab', { name: '时间轮', exact: true }).click();
 await page.getByRole('button', { name: /科研 08:00 至 09:00/ }).click();
 await expect(page.locator('.desktop-notice')).toContainText('当前离线，编辑或新增历史区间需要联网');
 await page.getByRole('button', { name: '关闭提示' }).click();
 await page.getByRole('button', { name: '新增空缺记录', exact: true }).click();
 await expect(page.locator('.desktop-notice')).toContainText('当前离线，编辑或新增历史区间需要联网'); await page.getByRole('button', { name: '关闭提示' }).click();
 await page.getByRole('button', { name: '科研', exact: true }).click();
 await expect(page.getByTestId('pending-count')).toHaveText('1 条待同步'); await expect(page.getByTestId('unrecorded')).toHaveText('待记录 0m');
 await page.getByRole('button', { name: '关闭提示' }).click();
 await page.getByRole('tab', { name: '待办', exact: true }).click();
 await expect(page.getByLabel('新增待办', { exact: true })).toBeDisabled();
 await page.getByRole('checkbox', { name: /待办 1/ }).click(); await expect(page.getByRole('checkbox', { name: /待办 1/ })).toBeChecked();
 await expect(page.getByTestId('pending-count')).toHaveText('2 条待同步'); await page.getByRole('button', { name: '关闭提示' }).click();
 await page.getByRole('tab', { name: '日志', exact: true }).click(); await page.getByRole('button', { name: '喝水 +1' }).click();
 await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('1'); await expect(page.getByTestId('pending-count')).toHaveText('3 条待同步');
 const persisted = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.endsWith('offline-intents.v1')).map(([, value]) => JSON.parse(value).intents).flat());
 expect(persisted.map(intent => intent.intent_type)).toEqual(['timewheel.quick', 'todo.complete', 'journal.increment']); expect(persisted[0].preview).toEqual({ start_at: iso(-180), end_at: iso(0) });
 // Reload while disconnected proves both authoritative snapshot and queue persist.
 await page.reload(); await expect(page.getByTestId('pending-count')).toHaveText('3 条待同步'); await expect(page.getByTestId('unrecorded')).toHaveText('待记录 0m');
 state.down = false; await page.evaluate(() => window.dispatchEvent(new Event('online')));
 await expect(page.locator('.desktop-notice')).toHaveText('离线期间的 3 条操作已同步，部分时间已按其他设备的记录调整关闭');
 await expect(page.getByTestId('pending-count')).toHaveCount(0); await expect(page.locator('.desktop-connection')).toHaveText('已连接');
 expect(state.replayCalls).toBe(1); expect(state.replayed).toHaveLength(3);
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.desktop-app').scrollWidth <= 340)).toBe(true);
 await page.getByRole('button', { name: '关闭提示' }).click();
 await page.screenshot({ path: 'test-results/desktop-widget-340.png' });
 await page.setViewportSize({ width: 420, height: 700 }); await page.screenshot({ path: 'test-results/desktop-widget-420.png' });
 expect(errors).toEqual([]); await context.close();
});

test('desktop TOTP, native-style window events, settings and reminder snooze', async ({ browser }) => {
 const { context, page, state, login, emit, errors } = await fixture(browser, { totp: true });
 await login(); await expect(page.getByLabel('验证码')).toBeVisible(); await page.getByLabel('验证码').fill('123456'); await page.getByRole('button', { name: '验证并登录' }).click();
 await expect(page.locator('.timewheel-svg')).toBeVisible();
 await expect(page.locator('[data-card-drag-region]')).toHaveCount(1);
 await page.getByRole('button', { name: '桌面设置', exact: true }).click(); await page.getByRole('button', { name: '切换展示模式' }).click();
 await expect(page.locator('.desktop-app')).toHaveAttribute('data-mode', 'display'); await expect(page.locator('[data-card-drag-region]')).toHaveCount(0);
 await page.getByLabel('窗口透明度', { exact: true }).fill('0.65');
 await expect(page.locator('.desktop-app')).toHaveCSS('--desktop-opacity', '0.65');
 await page.getByLabel('窗口置顶', { exact: true }).check(); await page.getByLabel('开机自启动', { exact: true }).check();
 await page.keyboard.press('Escape');
 await emit('daywheel://hover-fade', { faded: true }); await expect(page.locator('.desktop-app')).toHaveClass(/is-faded/);
 await emit('daywheel://temp-interactive', { active: true }); await expect(page.locator('.desktop-app')).toHaveClass(/is-temp-interactive/); await expect(page.locator('.desktop-app')).not.toHaveClass(/is-faded/);
 await emit('daywheel://temp-interactive', { active: false }); await emit('daywheel://hover-fade', { faded: false });
 await emit('daywheel://mode-changed', { mode: 'interactive' });
 await emit('daywheel://realtime', { type: 'notification.reminder', reminder_type: 'calendar_event', title: '会议提醒', body: '还有五分钟', target_path: '/calendar', timestamp: iso(0), reminder_id: 'reminder', snooze_options: [5, 10] });
 await expect(page.getByRole('button', { name: '+5 分钟', exact: true })).toBeVisible(); await page.getByRole('button', { name: '+5 分钟', exact: true }).click();
 expect(state.snoozed).toEqual([{ minutes: 5 }]); await expect(page.getByRole('button', { name: '+5 分钟', exact: true })).toHaveCount(0);
 // Primary timezone inheritance and system-change-only prompt.
 await page.evaluate(() => fetch('/api/v1/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ primary_timezone: 'UTC' }) }));
 await emit('daywheel://realtime', { type: 'sync.changed', module: 'settings' });
 await expect(page.getByRole('button', { name: '切换主时区至本机' })).toHaveCount(0);
 await page.evaluate(() => {
  const originalResolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  Intl.DateTimeFormat.prototype.resolvedOptions = function () {
   return { ...originalResolvedOptions.call(this), timeZone: 'Asia/Tokyo' };
  };
  window.dispatchEvent(new Event('focus'));
 });
 await expect(page.getByRole('button', { name: '切换主时区至本机' })).toBeVisible();
 await page.getByRole('button', { name: '切换主时区至本机' }).click();
 await expect(page.getByRole('button', { name: '切换主时区至本机' })).toHaveCount(0);
 expect(await page.evaluate(async () => (await (await fetch('/api/v1/settings')).json()).primary_timezone)).toBe('Asia/Tokyo');
 await emit('daywheel://realtime', { type: 'sync.changed', module: 'settings' });
 await expect(page.getByRole('button', { name: '切换主时区至本机' })).toHaveCount(0);
 await emit('daywheel://unauthorized', {}); await expect(page.getByLabel('服务器地址')).toBeVisible();
 expect(errors).toEqual([]); await context.close();
});

test('desktop uninitialized server explains Web initialization', async ({ browser }) => {
 const { context, page, login, errors } = await fixture(browser, { initialized: false });
 await login(); await expect(page.getByText('服务器尚未初始化，请先在 Web 端创建账号。')).toBeVisible(); await expect(page.getByRole('button', { name: '打开初始化页面' })).toBeVisible(); expect(errors).toEqual([]); await context.close();
});

test('acknowledged intents leave the preview even if the authoritative refresh fails', async ({ browser }) => {
 const { context, page, state, login, errors } = await fixture(browser);
 await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
 await page.getByRole('tab', { name: '日志', exact: true }).click();
 state.down = true; await page.evaluate(() => window.dispatchEvent(new Event('offline')));
 await expect(page.locator('.desktop-connection')).toHaveText('离线');
 await page.getByRole('button', { name: '喝水 +1' }).click(); await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('2'); await expect(page.getByTestId('pending-count')).toHaveText('1 条待同步');
 state.down = false; state.failAfterReplay = true; await page.evaluate(() => window.dispatchEvent(new Event('online')));
 await expect(page.getByTestId('pending-count')).toHaveCount(0); await expect(page.locator('.desktop-connection')).toHaveText('离线');
 state.failAfterReplay = false; await page.evaluate(() => window.dispatchEvent(new Event('online')));
 await expect(page.locator('.desktop-connection')).toHaveText('已连接'); await expect(page.getByRole('button', { name: '清空喝水' })).toHaveText('2'); expect(state.replayCalls).toBe(1); expect(errors).toEqual([]); await context.close();
});

test('logout invalidates an in-flight replay and preserves pending work for the next login', async ({ browser }) => {
 const { context, page, state, login, emit, errors } = await fixture(browser);
 let release;
 try {
  await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
  await page.getByRole('tab', { name: '待办', exact: true }).click();
  state.down = true; await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.locator('.desktop-connection')).toHaveText('离线');
  await page.getByRole('checkbox', { name: /待办 1/ }).click();
  await expect(page.getByTestId('pending-count')).toHaveText('1 条待同步');
  await page.getByRole('button', { name: '关闭提示' }).click();
  const pending = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.endsWith('offline-intents.v1')).map(([, value]) => JSON.parse(value).intents).flat());
  const original = await pending();
  state.replayGate = new Promise(resolve => { release = resolve; });
  state.down = false; await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => state.replayCalls).toBe(1);
  state.authenticated = false;
  await emit('daywheel://unauthorized', {});
  await expect(page.getByLabel('服务器地址')).toBeVisible();
  const response = page.waitForResponse('**/api/v1/sync/replay');
  release();
  await (await response).finished();
  // Let the response handlers and React commit complete before checking the old scope.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await pending()).toEqual(original);
  await expect(page.locator('.desktop-notice')).toHaveCount(0);
  await login(); await expect(page.locator('.timewheel-svg')).toBeVisible();
  await expect.poll(() => state.replayFinished).toBe(2);
  await expect(page.getByTestId('pending-count')).toHaveCount(0);
  expect(await pending()).toEqual([]);
  expect(state.replayed.map(intent => intent.intent_id)).toEqual([original[0].intent_id, original[0].intent_id]);
  expect(errors).toEqual([]);
 } finally { release?.(); await context.close(); }
});

for (const [width, height] of [[340, 540], [300, 420]]) {
 test(`desktop backfill clock keeps seconds and defers submission at ${width}px`, async ({ browser }) => {
  const { context, page, errors, login } = await fixture(browser);
  const writes = [];
  page.on('request', request => {
   if (request.url().endsWith('/records/backfill')) writes.push(request.postDataJSON());
  });
  await page.setViewportSize({ width, height });
  await login();
  await page.getByRole('button', { name: '科研', exact: true }).press('Shift+Enter');
  const field = page.getByLabel('补录截至', { exact: true });
  const initial = await field.inputValue();
  const trigger = page.getByRole('button', { name: /^修改时间/ });
  const picker = page.getByRole('dialog', { name: '选择日期' });
  await trigger.click();
  await expect(picker.getByText('+5 分', { exact: true })).toBeDisabled();
  await picker.getByText('−15 分', { exact: true }).click();
  await picker.getByRole('spinbutton', { name: '秒' }).press('ArrowUp');
  await picker.getByText('返回月历').click();
  await expect(picker.getByLabel('时间', { exact: true })).toHaveValue('11:45:01');
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue(initial);
  await trigger.click();
  await picker.getByText('−5 分', { exact: true }).click();
  await picker.getByRole('spinbutton', { name: '秒' }).press('ArrowUp');
  await picker.getByText('完成').click();
  await expect(field).toHaveValue(day + 'T11:55:01');
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: '确认补录' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].end_at).toBe(iso(-5).replace('00Z', '01Z'));
  expect(errors).toEqual([]);
  await context.close();
 });
}
