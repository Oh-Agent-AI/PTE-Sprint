import type { SkillId } from '../exams/pte-academic/spec';

export type VerificationStatus = 'verified' | 'partial' | 'failed' | 'pending';
export type Confidence = 'high' | 'medium' | 'low';

export interface Metric {
  key: string;
  label: string;
  value: number | null;
  unit: string;          // e.g. 'ratio', 'words', 'ms', 'count'
  /** Value is a practice metric, never an official PTE score. */
  note?: string;
}

export interface ErrorPattern {
  code:
    | 'missed_function_word'
    | 'missed_content_word'
    | 'misspelling'
    | 'word_substitution'
    | 'extra_words'
    | 'no_response'
    | 'late_start'
    | 'long_pauses'
    | 'incomplete_response'
    | 'transcript_unavailable';
  skill: SkillId;
  /** Observable fact. */
  fact: string;
  /** Detail words (e.g. which words were missed). */
  words?: string[];
}

/**
 * Versioned scoring record (PRD §9 VerifiedLearningOutcome).
 * Never overwritten; re-scoring creates a new record with a higher `revision`.
 */
export interface VerifiedOutcome {
  id: string;
  attempt_id: string;
  session_id: string;
  question_id: string;
  item_type: string;
  revision: number;
  evidence_refs: string[];
  metrics: Metric[];
  /** Practice score 0–1 on the item's own rubric; null when not evaluable. Not a PTE 10–90 score. */
  practice_score: number | null;
  rubric_version: string;
  evaluator_version: string;
  confidence: Confidence;
  verification_status: VerificationStatus;
  invalid_reason: string | null;
  errors: ErrorPattern[];
  alignment?: import('./content').ContentOp[];
  created_at: number;
}
