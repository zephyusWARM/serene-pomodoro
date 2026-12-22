import { test, expect, _electron as electron } from '@playwright/test';
import axe from 'axe-core';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let app, page, profile, errors;
const root = process.cwd();
async function launch() {
  const env = { ...process.env, NODE_ENV: 'production', SERENE_TEST_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [path.join(root, 'tests/electron/launch.cjs')], env });
  app.on('console', msg => { if (msg.type() === 'error') errors.push(`main: ${msg.text()}`); });
  app.on('window', win => monitor(win));
  page = await app.firstWindow();
  monitor(page);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('.timer-container')).toBeVisible();
}
function monitor(win) {
  win.on('pageerror', error => errors.push(error.message));
  win.on('console', msg => { if (msg.type() === 'error') errors.push(`${msg.text()} ${msg.location().url}`); });
  win.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
}
async function dismissMorning() {
  if (await page.locator('.morning-close-corner').isVisible()) await page.locator('.morning-close-corner').click();
}
async function capture(name, target = page) {
  await mkdir('artifacts/electron/screenshots', { recursive: true });
  await target.screenshot({ path: `artifacts/electron/screenshots/${name}.png`, animations: 'disabled' });
}
async function windows() {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({
    url: w.webContents.getURL(), visible: w.isVisible(), top: w.isAlwaysOnTop(),
    bounds: w.getBounds(), focusable: w.isFocusable(),
    isolated: w.webContents.getLastWebPreferences().contextIsolation,
    node: w.webContents.getLastWebPreferences().nodeIntegration,
  })));
}
async function jump(ms) {
  // Change wall time only; real production timers and IPC still run.
  await page.evaluate(delta => {
    window.__qaOffset = (window.__qaOffset || 0) + delta;
    window.__qaNow ??= Date.now.bind(Date);
    Date.now = () => window.__qaNow() + window.__qaOffset;
  }, ms);
  await page.waitForTimeout(350);
}
const timer = () => page.locator('.timer-container');
// Layout probe: the break quote must stay inside the ring and never overlap the mode tabs,
// even for the longest quote the product can show (text is swapped in place, layout is real).
async function expectBreakQuoteContained() {
  const longest = await page.evaluate(() => {
    const main = document.querySelector('.quote-main');
    const sub = document.querySelector('.quote-sub');
    main.textContent = 'The best time to plant a tree was 20 years ago. The second best is now.';
    sub.textContent = 'Every break fuels the next breakthrough.';
    const box = el => el.getBoundingClientRect();
    const quote = box(document.querySelector('.break-quote'));
    const ring = box(document.querySelector('.timer-container'));
    const tabs = box(document.querySelector('.segmented-control'));
    return { quote: { top: quote.top, bottom: quote.bottom, left: quote.left, right: quote.right },
      ring: { top: ring.top, bottom: ring.bottom, left: ring.left, right: ring.right }, tabsTop: tabs.top,
      clipped: main.scrollHeight > main.clientHeight + 1 || sub.scrollHeight > sub.clientHeight + 1 };
  });
  expect(longest.quote.bottom, 'quote must end above the mode tabs').toBeLessThan(longest.tabsTop);
  expect(longest.quote.bottom, 'quote must stay inside the ring').toBeLessThanOrEqual(longest.ring.bottom);
  expect(longest.quote.left).toBeGreaterThanOrEqual(longest.ring.left);
  expect(longest.quote.right).toBeLessThanOrEqual(longest.ring.right);
  expect(longest.clipped, 'longest shipped quote must not be truncated').toBe(false);
}
const start = () => page.locator('.main-action-btn').click();
const reset = () => page.locator('.reset-btn').click();

test.beforeEach(async () => {
  errors = [];
  profile = await mkdtemp(path.join(os.tmpdir(), 'serene-electron-'));
  await launch();
  await dismissMorning();
});
test.afterEach(async () => {
  try {
    await capture('last-state');
    expect(errors, 'No renderer or main console errors').toEqual([]);
  } finally { if (app) await app.close(); }
});

