/**
 * Content gate (CI): bank structure, hashes, pool isolation, and assessment inventory per band.
 *   npm run content:check            # exit 1 on problems
 *   npm run content:check -- --list  # also print every item
 */
import { BANK_VERSION, QUESTION_BANK, emptyExposure, poolInventory, validateBank } from '../src/exams/pte-academic/bank';
import { DEFAULT_TRIAL } from '../src/config/trial';
import { writeFileSync } from 'node:fs';

const problems = validateBank();
// Harness fixture: item id → reference text, so the E2E virtual learner can "speak" (npm run content:check -- --json file).
const ji = process.argv.indexOf('--json');
if (ji > 0) writeFileSync(process.argv[ji + 1], JSON.stringify(Object.fromEntries(QUESTION_BANK.map((q) => [q.id, q.text]))));
const inv = poolInventory(emptyExposure());
if (process.argv.includes('--list')) for (const q of QUESTION_BANK) console.log(`${q.id.padEnd(9)} ${q.pool.padEnd(10)} ${q.band.padEnd(10)} ${String(q.wordCount).padStart(2)}w  ${q.text}`);
console.log(`bank ${BANK_VERSION}: ${QUESTION_BANK.length} items (${QUESTION_BANK.filter((q) => q.pool === 'assessment').length} assessment / ${QUESTION_BANK.filter((q) => q.pool === 'learning').length} learning)`);
for (const r of inv) console.log(`  assessment ${r.type} ${r.band.padEnd(10)} ${r.total}`);
// RS protocol needs baseline + ≥2 retest groups + supplements (M2 §05).
const rs = inv.find((r) => r.type === 'RS' && r.band === DEFAULT_TRIAL.rs.band)?.total ?? 0;
const need = DEFAULT_TRIAL.rs.groupSize * 3 + DEFAULT_TRIAL.rs.supplementLimit;
if (rs < need) problems.push(`RS band ${DEFAULT_TRIAL.rs.band} has ${rs} items, protocol needs ≥ ${need}`);
const pendingReview = QUESTION_BANK.filter((q) => q.independentReview !== 'approved').length;
console.log(`independent review pending: ${pendingReview} items (release gate, not a CI failure)`);
if (problems.length) { console.error('CONTENT CHECK FAILED'); for (const p of problems) console.error('  -', p); process.exit(1); }
console.log('CONTENT CHECK OK');
