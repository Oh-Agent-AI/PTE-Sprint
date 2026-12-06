/**
 * Personal Study Kit (M2 §05). Pure generation from an evidence snapshot with fixed templates
 * (generator `kit-template-rs-v1`; an optional model can only propose candidates through the Coach tools).
 *
 * lock evidence snapshot + generator version → choose skill/activities → validate (structure, evidence access,
 * English content, learning pool only) → save each artifact → publish. The kit id is derived from the snapshot,
 * so clicking "generate" twice yields the same kit (same version).
 */
import { fnv1a, stableStringify } from '../content/hash';
import { findQuestion, getQuestion } from '../exams/pte-academic/bank';
import type { SkillEvidence } from '../evidence/policy';
import type { VerifiedOutcome } from '../assessment/types';
import { rsChunkCourse, RS_COURSE_ID } from './rsCourse';
import { validateDefinition, type LessonDefinition } from './lesson';

export const KIT_GENERATOR_VERSION = 'kit-template-rs-v1';

export type KitStatus = 'draft' | 'generating' | 'partial' | 'ready' | 'failed' | 'archived';
export type ArtifactKind = 'note' | 'flashcards' | 'audio_drill' | 'quiz' | 'lesson';

export interface StudyArtifact {
  id: string;
  kitId: string;
  kind: ArtifactKind;
  title: string;
  generatorVersion: string;
  templateVersion: string;
  sourceRefs: string[];          // evidence ids / attempt ids
  reviewStatus: 'auto_validated' | 'generic';
  scope: 'private';
  status: 'ready' | 'failed';
  body: Record<string, unknown>;
  /** Learner's private annotation (never edits the generated body). */
  annotation?: string;
  createdAt: number;
}

export interface StudyKit {
  id: string;
  ownerId: string;
  sprintId: string | null;
  sourceEvidenceIds: string[];
  targetSkillIds: string[];
  objectives: string[];
  assessmentPlanId: string | null;
  version: number;
  revision: number;
  status: KitStatus;
  artifactIds: string[];
  generic: boolean;
  /** Observed fact the kit addresses (one problem), with its evidence. */
  observation: string;
  confidenceNote: string;
  estimatedMinutes: number;
  generatorVersion: string;
  snapshotHash: string;
  failed: { kind: ArtifactKind; reason: string }[];
  createdAt: number;
}

export interface KitEvidence {
  /** RS diagnosis-eligible content evidence, most recent last. */
  rs: SkillEvidence[];
  /** Outcomes for those attempts (to read missed words / alignment). */
  outcomes: Map<string, VerifiedOutcome>;
}

/** Observation over recent RS attempts: how many missed words in the final third of the reference. */
export function rsEndingObservation(ev: KitEvidence): { attempts: number; endingMisses: number; refs: string[]; lowTrust: number; examples: { questionId: string; missed: string[] }[] } {
  const recent = ev.rs.slice(-3);
  let endingMisses = 0, lowTrust = 0;
  const examples: { questionId: string; missed: string[] }[] = [];
  for (const e of recent) {
    const o = ev.outcomes.get(e.attemptId);
    if (!o?.alignment) { lowTrust++; continue; }
    if (e.confidence === 'low') lowTrust++;
    const refOps = o.alignment.filter((x) => x.op !== 'ins');
    const tail = refOps.slice(Math.floor(refOps.length * 2 / 3));
    const missed = tail.filter((x) => x.op === 'del' || x.op === 'sub').map((x) => ('ref' in x ? x.ref : ''));
    if (missed.length >= 2) { endingMisses++; examples.push({ questionId: e.questionId, missed }); }
  }
  return { attempts: recent.length, endingMisses, refs: recent.map((e) => e.id), lowTrust, examples };
}

export interface GenerateInput { ownerId: string; sprintId: string | null; assessmentPlanId: string | null; evidence: KitEvidence; now: number; minutes?: number }

