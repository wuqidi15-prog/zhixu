import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, expect } from '@playwright/test';

// All requests, including assets, are intercepted. No live account or database is used.
const baseline = process.argv.includes('--baseline');
const build = resolve(process.env.CALENDAR_FIT_BUILD ?? `outputs/calendar-fit-${baseline ? 'before' : 'build'}`);
const output = resolve('outputs/calendar-fit-verification');
const origin = 'http://127.0.0.1:18928';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];

async function fixture(viewport, date = '2026-10-28', mobile = false) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId: 'Asia/Shanghai', isMobile: mobile, hasTouch: mobile });
  const stamp = `${date}T04:00:00.000Z`;
  const base = { createdAt: stamp, updatedAt: stamp, version: 1, deletedAt: null };
  const list = { ...base, id: crypto.randomUUID(), name: '日程', color: '#8c5efa', sortOrder: 0, archived: false };
  const lastDay = new Date(`${date}T12:00:00+08:00`);
  lastDay.setMonth(lastDay.getMonth() + 1, 0);
  const monthEnd = `${date.slice(0, 8)}${String(lastDay.getDate()).padStart(2, '0')}`;
  const tasks = [date.slice(0, 8) + '01', date.slice(0, 8) + '14', monthEnd].flatMap((day, dayIndex) =>
    Array.from({ length: dayIndex === 2 ? 12 : 3 }, (_, i) => ({
      ...base, id: crypto.randomUUID(), title: `${dayIndex === 2 ? '月底' : '日程'}事项 ${i + 1}`, note: '', listId: list.id,
      parentId: null, groupId: null, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true,
      date: day, startAt: null, endAt: null, timezone: 'Asia/Shanghai', sortOrder: i, reminder: null
    })));
  const changes = [['list', list], ...tasks.map(task => ['task', task])].map(([entityType, entity], i) => ({ entityType, entityId: entity.id, entity, version: 1, cursor: i + 1, changedAt: stamp }));
  const mutations = [];
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    assert.equal(url.origin, origin);
    if (request.method() !== 'GET') mutations.push(`${request.method()} ${url.pathname}`);
    if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { authenticated: true, setupRequired: false, username: 'fixture', csrfToken: 'mock', serverTime: stamp } });
    if (url.pathname.endsWith('/sync/pull')) return route.fulfill({ json: { changes: changes.filter(c => c.cursor > Number(url.searchParams.get('cursor') ?? 0)), cursor: changes.length, hasMore: false } });
    if (url.pathname.endsWith('/sync/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': isolated\n\n' });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
    const file = resolve(build, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    assert.ok(file.startsWith(build + sep));
    const contentType = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : file.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html';
    try { return await route.fulfill({ contentType, body: await readFile(file) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(stamp));
  await page.addInitScript(() => localStorage.setItem('my-checklist-theme', 'dark'));
  await page.goto(origin);
  await expect(page.locator(mobile ? '.mobile-calendar-header' : '.calendar-heading')).toBeVisible();
  await expect(page.locator('.desktop-calendar-view [data-calendar-task-id]').first()).toBeAttached();
  return { page, context, errors, mutations, monthEnd };
}

async function geometry(page, month) {
  return page.evaluate(month => {
    const host = document.querySelector('.calendar-main');
    const hostRect = host.getBoundingClientRect();
    const cells = [...host.querySelectorAll(`.fc-daygrid-day[data-date^="${month}"]`)];
    const rects = cells.map(cell => cell.getBoundingClientRect());
    return {
      viewport: { width: innerWidth, height: innerHeight }, title: document.querySelector('.calendar-heading').textContent,
      headerHeight: document.querySelector('.calendar-header').getBoundingClientRect().height,
      hostTop: hostRect.top, hostBottom: hostRect.bottom, scrollTop: host.scrollTop, clientHeight: host.clientHeight,
      rowHeight: host.querySelector('.fc-daygrid-body tr').getBoundingClientRect().height,
      firstTop: Math.min(...rects.map(r => r.top)), lastBottom: Math.max(...rects.map(r => r.bottom)),
      rows: new Set(rects.map(r => r.top)).size, days: cells.length,
      fits: rects.length > 0 && rects.every(r => r.top >= hostRect.top - 1 && r.bottom <= hostRect.bottom + 1),
      bottomGap: hostRect.bottom - Math.max(...rects.map(r => r.bottom)),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth
    };
  }, month);
}

async function assertMonth(page, month, label) {
  await expect.poll(async () => {
    const result = await geometry(page, month);
    return result.fits && result.bottomGap < result.rows + 3;
  }, { message: `${label}: all month rows must fit and use the available height` }).toBe(true);
  const result = await geometry(page, month);
  assert.equal(result.horizontalOverflow, false);
  results.push({ label, ...result });
}

try {
  const desktop = await fixture({ width: 1600, height: 865 });
  const { page, monthEnd } = desktop;
  if (baseline) {
    await page.screenshot({ path: resolve(output, 'before-1600x865.png') });
    results.push({ label: 'before', ...await geometry(page, '2026-10') });
  } else {
    for (const viewport of [{ width: 1600, height: 865 }, { width: 1366, height: 768 }, { width: 1280, height: 600 }, { width: 1024, height: 560 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      await assertMonth(page, '2026-10', `${viewport.width}x${viewport.height}`);
      const more = page.locator(`.desktop-calendar-view [data-date="${monthEnd}"] .fc-daygrid-more-link`);
      await expect(more).toBeInViewport({ ratio: 1 });
      await more.click();
      await expect(page.locator('.fc-more-popover .calendar-event')).toHaveCount(12);
      await page.locator('.fc-popover-close').click();
      await page.screenshot({ path: resolve(output, `after-${viewport.width}x${viewport.height}.png`) });
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole('button', { name: '上个月', exact: true }).first().click();
    await assertMonth(page, '2026-09', 'previous month');
    await page.getByRole('button', { name: '上个月', exact: true }).first().click();
    await assertMonth(page, '2026-08', 'six-week month');
    await page.screenshot({ path: resolve(output, 'six-week-month.png') });
    await page.setViewportSize({ width: 1024, height: 560 });
    await assertMonth(page, '2026-08', 'six-week month in short window');
    await page.setViewportSize({ width: 1366, height: 768 });
    await assertMonth(page, '2026-08', 'six-week month enlarged');
    await page.locator('.calendar-navigation').getByRole('button', { name: '今天', exact: true }).click();
    await assertMonth(page, '2026-10', 'today');
    await page.locator('.calendar-main').hover();
    await page.mouse.wheel(0, 650);
    await expect.poll(async () => (await geometry(page, '2026-10')).scrollTop).toBeGreaterThan(100);
    // Let the native wheel gesture finish before checking its date anchor.
    await page.waitForTimeout(400);
    const firstVisibleDate = () => page.locator('.calendar-main').evaluate(host => {
      const top = host.getBoundingClientRect().top;
      return [...host.querySelectorAll('.fc-daygrid-day')].find(cell => cell.getBoundingClientRect().bottom > top + 1)?.dataset.date;
    });
    const dateBeforeResize = await firstVisibleDate();
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.waitForTimeout(300);
    assert.equal(await firstVisibleDate(), dateBeforeResize, 'resizing must retain the week being viewed');
    await page.getByRole('button', { name: '下个月', exact: true }).first().click();
    await expect.poll(async () => (await geometry(page, '2026-11')).scrollTop).toBe(0);
    const title = await page.locator('.calendar-heading strong').textContent();
    const [year, month] = title.match(/\d+/g);
    await assertMonth(page, `${year}-${month.padStart(2, '0')}`, 'navigate after scrolling');
    await page.locator('.calendar-navigation').getByRole('button', { name: '今天', exact: true }).click();
    await assertMonth(page, '2026-10', 'reset after scrolling');
    await page.locator('.calendar-main').hover();
    await page.mouse.wheel(0, -300);
    await expect.poll(() => page.locator('.calendar-main .fc-daygrid-day').first().getAttribute('data-date')).not.toBe('2026-09-27');
    await page.waitForTimeout(400);
    assert.ok(await firstVisibleDate() < '2026-09-27', 'scrolling above the first row must load earlier weeks');
    await page.locator('.calendar-navigation').getByRole('button', { name: '今天', exact: true }).click();
    await assertMonth(page, '2026-10', 'reset after edge continuation');
    await page.getByRole('button', { name: '切换为浅色模式', exact: true }).first().click();
    await page.screenshot({ path: resolve(output, 'light-1280x600.png') });
    assert.deepEqual(desktop.errors, []);
    assert.deepEqual(desktop.mutations, []);
  }
  await desktop.context.close();
  if (!baseline) {
    const four = await fixture({ width: 1280, height: 720 }, '2026-02-12');
    await assertMonth(four.page, '2026-02', 'four-week month');
    assert.deepEqual(four.errors, []);
    assert.deepEqual(four.mutations, []);
    await four.context.close();
    const mobile = await fixture({ width: 390, height: 844 }, '2026-10-28', true);
    await expect(mobile.page.locator('.desktop-calendar-view')).toBeHidden();
    await expect(mobile.page.locator('.mobile-month-day').last()).toBeInViewport({ ratio: 1 });
    await mobile.page.screenshot({ path: resolve(output, 'mobile-390x844.png') });
    assert.deepEqual(mobile.errors, []);
    assert.deepEqual(mobile.mutations, []);
    await mobile.context.close();
    results.push({ label: 'mobile', fullMonthVisible: true });
  }
  await writeFile(resolve(output, baseline ? 'before.json' : 'results.json'), JSON.stringify({ results, liveDataTouched: false }, null, 2));
  console.log(JSON.stringify({ results, liveDataTouched: false }, null, 2));
} finally { await browser.close(); }
