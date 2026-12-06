import type { ItemType, SkillId } from './spec';

/** Original practice content written for PTE Sprint. Not taken from any real exam. */
export interface QuestionVersion {
  id: string;
  type: ItemType;
  version: number;
  difficulty: 1 | 2 | 3;
  topic: string;
  text: string;
  skills: SkillId[];
  source: 'original';
}

const ra = (id: string, difficulty: 1 | 2 | 3, topic: string, text: string): QuestionVersion => ({
  id, type: 'RA', version: 1, difficulty, topic, text, source: 'original',
  skills: ['speaking.content', 'speaking.fluency'],
});
const rs = (id: string, difficulty: 1 | 2 | 3, topic: string, text: string): QuestionVersion => ({
  id, type: 'RS', version: 1, difficulty, topic, text, source: 'original',
  skills: ['listening.recall', 'speaking.content', 'speaking.fluency'],
});
const wfd = (id: string, difficulty: 1 | 2 | 3, topic: string, text: string): QuestionVersion => ({
  id, type: 'WFD', version: 1, difficulty, topic, text, source: 'original',
  skills: ['listening.recall', 'writing.spelling'],
});

export const QUESTION_BANK: QuestionVersion[] = [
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
];

export function getQuestion(id: string): QuestionVersion {
  const q = QUESTION_BANK.find((x) => x.id === id);
  if (!q) throw new Error(`Unknown question ${id}`);
  return q;
}

/**
 * Pick `n` questions of a type, preferring ones the learner has never seen.
 * Returns `{ items, unseenOnly }` so callers can label whether a retest is independent.
 */
export function pickQuestions(
  type: ItemType,
  n: number,
  seen: ReadonlySet<string>,
  opts: { requireUnseen?: boolean; random?: () => number } = {},
): { items: QuestionVersion[]; unseenOnly: boolean } {
  const rnd = opts.random ?? Math.random;
  const pool = QUESTION_BANK.filter((q) => q.type === type);
  const unseen = shuffle(pool.filter((q) => !seen.has(q.id)), rnd);
  if (opts.requireUnseen) {
    return { items: unseen.slice(0, n), unseenOnly: true };
  }
  const seenQs = shuffle(pool.filter((q) => seen.has(q.id)), rnd);
  const items = [...unseen, ...seenQs].slice(0, n);
  return { items, unseenOnly: items.every((q) => !seen.has(q.id)) };
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