test('real desktop lifecycle, background countdown, pause/reset and preferences survive restart', async () => {
  expect(await page.evaluate(() => window.electronAPI.isElectron)).toBe(true);
  await expect.poll(async () => (await windows()).length).toBe(1);
  await expect.poll(async () => (await windows())[0]).toMatchObject({ top: true, isolated: true, node: false, bounds: { width: 340, height: 480 } });
  await capture('focus-idle');
  await start();
  await expect(timer()).toHaveAttribute('data-active', 'true');
  await page.locator('.tray-hide-btn').click();
  expect((await windows())[0].visible).toBe(false);
  // Hidden widget freezes decorative animation (the countdown below must keep running).
  await expect(page.locator('html')).toHaveAttribute('data-window-hidden');
  const before = await page.locator('.time').innerText();
  await page.waitForTimeout(1600);
  expect(await page.locator('.time').innerText()).not.toBe(before);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
  await expect.poll(async () => (await windows())[0], 'widget is visible and still topmost after restore').toMatchObject({ visible: true, top: true });
  await expect(page.locator('html')).not.toHaveAttribute('data-window-hidden');
  await start();
  await expect(timer()).toHaveAttribute('data-active', 'false');
  const paused = await page.locator('.time').innerText();
  await page.waitForTimeout(1200);
  expect(await page.locator('.time').innerText()).toBe(paused);
  await reset();
  await expect(page.locator('.time')).toHaveText('25:00');
  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  await page.locator('.task-name-input').fill('Acceptance 設定');
  await page.locator('.duration-slider').first().fill('30');
  await capture('settings');
  await app.close();
  await launch();
  await dismissMorning();
  await expect(page.locator('.time')).toHaveText('30:00');
  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  await expect(page.locator('.task-name-input')).toHaveValue('Acceptance 設定');
});

test('four focus cycles, real glow windows, break waits for user and stats persist', async () => {
  for (let cycle = 1; cycle <= 4; cycle++) {
    if (cycle === 1) await start();
    await jump(25 * 60000 + 1000);
    await expect(timer()).toHaveAttribute('data-mode', cycle === 4 ? 'longBreak' : 'shortBreak');
    await expect(timer()).toHaveAttribute('data-active', 'true');
    await expect.poll(async () => (await windows()).filter(w => w.url.includes('break-glow')).length).toBeGreaterThan(0);
    if (cycle === 1) {
      const glow = app.windows().find(w => w.url().includes('break-glow'));
      await capture('break-glow', glow);
      await expectBreakQuoteContained();
      await capture('short-break');
      await start();
      await expect.poll(async () => (await windows()).filter(w => w.url.includes('break-glow')).length).toBe(0);
      await start();
    }
    if (cycle === 4) await capture('long-break');
    await jump((cycle === 4 ? 15 : 5) * 60000 + 1000);
    await expect(page.locator('.break-done-btn')).toBeVisible();
    await expect(timer()).toHaveAttribute('data-active', 'false');
    await expect.poll(async () => (await windows()).filter(w => w.url.includes('break-glow')).length).toBe(0);
    await capture('break-complete');
    await page.waitForTimeout(500);
    await expect(timer()).toHaveAttribute('data-active', 'false');
    await page.locator('.break-done-btn').click();
    await expect(timer()).toHaveAttribute('data-mode', 'focus');
    await expect(timer()).toHaveAttribute('data-active', 'true');
  }
  const stats = await page.evaluate(() => JSON.parse(localStorage.getItem('zen-garden-stats')));
  expect(Object.values(stats)).toEqual([4]);
  await app.close();
  await launch();
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('zen-garden-stats'))))).toEqual([4]);
});

