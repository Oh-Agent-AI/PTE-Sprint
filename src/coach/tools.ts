/**
 * AI Coach controlled tools (M2 §06). In-process typed registry + executor.
 *
 * - The model (optional, pluggable) only composes language and candidate plans; the executor authorises, validates,
 *   performs the domain write and returns a persisted receipt. Default model = deterministic local composer, so the
 *   Coach works offline and on timeout (fixed teaching branch).
 * - A run gets a minimal grant: owner, scope (page + evidence ids), tool list, call budget, expiry. Revoking or
 *   switching page / workspace / exam state cancels the run.
 * - During a strict exam every Coach tool is refused at this layer (not just hidden in the UI).
 * - `apply_sprint_update` is not callable by the model: it requires a client confirmation token.
 * - Reserved assessment items (texts, answers, transcripts) never enter tool results.
 */
import { newId } from '../exam-core/ids';
import type { CommandReceipt } from '../storage/db';

export type ToolName =
  | 'get_exam_goal' | 'get_sprint_state' | 'get_learner_profile'
  | 'get_attempt_evidence' | 'open_evidence' | 'explain_error' | 'diagnose_skill'
  | 'create_study_note' | 'create_flashcards' | 'create_quiz' | 'create_audio_drill'
  | 'create_lesson' | 'show_learning_activity' | 'evaluate_activity'
  | 'start_retest' | 'propose_next_sprint' | 'propose_sprint_update' | 'apply_sprint_update' | 'get_verified_outcome';

export const MODEL_CALLABLE: readonly ToolName[] = [
  'get_exam_goal', 'get_sprint_state', 'get_learner_profile', 'get_attempt_evidence', 'open_evidence', 'explain_error', 'diagnose_skill',
  'create_study_note', 'create_flashcards', 'create_quiz', 'create_audio_drill', 'create_lesson', 'show_learning_activity', 'evaluate_activity',
  'start_retest', 'propose_next_sprint', 'propose_sprint_update', 'get_verified_outcome',
];
/** Teaching tools are refused whenever a strict exam is running. Reads are refused too (no Coach during strict). */
export const ALL_TOOLS: readonly ToolName[] = [...MODEL_CALLABLE, 'apply_sprint_update'];

export type CardStatus = 'preparing' | 'available' | 'partial' | 'failed' | 'cancelled' | 'saved';
export const CARD_ZH: Record<CardStatus, string> = { preparing: '准备中', available: '可用', partial: '部分生成', failed: '失败', cancelled: '已取消', saved: '已保存' };

export interface CoachGrant {
  runId: string;
  ownerId: string;
  workspaceId: string;
  scope: { page: string; evidenceIds: string[] };
  grantedTools: ToolName[];
  budget: number;
  used: number;
  expiresAt: number;
  revoked: boolean;
}

export interface CoachContext {
  /** True while any strict exam session is in progress (checked on every call). */
  strictExamActive(): boolean;
  now(): number;
  ownerId: string;
  workspaceId: string;
  persistReceipt(r: CommandReceipt): Promise<CommandReceipt>;
  getReceipt(id: string): Promise<CommandReceipt | undefined>;
}

export interface ToolCall { tool: ToolName; requestId: string; args: Record<string, unknown>; confirmToken?: string }
export interface ToolResult<T = unknown> { status: CardStatus; receipt: CommandReceipt; data?: T; error?: string }

export type ToolImpl = (args: Record<string, unknown>, grant: CoachGrant) => Promise<{ status: CardStatus; data?: unknown; resultRef?: string | null; aggregateId?: string; newRevision?: number | null }>;

export class CoachExecutor {
  private grant: CoachGrant | null = null;
  constructor(private ctx: CoachContext, private impls: Partial<Record<ToolName, ToolImpl>>, private confirmTokens = new Set<string>()) {}

