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

test('vertical glass fades smoothly from opaque to clear without fading text', async ({ page }) => {
 await page.addInitScript(() => localStorage.setItem('daywheel.desktop.preferences.v1', JSON.stringify({ opacity: 1 })));
 for (const colorScheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await setup(page);
  await page.evaluate(() => { document.body.style.background = 'repeating-linear-gradient(25deg, #8bb8cc 0 12px, #ddb088 12px 24px, #75946c 24px 36px)'; });
  await expect(page.locator('#card-material stop').first()).toHaveAttribute('stop-opacity', '1');
  await expect(page.locator('#card-material stop').last()).toHaveAttribute('stop-opacity', '0');
  const gradient = await page.locator('#card-material').evaluate(el => ({
   vertical: el.getAttribute('x1') === el.getAttribute('x2') && Number(el.getAttribute('y2')) > Number(el.getAttribute('y1')),
   alpha: [...el.querySelectorAll('stop')].map(stop => Number(stop.getAttribute('stop-opacity'))),
  }));
  expect(gradient.vertical).toBe(true);
  expect(gradient.alpha.every((alpha, i, values) => i === 0 || alpha < values[i - 1] && values[i - 1] - alpha < .08)).toBe(true);
  const foreground = await page.getByRole('heading', { name: 'Daywheel' }).evaluate(el => {
   const layers = [];
   for (let node = el; node; node = node.parentElement) layers.push({ opacity: getComputedStyle(node).opacity, filter: getComputedStyle(node).filter });
   return layers;
  });
  expect(foreground.every(layer => layer.opacity === '1' && layer.filter === 'none')).toBe(true);
  await expect(page.locator('.card-frost-layer')).toHaveCSS('backdrop-filter', 'blur(24px) saturate(1.15)');
  expect(await page.locator('.card-frost-layer').evaluate(el => getComputedStyle(el).maskImage)).toContain('rgba(0, 0, 0, 0)');
  await page.screenshot({ path: `test-results/floating-card-material-${colorScheme}.png` });
 }
});
async function dockLeft(page, surface) {
 const box = await page.locator('.desktop-drag-handle').boundingBox();
 await drag(page, box.x + 80, box.y + 20, -410, 0, false);
 await expect(surface).toHaveAttribute('data-card-state', 'MAGNETIC_PREVIEW');
 await expect(surface).toHaveAttribute('data-card-edge', 'left');
 await expect(page.locator('.card-fluid-shapes')).toHaveAttribute('filter', 'url(#gooey-edge)');
 await expect(page.locator('.card-fluid-bridge')).toHaveCount(1);
 await expect(page.locator('.card-fluid-layer ellipse, .card-fluid-layer circle')).toHaveCount(0);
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
 await handle.click(); await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_EXPANDED');
 await page.mouse.move(140, 215);
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBeGreaterThan(339.8);
 await drag(page, 140, 215, -80, 0);
 await expect(surface).toHaveAttribute('data-card-state', 'DOCKED_COLLAPSED');
 await expect.poll(async () => (await handle.boundingBox()).width).toBeLessThan(28.2);
 const box = await handle.boundingBox();
 await drag(page, box.x + 14, box.y + 40, 120, 0);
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
 await page.mouse.move(100, 100);
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBe(240);
 const box = await page.locator('.card-content-layer').boundingBox();
 expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
 expect(box.height).toBe(320);
 await page.screenshot({ path: 'test-results/floating-card-dark-small.png' });
 await page.setViewportSize({ width: 1200, height: 900 });
 await expect.poll(async () => (await page.locator('.card-content-layer').boundingBox()).width).toBe(340);
});
