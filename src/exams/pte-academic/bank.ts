import type { ItemType, SkillId } from './spec';
import { fnv1a, jaccard, normTokens, textFingerprint } from '../../content/hash';

/**
 * Versioned, original practice content written for PTE Sprint. Not taken from any real exam.
 *
 * Two isolated pools (M2 §05/§08):
 *  - `assessment`: reserved for strict diagnostics, baselines and independent retests. Never served by the
 *    question bank, lessons, study kits or the Coach; never included in an ordinary export.
 *  - `learning`: lessons, study-kit drills and free practice. Can be replayed, slowed down and shown.
 *
 * Every item carries a stable family id (variants of one sentence share a family), a difficulty band,
 * a normalised text fingerprint and an asset hash (stimulus = system TTS of the text under TTS_ASSET_SPEC).
 * Exposure checks use family + fingerprint + token similarity, so re-numbered or re-punctuated copies
 * of an exposed item are not "unseen".
 */
export const BANK_VERSION = 'bank-2026.12-m2.1';
/** Stimulus asset spec: system speech synthesis, fixed rate. Changing it changes every asset hash. */
export const TTS_ASSET_SPEC = 'system-tts@rate0.95';

export type Pool = 'assessment' | 'learning';
/** Internal content review is done; independent (second-person) review is still required before public release. */
export type ReviewStatus = 'internal_reviewed' | 'draft' | 'withdrawn';

export interface QuestionVersion {
  id: string;
  type: ItemType;
  version: number;
  pool: Pool;
  familyId: string;
  difficulty: 1 | 2 | 3;
  /** Difficulty band used for comparability (e.g. RS by word count). */
  band: string;
  topic: string;
  text: string;
  wordCount: number;
  textHash: string;
  assetHash: string;
  skills: SkillId[];
  source: 'original';
  reviewStatus: ReviewStatus;
  /** Second-reviewer sign-off; pending until a human content reviewer approves (PRD §10 Question Factory). */
  independentReview: 'pending' | 'approved';
}

const SKILLS: Record<ItemType, SkillId[]> = {
  RA: ['speaking.content', 'speaking.fluency'],
  RS: ['listening.recall', 'speaking.content', 'speaking.fluency'],
  WFD: ['listening.recall', 'writing.spelling'],
};

/** RS comparability bands by reference length (M2 §09 example protocol: 12–16 words). */
export function bandFor(type: ItemType, words: number): string {
  if (type === 'RS') return words >= 12 && words <= 16 ? 'rs-12-16' : words < 12 ? 'rs-short' : 'rs-long';
  if (type === 'WFD') return words <= 8 ? 'wfd-short' : 'wfd-long';
  return words <= 30 ? 'ra-short' : 'ra-long';
}

function make(type: ItemType, pool: Pool, id: string, difficulty: 1 | 2 | 3, topic: string, text: string, familyId = `fam-${id}`): QuestionVersion {
  const wordCount = normTokens(text).length;
  return {
    id, type, version: 1, pool, familyId, difficulty, band: bandFor(type, wordCount), topic, text, wordCount,
    textHash: textFingerprint(text), assetHash: fnv1a(`${text}|${TTS_ASSET_SPEC}`),
    skills: SKILLS[type], source: 'original', reviewStatus: 'internal_reviewed', independentReview: 'pending',
  };
}
const ra = (id: string, d: 1 | 2 | 3, topic: string, text: string) => make('RA', 'assessment', id, d, topic, text);
const rs = (id: string, d: 1 | 2 | 3, topic: string, text: string) => make('RS', 'assessment', id, d, topic, text);
const wfd = (id: string, d: 1 | 2 | 3, topic: string, text: string) => make('WFD', 'assessment', id, d, topic, text);
const L = (type: ItemType, id: string, d: 1 | 2 | 3, topic: string, text: string, family?: string) => make(type, 'learning', id, d, topic, text, family);

