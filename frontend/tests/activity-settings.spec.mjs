import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

for (const width of [1440, 390]) {
 test.describe(`activity settings and year controls at ${width}px`, () => {
  test.use({ viewport: { width, height: 960 }, timezoneId: 'Asia/Hong_Kong', isMobile: width === 390, hasTouch: width === 390 });
  let writes, heatmapReads;
  test.beforeEach(async ({ page }) => {
   writes = []; heatmapReads = [];
   const types = [{ id: 'sleep', name: '睡眠', category_id: 'life', display_order: 0, archived_at: null }, { id: 'read', name: '阅读', category_id: 'study', display_order: 1, archived_at: null }, { id: 'work', name: '工作', category_id: 'study', display_order: 2, archived_at: null }];
   const categories = [{ id: 'life', name: '生存必需', color: '#4285F4', archived_at: null }, { id: 'study', name: '学习与工作', color: '#33B679', archived_at: null }];
   const meta = { tz: 'Asia/Hong_Kong', server_now: '2026-12-01T04:00:00Z', first_record_start_at: '2026-12-01T00:00:00Z' };
   await page.clock.setFixedTime(new Date(meta.server_now));
   await page.routeWebSocket('**/api/v1/ws', socket => socket.onMessage(raw => { if (JSON.parse(raw).type === 'ping') socket.send('{"type":"pong"}'); }));
   await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', ''); let json;
    if (request.method() !== 'GET') writes.push({ path, body: request.postDataJSON() });
    if (path === '/auth/status') json = { initialized: true, user: { id: 'u', username: 'test', totp_enabled: false } };
    else if (path === '/settings') json = { primary_timezone: 'Asia/Hong_Kong', theme: 'light', version: 1, timewheel_reminder_enabled: false, timewheel_reminder_interval_min: 60, dnd_enabled: false, dnd_start_hhmm: '23:00', dnd_end_hhmm: '07:00', journal_reminder_enabled: false, journal_reminder_time_hhmm: '21:00' };
    else if (path === '/push/vapid-public-key') json = { configured: false, public_key: null };
    else if (path === '/calendar/google/status') json = { configured: false, connected: false, calendars: [] };
    else if (['/auth/sessions', '/tokens', '/calendar/calendars'].includes(path)) json = [];
    else if (path === '/calendar/events') json = { occurrences: [] };
    else if (path === '/calendar/comparison') json = { summary: { planned_seconds: 0, actual_recorded_seconds: 0, overlap_recorded_seconds: 0, unplanned_actual_seconds: 0, elapsed_planned_seconds: 0, coverage_ratio: null }, days: [] };
    else if (path === '/timewheel/categories') json = { categories: categories.map(category => ({ ...category, types: types.filter(type => type.category_id === category.id) })), display_order: types };
    else if (path === '/timewheel/types/display-order') { request.postDataJSON().items.forEach(next => { types.find(type => type.id === next.id).display_order = next.display_order; }); json = types; }
    else if (/\/timewheel\/types\/[^/]+\/(archive|restore)$/.test(path)) { const type = types.find(type => type.id === path.split('/').at(-2)); type.archived_at = path.endsWith('archive') ? meta.server_now : null; json = type; }
    else if (path.startsWith('/timewheel/types/') && request.method() === 'PATCH') { const type = types.find(type => type.id === path.split('/').at(-1)); Object.assign(type, request.postDataJSON()); json = type; }
    else if (path === '/timewheel/records' && request.method() === 'GET') json = { records: [], ...meta, latest_record_end_at: '2026-12-01T02:00:00Z' };
    else if (path.startsWith('/timewheel/records/')) json = {};
    else if (path === '/timewheel/stats/month') json = { ...meta, month: url.searchParams.get('month'), days: [], category_totals: [], unrecorded_seconds: 0 };
    else if (path === '/timewheel/stats/heatmap') { heatmapReads.push(url.searchParams.get('from')); json = { ...meta, from_date: url.searchParams.get('from'), to_date: url.searchParams.get('to'), selection: { kind: 'all', id: null, name: '全部活动', color: '#4285F4' }, days: [{ date: url.searchParams.get('from'), duration_seconds: 2278 }], summary: { total_seconds: 2278, daily_average_seconds: 1139, recorded_days: 1, average_denominator_days: 2 } }; }
    else throw new Error(`Unexpected ${request.method()} ${path}`);
    await route.fulfill({ json });
   });
  });

  async function capture(page, name, locator) {
   if (!process.env.DAYWHEEL_REVIEW_DIR) return;
   await mkdir(process.env.DAYWHEEL_REVIEW_DIR, { recursive: true });
   await (locator ?? page).screenshot({ path: `${process.env.DAYWHEEL_REVIEW_DIR}/${width}-${name}.png` });
  }

  if (width === 1440) test('settings waits for the first export to start its animation and reuses it', async ({ page }) => {
   await page.emulateMedia({ reducedMotion: 'no-preference' });
   await page.addInitScript(() => {
    window.exportContexts = 0;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
     if (type === 'webgl' && this.classList.contains('export-glow-canvas')) window.exportContexts++;
     return getContext.call(this, type, ...args);
    };
   });
   await page.goto('http://127.0.0.1:5174/settings');
   const button = page.getByRole('button', { name: '下载 JSON', exact: true });
   await expect(button).toBeEnabled();
   expect(await page.evaluate(() => window.exportContexts)).toBe(0);
   for (let i = 0; i < 2; i++) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/v1/data/export/json', async route => {
     await gate;
     await route.fulfill({ json: {} });
    }, { times: 1 });
    const download = page.waitForEvent('download');
    await button.click();
    try {
     await expect(button).toBeDisabled();
     await expect.poll(() => page.evaluate(() => window.exportContexts)).toBe(1);
    } finally { release(); }
    expect((await download).suggestedFilename()).toBe('daywheel-export.json');
    await expect(button).toBeEnabled();
   }
   expect(await page.evaluate(() => window.exportContexts)).toBe(1);
  });

  test('switch drags, time reels and checkboxes keep edits local until save', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/settings');
   const toggle = page.getByRole('switch', { name: '启用免打扰' });
   await toggle.scrollIntoViewIfNeeded();
   const box = await toggle.boundingBox();
   await page.mouse.move(box.x + 12, box.y + 15);
   await page.mouse.down();
   await page.mouse.move(box.x + 42, box.y + 15, { steps: 5 });
   await page.mouse.up();
   await expect(toggle).toBeChecked();
   await page.mouse.move(box.x + 28, box.y + 15);
   await page.mouse.down();
   await page.mouse.move(box.x + 44, box.y + 15, { steps: 5 });
   await page.mouse.up();
   await expect(toggle).toBeChecked();
   await page.getByRole('button', { name: '打开时间选择器' }).first().click();
   const picker = page.getByRole('dialog', { name: '选择时间' });
   await picker.getByRole('spinbutton', { name: '时' }).press('ArrowUp');
   await picker.getByRole('button', { name: '完成' }).click();
   await expect(page.getByLabel('免打扰开始', { exact: true })).toHaveValue('00:00');
   const archived = page.getByRole('checkbox', { name: '显示归档' });
   await archived.check();
   await expect(archived).toBeChecked();
   await archived.press('Space');
   await expect(archived).not.toBeChecked();
   expect(writes).toHaveLength(0);
  });

  test('compact settings preserve editing, adding, archive, restore and menu dismissal', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/settings');
   const panel = page.locator('.classification-panel');
   await expect(panel.getByRole('button', { name: '编辑活动 睡眠', exact: true })).toBeVisible();
   expect((await panel.locator('.classification-types li').first().boundingBox()).height).toBeLessThanOrEqual(52);
   await capture(page, 'settings', panel);
   await panel.getByRole('button', { name: '更多操作 睡眠', exact: true }).click();
   const menu = page.getByRole('menu', { name: '睡眠的操作', exact: true });
   await expect(menu).toBeVisible(); await panel.getByRole('heading').click(); await expect(menu).toBeHidden();
   await panel.getByRole('button', { name: '编辑活动 睡眠', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '编辑活动', exact: true });
   await editor.getByLabel('名称', { exact: true }).fill('休息');
   await editor.getByRole('button', { name: '保存', exact: true }).click();
   await expect(editor).toHaveCount(0); await expect(panel.getByRole('button', { name: '编辑活动 休息', exact: true })).toBeVisible();
   expect(writes.at(-1)).toMatchObject({ path: '/timewheel/types/sleep', body: { name: '休息', category_id: 'life' } });
   await panel.getByRole('button', { name: '新增活动到 生存必需', exact: true }).click();
   const add = page.getByRole('dialog', { name: '新增活动', exact: true }); await expect(add.getByLabel('所属大类', { exact: true })).toHaveValue('life'); await page.mouse.click(2, 2); await expect(add).toHaveCount(0);
   await panel.getByRole('button', { name: '更多操作 休息', exact: true }).click();
   await page.getByRole('menu', { name: '休息的操作', exact: true }).getByRole('menuitem', { name: '归档', exact: true }).click();
   await expect(panel.getByRole('button', { name: '编辑活动 休息', exact: true })).toHaveCount(0);
   await panel.getByLabel('显示归档', { exact: true }).check();
   await panel.getByRole('button', { name: '更多操作 休息', exact: true }).click();
   await page.getByRole('menu', { name: '休息的操作', exact: true }).getByRole('menuitem', { name: '恢复', exact: true }).click();
   await expect.poll(() => writes.at(-1).path).toBe('/timewheel/types/sleep/restore');
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('visible activity handles reorder without recording and keyboard sorting stays available', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/timewheel');
   const first = page.locator('[data-activity-id="sleep"]'), second = page.locator('[data-activity-id="read"]');
   await expect(first.locator('[data-sort-handle]')).toBeVisible(); await capture(page, 'wheel');
   await first.locator('[data-sort-handle]').click(); expect(writes).toHaveLength(0);
   const source = await first.locator('[data-sort-handle]').boundingBox(), target = await second.boundingBox();
   await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2); await page.mouse.down(); await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 }); await page.mouse.up();
   await expect.poll(() => writes.length).toBe(1); expect(writes[0]).toMatchObject({ path: '/timewheel/types/display-order', body: { items: [{ id: 'read', display_order: 0 }, { id: 'sleep', display_order: 1 }, { id: 'work', display_order: 2 }] } });
   await expect(first).toBeEnabled(); await first.press('Alt+ArrowLeft');
   await expect.poll(() => writes.length).toBe(2); expect(writes[1].body.items[0].id).toBe('sleep');
   await expect(first).toBeEnabled(); await first.click(); await expect.poll(() => writes.at(-1).path).toBe('/timewheel/records/quick');
  });

  test('year navigation supports direct entry, bounds and preserves summary meaning', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/timewheel/history');
   const field = page.getByLabel('选择年份', { exact: true }); await expect(field).toHaveValue('2026');
   const yearButton = page.getByRole('button', { name: '今年', exact: true });
   expect(await yearButton.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgb(255, 255, 255)');
   const calendarDay = page.locator('.calendar-day').first(); await calendarDay.hover();
   expect(await calendarDay.evaluate(element => getComputedStyle(element).backgroundColor === getComputedStyle(element.querySelector('.mini-wheel>circle')).stroke)).toBe(false);
   const scroll = page.locator('.heatmap-scroll'), title = page.locator('.heatmap-row h3'), legend = page.locator('.heatmap-legend');
   const titleBefore = await title.boundingBox(), legendBefore = await legend.boundingBox();
   await scroll.evaluate(element => element.scrollLeft = element.scrollWidth);
   await expect.poll(async () => Math.abs((await title.boundingBox()).x - titleBefore.x)).toBeLessThan(1);
   await expect.poll(async () => Math.abs((await legend.boundingBox()).x - legendBefore.x)).toBeLessThan(1);
   await scroll.evaluate(element => element.scrollLeft = 0);
   await page.getByRole('button', { name: '上一年', exact: true }).click(); await expect(field).toHaveValue('2025');
   await expect.poll(() => heatmapReads.at(-1)).toBe('2025-01-01');
   await field.fill('2023'); await field.press('Enter'); await expect.poll(() => heatmapReads.at(-1)).toBe('2023-01-01');
   await field.fill('0000'); await field.press('Enter'); await expect(field).toHaveValue('2023');
   await field.fill('0001'); await field.press('Enter'); await expect(page.getByRole('button', { name: '上一年', exact: true })).toBeDisabled();
   await field.fill('9999'); await field.press('Enter'); await expect(page.getByRole('button', { name: '下一年', exact: true })).toBeDisabled();
   await page.getByRole('button', { name: '今年', exact: true }).click(); await expect(field).toHaveValue('2026');
   await expect(page.getByText('日均仅计有活动的 2 天。', { exact: true })).toBeVisible();
   const metrics = await page.locator('.stats-summary>div').first().evaluate(element => ({ radius: getComputedStyle(element).borderRadius, border: getComputedStyle(element).borderTopWidth }));
   expect(metrics).toEqual({ radius: '16px', border: '0px' }); await capture(page, 'history', page.getByRole('region', { name: '热力图', exact: true }));
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
 });
}
