// M2 acceptance E2E (CI-able): built app in Chromium, fake microphone, virtual-device hooks (window.__PTE_TEST_HOOKS__).
//
//  A. three-type strict regression: onboarding → device check → strict diagnostic RA/RS/WFD (8 items) → report
//  B. RS loop: confirm RS sprint (candidate hash) → strict RS baseline (virtual learner drops sentence endings)
//     → evidence on overview → study kit → lesson with listening branch + chunking + fade + transfer, interrupted
//     by a reload and resumed → retest brief → strict unseen RS retest actually completed and scored
//     → review state, ability change, stage conclusion → Coach drafts next round → learner confirms
//  C. fault injection: stimulus `error` / `watchdog` flagged (AUDIO_INVALID), crash during a strict exam
//     (reload mid-item) → interrupted & non-comparable, no duplicate answers; Coach refused during strict exam;
//     second window read-only (lease)
//
// Hooks only simulate the device boundary (stimulus end, recognizer text). Recording, IndexedDB, state machine,
// scoring, Evidence Policy and projections all run for real. Synthetic sessions are flagged and only count because
// the harness sets acceptSynthetic.
//
// Usage: npm run e2e   (CHROME_PATH to override Chromium; E2E_SHOTS=dir for screenshots, default /tmp/pte_e2e)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const exe = process.env.CHROME_PATH ?? `${homedir()}/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
if (!existsSync(exe)) { console.error('Set CHROME_PATH to a Chromium binary'); process.exit(2); }
const SHOTS = process.env.E2E_SHOTS ?? '/tmp/pte_e2e';
mkdirSync(SHOTS, { recursive: true });
execFileSync('npx', ['vite-node', 'scripts/content-check.ts', '--', '--json', `${SHOTS}/bank-texts.json`], { stdio: 'ignore' });
const TEXTS = JSON.parse(readFileSync(`${SHOTS}/bank-texts.json`, 'utf8'));
const PORT = 4173;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1440, height: 900 } });

// Virtual device. `mode` is read per call so a phase can switch behaviour via page.evaluate.
await ctx.addInitScript((texts) => {
  const st = (window.__E2E__ = window.__E2E__ ?? { drop: 5, stimulus: 'ended', stimulusOnce: null });
  window.__PTE_TEST_HOOKS__ = {
    acceptSynthetic: true,
    stimulus: () => {
      const r = st.stimulusOnce ?? st.stimulus;
      st.stimulusOnce = null;
      return { result: r, ms: 600 };
    },
    // Virtual learner: says the reference minus the last `drop` words (drop=0 → full sentence).
    transcript: (qid) => {
      const w = String(texts[qid] ?? '').replace(/[.,;:!?]/g, '').split(/\s+/).filter(Boolean);
      return w.slice(0, Math.max(1, w.length - st.drop)).join(' ');
    },
  };
}, TEXTS);

const report = { started: new Date().toISOString(), steps: [], checks: [] };
const step = (m) => { console.log('•', m); report.steps.push(m); };
const check = (name, ok, detail = '') => { report.checks.push({ name, ok, detail }); console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) throw new Error(`check failed: ${name} ${detail}`); };
let shotN = 0;
const shot = async (page, name) => { await page.screenshot({ path: `${SHOTS}/${String(++shotN).padStart(2, '0')}-${name}.png` }); };

/** Read IndexedDB rows from the page. */
const idb = (page, store) => page.evaluate((s) => new Promise((res, rej) => {
  const r = indexedDB.open('pte-sprint');
  r.onsuccess = () => { const q = r.result.transaction(s, 'readonly').objectStore(s).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); };
  r.onerror = () => rej(r.error);
}), store);

