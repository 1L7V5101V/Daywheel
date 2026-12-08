import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

for (const width of [1440, 390]) {
 for (const reducedMotion of ['no-preference', 'reduce']) {
  test.describe(`micro interactions ${width}px ${reducedMotion}`, () => {
   test.use({ viewport: { width, height: 960 }, timezoneId: 'Asia/Hong_Kong', isMobile: width === 390, hasTouch: width === 390, reducedMotion });
   let writes;
   test.beforeEach(async ({ page }) => {
    writes = [];
    await page.clock.setFixedTime(new Date('2026-12-02T04:00:00Z'));
    const todo = { id: 't', title: '阅读', created_at: '2026-12-01T01:00:00Z', updated_at: '2026-12-01T01:00:00Z', completed_at: null, version: 1 };
    await page.routeWebSocket('**/api/v1/ws', () => {});
    await page.route('**/api/v1/**', async route => {
     const request = route.request(), url = new URL(request.url()), path = url.pathname.slice('/api/v1'.length);
     if (request.method() !== 'GET') writes.push({ path, body: request.postDataJSON() });
     let json;
     if (path === '/auth/status') json = { initialized: true, user: { id: 'u', username: 'motion-test' } };
     else if (path === '/settings') json = { primary_timezone: 'Asia/Hong_Kong', theme: 'light', version: 1 };
     else if (path === '/push/vapid-public-key') json = { configured: false, public_key: null };
     else if (path === '/calendar/calendars') json = [{ id: 'local', name: '个人日程', color: '#4285F4', source_type: 'local', is_primary_local: true, read_only: false, is_selected: true }];
     else if (path === '/calendar/events') json = { occurrences: [], timezone: 'Asia/Hong_Kong' };
     else if (path === '/todos' && request.method() === 'GET') json = { incomplete: todo.completed_at ? [] : [todo], completed: todo.completed_at ? [todo] : [], has_more_completed: false };
     else if (path === '/todos/t/complete') { todo.completed_at = '2026-12-02T04:00:00Z'; json = todo; }
     else if (path === '/journal/items' && request.method() === 'GET') json = [{ id: 'water', name: '饮水', color: '#4285F4', icon: '💧', archived_at: null, display_order: 0 }];
     else if (path === '/journal/entries') json = { entries: [], recorded_dates: [], server_today: '2026-12-02', from_date: url.searchParams.get('from_date'), to_date: url.searchParams.get('to_date') };
     else throw new Error(`Unexpected ${request.method()} ${path}`);
     await route.fulfill({ json });
    });
   });

   async function settled(page) {
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
   }
   async function aligned(nav) {
    const delta = await nav.evaluate(element => {
     const selected = element.querySelector(':scope > .active, :scope > [aria-pressed=true]').getBoundingClientRect();
     const plate = element.querySelector('.motion-nav-indicator').getBoundingClientRect();
     return Math.max(Math.abs(plate.left - selected.left), Math.abs(plate.top - selected.top), Math.abs(plate.width - selected.width), Math.abs(plate.height - selected.height));
    });
    expect(delta).toBeLessThan(1);
   }
   async function capture(page, name) {
    if (!process.env.DAYWHEEL_REVIEW_DIR || reducedMotion === 'reduce') return;
    await mkdir(process.env.DAYWHEEL_REVIEW_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.DAYWHEEL_REVIEW_DIR}/${width}-${name}.png` });
   }

   test('navigation stays aligned through view changes, rapid actions and resize', async ({ page }) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-02');
    const tabs = page.getByLabel('日历视图', { exact: true });
    await expect(page.locator('.calendar-grid-frame')).toBeVisible();
    await tabs.evaluate(element => {
     window.selectionMotionSeen = 0;
     const until = performance.now() + 3000;
     const sample = () => {
      window.selectionMotionSeen = Math.max(window.selectionMotionSeen, element.querySelector('.motion-nav-indicator').getAnimations().length);
      if (performance.now() < until) requestAnimationFrame(sample);
     };
     requestAnimationFrame(sample);
    });
    await tabs.getByRole('button', { name: '月', exact: true }).click();
    await expect(page.locator('.calendar-month')).toBeVisible();
    if (reducedMotion === 'no-preference') {
     await expect.poll(() => page.evaluate(() => window.selectionMotionSeen)).toBeGreaterThan(0);
    }
    await tabs.getByRole('button', { name: '周', exact: true }).click();
    await tabs.getByRole('button', { name: '日', exact: true }).click();
    await expect(tabs.getByRole('button', { name: '日', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settled(page); await aligned(tabs);
    const nav = page.getByRole('navigation', { name: width === 390 ? '手机主导航' : '主导航', exact: true });
    if (width === 390) expect(await nav.evaluate(element => getComputedStyle(element).position)).toBe('fixed');
    await nav.getByRole('link', { name: '待办', exact: true }).click();
    await expect(page.getByRole('heading', { name: '待办', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '阅读，标记完成' })).toBeVisible();
    await settled(page); await aligned(nav);
    await page.getByRole('button', { name: '阅读，标记完成' }).click();
    await expect(page.getByRole('button', { name: '阅读，取消完成' })).toHaveAttribute('aria-pressed', 'true');
    expect(writes.filter(write => write.path === '/todos/t/complete')).toHaveLength(1);
    await nav.getByRole('link', { name: '身体日志', exact: true }).click();
    await expect(page.getByRole('button', { name: '饮水，0 次，点击加一次' })).toBeVisible();
    await settled(page); await aligned(nav); await capture(page, 'journal');
    expect((await page.getByRole('heading', { name: '身体日志', exact: true }).boundingBox()).y).toBeGreaterThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: width === 390 ? 1440 : 390, height: 960 });
    const otherNav = page.getByRole('navigation', { name: width === 390 ? '主导航' : '手机主导航', exact: true });
    await expect(otherNav).toBeVisible(); await settled(page); await aligned(otherNav);
    if (width === 1440) expect(await otherNav.evaluate(element => getComputedStyle(element).position)).toBe('fixed');
    if (reducedMotion === 'no-preference') {
     await otherNav.getByRole('link', { name: '日历', exact: true }).click();
     await page.emulateMedia({ reducedMotion: 'reduce' });
     await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
     await aligned(otherNav);
    }
    if (reducedMotion === 'reduce') expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    expect(errors).toEqual([]);
   });

   test('press feedback, nested menus and dialog exits preserve keyboard focus and drafts', async ({ page }) => {
    await page.goto('http://127.0.0.1:5174/calendar?view=day&date=2026-12-02');
    const trigger = page.getByRole('button', { name: '+ 新建日程', exact: true });
    await expect(trigger).toBeEnabled();
    await trigger.focus();
    await page.keyboard.down(' ');
    if (reducedMotion === 'no-preference') await expect.poll(() => trigger.evaluate(element => Number(getComputedStyle(element).scale))).toBeLessThan(1);
    await page.keyboard.up(' ');
    const editor = page.getByRole('dialog', { name: '新建日程', exact: true });
    await expect(editor).toBeVisible(); await settled(page);
    const title = editor.getByLabel('标题', { exact: true });
    await title.fill('保留草稿');
    const reminder = editor.getByLabel('提醒', { exact: true });
    await reminder.press('ArrowDown');
    await expect(page.getByRole('listbox', { name: '提醒选项', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox', { name: '提醒选项', exact: true })).toBeHidden();
    await expect(editor).toBeVisible(); await expect(title).toHaveValue('保留草稿');
    await editor.getByRole('button', { name: '打开日期选择器', exact: true }).first().click();
    await expect(page.getByRole('dialog', { name: '选择日期', exact: true })).toBeVisible();
    await settled(page); await capture(page, 'editor-picker');
    await page.keyboard.press('Escape');
    await expect(editor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0); await expect(trigger).toBeFocused();
    await trigger.press('Enter'); await expect(editor).toBeVisible();
    await settled(page);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toHaveCount(0); await expect(trigger).toBeFocused();
    expect(writes).toHaveLength(0);
   });
  });
 }
}