test('keyboard control semantics, modal focus isolation and renderer accessibility', async () => {
  const settings = page.getByRole('button', { name: '偏好設定', exact: true });
  await settings.focus();
  await page.keyboard.press('Space');
  await expect(page.locator('.settings-panel')).toBeVisible();
  await expect(timer()).toHaveAttribute('data-active', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toBeHidden();
  await expect(settings).toBeFocused();
  await page.locator('.morning-intention-badge').click();
  await capture('morning-intention');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  for (const state of ['idle', 'settings']) {
    if (state === 'settings') await settings.click();
    await page.evaluate(axe.source);
    const results = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
    await writeFile(`artifacts/electron/axe-${state}.json`, JSON.stringify(results, null, 2));
    expect(results.violations, `${state} WCAG violations`).toEqual([]);
  }
});

test('invalid persisted values recover without breaking completion', async () => {
  await page.evaluate(() => {
    localStorage.setItem('serene-settings', JSON.stringify({ focusDuration: -1, shortBreakDuration: 'oops', taskName: {}, ambientSound: 'invalid' }));
    localStorage.setItem('zen-garden-stats', '{broken');
  });
  await page.reload();
  await dismissMorning();
  await expect(page.locator('.time')).toHaveText('25:00');
  await start();
  await jump(25 * 60000 + 1000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('zen-garden-stats'))))).toEqual([1]);
});

test('twenty elapsed minutes trigger real reminder and reset re-arms it; suspend pauses safely', async () => {
  const settings = page.getByRole('button', { name: '偏好設定', exact: true });
  await settings.click();
  await page.getByRole('slider', { name: '專注時段' }).fill('60');
  await page.keyboard.press('Escape');
  await start();
  await jump(19 * 60000);
  expect((await windows()).filter(w => w.url.includes('eye-reminder'))).toHaveLength(0);
  await jump(61000);
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('eye-reminder')).length).toBe(1);
  const eye = app.windows().find(w => w.url().includes('eye-reminder'));
  await expect(eye.locator('#title')).toHaveText('看向遠方 20 秒');
  // Measure the settled layout: wait for finite entrance animations (not the infinite pulse).
  await eye.evaluate(() => Promise.all(document.getAnimations()
    .filter(a => a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished)));
  const fit = await eye.evaluate(() => ({ card: document.querySelector('.reminder-card').getBoundingClientRect().bottom, h: window.innerHeight,
    countdown: document.getElementById('countdown').getBoundingClientRect().bottom }));
  expect(fit.card, 'reminder card fits its window').toBeLessThanOrEqual(fit.h);
  expect(fit.countdown, 'countdown is visible').toBeLessThanOrEqual(fit.h);
  await capture('eye-reminder', eye);
  // The real close IPC destroys the page that invoked it, so fire it without awaiting in-page,
  // then assert from the main process that the reminder window is really gone.
  await eye.evaluate(() => { setTimeout(() => window.eyeReminderAPI.close(), 0); });
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('eye-reminder')).length).toBe(0);
  await reset();
  await start();
  await jump(20 * 60000 + 1000);
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('eye-reminder')).length).toBe(1);
  await reset();
  await start();
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('suspend'));
  await expect(timer()).toHaveAttribute('data-active', 'false');
  const suspended = await page.locator('.time').textContent();
  await jump(90 * 60000);
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'));
  await expect(timer()).toHaveAttribute('data-mode', 'focus');
  await expect(timer()).toHaveAttribute('data-active', 'false');
  await expect(page.locator('.time')).toHaveText(suspended);
  expect(await page.evaluate(() => localStorage.getItem('zen-garden-stats'))).toBeNull();
});

// The widget itself: break glow, reminder, overlay, and dimmer windows can be listed first while they are open.
const mainWindow = async () => (await windows()).find(w => !/break-glow|eye-reminder|overlay|dimmer/.test(w.url));
const mainBounds = async () => (await mainWindow()).bounds;

