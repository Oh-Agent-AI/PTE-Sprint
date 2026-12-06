// E2E-01 smoke: onboarding → device check → strict diagnostic (RA/RS/WFD) → report → review → unseen retest.
// Runs the built app (vite preview) in Chromium with a fake microphone. Usage: node scripts/e2e.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

const exe = process.env.CHROME_PATH ?? `${homedir()}/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
if (!existsSync(exe)) { console.error('Set CHROME_PATH to a Chromium binary'); process.exit(2); }

const server = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1360, height: 860 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// Speed up: shrink RA prepare/record & WFD pre-audio by fast-forwarding Date/performance is intrusive; instead use Next/skip where allowed.
// TTS in headless may never fire onend — the watchdog in tts.ts covers that.
const step = (m) => console.log('•', m);
try {
  await page.goto('http://localhost:4173/');
  step('onboarding');
  await page.getByText('还不确定').click();
  await page.locator('input[type=checkbox]').last().check();
  await page.getByRole('button', { name: '保存并进入设备检测' }).click();

  step('device check');
  await page.getByRole('button', { name: '播放测试音' }).click();
  await page.getByRole('button', { name: '能', exact: true }).click();
  await page.getByRole('button', { name: '请求麦克风' }).click();
  await page.getByText('已授权').waitFor();
  await page.getByRole('button', { name: '开始测试录音' }).click();
  await page.locator('audio').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '清晰', exact: true }).click();
  await page.getByRole('button', { name: '检测通过，保存' }).click();

  step('create sprint');
  await page.getByRole('button', { name: '生成计划草稿' }).click();
  await page.getByRole('button', { name: '确认并开始' }).click();
  await page.getByText('今日任务').waitFor();

  step('strict diagnostic via Test page');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await page.locator('.card', { hasText: '入门诊断' }).getByRole('button', { name: '开始' }).click();
  await page.getByText('严格模式：开始后计时不会暂停').waitFor();
  // Assistance must not be offered in strict mode.
  await page.getByRole('button', { name: '开始', exact: true }).click();
  if (await page.getByText('练习辅助').count()) throw new Error('assistance visible in strict mode');

  // Loop through items; each item ends via recorder (silence/max) or WFD Next.
  for (let guard = 0; guard < 400; guard++) {
    if (await page.getByText('考试已完成').count() || await page.getByText('事件时间轴').count()) break;
    const next = page.locator('.exam-bottom button.primary');
    const label = (await next.count()) ? (await next.textContent()) : '';
    const textarea = page.locator('textarea.wfd-input');
    if (await textarea.count() && await textarea.isEnabled() && (await textarea.inputValue()) === '') {
      await textarea.fill('the library will be closed on holidays');
    }
    if (await next.count() && await next.isEnabled()) {
      // In strict mode clicking "结束录音" early is allowed (user ends own recording).
      if (label === 'Next' || label === '完成' || label === '结束录音') await next.click();
    }
    await page.waitForTimeout(500);
  }
  step('report');
  await page.getByText('事件时间轴').waitFor({ timeout: 60000 });
  const done = await page.locator('.card', { hasText: '完成度' }).locator('h2').textContent();
  console.log('  completion', done);
  if (done !== '8/8') throw new Error('not all items answered: ' + done);
  // WFD item should be verified with a score.
  await page.locator('.qlist button', { hasText: 'WFD' }).first().click();
  await page.getByText('已评估').first().waitFor();

  step('review center + unseen retest');
  await page.getByRole('button', { name: '← 复习中心' }).click();
  const rows = await page.locator('table').first().locator('tbody tr').count();
  console.log('  review items', rows);
  if (rows > 0) {
    await page.getByRole('button', { name: '未见题复测' }).first().click();
    await page.getByText('独立复测').first().waitFor();
    console.log('  retest session created');
  }
  await page.screenshot({ path: '/tmp/pte_e2e.png' });
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  console.log('E2E PASS');
} catch (e) {
  await page.screenshot({ path: '/tmp/pte_e2e_fail.png' });
  console.error('E2E FAIL', e.message, errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
