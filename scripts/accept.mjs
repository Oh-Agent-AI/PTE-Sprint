// Visible acceptance walkthrough of the web version. Screenshots → /tmp/pte_accept/NN-name.png
// Usage: node scripts/accept.mjs [url]   (default http://localhost:5173/)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';

const url = process.argv[2] ?? 'http://localhost:5173/';
const exe = process.env.CHROME_PATH ?? `${homedir()}/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
if (!existsSync(exe)) { console.error('Set CHROME_PATH'); process.exit(2); }
const out = '/tmp/pte_accept';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: exe, headless: false, slowMo: 120,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--window-size=1440,960'] });
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
const consoleErr = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') consoleErr.push(m.text()); });
let n = 0;
const results = [];
const shot = async (name) => { const f = `${out}/${String(++n).padStart(2, '0')}-${name}.png`; await page.screenshot({ path: f }); return f; };
async function check(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, s: ((Date.now() - t) / 1000).toFixed(1), shot: await shot(name) }); console.log('✔', name); }
  catch (e) { results.push({ name, ok: false, err: e.message.split('\n')[0], shot: await shot(name + '-FAIL') }); console.log('✘', name, '—', e.message.split('\n')[0]); }
}

/** Drive a strict test to the end: type WFD answers, end recordings, press Next. */
async function runExam(maxSteps = 300) {
  for (let i = 0; i < maxSteps; i++) {
    if (await page.getByText('事件时间轴').count()) return;
    const ta = page.locator('textarea.wfd-input');
    if (await ta.count() && await ta.isEnabled() && !(await ta.inputValue())) await ta.fill('the library will be closed on public holidays');
    const btn = page.locator('.exam-bottom button.primary');
    if (await btn.count() && await btn.isEnabled()) {
      const label = await btn.textContent();
      if (label === '结束录音') await page.waitForTimeout(1200); // record a little audio first
      if (await btn.isEnabled()) await btn.click().catch(() => {});
    }
    await page.waitForTimeout(400);
  }
  throw new Error('exam did not finish');
}

await page.goto(url + '?debug=1');
await page.evaluate(() => new Promise((r) => { localStorage.clear(); const q = indexedDB.deleteDatabase('pte-sprint'); q.onsuccess = q.onerror = q.onblocked = () => r(null); }));
await page.goto(url + '?debug=1');

await check('onboarding', async () => {
  await page.getByText('网页版').first().waitFor();
  await page.getByText('还不确定').click();
  await page.locator('input[type=checkbox]').last().check();
});
await page.getByRole('button', { name: '保存并进入设备检测' }).click();

await check('device-check', async () => {
  await page.getByRole('button', { name: '播放测试音' }).click();
  await page.getByRole('button', { name: '能', exact: true }).click();
  await page.getByRole('button', { name: '请求麦克风' }).click();
  await page.getByText('已授权').waitFor();
  await page.getByRole('button', { name: '开始测试录音' }).click();
  await page.locator('audio').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '清晰', exact: true }).click();
});
await page.getByRole('button', { name: '检测通过，保存' }).click();

await check('sprint-draft', async () => {
  await page.getByRole('button', { name: '生成计划草稿' }).click();
  await page.getByText('待确认').waitFor();
});
await check('sprint-active', async () => {
  await page.getByRole('button', { name: '确认并开始' }).click();
  await page.getByText('今日任务').waitFor();
});

await check('debug-fast-timing', async () => {
  await page.locator('.debug-head select').selectOption('0.1');
});

await check('learn-page', async () => {
  await page.getByRole('button', { name: 'Learn', exact: true }).click();
  await page.getByRole('button', { name: '展开课程' }).first().click();
  await page.getByText('常见错误').first().waitFor();
});

await check('practice-wfd-feedback', async () => {
  await page.locator('.card', { hasText: 'Write From Dictation' }).getByRole('button', { name: '练习 3 题' }).click();
  await page.getByRole('button', { name: '开始', exact: true }).click();
  await page.locator('textarea.wfd-input:enabled').waitFor({ timeout: 20000 });
  await page.locator('textarea.wfd-input').fill('the library will closed on holidys');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByText('练习分').first().waitFor({ timeout: 10000 });
});
await check('practice-exit-keeps-history', async () => {
  await page.getByRole('button', { name: '退出练习' }).click();
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await page.locator('table').getByText('Write From Dictation 练习').waitFor();
});

await check('strict-diagnostic', async () => {
  await page.locator('.card', { hasText: '入门诊断' }).getByRole('button', { name: '开始' }).click();
  await page.getByText('严格模式：开始后计时不会暂停').waitFor();
  await page.getByRole('button', { name: '开始', exact: true }).click();
  if (await page.getByText('练习辅助').count()) throw new Error('assistance visible in strict mode');
  await runExam();
});
await check('report', async () => {
  await page.getByText('事件时间轴').waitFor();
  await page.waitForTimeout(2500); // background scoring
  await page.locator('.qlist button', { hasText: 'WFD' }).first().click();
  await page.getByText('已评估').first().waitFor();
});
await check('report-spoken-item', async () => {
  await page.locator('.qlist button', { hasText: 'RS' }).first().click();
  await page.locator('audio').first().waitFor();
});
await check('debug-outcome-tab', async () => {
  await page.getByRole('button', { name: 'outcome', exact: true }).click();
  await page.locator('.debug-body pre').filter({ hasText: 'verification' }).first().waitFor().catch(async () => {
    await page.locator('.debug-body pre').filter({ hasText: '"status"' }).first().waitFor();
  });
});
await check('review-center', async () => {
  await page.getByRole('button', { name: '← 复习中心' }).click();
  await page.getByText('错题与弱点').waitFor();
});
await check('today-after-test', async () => {
  await page.getByRole('button', { name: 'Today / Sprint' }).click();
  await page.getByText('能力档案').waitFor();
});
await check('profile-data', async () => {
  await page.getByRole('button', { name: '我的' }).click();
  await page.getByText('数据与隐私').waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出我的数据（JSON）' }).click()]);
  if (!(await dl.path())) throw new Error('no export file');
});

await page.waitForTimeout(800);
console.log('\nRESULTS', JSON.stringify({ passed: results.filter((r) => r.ok).length, total: results.length, failed: results.filter((r) => !r.ok), pageErrors: errors, consoleErrors: consoleErr.slice(0, 10) }, null, 2));
await page.waitForTimeout(3000);
await browser.close();