test('island mode resizes the real window, keeps counting, and expands back', async () => {
  const full = await mainBounds();
  expect(full).toMatchObject({ width: 340, height: 480 });
  await start();
  await expect(timer()).toHaveAttribute('data-active', 'true');
  await page.locator('.island-btn').click();
  await expect.poll(mainBounds).toMatchObject({ width: 248, height: 64 });
  const island = await mainBounds();
  expect(Math.abs((island.x + island.width / 2) - (full.x + full.width / 2)), 'island stays centred on the widget').toBeLessThanOrEqual(1);
  expect(Math.abs(island.y - full.y), 'island keeps the widget top').toBeLessThanOrEqual(1);
  expect(await mainWindow()).toMatchObject({ visible: true, top: true });
  const readout = page.locator('.compact-time');
  await expect(readout).toBeVisible();
  const before = await readout.innerText();
  await page.waitForTimeout(1600);
  expect(await readout.innerText(), 'the countdown keeps running inside the island').not.toBe(before);
  const fit = await page.evaluate(() => {
    const r = document.querySelector('.compact-bar').getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: window.innerWidth, h: window.innerHeight };
  });
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.top).toBeGreaterThanOrEqual(0);
  expect(fit.right, 'capsule fits the island window').toBeLessThanOrEqual(fit.w);
  expect(fit.bottom, 'capsule fits the island window').toBeLessThanOrEqual(fit.h);
  await capture('island');
  await page.getByRole('button', { name: '暫停計時', exact: true }).click();
  await expect(page.locator('.compact-bar')).toHaveAttribute('data-active', 'false');
  await page.locator('.compact-expand').click();
  await expect.poll(mainBounds).toMatchObject({ width: 340, height: 480 });
  await expect(timer()).toBeVisible();
  await expect(timer()).toHaveAttribute('data-active', 'false');
  // Keyboard: I toggles the island, and a reload always brings the full widget back.
  await page.keyboard.press('i');
  await expect.poll(mainBounds).toMatchObject({ width: 248, height: 64 });
  await page.reload();
  await dismissMorning();
  await expect.poll(mainBounds).toMatchObject({ width: 340, height: 480 });
  await expect(timer()).toBeVisible();
});

test('a finished break pulls the island back out so the confirmation is never hidden', async () => {
  await start();
  await jump(25 * 60000 + 1000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');
  await page.locator('.island-btn').click();
  await expect.poll(mainBounds).toMatchObject({ width: 248, height: 64 });
  await expect(page.locator('.compact-bar')).toHaveAttribute('data-mode', 'shortBreak');
  await jump(5 * 60000 + 1000);
  await expect.poll(mainBounds).toMatchObject({ width: 340, height: 480 });
  await expect(page.locator('.break-done-btn')).toBeVisible();
  await expect(timer()).toHaveAttribute('data-active', 'false');
});

test('today sheet opens from the progress dots, summarises the week, traps focus and restores it', async () => {
  await page.evaluate(() => {
    const pad = n => String(n).padStart(2, '0');
    const key = back => {
      const d = new Date(); d.setDate(d.getDate() - back);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    };
    localStorage.setItem('zen-garden-stats', JSON.stringify({ [key(0)]: 3, [key(1)]: 2, [key(2)]: 1 }));
  });
  await page.reload();
  await dismissMorning();
  const opener = page.locator('.today-btn');
  await expect(opener).toHaveAccessibleName('今日專注 3 段，查看本週');
  await opener.click();
  const sheet = page.getByRole('dialog', { name: '本週' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('這週完成 6 段專注，已連續 3 天');
  await expect(sheet.getByRole('listitem')).toHaveCount(7);
  await expect(sheet.getByRole('listitem').last()).toHaveAccessibleName(/（今天）\s*3 段/);
  await capture('today-sheet');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    expect(await sheet.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
  await page.evaluate(axe.source);
  const results = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
  await writeFile('artifacts/electron/axe-today-sheet.json', JSON.stringify(results, null, 2));
  expect(results.violations, 'today sheet WCAG violations').toEqual([]);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
});

async function jumpToLocalTime(hour, minute) {
  await page.evaluate(({ h, m }) => {
    window.__qaNow ??= Date.now.bind(Date);
    const current = new Date(Date.now());
    const target = new Date(current.getFullYear(), current.getMonth(), current.getDate(), h, m, 0, 0);
    if (target.getTime() <= Date.now()) {
      target.setDate(target.getDate() + 1);
    }
    window.__qaOffset = target.getTime() - window.__qaNow();
    Date.now = () => window.__qaNow() + window.__qaOffset;
  }, { h: hour, m: minute });
  await page.waitForTimeout(1150);
}

test('circadian wind-down from 23:00, forced grayscale at 00:10 without starting timer, and meeting shield', async () => {
  await expect(timer()).toHaveAttribute('data-active', 'false');

  await jumpToLocalTime(23, 35);
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'wind-down', saturation: 0.5 });

  await jumpToLocalTime(0, 15);
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'midnight-grayscale', saturation: 0 });
  await capture('circadian-grayscale');

  // Manual meeting shield suppresses forced grayscale immediately
  await page.locator('.meeting-shield-btn').click();
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'meeting-shield', saturation: 1 });
  await page.locator('.meeting-shield-btn').click();
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'midnight-grayscale', saturation: 0 });

  // Automatic Windows mic/cam detection also activates meeting shield
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride({ micOrCamActive: true }));
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'meeting-shield', saturation: 1 });
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride(null));
});

