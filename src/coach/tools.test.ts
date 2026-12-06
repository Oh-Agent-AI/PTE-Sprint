import { describe, expect, it } from 'vitest';
import { CoachExecutor, redactAssessment, type CoachContext } from './tools';
import type { CommandReceipt } from '../storage/db';

function ctx(strict = false) {
  const receipts = new Map<string, CommandReceipt>();
  let now = 0;
  const c: CoachContext & { setStrict(v: boolean): void; tick(ms: number): void } = {
    strictExamActive: () => strict, now: () => now, ownerId: 'u', workspaceId: 'w',
    persistReceipt: async (r) => { if (!receipts.has(r.id)) receipts.set(r.id, r); return receipts.get(r.id)!; },
    getReceipt: async (id) => receipts.get(id),
    setStrict(v) { strict = v; }, tick(ms) { now += ms; },
  };
  return c;
}
const impls = { create_study_note: async () => ({ status: 'available' as const, resultRef: 'note1', data: { id: 'note1' } }), apply_sprint_update: async () => ({ status: 'available' as const, resultRef: 'sp2' }) };

describe('Coach executor (M2 §06, E07)', () => {
  it('refuses to open and to call during a strict exam', async () => {
    const c = ctx(true);
    const ex = new CoachExecutor(c, impls);
    expect(ex.open({ page: 'exam', evidenceIds: [] }, ['create_study_note'])).toEqual({ refused: 'STRICT_EXAM_ACTIVE' });
    c.setStrict(false);
    ex.open({ page: 'lesson', evidenceIds: [] }, ['create_study_note']);
    c.setStrict(true);
    const r = await ex.call({ tool: 'create_study_note', requestId: 'q1', args: {} });
    expect(r.error).toBe('STRICT_EXAM_ACTIVE');
  });
  it('saved only with a persisted receipt; replay returns the same receipt', async () => {
    const c = ctx();
    const ex = new CoachExecutor(c, impls);
    ex.open({ page: 'kit', evidenceIds: [] }, ['create_study_note']);
    const a = await ex.call({ tool: 'create_study_note', requestId: 'q1', args: {} });
    expect(a.status).toBe('saved');
    const b = await ex.call({ tool: 'create_study_note', requestId: 'q1', args: {} });
    expect(b.receipt).toEqual(a.receipt);
    expect(ex.current()!.used).toBe(1);
  });
  it('model cannot apply a sprint; client needs a one-time confirmation token', async () => {
    const c = ctx();
    const ex = new CoachExecutor(c, impls);
    ex.open({ page: 'today', evidenceIds: [] }, ['propose_next_sprint', 'apply_sprint_update']);
    expect((await ex.call({ tool: 'apply_sprint_update', requestId: 'a1', args: {} }, { fromModel: true })).error).toBe('MODEL_CANNOT_APPLY');
    expect((await ex.call({ tool: 'apply_sprint_update', requestId: 'a2', args: {} })).error).toBe('CONFIRMATION_REQUIRED');
    const t = ex.issueConfirmToken('h');
    expect((await ex.call({ tool: 'apply_sprint_update', requestId: 'a3', args: {}, confirmToken: t })).status).toBe('saved');
    expect((await ex.call({ tool: 'apply_sprint_update', requestId: 'a4', args: {}, confirmToken: t })).error).toBe('CONFIRMATION_REQUIRED');
  });
  it('revoked, expired, ungranted and over-budget calls are refused with reasons', async () => {
    const c = ctx();
    const ex = new CoachExecutor(c, impls);
    ex.open({ page: 'kit', evidenceIds: [] }, ['create_study_note'], { budget: 1, ttlMs: 1000 });
    expect((await ex.call({ tool: 'create_quiz', requestId: 'x1', args: {} })).error).toBe('TOOL_NOT_GRANTED');
    await ex.call({ tool: 'create_study_note', requestId: 'x2', args: {} });
    expect((await ex.call({ tool: 'create_study_note', requestId: 'x3', args: {} })).error).toBe('BUDGET_EXCEEDED');
    c.tick(2000);
    expect((await ex.call({ tool: 'create_study_note', requestId: 'x4', args: {} })).error).toBe('GRANT_EXPIRED');
    ex.open({ page: 'kit', evidenceIds: [] }, ['create_study_note']);
    ex.revoke();
    expect((await ex.call({ tool: 'create_study_note', requestId: 'x5', args: {} })).status).toBe('cancelled');
  });
  it('assessment item content is redacted from tool results', () => {
    const row = redactAssessment({ questionId: 'rs-013', text: 'secret', value: 0.5 }, (q) => q.startsWith('rs-'));
    expect(row).toEqual({ questionId: 'rs-013', text: '[reserved]', value: 0.5 });
  });
});
