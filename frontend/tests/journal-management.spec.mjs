import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

for (const width of [1440, 390]) {
 test.describe(`journal management at ${width}px`, () => {
  test.use({ viewport: { width, height: 900 }, timezoneId: 'Asia/Hong_Kong', isMobile: width === 390, hasTouch: width === 390 });
  test('compact rows retain editing, menu dismissal, ordering, archive and restore', async ({ page }) => {
   const items = ['咖啡因 100 毫克', '饮水 500 毫升', '饮酒 1 杯'].map((name, index) => ({ id: String(index), name, icon: ['☕', '💧', '🍷'][index], color: '#4285F4', display_order: index, archived_at: null, has_entries: true }));
   const orders = [];
   await page.clock.setFixedTime(new Date('2026-12-01T04:00:00Z'));
   await page.routeWebSocket('**/api/v1/ws', socket => socket.onMessage(raw => { if (JSON.parse(raw).type === 'ping') socket.send('{"type":"pong"}'); }));
   await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.replace('/api/v1', ''); let json;
    if (path === '/auth/status') json = { initialized: true, user: { id: 'u', username: 'test' } };
    else if (path === '/settings') json = { primary_timezone: 'Asia/Hong_Kong', theme: 'light', version: 1 };
    else if (path === '/push/vapid-public-key') json = { configured: false, public_key: null };
    else if (path === '/journal/items') json = items;
    else if (path === '/journal/entries') json = { entries: [], recorded_dates: [], server_today: '2026-12-01' };
    else if (path === '/journal/items/display-order') {
     const order = request.postDataJSON().items; orders.push(order.map(item => item.id));
     order.forEach(next => { items.find(item => item.id === next.id).display_order = next.display_order; }); json = items;
    } else if (/\/journal\/items\/\d+\/(archive|restore)$/.test(path)) {
     const item = items.find(item => item.id === path.split('/').at(-2)); item.archived_at = path.endsWith('archive') ? '2026-12-01T04:00:00Z' : null; json = item;
    } else throw new Error(`Unexpected ${request.method()} ${path}`);
    await route.fulfill({ json });
   });
   await page.goto('http://127.0.0.1:5174/journal');
   await expect(page.locator('.journal-item')).toHaveCount(3);
   const firstRow = await page.locator('.journal-item').nth(0).boundingBox(), secondRow = await page.locator('.journal-item').nth(1).boundingBox();
   if (width >= 1024) { expect(Math.abs(firstRow.y - secondRow.y)).toBeLessThan(1); expect(secondRow.x).toBeGreaterThan(firstRow.x); }
   else expect(secondRow.y).toBeGreaterThan(firstRow.y);
   await expect(page.locator('.journal-grip')).toHaveCount(0);
   await page.getByRole('button', { name: '管理', exact: true }).click();
   await expect(page.locator('.journal-count')).toHaveCount(0);
   const row = page.locator('[data-journal-id="0"]');
   expect((await row.boundingBox()).height).toBeLessThanOrEqual(72);
   expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
   if (process.env.DAYWHEEL_REVIEW_DIR) {
    await mkdir(process.env.DAYWHEEL_REVIEW_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.DAYWHEEL_REVIEW_DIR}/${width}-management.png` });
   }
   await page.getByRole('button', { name: '编辑 饮水 500 毫升', exact: true }).click();
   await expect(page.getByRole('dialog', { name: '编辑日志项', exact: true })).toBeVisible();
   await page.mouse.click(2, 2);
   await row.getByRole('button', { name: '更多操作 咖啡因 100 毫克', exact: true }).click();
   const menu = page.getByRole('menu', { name: '咖啡因 100 毫克的操作', exact: true });
   await expect(menu).toBeVisible(); await expect(menu.getByRole('menuitem', { name: '上移', exact: true })).toBeDisabled();
   if (process.env.DAYWHEEL_REVIEW_DIR) await page.screenshot({ path: `${process.env.DAYWHEEL_REVIEW_DIR}/${width}-menu.png` });
   await page.getByRole('heading', { name: '身体日志', exact: true }).click(); await expect(menu).toBeHidden();
   await row.getByRole('button', { name: '更多操作 咖啡因 100 毫克', exact: true }).press('ArrowDown');
   await page.keyboard.press('Escape'); await expect(menu).toBeHidden();
   await row.getByRole('button', { name: '更多操作 咖啡因 100 毫克', exact: true }).click();
   await menu.getByRole('menuitem', { name: '下移', exact: true }).click();
   await expect.poll(() => orders.at(-1)).toEqual(['1', '0', '2']);
   await expect.poll(() => page.locator('[data-journal-id]').evaluateAll(rows => rows.map(row => row.dataset.journalId))).toEqual(['1', '0', '2']);
   await expect(page.getByRole('button', { name: '拖动排序 饮水 500 毫升', exact: true })).toBeEnabled();
   const source = await page.getByRole('button', { name: '拖动排序 饮水 500 毫升', exact: true }).boundingBox(), target = await page.locator('[data-journal-id="2"]').boundingBox();
   await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2); await page.mouse.down();
   await page.mouse.move(target.x + 70, target.y + target.height / 2, { steps: 8 }); await page.mouse.up();
   await expect.poll(() => orders.at(-1)).toEqual(['0', '2', '1']);
   await page.getByRole('button', { name: '拖动排序 饮水 500 毫升', exact: true }).press('Alt+ArrowUp');
   await expect.poll(() => orders.at(-1)).toEqual(['0', '1', '2']);
   await row.getByRole('button', { name: '更多操作 咖啡因 100 毫克', exact: true }).click();
   await menu.getByRole('menuitem', { name: '归档', exact: true }).click(); await expect(row).toHaveCount(0);
   await page.getByRole('button', { name: '查看已归档', exact: true }).click(); await expect(row).toHaveCount(1);
   await row.getByRole('button', { name: '更多操作 咖啡因 100 毫克', exact: true }).click(); await menu.getByRole('menuitem', { name: '恢复', exact: true }).click(); await expect(row).toHaveCount(0);
   await page.getByRole('button', { name: '完成管理', exact: true }).click();
   await expect(page.locator('.journal-count')).toHaveCount(3); await expect(page.locator('.journal-grip')).toHaveCount(0);
  });
 });
}