test('one-tap +3m grace buffer and smart rest enforcement grayscale with meeting override', async () => {
  await jumpToLocalTime(14, 0);
  await start();
  await jump(23 * 60000);

  const graceBtn = page.locator('.grace-extend-btn');
  await expect(graceBtn).toBeVisible();
  await graceBtn.click();
  await expect(graceBtn).toBeHidden();
  await expect(page.locator('.time')).toHaveText(/^0[45]:/);

  await jump(5 * 60000 + 3000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');
  await expect(timer()).toHaveAttribute('data-active', 'true');
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('zen-garden-stats'))))).toEqual([1]);

  // Simulated continuous user input during break triggers Smart Rest Enforcement grayscale, then strict overlay at 55s
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride({ idleSeconds: 1 }));
  await jump(30000);
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'break-enforcement', saturation: 0 });
  await jump(30000);
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('overlay')).length).toBe(1);

  // If a meeting starts, Smart Rest Enforcement closes the strict overlay and restores normal color
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride({ idleSeconds: 1, micOrCamActive: true }));
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'meeting-shield', saturation: 1 });
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('overlay')).length).toBe(0);
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride(null));

  // Finish break, complete a 2nd focus, use +3m grace in early break and verify stats stay [2] (no double count)
  await jump(5 * 60000 + 1000);
  await expect(page.locator('.break-done-btn')).toBeVisible();
  await page.locator('.break-done-btn').click();
  await jump(25 * 60000 + 1000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('zen-garden-stats'))))).toEqual([2]);

  await expect(graceBtn).toBeVisible();
  await graceBtn.click();
  await expect(timer()).toHaveAttribute('data-mode', 'focus');
  await jump(3 * 60000 + 2000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');
  expect(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('zen-garden-stats'))))).toEqual([2]);
});

test('cross-pomodoro cumulative eye timer triggers 20-20-20 reminder across two short focus sessions', async () => {
  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  await page.getByRole('slider', { name: '專注時段' }).fill('12');
  await page.keyboard.press('Escape');

  await start();
  await jump(11 * 60000 + 58000);
  expect((await windows()).filter(w => w.url.includes('eye-reminder'))).toHaveLength(0);

  await jump(4000);
  await expect(timer()).toHaveAttribute('data-mode', 'shortBreak');

  // Cut break short and start second 12m focus -> cumulative 12 + 8 = 20m triggers reminder
  await page.getByRole('tab', { name: '專注' }).click();
  await start();
  await jump(7 * 60000);
  expect((await windows()).filter(w => w.url.includes('eye-reminder'))).toHaveLength(0);

  await jump(65000);
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('eye-reminder')).length).toBe(1);
});