export function generateKit(input: GenerateInput): { kit: StudyKit; artifacts: StudyArtifact[]; lesson: LessonDefinition } {
  const obs = rsEndingObservation(input.evidence);
  const personal = obs.attempts >= 1 && obs.endingMisses >= 1;
  const generic = !personal;
  const snapshot = { g: KIT_GENERATOR_VERSION, o: input.ownerId, s: input.sprintId, p: input.assessmentPlanId, refs: obs.refs, generic };
  const snapshotHash = fnv1a(stableStringify(snapshot));
  const kitId = `kit_${snapshotHash}`;
  const lesson = rsChunkCourse({ generic, minutes: input.minutes });
  const observation = personal
    ? `最近 ${obs.attempts} 道 RS 中，有 ${obs.endingMisses} 道遗漏了句尾意群（转录观察）。`
    : obs.attempts === 0 ? '还没有可用的 RS 作答证据（观察不足）。以下为通用练习。' : `最近 ${obs.attempts} 道 RS 未观察到稳定的句尾遗漏。以下为通用练习。`;
  const confidenceNote = obs.lowTrust ? `其中 ${obs.lowTrust} 道识别可靠性偏低，建议先确认（回放或补录）。` : personal ? '依据自动转录，可能存在识别误差；“遗漏”是观察，不等于原因。' : '';
  const art = (kind: ArtifactKind, title: string, body: Record<string, unknown>): StudyArtifact => ({
    id: `${kitId}:${kind}`, kitId, kind, title, generatorVersion: KIT_GENERATOR_VERSION, templateVersion: `${kind}-v1`, sourceRefs: obs.refs,
    reviewStatus: generic ? 'generic' : 'auto_validated', scope: 'private', status: 'ready', body, createdAt: input.now,
  });
  const ex = obs.examples[0];
  const artifacts: StudyArtifact[] = [
    art('note', personal ? '笔记 · 句尾意群容易丢' : '笔记 · 长句复述的意群策略', {
      observation, strategy: '把长句切成 3 个意群（主语 / 谓语 / 句尾短语），每段抓 1 个实词；句尾的介词短语当作一个整体记。',
      example: getQuestion('lrs-001').text, exampleChunks: ['The research results', 'will be published', 'at the end of the semester'],
      evidence: ex ? { questionId: ex.questionId, missed: ex.missed } : null,
    }),
    art('flashcards', '闪卡 · 句尾短语', { cards: [
      { front: 'at the ___ of the semester（学期末）', back: 'at the end of the semester' },
      { front: 'handed ___ at the end of the month', back: 'handed in at the end of the month' },
      { front: '复述长句时，句尾意群怎么记？', back: '切 3 段、抓实词、句尾短语整体记。' },
    ], intervalDays: [1, 3, 7] }),
    art('audio_drill', '音频练习 · 对照听辨', { itemIds: ['lrs-001', 'lrs-002'], prompt: 'Which ending did you hear?' }),
    art('quiz', '小测 · 意群切分', { question: 'Where is the best chunk break? "The lab reports must be handed in | at the end of the month"', options: ['after "reports"', 'after "in"', 'after "end"'], answer: 1 }),
    art('lesson', lesson.title, { definitionId: lesson.id, version: lesson.version, minutes: lesson.targetMinutes }),
  ];
  const failed: StudyKit['failed'] = [];
  // Validation gate: learning-pool content only, every step registered, English drill content present.
  const problems = validateDefinition(lesson, (id) => findQuestion(id)?.pool === 'learning');
  for (const a of artifacts) for (const id of ((a.body.itemIds as string[]) ?? [])) if (findQuestion(id)?.pool !== 'learning') problems.push(`${a.kind}: ${id} not learning pool`);
  const ok = artifacts.filter((a) => !(a.kind === 'lesson' && problems.length));
  if (problems.length) failed.push({ kind: 'lesson', reason: problems.join('; ') });
  const kit: StudyKit = {
    id: kitId, ownerId: input.ownerId, sprintId: input.sprintId, sourceEvidenceIds: obs.refs, targetSkillIds: ['speaking.content'],
    objectives: ['完整复述 12–16 词长句的句尾意群'], assessmentPlanId: input.assessmentPlanId, version: 1, revision: 0,
    status: failed.length ? (ok.length ? 'partial' : 'failed') : 'ready', artifactIds: ok.map((a) => a.id), generic,
    observation, confidenceNote, estimatedMinutes: lesson.targetMinutes, generatorVersion: KIT_GENERATOR_VERSION, snapshotHash, failed, createdAt: input.now,
  };
  return { kit, artifacts: ok, lesson };
}

/** Lesson definitions known locally (fixed templates). */
export function lessonDefinition(id: string): LessonDefinition | null {
  if (id === RS_COURSE_ID) return rsChunkCourse({ generic: false });
  if (id === `${RS_COURSE_ID}-generic`) return rsChunkCourse({ generic: true });
  return null;
}