  /** Issue a minimal grant for one learning session. */
  open(scope: CoachGrant['scope'], tools: ToolName[], opts: { budget?: number; ttlMs?: number } = {}): CoachGrant | { refused: string } {
    if (this.ctx.strictExamActive()) return { refused: 'STRICT_EXAM_ACTIVE' };
    this.grant = {
      runId: newId('crun'), ownerId: this.ctx.ownerId, workspaceId: this.ctx.workspaceId, scope,
      grantedTools: tools.filter((t) => t !== 'apply_sprint_update'), budget: opts.budget ?? 20, used: 0,
      expiresAt: this.ctx.now() + (opts.ttlMs ?? 30 * 60_000), revoked: false,
    };
    return this.grant;
  }
  revoke() { if (this.grant) this.grant.revoked = true; }
  current() { return this.grant; }

  /** Client-side trusted confirmation token (from the learner pressing "确认"). Never handed to the model. */
  issueConfirmToken(candidateHash: string): string { const t = `cfm_${candidateHash}_${newId('t')}`; this.confirmTokens.add(t); return t; }

  async call(c: ToolCall, opts: { fromModel?: boolean } = {}): Promise<ToolResult> {
    const replay = await this.ctx.getReceipt(c.requestId);
    if (replay) return { status: replay.status === 'ok' ? 'saved' : 'failed', receipt: replay, error: replay.reasonCode ?? undefined };
    const reject = async (reasonCode: string): Promise<ToolResult> => {
      const receipt = await this.ctx.persistReceipt({ id: c.requestId, command: c.tool, aggregateId: this.grant?.runId ?? 'none', newRevision: null, status: 'rejected', reasonCode, resultRef: null, at: this.ctx.now() });
      return { status: reasonCode === 'CANCELLED' ? 'cancelled' : 'failed', receipt, error: reasonCode };
    };
    if (this.ctx.strictExamActive()) return reject('STRICT_EXAM_ACTIVE');
    const g = this.grant;
    if (!g) return reject('NO_GRANT');
    if (g.revoked) return reject('CANCELLED');
    if (this.ctx.now() > g.expiresAt) return reject('GRANT_EXPIRED');
    if (g.ownerId !== this.ctx.ownerId || g.workspaceId !== this.ctx.workspaceId) return reject('SCOPE_MISMATCH');
    if (c.tool === 'apply_sprint_update') {
      if (opts.fromModel) return reject('MODEL_CANNOT_APPLY');
      if (!c.confirmToken || !this.confirmTokens.has(c.confirmToken)) return reject('CONFIRMATION_REQUIRED');
      this.confirmTokens.delete(c.confirmToken);
    } else if (!g.grantedTools.includes(c.tool)) return reject('TOOL_NOT_GRANTED');
    if (g.used >= g.budget) return reject('BUDGET_EXCEEDED');
    const impl = this.impls[c.tool];
    if (!impl) return reject('NOT_IMPLEMENTED');
    g.used++;
    try {
      const r = await impl(c.args, g);
      // Only a persisted receipt turns the card into "已保存".
      const receipt = await this.ctx.persistReceipt({ id: c.requestId, command: c.tool, aggregateId: r.aggregateId ?? g.runId, newRevision: r.newRevision ?? null, status: r.status === 'failed' ? 'rejected' : 'ok', reasonCode: r.status === 'failed' ? 'TOOL_FAILED' : null, resultRef: r.resultRef ?? null, at: this.ctx.now() });
      return { status: receipt.status === 'ok' && r.status === 'available' && r.resultRef ? 'saved' : r.status, receipt, data: r.data };
    } catch (e) {
      return reject(`TOOL_ERROR:${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`);
    }
  }
}

/** Strip anything an assessment item could leak through (text, transcript) from a tool result. */
export function redactAssessment<T extends Record<string, unknown>>(row: T, isAssessmentItem: (qid: string) => boolean): T {
  const qid = row.questionId as string | undefined;
  if (!qid || !isAssessmentItem(qid)) return row;
  const out: Record<string, unknown> = { ...row };
  for (const k of ['text', 'reference', 'transcript', 'answer', 'alignment', 'missed']) if (k in out) out[k] = '[reserved]';
  return out as T;
}