test('sedentary radar, evening shutdown ritual persistence, and island dodge & ghost pass-through', async () => {
  await jumpToLocalTime(14, 0);

  // Passive Sedentary Radar when timer is idle
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride({ idleSeconds: 1 }));
  await jump(46 * 60000);
  const banner = page.locator('.sedentary-banner');
  await expect(banner).toBeVisible();
  await page.evaluate(axe.source);
  const bannerAxe = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
  await writeFile('artifacts/electron/axe-sedentary-banner.json', JSON.stringify(bannerAxe, null, 2));
  expect(bannerAxe.violations, 'sedentary banner WCAG violations').toEqual([]);
  await capture('sedentary-banner');
  await page.getByRole('button', { name: '知道了' }).click();
  await expect(banner).toBeHidden();
  await page.evaluate(() => window.electronAPI.setQaTelemetryOverride(null));

  // Morning intention -> Evening shutdown ritual closed loop
  await page.locator('.morning-intention-badge').click();
  await page.getByRole('button', { name: '平靜一點' }).click();
  await page.getByRole('button', { name: '帶著這份心意出發' }).click();
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 4000 });

  await page.locator('.today-btn').click();
  await page.locator('.shutdown-ritual-btn').click();
  const shutdownDialog = page.getByRole('dialog', { name: '今天過得如何？' });
  await expect(shutdownDialog).toBeVisible();
  await page.evaluate(axe.source);
  const shutdownAxe = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
  await writeFile('artifacts/electron/axe-evening-shutdown.json', JSON.stringify(shutdownAxe, null, 2));
  expect(shutdownAxe.violations, 'evening shutdown WCAG violations').toEqual([]);
  await page.getByRole('button', { name: /穩步推進/ }).click();
  await page.getByLabel('今日收工隨筆').fill('完成今日守護驗收');
  await capture('evening-shutdown');
  await page.getByRole('button', { name: '完成今日收工' }).click();
  await expect(shutdownDialog).toBeHidden({ timeout: 4000 });

  await page.locator('.today-btn').click();
  await expect(page.locator('.sheet-ritual')).toContainText('平靜一點');
  await expect(page.locator('.sheet-ritual')).toContainText('穩步推進');
  await expect(page.locator('.sheet-ritual')).toContainText('完成今日守護驗收');
  await page.keyboard.press('Escape');

  // Island mode auto-dodge and ghost mouse pass-through
  await page.locator('.island-btn').click();
  await expect.poll(mainBounds).toMatchObject({ width: 248, height: 64 });
  const beforeDodge = await mainBounds();
  await page.locator('.compact-dodge').click();
  await expect.poll(async () => {
    const b = await mainBounds();
    return b.x !== beforeDodge.x || b.y !== beforeDodge.y;
  }).toBe(true);
  await capture('island-dodged');

  await page.evaluate(() => window.electronAPI.setIslandGhost(true));
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).islandGhost).toBe(true);
  await page.evaluate(() => window.electronAPI.setIslandGhost(false));
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).islandGhost).toBe(false);
});

