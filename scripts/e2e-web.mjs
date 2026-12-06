// Web-build checks: debug panel, accelerated timing, export → wipe → import round trip.
// Usage: npm run web:build && node scripts/e2e-web.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const exe = process.env.CHROME_PATH ?? `${homedir()}/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
if (!existsSync(exe)) { console.error('Set CHROME_PATH'); process.exit(2); }
const server = spawn('npx', ['vite', 'preview', '--port', '4174', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const step = (m) => console.log('•', m);
try {
  await page.goto('http://localhost:4174/?debug=1');
  step('onboarding (web banner visible)');
  await page.getByText('网页版').first().waitFor();
  await page.getByText('还不确定').click();
  await page.locator('input[type=checkbox]').last().check();
  await page.getByRole('button', { name: '保存并进入设备检测' }).click();
  step('debug panel present, set time ×0.1');
  await page.locator('.debug-panel').waitFor();
  await page.locator('.debug-head select').selectOption('0.1');
  await page.getByRole('button', { name: 'env', exact: true }).click();
  await page.locator('.debug-body pre').filter({ hasText: '"platform": "browser"' }).waitFor();

  step('practice RA with accelerated prepare');
  await page.getByRole('button', { name: '题库 · Learn', exact: true }).click();
  await page.locator('.card', { hasText: 'Read Aloud' }).getByRole('button', { name: '练习 3 题' }).click();
  await page.getByText('调试计时 ×0.1').waitFor();
  await page.getByRole('button', { name: '开始', exact: true }).click();
  await page.getByRole('button', { name: 'exam', exact: true }).click();
  await page.locator('.debug-body pre').filter({ hasText: '"phase": "prepare"' }).waitFor();
  const t0 = Date.now();
  await page.locator('.debug-body pre').filter({ hasText: '"phase": "answering"' }).waitFor({ timeout: 8000 });
  const waited = (Date.now() - t0) / 1000;
  console.log(`  prepare took ~${waited.toFixed(1)}s (real: 35s)`);
  if (waited > 6) throw new Error('time scale not applied');
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: '结束录音' }).click();
  await page.getByRole('button', { name: '重试本题' }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '退出练习' }).waitFor();
  await page.getByRole('button', { name: '退出练习' }).click();

  step('debug session excluded from skill profile');
  await page.getByRole('button', { name: '进度', exact: true }).click();
  await page.getByRole('heading', { name: '能力档案' }).waitFor();
  const unknowns = await page.locator('table').first().getByText('未知', { exact: true }).count();
  if (unknowns < 5) throw new Error('debug session leaked into skill profile');

  step('export with audio → wipe → import');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出我的数据（JSON）' }).click()]);
  const path = await dl.path();
  const dump = JSON.parse(readFileSync(path, 'utf8'));
  console.log(`  exported sessions=${dump.sessions.length} recordings=${dump.recordings.length} audio=${dump.includesAudio}`);
  if (!dump.sessions.length) throw new Error('nothing exported');
  if (!dump.recordings.length || !dump.recordings[0].audioBase64) throw new Error('recording audio not exported');
  await page.evaluate(() => new Promise((r) => { const req = indexedDB.deleteDatabase('pte-sprint'); req.onsuccess = req.onerror = req.onblocked = () => r(null); }));
  await page.reload();
  await page.getByText('保存并进入设备检测').waitFor();
  // fresh profile needed to reach the import UI
  await page.getByText('还不确定').click();
  await page.locator('input[type=checkbox]').last().check();
  await page.getByRole('button', { name: '保存并进入设备检测' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles(path);
  await page.getByText('导入完成').waitFor();
  await page.getByRole('button', { name: '模拟考试', exact: true }).click();
  await page.getByText('Read Aloud 练习').first().waitFor();
  await page.getByText('调试 ×0.1').first().waitFor();
  step('imported recording plays back');
  await page.getByText('Read Aloud 练习').first().click();
  await page.locator('audio').first().waitFor();
  await page.waitForTimeout(1500);
  const dur = await page.locator('audio').first().evaluate((a) => a.duration);
  console.log(`  audio duration after import: ${dur.toFixed?.(2) ?? dur}s`);
  if (!(dur > 0.5 && dur < 60)) throw new Error('recording duration not resolvable: ' + dur);
  await page.screenshot({ path: '/tmp/pte_web.png' });
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  console.log('WEB E2E PASS');
} catch (e) {
  await page.screenshot({ path: '/tmp/pte_web_fail.png' });
  console.error('WEB E2E FAIL', e.message, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