export const QUESTION_BANK: QuestionVersion[] = [
  // ---- Assessment pool (reserved) ----
  ra('ra-001', 1, 'campus', 'The university library has extended its opening hours during the examination period. Students can now study in the quiet reading rooms until midnight, and additional staff will be available to help with research questions.'),
  ra('ra-002', 2, 'environment', 'Urban gardens are becoming increasingly popular in large cities. Apart from producing fresh vegetables, they encourage neighbours to cooperate, reduce the temperature of surrounding streets, and give children a practical way to learn about nature.'),
  ra('ra-003', 2, 'technology', 'Although electric vehicles produce no exhaust while driving, their overall environmental impact depends on how the electricity is generated and how the batteries are manufactured, transported and eventually recycled.'),
  ra('ra-004', 3, 'history', 'The invention of the printing press dramatically lowered the cost of books, which allowed ideas to travel faster than ever before and gradually transformed education, religion and political debate across the continent.'),
  ra('ra-005', 1, 'health', 'Regular physical activity does not have to be intense to be beneficial. A brisk thirty minute walk on most days of the week can improve heart health, lift your mood and help you sleep more deeply.'),
  ra('ra-006', 3, 'economics', 'When interest rates rise, borrowing becomes more expensive for both households and businesses. As a result, spending often slows, which can reduce inflation but may also increase the risk of unemployment.'),
  ra('ra-007', 2, 'science', 'Coral reefs cover less than one percent of the ocean floor, yet they support roughly a quarter of all marine species. Rising sea temperatures, however, are causing widespread bleaching events.'),
  ra('ra-008', 1, 'work', 'Many companies now offer flexible working arrangements. Employees who can choose when and where they work often report higher job satisfaction and are less likely to look for a new position.'),

  rs('rs-001', 1, 'campus', 'Please submit your assignment before the end of the week.'),
  rs('rs-002', 1, 'campus', 'The lecture has been moved to the main hall.'),
  rs('rs-003', 2, 'science', 'Most of the experiments were repeated at least three times.'),
  rs('rs-004', 2, 'campus', 'You can borrow up to ten books from the library at once.'),
  rs('rs-005', 2, 'work', 'The committee will announce its decision early next month.'),
  rs('rs-006', 3, 'economics', 'Rising housing costs have forced many young people to move further from the city.'),
  rs('rs-007', 1, 'campus', 'Remember to bring your student card to the exam.'),
  rs('rs-008', 3, 'science', 'The results suggest that the original hypothesis was only partly correct.'),
  rs('rs-009', 2, 'health', 'Students who sleep well tend to remember more of what they learn.'),
  rs('rs-010', 2, 'campus', 'The deadline for scholarship applications has been extended.'),
  rs('rs-011', 3, 'history', 'Historians have interpreted the same events in very different ways.'),
  rs('rs-012', 1, 'campus', 'The tutorial will start ten minutes later than usual.'),
  // M2: long-sentence RS band (12–16 words) for the RS baseline / retest protocol.
  rs('rs-013', 2, 'campus', 'The new timetable will be posted on the department website by Friday afternoon.'),
  rs('rs-014', 2, 'science', 'Researchers collected water samples from twelve different rivers during the dry season.'),
  rs('rs-015', 2, 'education', 'Most participants said the online workshop was more useful than the printed guide.'),
  rs('rs-016', 2, 'culture', 'The museum is offering free guided tours for local students throughout the summer holidays.'),
  rs('rs-017', 3, 'science', 'Before you leave the laboratory, make sure that all of the equipment has been switched off.'),
  rs('rs-018', 2, 'city', 'The city council plans to build a new cycling path along the bank of the river.'),
  rs('rs-019', 3, 'campus', 'Students who join the mentoring programme usually settle into university life much more quickly.'),
  rs('rs-020', 3, 'economics', 'The report recommends that small farms share machinery to reduce their operating costs.'),
  rs('rs-021', 2, 'campus', 'Please collect your graduation gown from the student office at least two days in advance.'),
  rs('rs-022', 2, 'events', 'A sudden change in the weather forced the organisers to move the concert indoors.'),
  rs('rs-023', 3, 'history', 'Many early photographs have faded because they were stored in damp and dark rooms.'),
  rs('rs-024', 3, 'education', 'The second half of the course focuses on writing clear and persuasive research proposals.'),

  wfd('wfd-001', 1, 'campus', 'The library will be closed on public holidays.'),
  wfd('wfd-002', 2, 'science', 'Scientists have developed a new method to measure air pollution.'),
  wfd('wfd-003', 1, 'campus', 'Students are encouraged to attend every seminar.'),
  wfd('wfd-004', 2, 'economics', 'The government introduced several policies to support small businesses.'),
  wfd('wfd-005', 3, 'environment', 'Renewable energy sources account for a growing share of electricity production.'),
  wfd('wfd-006', 2, 'campus', 'Detailed feedback on the essays will be available next week.'),
  wfd('wfd-007', 1, 'health', 'A balanced diet is essential for good health.'),
  wfd('wfd-008', 3, 'history', 'Ancient trade routes connected distant civilizations across the desert.'),
  wfd('wfd-009', 2, 'work', 'Most employees prefer to receive regular feedback from their managers.'),
  wfd('wfd-010', 2, 'technology', 'Online courses allow learners to study at their own pace.'),
  wfd('wfd-011', 3, 'science', 'The experiment produced results that contradicted previous assumptions.'),
  wfd('wfd-012', 1, 'campus', 'Please switch off your phone during the lecture.'),

  // ---- Learning pool (lessons, study kits, free practice) ----
  L('RS', 'lrs-001', 2, 'campus', 'The research results will be published at the end of the semester.', 'fam-lrs-semester'),
  L('RS', 'lrs-002', 2, 'campus', 'The research results will be published at the beginning of the semester.', 'fam-lrs-semester'),
  L('RS', 'lrs-003', 2, 'campus', 'The lab reports must be handed in at the end of the month.'),
  L('RS', 'lrs-004', 1, 'campus', 'Our group meeting will be held in the library after lunch.'),
  L('RS', 'lrs-005', 2, 'education', 'The final version of the essay should include a full list of references.'),
  L('RS', 'lrs-006', 1, 'campus', 'The bus to the north campus leaves every twenty minutes in the morning.'),
  L('RS', 'lrs-007', 2, 'education', 'Several students asked for more examples during the statistics tutorial.'),
  L('RS', 'lrs-008', 2, 'transport', 'The guest speaker will talk about the history of public transport.'),
  L('RS', 'lrs-009', 2, 'campus', 'You should check your email regularly for changes to the exam schedule.'),
  L('RS', 'lrs-010', 1, 'campus', 'The cafe on the ground floor closes earlier during the winter break.'),
  L('RA', 'lra-001', 1, 'community', 'Public libraries have changed a great deal over the past twenty years. Many now offer computer classes, quiet study spaces and community events, in addition to lending books.'),
  L('RA', 'lra-002', 2, 'education', 'Learning a second language can improve memory and concentration. Regular short practice sessions are usually more effective than occasional long ones.'),
  L('RA', 'lra-003', 3, 'science', 'Weather forecasts rely on large amounts of data collected from satellites, ocean buoys and ground stations, which is processed by powerful computers several times a day.'),
  L('WFD', 'lwfd-001', 1, 'campus', 'The seminar room is on the second floor.'),
  L('WFD', 'lwfd-002', 1, 'education', 'Please read the first two chapters before class.'),
  L('WFD', 'lwfd-003', 2, 'environment', 'Fresh water is a limited natural resource.'),
  L('WFD', 'lwfd-004', 1, 'work', 'The project team will meet again on Monday.'),
  L('WFD', 'lwfd-005', 2, 'education', 'Clear instructions help students complete tasks on time.'),
];