test('OLED dimmer UI creates click-through dimmer window, passes WCAG AA, and resets on restart', async () => {
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('dimmer')).length).toBe(0);

  const quickBtn = page.locator('.dimmer-quick-btn');
  await expect(quickBtn).toHaveAttribute('aria-pressed', 'false');
  await quickBtn.click();
  await expect(quickBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(quickBtn).toContainText('65%');

  await expect.poll(async () => (await windows()).filter(w => w.url.includes('dimmer')).length).toBeGreaterThan(0);
  const dimmerWin = (await windows()).find(w => w.url.includes('dimmer'));
  expect(dimmerWin).toMatchObject({ focusable: false, top: true, isolated: true, node: false });
  await capture('oled-dimmer-active');

  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  const dimmerSlider = page.getByRole('slider', { name: '螢幕調暗強度' });
  await expect(dimmerSlider).toHaveValue('65');

  await page.evaluate(axe.source);
  const settingsAxe = await page.evaluate(() =>
    window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
  );
  await writeFile('artifacts/electron/axe-settings-dimmer.json', JSON.stringify(settingsAxe, null, 2));
  expect(settingsAxe.violations, 'settings with dimmer active WCAG violations').toEqual([]);

  await page.getByRole('button', { name: '極暗' }).click();
  await expect(dimmerSlider).toHaveValue('80');
  await expect(quickBtn).toContainText('80%');

  await page.getByRole('button', { name: '1/10' }).click();
  await expect(dimmerSlider).toHaveValue('65');

  await page.keyboard.press('Escape');
  await quickBtn.click();
  await expect(quickBtn).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('dimmer')).length).toBe(0);

  // Enable at 80% before restart; fresh restart must stay safe (0 dimmer windows) while preserving percent preference
  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  await page.getByRole('button', { name: '極暗' }).click();
  await expect.poll(async () => (await windows()).filter(w => w.url.includes('dimmer')).length).toBeGreaterThan(0);

  await app.close();
  await launch();
  await dismissMorning();

  await expect.poll(async () => (await windows()).filter(w => w.url.includes('dimmer')).length).toBe(0);
  await expect(page.locator('.dimmer-quick-btn')).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '偏好設定', exact: true }).click();
  await expect(page.getByRole('slider', { name: '螢幕調暗強度' })).toHaveValue('80');
});

test('night eye-care control center switches between pure blue-light filter, soft desat, grayscale, all-day warm and 30m color snooze with zero WCAG violations', async () => {
  await jumpToLocalTime(0, 20);
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'midnight-grayscale', saturation: 0 });

  const opener = page.locator('.eyecare-quick-btn');
  await opener.click();
  const sheet = page.getByRole('dialog', { name: '護眼與光線' });
  await expect(sheet).toBeVisible();

  await page.evaluate(axe.source);
  const sheetAxe = await page.evaluate(() =>
    window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })
  );
  await writeFile('artifacts/electron/axe-eyecare-sheet.json', JSON.stringify(sheetAxe, null, 2));
  expect(sheetAxe.violations, 'eye-care sheet WCAG violations').toEqual([]);
  await capture('eyecare-sheet');

  // Switch to Pure Blue-Light Filter (NO grayscale!)
  await sheet.getByRole('button', { name: /純濾藍光/ }).click();
  await expect.poll(async () => {
    const c = (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState;
    return c.phase === 'midnight-warm' && c.saturation === 1 && c.warmth > 0.5;
  }).toBe(true);

  // Switch to Soft Desaturation (35% color retained + warmth)
  await sheet.getByRole('button', { name: /柔彩減光/ }).click();
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'midnight-soft', saturation: 0.35 });

  // 30m color snooze temporarily restores pure original color, then resumes
  await sheet.getByRole('button', { name: '暫停變色 30m' }).click();
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'color-snoozed', saturation: 1, warmth: 0 });
  await sheet.getByRole('button', { name: /恢復護眼/ }).click();
  await expect.poll(async () => (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState)
    .toMatchObject({ phase: 'midnight-soft', saturation: 0.35 });

  // Move to daytime and enable All-Day Blue-Light Filter with custom warmth intensity
  await jumpToLocalTime(14, 0);
  await sheet.getByRole('button', { name: '全時立即濾藍光' }).click();
  await sheet.getByRole('slider', { name: '濾藍光色溫強度' }).fill('85');
  await expect.poll(async () => {
    const c = (await page.evaluate(() => window.electronAPI.getSystemTelemetry())).colorState;
    return c.phase === 'always-warm' && c.saturation === 1 && c.warmth >= 0.8;
  }).toBe(true);

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();

  // Verify settings persist across restart (re-query locator on the fresh Electron page)
  await app.close();
  await launch();
  await dismissMorning();
  const restartedOpener = page.locator('.eyecare-quick-btn');
  await expect(restartedOpener).toContainText('濾藍光');
  await restartedOpener.click();
  await expect(page.getByRole('slider', { name: '濾藍光色溫強度' })).toHaveValue('85');
  await page.keyboard.press('Escape');
});
