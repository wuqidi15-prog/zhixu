import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const origin = process.env.BRANDING_TEST_URL ?? 'http://127.0.0.1:4177';
const tagline = '心里有数，做事有序';
const version = '20261004-purple1';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
await mkdir('outputs/branding-verification', { recursive: true });
try {
  for (const width of [1440, 390, 320]) {
    const mobile = width < 760;
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    let authenticated = false;
    let mutations = 0;
    await context.route('**/api/**', route => {
      const request = route.request();
      if (request.method() !== 'GET') mutations++;
      const path = new URL(request.url()).pathname;
      if (path === '/api/v1/session/me') return route.fulfill({ json: { authenticated, setupRequired: false, username: 'isolated-icon-test', csrfToken: 'mock', serverTime: new Date().toISOString() } });
      if (path === '/api/v1/sync/pull') return route.fulfill({ json: { changes: [], cursor: 0, hasMore: false } });
      if (path === '/api/v1/sync/events') return route.fulfill({ contentType: 'text/event-stream', body: ': isolated\n\n' });
      return route.fulfill({ status: 404, json: {} });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin);
    const brand = page.locator('.brand-mark img');
    await expect(brand).toBeVisible();
    await expect(brand).toHaveAttribute('src', `/icon-192.png?v=${version}`);
    await expect.poll(() => brand.evaluate(el => el.complete && el.naturalWidth === 192)).toBe(true);
    await expect(page.locator('.auth-tagline')).toHaveText(tagline);
    await expect(page.locator('.auth-card h1')).toHaveText('知序');
    await expect(page).toHaveTitle('知序');
    await expect(page.locator('.auth-tagline')).toBeInViewport();
    await page.screenshot({ path: `outputs/branding-verification/login-${mobile ? 'mobile' : 'desktop'}.png` });
    authenticated = true;
    await page.reload();
    if (mobile) {
      const calendarTagline = page.locator('.calendar-brand-tagline');
      await expect(calendarTagline).toHaveText(tagline);
      await expect(calendarTagline).toBeInViewport();
      assert.equal(await calendarTagline.evaluate(el => {
        const title = document.querySelector('.topbar h1').getBoundingClientRect();
        const tools = document.querySelector('.topbar-tools').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return box.left >= title.right && box.right <= tools.left && box.bottom <= document.querySelector('.topbar').getBoundingClientRect().bottom && document.documentElement.scrollWidth <= innerWidth;
      }), true, 'mobile slogan must be right of calendar and not overlap controls');
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        await page.screenshot({ path: `outputs/branding-verification/calendar-${width}-${theme}.png` });
      }
      await page.getByRole('button', { name: '更多', exact: true }).click();
      await expect(page.locator('.sidebar')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
    }
    await expect(page.locator('.sidebar .brand-mark img')).toBeVisible();
    await expect.poll(() => page.locator('.sidebar .brand-mark img').evaluate(el => el.complete && el.naturalWidth === 192)).toBe(true);
    const sidebarTagline = page.locator('.sidebar .brand-tagline');
    await expect(page.locator('.sidebar .brand-copy strong')).toHaveText('知序');
    await expect(sidebarTagline).toHaveText(tagline);
    if (mobile) await expect(sidebarTagline).toBeHidden();
    else {
      await expect(sidebarTagline).toBeInViewport();
      assert.equal(await sidebarTagline.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const sidebar = el.closest('.sidebar').getBoundingClientRect();
      return text.left >= sidebar.left && text.right <= sidebar.right && el.scrollWidth <= el.clientWidth;
      }), true, 'tagline must fit inside the sidebar');
    }
    await page.screenshot({ path: `outputs/branding-verification/sidebar-${mobile ? 'mobile' : 'desktop'}.png` });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: `outputs/branding-verification/sidebar-dark-${mobile ? 'mobile' : 'desktop'}.png` });
    const manifestResponse = await page.request.get(`${origin}/manifest.webmanifest`);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.name, '知序');
    assert.equal(manifest.short_name, '知序');
    assert.equal(manifest.id, '/');
    const urls = [
      ...manifest.icons.map(icon => icon.src),
      await page.locator('link[rel="icon"]').getAttribute('href'),
      await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
    ];
    for (const url of urls) {
      assert.ok(url.includes(`v=${version}`));
      const response = await page.request.get(new URL(url, origin).href);
      assert.match(response.headers()['content-type'], /image\/png/);
      const actual = await response.body();
      const expected = await readFile(`public${new URL(url, origin).pathname}`);
      assert.equal(createHash('sha256').update(actual).digest('hex'), createHash('sha256').update(expected).digest('hex'));
    }
    assert.equal(mutations, 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, mobile, taglineFits: true, loginAndSidebarIcons: true, manifestAndFaviconMatch: true, realDataChanged: false }));
    await context.close();
  }
  // Only the isolated preview server is tested offline. Never reset a real user's cache.
  if (new URL(origin).port === '4177') {
    const context = await browser.newContext();
    await context.route('**/api/**', route => route.fulfill({ json: { authenticated: false, setupRequired: false, serverTime: new Date().toISOString() } }));
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    const offlineIcons = await page.evaluate(async version => {
      const results = [];
      for (const name of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
        const response = await fetch(`/${name}?v=${version}`, { cache: 'no-store' });
        const blob = await response.blob();
        const bitmap = await createImageBitmap(blob);
        results.push({ name, type: blob.type, width: bitmap.width });
        bitmap.close();
      }
      return results;
    }, version);
    assert.deepEqual(offlineIcons.map(icon => icon.width), [192, 512, 180]);
    console.log(JSON.stringify({ offlineVersionedIcons: true, offlineIcons }));
    await context.close();
  }
} finally { await browser.close(); }