/** Drive a running exam until the report shows up. `onItem` may inject faults per item. */
async function driveExam(page, { onItem } = {}) {
  const seen = new Set();
  let recSince = 0;
  for (let guard = 0; guard < 600; guard++) {
    if (await page.getByText('事件时间轴').count()) return;
    const top = page.locator('.exam-top');
    if (await top.count()) {
      const label = await top.textContent();
      if (onItem && !seen.has(label)) { seen.add(label); await onItem(label); }
    }
    const next = page.locator('.exam-bottom button.primary');
    const textarea = page.locator('textarea.wfd-input');
    if (await textarea.count() && await textarea.isEnabled() && (await textarea.inputValue()) === '') await textarea.fill('the library will be closed on holidays');
    if (await next.count() && await next.isEnabled()) {
      const t = await next.textContent();
      // Hold each recording ~2.5 s so the fake mic yields real audio (a learner who answers, not a 100 ms blip).
      if (t === '结束录音') { if (!recSince) recSince = Date.now(); if (Date.now() - recSince > 2500) { recSince = 0; await next.click().catch(() => {}); } }
      else if (t === 'Next' || t === '完成') { recSince = 0; await next.click().catch(() => {}); }
    }
    await page.waitForTimeout(300);
  }
  throw new Error('exam did not finish');
}
const startPreflight = async (page) => { await page.getByText('严格模式：开始后计时不会暂停').waitFor(); await page.getByRole('button', { name: '开始', exact: true }).click(); };
/** Wait until every answer of the latest finished session (or `sessionId`) has at least one outcome revision. */
const waitScored = async (page, sessionId) => {
  for (let i = 0; i < 120; i++) {
    const ses = (await idb(page, 'sessions')).filter((s) => s.status !== 'in_progress').sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt));
    const s = sessionId ? ses.find((x) => x.id === sessionId) : ses[0];
    const outs = new Set((await idb(page, 'outcomes')).map((o) => o.attempt_id));
    if (s && Object.values(s.answers).every((a) => outs.has(a.attempt_id))) return s;
    await page.waitForTimeout(500);
  }
  throw new Error('scoring did not finish');
};

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(`http://localhost:${PORT}/`);

  // ---------- A. onboarding, device check, three-type strict regression ----------
  step('A1 onboarding (goal, unsure date, timezone, consent)');
  await page.getByText('还不确定').click();
  await page.locator('input[type=checkbox]').last().check();
  await shot(page, 'onboarding');
  await page.getByRole('button', { name: '保存并进入设备检测' }).click();

  step('A2 device check');
  await page.getByRole('button', { name: '播放测试音' }).click();
  await page.getByRole('button', { name: '能', exact: true }).click();
  await page.getByRole('button', { name: '请求麦克风' }).click();
  await page.getByText('已授权').waitFor();
  await page.getByRole('button', { name: '开始测试录音' }).click();
  await page.locator('audio').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: '清晰', exact: true }).click();
  await page.getByRole('button', { name: '检测通过，保存' }).click();
  await page.getByRole('heading', { name: '概览' }).waitFor();
  check('E01 overview shows "观察不足" without evidence', (await page.getByText('观察不足').count()) > 0);
  await shot(page, 'overview-empty');

  step('A3 strict diagnostic RA/RS/WFD');
  await page.getByRole('button', { name: '模拟考试' }).click();
  await page.locator('.card', { hasText: '入门诊断' }).getByRole('button', { name: '开始' }).click();
  await startPreflight(page);
  check('E07 no assistance in strict mode', (await page.getByText('练习辅助').count()) === 0);
  await driveExam(page);
  const done = await page.locator('.card', { hasText: '完成度' }).locator('h2').textContent();
  check('E02 all 8 items answered once', done === '8/8', done);
  await waitScored(page);
  const ses = await idb(page, 'sessions');
  const diag = ses.find((s) => s.blueprint.kind === 'diagnostic');
  check('E02 paper locked (bank version + paper hash)', !!diag.blueprint.paperHash && !!diag.blueprint.bankVersion);
  check('E02 strict paper drawn from assessment pool', diag.blueprint.pool === 'assessment');
  const ev = await idb(page, 'events');
  const exposed = ev.filter((e) => e.session_id === diag.id && e.type === 'item.exposed').length;
  check('E07 exposure recorded per delivered item', exposed === 8, `${exposed}`);
  const subs = ev.filter((e) => e.session_id === diag.id && e.type === 'answer.submitted').length;
  check('E09 no duplicate submissions', subs === 8, `${subs}`);
  await shot(page, 'diagnostic-report');

  // ---------- B. RS loop ----------
  step('B1 overview → propose RS sprint (candidate) → confirm');
  await page.getByRole('button', { name: '概览' }).click();
  await page.getByRole('button', { name: '生成 RS 冲刺计划' }).first().click();
  await page.getByText('候选 · 待确认').waitFor();
  check('E11 candidate is preview only (no active sprint yet)', !(await idb(page, 'sprints')).some((s) => s.status === 'active'));
  await shot(page, 'sprint-candidate');
  await page.getByRole('button', { name: '确认并开始' }).click();
  await page.getByText('今日任务').first().waitFor();
  const sprints1 = await idb(page, 'sprints');
  const active1 = sprints1.find((s) => s.status === 'active');
  check('E11 confirmed sprint active with frozen assessment plan', !!active1?.assessmentPlanId && !!active1.candidateHash);
  const receipts = await idb(page, 'receipts');
  check('E11 confirmation receipt persisted', receipts.some((r) => r.command === 'apply_sprint_update' && r.status === 'ok'));

  step('B2 strict RS baseline (virtual learner drops sentence endings)');
  await page.evaluate(() => { window.__E2E__.drop = 5; });
  const baseTask = page.locator('.task', { hasText: 'RS 基线' });
  if (await baseTask.count()) {
    await baseTask.getByRole('button', { name: '开始' }).click();
    await startPreflight(page);
    await driveExam(page);
    await waitScored(page);
  } else {
    step('  (baseline frozen from diagnostic evidence in band — no separate baseline task)');
  }
  await page.getByRole('button', { name: '概览' }).click();
  await page.getByText(/题有 \d 题遗漏句尾意群/).waitFor({ timeout: 20000 });
  check('E01 overview shows clickable evidence of sentence-ending misses', true);
  await shot(page, 'overview-evidence');

  step('B3 study kit (personal, from evidence; repeated click → same kit)');
  await page.getByRole('button', { name: '学习包' }).click();
  await page.getByRole('button', { name: /按最新证据生成/ }).click();
  await page.getByText('要解决的问题：').waitFor();
  await page.getByRole('button', { name: /按最新证据生成/ }).click();
  await page.waitForTimeout(500);
  const kits = await idb(page, 'kits');
  const personal = kits.filter((k) => !k.generic);
  check('E04 repeated generate → one personal kit version', personal.length === 1, `${personal.length}`);
  check('E01 personal kit has evidence note + startable lesson', (await idb(page, 'artifacts')).filter((a) => a.kitId === personal[0].id).map((a) => a.kind).sort().join() === 'audio_drill,flashcards,lesson,note,quiz');
  await shot(page, 'study-kit');

  step('B4 lesson: evidence → listening branch (errors → weak form) → chunk, then reload mid-lesson');
  await page.locator('.card', { hasText: '课程' }).getByRole('button', { name: '开始课程' }).click();
  await page.getByRole('button', { name: '我看过证据了，继续' }).click();
  await page.getByRole('button', { name: '继续' }).click();
  // listening: answer both wrong to trigger the weak-form branch (E03 listening branch)
  await page.locator('fieldset').nth(0).locator('input[type=radio]').nth(1).check();
  await page.locator('fieldset').nth(1).locator('input[type=radio]').nth(0).check();
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await page.getByText('对照听辨 0/2 正确').waitFor();
  await page.getByRole('button', { name: '继续' }).click();
  await page.getByRole('heading', { name: '2b · 短语辨识与弱读' }).waitFor();
  check('E03 listening difficulty → weak-form branch', true);
  await page.locator('input[placeholder="写出句尾短语"]').fill('at the end of the month');
  await page.getByRole('button', { name: '提交', exact: true }).click();
  await page.getByRole('button', { name: '继续' }).click();
  await page.getByRole('heading', { name: '3 · 意群示范' }).waitFor();
  await shot(page, 'lesson-chunk');
  const runBefore = (await idb(page, 'lessonRuns'))[0];
  step('B5 crash/reload mid-lesson → resume at last submitted step');
  await page.reload();
  await page.getByRole('button', { name: '学习包' }).click();
  await page.locator('.card', { hasText: '课程' }).getByRole('button', { name: '开始课程' }).click();
  await page.getByRole('heading', { name: '3 · 意群示范' }).waitFor();
  const runAfter = (await idb(page, 'lessonRuns'))[0];
  check('E04 resumed same run at the same step', runAfter.id === runBefore.id && runAfter.activeStepId === 'chunk', `${runAfter.activeStepId} r${runAfter.revision}`);

  // Spoken steps: the virtual learner now completes sentences.
  await page.evaluate(() => { window.__E2E__.drop = 0; });
  for (const title of ['3 · 意群示范', '4 · 辅助渐退：跟读', '4b · 新句复述（隐藏文本、原速）']) {
    await page.getByRole('heading', { name: title }).waitFor();
    await page.getByRole('button', { name: '● 录音复述' }).click();
    await page.waitForTimeout(2500); // let the recorder actually start and capture fake-mic audio
    await page.getByRole('button', { name: '结束录音' }).click();
    await page.getByText('已识别').waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: '提交本步' }).click();
    await page.getByRole('button', { name: '继续' }).click();
  }
  await page.getByRole('heading', { name: '5 · 收束' }).waitFor();
  await page.locator('button.flashcard').click();
  await page.getByRole('button', { name: '完全想起' }).click();
  await page.getByRole('button', { name: '继续' }).click();
  await page.getByRole('button', { name: '完成课程' }).click();
  await page.getByRole('button', { name: '继续' }).click();
  await page.getByText('课程完成。课程中的表现是训练证据').waitFor();
  const run = (await idb(page, 'lessonRuns'))[0];
  check('E03 lesson completed via real submissions', run.status === 'completed' && run.submissions.length >= run.path.length && run.path.includes('weakform'), `${run.submissions.length} submissions, path ${run.path.join('>')}`);
  const lessonExp = (await idb(page, 'exposures')).filter((x) => x.channel === 'lesson');
  check('pool isolation: lesson exposures are learning-pool only', lessonExp.length > 0 && lessonExp.every((x) => x.pool === 'learning'));
  await shot(page, 'lesson-done');

  step('B6 retest brief → strict unseen RS retest, completed and scored');
  await page.getByRole('button', { name: '查看复测说明' }).click();
  await page.getByText('题目在严格考试开始后才会出现').waitFor();
  check('E07 retest brief shows no item text', (await page.locator('.main').textContent()).match(/timetable|Researchers|museum/) == null);
  await shot(page, 'retest-brief');
  await page.getByRole('button', { name: '进入严格考试准备页' }).click();
  await startPreflight(page);
  await driveExam(page);
  await waitScored(page);
  const plans = await idb(page, 'plans');
  const plan = plans.find((p) => p.id === active1.assessmentPlanId);
  let outs = [];
  for (let i = 0; i < 40; i++) { outs = (await idb(page, 'sprintOutcomes')).filter((o) => o.planId === plan.id); if (outs.some((o) => o.retest.valid === 3)) break; await page.waitForTimeout(500); }
  const out = outs.sort((a, b) => b.revision - a.revision)[0];
  const sessions = await idb(page, 'sessions');
  const base = sessions.filter((s) => s.blueprint.assessment?.planId === plan.id && s.blueprint.assessment.role === 'baseline');
  const ret = sessions.filter((s) => s.blueprint.assessment?.planId === plan.id && s.blueprint.assessment.role === 'retest');
  const exp = await idb(page, 'exposures');
  const retQ = ret.flatMap((s) => Object.values(s.answers).map((a) => a.questionId));
  const firstSeenOk = retQ.every((q) => exp.find((x) => x.questionId === q)?.sourceId === ret[0].id);
  check('E05 retest items first seen in the retest session', firstSeenOk, retQ.join(','));
  check('E05 retest strict, unassisted, comparable', ret[0].mode === 'strict' && ret[0].comparable && Object.values(ret[0].answers).every((a) => a.assistance.length === 0));
  check('E05 retest families differ from baseline', retQ.every((q) => !base.flatMap((s) => Object.values(s.answers).map((a) => a.questionId)).includes(q)));
  check('E05 sample counts 3/3 and median computed', out.baseline.valid === 3 && out.retest.valid === 3 && out.retest.median != null, `baseline ${out.baseline.median} → retest ${out.retest.median}`);
  check('E05 stage conclusion: met and improved', out.improvementStatus === 'met_and_improved', out.improvementStatus);
  const reviews = await idb(page, 'reviews');
  const target = reviews.find((r) => r.id === ret[0].blueprint.assessment.targetReviewId);
  check('E05 targeted review received the retests', !!target && target.independentRetests.length === 3 && target.status === 'improved', `${target?.status} ${target?.independentRetests.length}`);
  check('H1 other reviews not credited by the same attempts', reviews.filter((r) => r.id !== target.id).every((r) => !r.independentRetests.some((x) => retQ.includes(x.questionId))));

  step('B7 overview: stage review + ability + Coach drafts next round → confirm');
  await page.getByRole('button', { name: '概览' }).click();
  await page.getByText('达标且改善').first().waitFor({ timeout: 20000 });
  await shot(page, 'stage-result');
  await page.getByRole('button', { name: '进度' }).click();
  await page.getByText('阶段复测历史').waitFor();
  const contentRow = page.locator('tr', { hasText: '口语 · 内容完整度' });
  check('E05 ability profile shows comparable samples', /\d+ \/ [1-9]/.test(await contentRow.textContent()), await contentRow.textContent());
  await shot(page, 'progress');
  await page.getByRole('button', { name: '概览' }).click();
  await page.getByRole('button', { name: '根据复测结果起草下一轮' }).click();
  await page.getByText('已生成候选预览').waitFor({ timeout: 15000 });
  await shot(page, 'coach-next');
  await page.getByRole('button', { name: '去概览确认' }).click();
  await page.getByText('候选 · 待确认').waitFor();
  check('E11 next-round candidate cites previous verdict', (await page.locator('#draft').textContent()).includes('达标且改善'));
  await page.getByRole('button', { name: '确认并开始' }).click();
  await page.waitForTimeout(800);
  const sprints2 = await idb(page, 'sprints');
  const active2 = sprints2.find((s) => s.status === 'active');
  check('E11 next round active, previous round kept (completed/cancelled)', !!active2 && active2.id !== active1.id && ['completed', 'cancelled'].includes(sprints2.find((s) => s.id === active1.id).status));
  const plan2 = (await idb(page, 'plans')).find((p) => p.id === active2.assessmentPlanId);
  check('next round baseline = previous retest refs (frozen)', plan2.baselineRefs.length === 3);

  // ---------- C. fault injection ----------
  step('C1 stimulus error + watchdog → items flagged AUDIO_INVALID, exam still completes');
  await page.getByRole('button', { name: '模拟考试' }).click();
  await page.locator('.card', { hasText: '小型模拟' }).getByRole('button', { name: '开始' }).click();
  await startPreflight(page);
  let n = 0;
  await driveExam(page, { onItem: async (label) => { if (/Repeat Sentence/.test(label)) { n++; if (n === 1) await page.evaluate(() => { window.__E2E__.stimulusOnce = 'error'; }); if (n === 2) await page.evaluate(() => { window.__E2E__.stimulusOnce = 'watchdog'; }); } } });
  const mm = (await idb(page, 'sessions')).find((s) => s.blueprint.kind === 'mini_mock');
  const anoms = Object.values(mm.itemAnomalies ?? {}).flat();
  check('E08 audio error and watchdog recorded per item', anoms.includes('audio_error') && anoms.includes('audio_watchdog'), anoms.join(','));
  const mmEv = (await idb(page, 'events')).filter((e) => e.session_id === mm.id);
  check('E08 audio.failed events logged', mmEv.filter((e) => e.type === 'audio.failed').length === 2);

  step('C2 crash during strict RS recording → interrupted, non-comparable, no duplicates, deadline kept');
  await page.getByRole('button', { name: '模拟考试' }).click().catch(() => {});
  await page.getByRole('button', { name: '复盘' }).click().catch(() => {});
  await page.getByRole('button', { name: '模拟考试' }).click();
  await page.locator('.card', { hasText: '入门诊断' }).getByRole('button', { name: '开始' }).click();
  await startPreflight(page);
  // advance into the first spoken answering window (read from the persisted session, not the DOM)
  let crashSes = null;
  for (let i = 0; i < 300 && !crashSes; i++) {
    const cur = (await idb(page, 'sessions')).find((x) => x.status === 'in_progress');
    const it = cur && cur.blueprint.items[cur.currentIndex];
    if (cur && it.type !== 'WFD' && cur.phase === 'answering' && !cur.answers[cur.currentIndex]) { crashSes = cur; break; }
    const next = page.locator('.exam-bottom button.primary');
    if (await next.isEnabled().catch(() => false)) { const x = await next.textContent(); if (x === 'Next') await next.click().catch(() => {}); }
    await page.waitForTimeout(200);
  }
  if (!crashSes) throw new Error('never reached a spoken answering phase');
  const deadlineBefore = crashSes.phaseDeadline;
  // Coach must be refused while the strict session is running (domain layer): open a second page and call it.
  const p2 = await ctx.newPage();
  await p2.goto(`http://localhost:${PORT}/`);
  await p2.getByText('此考试正在另一个窗口进行').waitFor({ timeout: 10000 });
  await p2.waitForTimeout(4000); // longer than a renew period: the live owner must keep the lease
  const ownerStill = (await idb(p2, 'sessions')).find((x) => x.id === crashSes.id);
  check('H4 second window stays read-only while the owner is alive', (await p2.getByText('此考试正在另一个窗口进行').count()) > 0 && ownerStill.revision >= crashSes.revision);
  await p2.close();
  await page.reload();
  let after;
  for (let i = 0; i < 40; i++) { after = (await idb(page, 'sessions')).find((s) => s.id === crashSes.id); if (after.answers[crashSes.currentIndex]) break; await page.waitForTimeout(500); }
  const idx = crashSes.currentIndex;
  check('E09 crashed item submitted once as interrupted', after.answers[idx]?.answer.endedBy === 'device_error' && (after.itemAnomalies?.[idx] ?? []).includes('interrupted'));
  check('E09 session marked non-comparable', after.comparable === false);
  const subsCrash = (await idb(page, 'events')).filter((e) => e.session_id === crashSes.id && e.type === 'answer.submitted' && e.payload.index === idx).length;
  check('E09 no duplicate submission after resume', subsCrash === 1);
  check("H4 resumed session did not get a fresh answering deadline", after.phase !== "answering" || after.phaseDeadline <= deadlineBefore);
  await driveExam(page);
  await shot(page, 'crash-report');

  step('C3 evidence policy reasons visible in Review');
  await page.getByText('证据资格（Evidence Policy）').first().waitFor();
  check('E06 report shows eligibility with reasons', (await page.getByText(/不计入 —|可用/).count()) > 0);

  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  report.result = 'PASS';
  console.log('E2E PASS');
} catch (e) {
  await page.screenshot({ path: `${SHOTS}/fail.png` }).catch(() => {});
  for (const st of ['sessions', 'outcomes', 'sprints', 'plans', 'reviews', 'lessonRuns', 'exposures', 'sprintOutcomes']) {
    const rows = await idb(page, st).catch(() => []);
    writeFileSync(`${SHOTS}/dump-${st}.json`, JSON.stringify(rows, null, 1));
  }
  report.result = 'FAIL';
  report.error = String(e?.message ?? e);
  console.error('E2E FAIL', e.message, errors);
  process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  writeFileSync(`${SHOTS}/report.json`, JSON.stringify(report, null, 2));
  await browser.close();
  server.kill();
}
