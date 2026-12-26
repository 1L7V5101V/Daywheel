import { test, expect } from '@playwright/test';

for (const width of [1440, 390]) {
 test.describe(`date fields and palette at ${width}px`, () => {
  test.use({ viewport: { width, height: 900 }, timezoneId: 'Asia/Hong_Kong', isMobile: width === 390, hasTouch: width === 390 });
  let writes;
  test.beforeEach(async ({ page }) => {
   writes = [];
   await page.clock.setFixedTime(new Date('2026-12-01T04:00:00Z'));
   await page.routeWebSocket('**/api/v1/ws', socket => socket.onMessage(raw => { if (JSON.parse(raw).type === 'ping') socket.send('{"type":"pong"}'); }));
   await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.slice('/api/v1'.length);
    let json;
    if (path === '/auth/status') json = { initialized: true, user: { id: 'u', username: 'test' } };
    else if (path === '/settings') json = { primary_timezone: 'Asia/Hong_Kong', theme: 'light', version: 1 };
    else if (path === '/push/vapid-public-key') json = { configured: false, public_key: null };
    else if (path === '/journal/items') json = [{ id: 'water', name: '饮水', color: '#4285F4', icon: '💧', archived_at: null, display_order: 0 }];
    else if (path === '/journal/entries') json = { entries: [], recorded_dates: [], server_today: '2026-12-01', from_date: url.searchParams.get('from_date'), to_date: url.searchParams.get('to_date') };
    else if (path === '/calendar/calendars') json = [{ id: 'local', name: '个人日程', color: '#4285F4', source_type: 'local', is_primary_local: true, read_only: false, is_selected: true }];
    else if (path === '/calendar/events' && request.method() === 'GET') json = { occurrences: [], timezone: 'Asia/Hong_Kong' };
    else if (path === '/calendar/events' && request.method() === 'POST') { writes.push(request.postDataJSON()); json = { id: 'created', ...writes.at(-1) }; }
    else throw new Error(`Unexpected ${request.method()} ${path}`);
    await route.fulfill({ json });
   });
  });

  test('tinted buttons render with WebGL2 and stay usable with CSS alone', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   const create = page.getByRole('button', { name: '+ 新建日程', exact: true });
   await expect(create).toBeEnabled();
   if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
    await expect(page.locator('.calendar-page [data-glass-ready]')).toHaveCount(2, { timeout: 15000 });
    await expect(create.locator('canvas')).toBeVisible();
   }
   await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
     return type === 'webgl2' ? null : original.call(this, type, ...args);
    };
   });
   await page.reload();
   await expect(create.locator('canvas')).toBeAttached();
   await expect(create).not.toHaveAttribute('data-glass-ready');
   expect(await create.evaluate(el => getComputedStyle(el, '::before').backgroundImage)).toContain('gradient');
   await create.click();
   await expect(page.getByRole('dialog', { name: '新建日程', exact: true })).toBeVisible();
  });

  test('calendar controls are interactive while the glass shaders are still compiling', async ({ page }) => {
   await page.addInitScript(() => {
    const proto = WebGL2RenderingContext.prototype;
    const extension = proto.getExtension, parameter = proto.getProgramParameter;
    const pending = new WeakSet();
    window.shaderGate = { polls: 0, earlyReads: 0, released: false };
    proto.getExtension = function (name) {
     const result = extension.call(this, name);
     if (name !== 'KHR_parallel_shader_compile') return result;
     pending.add(this);
     return result ?? { COMPLETION_STATUS_KHR: 0x91b1 };
    };
    proto.getProgramParameter = function (program, property) {
     if (pending.has(this)) {
      if (property === 0x91b1) {
       window.shaderGate.polls++;
       if (!window.shaderGate.released) return false;
       if (!extension.call(this, 'KHR_parallel_shader_compile')) return true;
      }
      if (property === this.LINK_STATUS && !window.shaderGate.released) window.shaderGate.earlyReads++;
     }
     return parameter.call(this, program, property);
    };
   });
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   test.skip(!await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')), 'WebGL2 unavailable');
   await expect.poll(() => page.evaluate(() => window.shaderGate.polls)).toBeGreaterThan(0);
   const create = page.getByRole('button', { name: '+ 新建日程', exact: true });
   await expect(create).not.toHaveAttribute('data-glass-ready');
   await create.click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   const toggle = editor.getByRole('switch', { name: '全天' });
   await toggle.click();
   await expect(toggle).toBeChecked();
   expect(await page.evaluate(() => window.shaderGate.earlyReads)).toBe(0);
   await page.evaluate(() => { window.shaderGate.released = true; });
   await expect(toggle).toHaveAttribute('data-glass-canvas', '', { timeout: 15000 });
   await expect(toggle).toBeChecked();
   await page.keyboard.press('Escape');
   await expect(create).toHaveAttribute('data-glass-ready', '', { timeout: 15000 });
   expect(writes).toEqual([]);
  });

  test('calendar selection, max date, keyboard navigation and ISO typing remain synchronized', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/journal');
   const field = page.getByLabel('跳转日期', { exact: true });
   await expect(field).toHaveValue('2026-12-01');
   const trigger = page.locator('.journal-date-toolbar .date-field-trigger');
   await trigger.click();
   const picker = page.getByRole('dialog', { name: '选择日期', exact: true });
   await expect(picker).toBeVisible();
   await expect(picker.getByRole('button', { name: '2026-12-02', exact: true })).toBeDisabled();
   await picker.getByRole('button', { name: '上一月', exact: true }).click();
   await picker.getByRole('button', { name: '2026-11-15', exact: true }).click();
   await expect(field).toHaveValue('2026-11-15');
   await expect(page).toHaveURL(/date=2026-11-15/);
   await trigger.click();
   await picker.getByRole('button', { name: '2026-11-15', exact: true }).focus();
   await page.keyboard.press('ArrowLeft');
   await page.keyboard.press('Enter');
   await expect(field).toHaveValue('2026-11-14');
   await field.fill('2026-11-28');
   await expect(page).toHaveURL(/date=2026-11-28/);
   await trigger.click();
   await page.keyboard.press('Escape');
   await expect(picker).toBeHidden();
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('reel respects the journal date ceiling, clamps February and only commits on Done', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/journal');
   const field = page.getByLabel('跳转日期', { exact: true });
   const picker = page.getByRole('dialog', { name: '选择日期', exact: true });
   const trigger = page.locator('.journal-date-toolbar .date-field-trigger');
   const reel = picker.getByRole('button', { name: '滚轮', exact: true });
   await trigger.click();
   await reel.click();
   const day = picker.getByRole('spinbutton', { name: '日', exact: true });
   await day.press('ArrowUp');
   await expect(day).toHaveAttribute('aria-valuenow', '1');
   await picker.getByRole('spinbutton', { name: '月' }).press('Home');
   await day.press('End');
   await picker.getByRole('spinbutton', { name: '月' }).press('ArrowUp');
   await expect(day).toHaveAttribute('aria-valuenow', '28');
   await expect(field).toHaveValue('2026-12-01');
   await day.press('Escape');
   await expect(picker).toBeHidden();
   await expect(field).toHaveValue('2026-12-01');
   await field.fill('2024-01-31');
   await trigger.click();
   await reel.click();
   const month = picker.getByRole('spinbutton', { name: '月' });
   await month.hover();
   await page.mouse.wheel(0, 48);
   await expect(day).toHaveAttribute('aria-valuenow', '29');
   await picker.getByRole('button', { name: '完成' }).click();
   await expect(field).toHaveValue('2024-02-29');
   await expect(page).toHaveURL(/date=2024-02-29/);
  });

  test('direct time adjustments and calendar changes share a cancellable draft', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   await page.getByRole('button', { name: '+ 新建日程', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   const start = editor.getByLabel('开始', { exact: true });
   await start.fill('2026-12-01T08:55');
   const calendar = editor.getByRole('button', { name: '打开日期选择器' }).first();
   await calendar.click();
   await page.getByRole('dialog', { name: '选择日期', exact: true }).getByText('完成').click();
   await expect(calendar).toBeFocused();
   const trigger = editor.getByRole('button', { name: '修改时间 08:55' }).first();
   await trigger.click();
   const picker = page.getByRole('dialog', { name: '选择日期', exact: true });
   await picker.getByText('+15 分', { exact: true }).click();
   await expect(picker.getByRole('spinbutton', { name: '时' })).toHaveAttribute('aria-valuenow', '9');
   await picker.getByText('返回月历').click();
   await expect(picker.getByLabel('时间', { exact: true })).toHaveValue('09:10');
   await picker.getByRole('button', { name: '2026-11-30' }).click();
   await picker.getByLabel('打开时间滚轮').click();
   await expect(picker.getByText('2026-11-30')).toBeVisible();
   await picker.getByText('取消').click();
   await expect(start).toHaveValue('2026-12-01T08:55');
   await trigger.click();
   await picker.getByText('+5 分', { exact: true }).click();
   await picker.getByText('完成').click();
   await expect(start).toHaveValue('2026-12-01T09:00');
   expect(writes).toHaveLength(0);
  });

  test('datetime drum and all-day switch work inside the editor', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   const tabs = page.getByLabel('日历视图', { exact: true });
   await tabs.getByRole('button', { name: '日', exact: true }).press('ArrowRight');
   await expect(tabs.getByRole('button', { name: '周', exact: true })).toHaveAttribute('aria-pressed', 'true');
   await page.getByRole('button', { name: '+ 新建日程', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   const toggle = editor.getByRole('switch', { name: '全天' });
   await toggle.click();
   await expect(toggle).toBeChecked();
   await toggle.press('Space');
   await expect(toggle).not.toBeChecked();
   const start = editor.getByLabel('开始', { exact: true });
   await start.fill('2026-12-01T08:25');
   await editor.locator('.date-field-trigger').first().click();
   const picker = page.getByRole('dialog', { name: '选择日期', exact: true });
   await picker.getByRole('button', { name: '滚轮', exact: true }).click();
   const minute = picker.getByRole('spinbutton', { name: '分', exact: true });
   const box = await minute.boundingBox();
   const point = { x: box.width / 2, y: box.height / 2 + 41 };
   if (width === 390) await minute.tap({ position: point });
   else await minute.click({ position: point });
   await expect(minute).toHaveAttribute('aria-valuenow', '26');
   await minute.press('Enter');
   await expect(start).toHaveValue('2026-12-01T08:26');
   await expect(editor).toBeVisible();
   expect(writes).toHaveLength(0);
  });

  test('rounded menus support pointer, keyboard and outside dismissal inside an editor', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   await page.getByRole('button', { name: '+ 新建日程', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   const reminder = editor.getByLabel('提醒', { exact: true });
   await reminder.click();
   const menu = page.getByRole('listbox', { name: '提醒选项', exact: true });
   await expect(menu).toBeVisible();
   await menu.getByRole('option', { name: '关闭', exact: true }).click();
   await expect(reminder).toHaveValue('off');
   await expect(menu).toBeHidden();
   await reminder.press('ArrowDown');
   await expect(menu).toBeVisible();
   await page.keyboard.press('Home');
   await page.keyboard.press('Enter');
   await expect(reminder).toHaveValue('default');
   await reminder.click();
   await editor.getByRole('heading', { name: '新建日程', exact: true }).click();
   await expect(menu).toBeHidden();
   await expect(editor).toBeVisible();
   await editor.getByRole('button', { name: '打开日期选择器', exact: true }).first().click();
   await page.keyboard.press('Escape');
   await expect(editor).toBeVisible();
   // Dragging out of a form must not discard it.
   const heading = await editor.getByRole('heading').boundingBox();
   await page.mouse.move(heading.x + 5, heading.y + 5); await page.mouse.down();
   await page.mouse.move(2, 2); await page.mouse.up();
   await expect(editor).toBeVisible();
   await page.mouse.click(2, 2);
   await expect(editor).toHaveCount(0);
  });

  test('journal editors dismiss outside and keep their scrollbar within the rounded shell', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/journal');
   await page.getByRole('button', { name: '+ 新增', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新增日志项', exact: true });
   await expect(editor).toBeVisible();
   await editor.getByLabel('名称', { exact: true }).fill('不保存的草稿');
   await editor.getByRole('heading').click();
   await expect(editor).toBeVisible();
   const metrics = await editor.locator('.dialog-scroll').evaluate(element => ({ inset: element.parentElement.getBoundingClientRect().right - element.getBoundingClientRect().right, clipping: getComputedStyle(element.parentElement).overflow }));
   expect(metrics.inset).toBeGreaterThanOrEqual(6); expect(metrics.clipping).toBe('hidden');
   await page.mouse.click(2, 2);
   await expect(editor).toHaveCount(0);
   expect(writes).toHaveLength(0);
  });

  test('long menus and modal scrollbars stay inset and remain usable', async ({ page }) => {
   await page.route('**/api/v1/calendar/calendars', route => route.fulfill({ json: Array.from({ length: 40 }, (_, i) => ({ id: `source-${i}`, name: `日历 ${i + 1}`, color: '#4285F4', source_type: 'local', is_primary_local: i === 0, read_only: false, is_selected: true })) }));
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   await page.getByRole('button', { name: '+ 新建日程', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   await editor.getByLabel('日历', { exact: true }).click();
   const menu = page.getByRole('listbox', { name: '日历选项', exact: true });
   await expect(menu).toBeVisible();
   // The opening transform scales both the popup and its scrollbar inset.
   await menu.evaluate(element => Promise.allSettled(
    [element, element.parentElement].flatMap(node => node.getAnimations().map(animation => animation.finished))
   ));
   const metrics = await menu.evaluate(element => {
    const rect = element.getBoundingClientRect(), shell = element.parentElement.getBoundingClientRect();
    return { scroll: element.scrollHeight > element.clientHeight, inset: shell.right - rect.right, top: shell.top, bottom: shell.bottom, viewport: innerHeight, clipping: getComputedStyle(element.parentElement).overflow };
   });
   expect(metrics.scroll).toBe(true); expect(metrics.inset).toBeGreaterThanOrEqual(6); expect(metrics.top).toBeGreaterThanOrEqual(12); expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewport - 12); expect(metrics.clipping).toBe('hidden');
   await page.keyboard.press('End'); await page.keyboard.press('Enter');
   await expect(editor.getByLabel('日历', { exact: true })).toHaveValue('source-39');
   const scrolling = editor.locator('.dialog-scroll');
   await scrolling.evaluate(element => element.scrollTop = element.scrollHeight);
   await expect(editor.getByRole('button', { name: '保存日程', exact: true })).toBeInViewport();
   expect(await scrolling.evaluate(element => element.parentElement.getBoundingClientRect().right - element.getBoundingClientRect().right)).toBeGreaterThanOrEqual(6);
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test('datetime picker works inside the editor and saves selected time and exact reference color', async ({ page }) => {
   await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-01');
   await page.getByRole('button', { name: '+ 新建日程', exact: true }).click();
   const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
   await editor.getByLabel('标题', { exact: true }).fill('日期与颜色验证');
   await editor.getByRole('button', { name: '打开日期选择器', exact: true }).first().click();
   const picker = page.getByRole('dialog', { name: '选择日期', exact: true });
   await picker.getByRole('button', { name: '2026-11-30', exact: true }).click();
   await picker.getByLabel('时间', { exact: true }).fill('14:30');
   await picker.getByRole('button', { name: '完成', exact: true }).click();
   await expect(editor.getByLabel('开始', { exact: true })).toHaveValue('2026-11-30T14:30');
   await expect(editor.locator('.color-swatch')).toHaveCount(24);
   await editor.getByRole('button', { name: '莓红 #AD1457', exact: true }).click();
   await editor.getByRole('button', { name: '保存日程', exact: true }).click();
   await expect(editor).toHaveCount(0);
   expect(writes).toHaveLength(1);
   expect(writes[0]).toMatchObject({ title: '日期与颜色验证', start_at: '2026-11-30T06:30:00Z', color: '#AD1457' });
  });
 });
}