const BY_ID = new Map(QUESTION_BANK.map((q) => [q.id, q]));

export function getQuestion(id: string): QuestionVersion {
  const q = BY_ID.get(id);
  if (!q) throw new Error(`Unknown question ${id}`);
  return q;
}
export function findQuestion(id: string): QuestionVersion | undefined { return BY_ID.get(id); }

/** What the learner has already been exposed to, as seen by the picker. */
export interface ExposureIndex {
  questionIds: ReadonlySet<string>;
  familyIds: ReadonlySet<string>;
  textHashes: ReadonlySet<string>;
  /** Exposed texts, for near-duplicate detection. */
  texts: readonly string[];
}

export const NEAR_DUPLICATE_JACCARD = 0.7;

export function emptyExposure(): ExposureIndex {
  return { questionIds: new Set(), familyIds: new Set(), textHashes: new Set(), texts: [] };
}

export function exposureFromQuestions(qs: readonly QuestionVersion[]): ExposureIndex {
  return {
    questionIds: new Set(qs.map((q) => q.id)),
    familyIds: new Set(qs.map((q) => q.familyId)),
    textHashes: new Set(qs.map((q) => q.textHash)),
    texts: qs.map((q) => q.text),
  };
}

/** Why an item is not "first seen" for this learner, or null when it is unseen. */
export function seenReason(q: QuestionVersion, ex: ExposureIndex): 'SEEN_ITEM' | 'DUPLICATE_FAMILY' | null {
  if (ex.questionIds.has(q.id)) return 'SEEN_ITEM';
  if (ex.familyIds.has(q.familyId) || ex.textHashes.has(q.textHash)) return 'DUPLICATE_FAMILY';
  if (ex.texts.some((t) => jaccard(t, q.text) >= NEAR_DUPLICATE_JACCARD)) return 'DUPLICATE_FAMILY';
  return null;
}

