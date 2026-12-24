import { test, expect } from '@playwright/test';

async function setup(page) {
 await page.setViewportSize({ width: 1200, height: 900 });
 await page.route('**/api/v1/auth/status', route => route.fulfill({ json: { initialized: true, user: null } }));
 await page.goto('http://127.0.0.1:5174/desktop.html');
 await expect(page.getByLabel('服务器地址')).toBeVisible();
 return page.locator('.floating-desktop');
}
async function drag(page, x, y, dx, dy, release = true) {
 await page.mouse.move(x, y); await page.mouse.down();
 await page.mouse.move(x + dx, y + dy, { steps: 10 });
 if (release) await page.mouse.up();
}

test('glass shell follows the theme and keeps the foreground clear', async ({ page }) => {
 for (const colorScheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await setup(page);
  await page.evaluate(() => {
   document.body.style.background = 'repeating-linear-gradient(25deg, #8bb8cc 0 12px, #ddb088 12px 24px, #75946c 24px 36px)';
  });
  const foreground = page.locator('.card-content-layer');
  const glass = page.locator('.card-frost-layer');
  await expect(foreground).toHaveCSS('filter', 'none');
  await expect(foreground).toHaveCSS('opacity', '1');
  await expect(glass).toHaveCSS('backdrop-filter', 'blur(28px) saturate(1.35)');
  await expect(glass).toHaveCSS('border-top-left-radius', '24px');
  await page.screenshot({ path: `test-results/floating-card-material-${colorScheme}.png` });
 }
});
async function dockLeft(page, surface) {
 const box = await page.locator('.desktop-drag-handle').boundingBox();
 await drag(page, box.x + 80, box.y + 20, -410, 0, false);
 await expect(surface).toHaveAttribute('data-card-state', 'MAGNETIC_PREVIEW');
 await expect(surface).toHaveAttribute('data-card-edge', 'left');
 await expect(page.locator('.card-sdf-canvas, svg.card-fluid-layer').filter({ visible: true })).toHaveCount(1);
 await page.screenshot({ path: 'test-results/floating-card-preview.png' });
 await page.mouse.up();
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).x).toBeLessThan(.2);
}

test('fluid layers, delayed hide, hotzone, strong collapse and inward recovery', async ({ page }) => {
 const surface = await setup(page);
 await dockLeft(page, surface);
 // Move out: wait less than 200ms, then re-enter to cancel the pending hide.
 await page.mouse.move(700, 700); await page.waitForTimeout(80);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(160, 250); await page.waitForTimeout(240);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(700, 700);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_AUTO_HIDDEN');
 await expect(page.locator('.card-edge-hotzone')).toHaveCSS('width', '10px');
 await page.mouse.move(4, 250);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(140, 215);
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).x).toBeGreaterThan(-.2);
 // Outward drag latches collapse even though the pointer is no longer over the card.
 await drag(page, 140, 215, -80, 0, false);
 await page.waitForTimeout(250);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_COLLAPSED');
 await page.mouse.up();
 const handle = page.getByRole('button', { name: '展开 Daywheel 悬浮卡片' });
 await handle.hover(); await page.waitForTimeout(350);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_COLLAPSED');
 await page.screenshot({ path: 'test-results/floating-card-collapsed.png' });
 const morph = page.evaluate(() => new Promise(resolve => {
  const panel = document.querySelector('.card-content-layer');
  const observer = new MutationObserver(() => {
   if (panel.hasAttribute('inert')) return;
   observer.disconnect();
   resolve(panel.getBoundingClientRect().width);
  });
  observer.observe(panel, { attributes: true, attributeFilter: ['inert'] });
 }));
 await handle.click();
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 expect(await morph).toBeLessThan(340);
 await page.getByRole('button', { name: '收起为胶囊' }).click();
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_COLLAPSED');
 await handle.click();
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(140, 215);
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBeGreaterThan(339.8);
 await drag(page, 140, 215, -80, 0);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_COLLAPSED');
 await expect.poll(async () => (await handle.boundingBox()).width).toBeLessThan(38.2);
 const box = await handle.boundingBox();
 await drag(page, box.x + 22, box.y + 25, 120, 0);
 await expect(surface).toHaveAttribute('data-card-state', 'FLOATING');
 // Filter stays off the entire content tree, including form controls.
 expect(await page.locator('.card-content-layer').evaluate(el => {
  for (let node = el; node; node = node.parentElement) if (getComputedStyle(node).filter !== 'none') return false;
  return !el.closest('svg');
 })).toBe(true);
 await page.getByRole('button', { name: '切换悬浮卡片状态条' }).click();
 await expect(page.locator('.card-debug output')).toHaveText('FLOATING');
});

test('resize, pointer cancellation, keyboard recovery, dark theme and reduced motion', async ({ page }) => {
 await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
 const surface = await setup(page);
 await dockLeft(page, surface);
 await drag(page, 140, 215, -80, 0);
 const handle = page.getByRole('button', { name: '展开 Daywheel 悬浮卡片' });
 await handle.focus(); await page.keyboard.press('Enter');
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(140, 215);
 await drag(page, 140, 215, 150, 0, false);
 await expect(surface).toHaveAttribute('data-card-state', 'FLOATING');
 await page.locator('.card-content-layer').dispatchEvent('pointercancel', { pointerId: 1, bubbles: true });
 await page.mouse.up();
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.setViewportSize({ width: 240, height: 320 });
 // Resizing moves the pointer away from the dock. Return through the real reveal strip.
 await page.mouse.move(4, 100);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(100, 100);
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBe(240);
 const box = await page.locator('.card-content-layer').boundingBox();
 expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
 expect(box.height).toBe(320);
 await page.getByRole('button', { name: '收起为胶囊' }).click({ trial: true });
 await page.screenshot({ path: 'test-results/floating-card-dark-small.png' });
 await page.setViewportSize({ width: 1200, height: 900 });
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBe(340);
});