export interface PickOpts {
  pool: Pool;
  band?: string;
  requireUnseen?: boolean;
  random?: () => number;
  /** Override for tests. */
  bank?: readonly QuestionVersion[];
}

/**
 * Pick `n` questions of a type from one pool, preferring ones the learner has never been exposed to.
 * With `requireUnseen`, only first-seen items (by id, family, fingerprint and near-duplicate text) are returned,
 * and no two picked items share a family.
 */
export function pickQuestions(type: ItemType, n: number, exposure: ExposureIndex, opts: PickOpts): { items: QuestionVersion[]; unseenOnly: boolean } {
  const rnd = opts.random ?? Math.random;
  const bank = opts.bank ?? QUESTION_BANK;
  const pool = bank.filter((q) => q.type === type && q.pool === opts.pool && q.reviewStatus === 'internal_reviewed' && (!opts.band || q.band === opts.band));
  const unseen = shuffle(pool.filter((q) => !seenReason(q, exposure)), rnd);
  const families = new Set<string>();
  const distinct = unseen.filter((q) => (families.has(q.familyId) ? false : (families.add(q.familyId), true)));
  if (opts.requireUnseen) return { items: distinct.slice(0, n), unseenOnly: true };
  const seenQs = shuffle(pool.filter((q) => seenReason(q, exposure)), rnd);
  const items = [...distinct, ...seenQs].slice(0, n);
  return { items, unseenOnly: items.every((q) => !seenReason(q, exposure)) };
}

/** Remaining first-seen items per type/band in the assessment pool (inventory monitoring, M2 §05). */
export function poolInventory(exposure: ExposureIndex, bank: readonly QuestionVersion[] = QUESTION_BANK): { type: ItemType; band: string; total: number; unseen: number }[] {
  const rows = new Map<string, { type: ItemType; band: string; total: number; unseen: number }>();
  for (const q of bank) {
    if (q.pool !== 'assessment') continue;
    const k = `${q.type}:${q.band}`;
    const r = rows.get(k) ?? { type: q.type, band: q.band, total: 0, unseen: 0 };
    r.total++;
    if (!seenReason(q, exposure)) r.unseen++;
    rows.set(k, r);
  }
  return [...rows.values()].sort((a, b) => a.type.localeCompare(b.type) || a.band.localeCompare(b.band));
}

/** Content checks run in CI (`npm run content:check`) and unit tests. Returns human-readable problems. */
export function validateBank(bank: readonly QuestionVersion[] = QUESTION_BANK): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const q of bank) {
    if (ids.has(q.id)) problems.push(`duplicate id ${q.id}`);
    ids.add(q.id);
    if (q.source !== 'original') problems.push(`${q.id}: source must be original`);
    if (!q.text.trim()) problems.push(`${q.id}: empty text`);
    if (q.textHash !== textFingerprint(q.text)) problems.push(`${q.id}: textHash mismatch`);
    if (q.assetHash !== fnv1a(`${q.text}|${TTS_ASSET_SPEC}`)) problems.push(`${q.id}: assetHash mismatch`);
    if (q.pool === 'assessment' && q.id.startsWith('l')) problems.push(`${q.id}: learning-style id in assessment pool`);
  }
  // Cross-pool isolation: no shared family, fingerprint or near-duplicate text between pools.
  const A = bank.filter((q) => q.pool === 'assessment');
  const Lr = bank.filter((q) => q.pool === 'learning');
  for (const l of Lr) for (const a of A) {
    if (l.familyId === a.familyId) problems.push(`family ${l.familyId} shared across pools (${l.id}, ${a.id})`);
    if (l.textHash === a.textHash) problems.push(`identical text across pools (${l.id}, ${a.id})`);
    else if (jaccard(l.text, a.text) >= NEAR_DUPLICATE_JACCARD) problems.push(`near-duplicate across pools (${l.id} ~ ${a.id})`);
  }
  // Within the assessment pool, distinct families must not be near-duplicates of each other.
  for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) {
    if (A[i].familyId !== A[j].familyId && jaccard(A[i].text, A[j].text) >= NEAR_DUPLICATE_JACCARD) problems.push(`near-duplicate inside assessment pool (${A[i].id} ~ ${A[j].id})`);
  }
  return problems;
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
