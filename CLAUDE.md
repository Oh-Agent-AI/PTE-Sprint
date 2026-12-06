# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install
npm run web              # browser version on :5173, debug mode on by default (opens the browser)
npm run web:https        # same over HTTPS + LAN, so other devices can use the mic (self-signed cert)
npm run web:build        # static site in dist/ (relative paths, deployable to any sub-path)
npm run dev              # dev server on :1420, the one Tauri dev loads
npm run desktop:dev      # Tauri 2 desktop window with hot reload
npm run desktop:build    # release bundle → src-tauri/target/release/bundle/macos/PTE Sprint.app (+ dmg)
npx tauri build --bundles app   # .app only (faster, skips dmg)
npm run typecheck        # tsc -b
npm test                 # vitest unit tests
npx vitest run src/exam-core/session.test.ts      # single file
npx vitest run -t "submit is idempotent"          # single test by name
npm run content:check    # bank gate: versions/hashes, pool isolation, RS band inventory (`-- --list` prints items)
npm run e2e              # build + scripts/e2e.mjs: M2 acceptance run in Chromium (fake mic + virtual device hooks)
npm run e2e:web          # web-only checks: debug panel, ×0.1 timing, export → wipe → import with audio
npm run ci               # what .github/workflows/ci.yml runs: typecheck, unit, content gate, build, both E2E
npm run score -- rs-001 "please submit assignment"   # try the scorer from the terminal (`-- list` for ids)
npm run asr:selftest     # needs a built .app; feeds `say` audio through the real desktop ASR path
npm run bench            # spoken-scoring benchmark: 300 `say` samples → real on-device ASR → scorer vs ground truth
```

Rerun `npm run bench` after touching `src/assessment/{content,normalize,phonetic,fluency}.ts`, and compare `mae` and `falseMissWords` (v2 baseline on native voices: MAE 0.009, false-miss 20, miss precision 0.976). The `Eddy` (zh_CN) voice can't produce English, so it serves as a garbled-transcript control: it must stay 100% `untrusted` and must never be scored. The corpus is synthetic speech, so it measures the ASR + normalization pipeline, not real learners.

`scripts/e2e.mjs` uses `playwright-core` with a local Chromium (default: the Playwright cache path; override with `CHROME_PATH`). It runs:
- A, the three-type strict regression: onboarding → device check → strict 8-item RA/RS/WFD diagnostic.
- B, the RS loop: confirm the sprint candidate → strict RS baseline → kit → lesson with branches, interrupted by a reload → retest brief → strict unseen RS retest → stage conclusion → Coach draft → next round confirmed.
- C, fault cases: stimulus error and watchdog, a crash mid-recording, and a two-window lease.

The virtual device is `window.__PTE_TEST_HOOKS__` (`src/testing/hooks.ts`), injected by `addInitScript`. It simulates only the stimulus end and the recognizer text. The text comes from a bank fixture written by `content:check -- --json`. Sessions created under hooks are `synthetic` and get `DEBUG` from the Evidence Policy unless the harness sets `acceptSynthetic`. Screenshots, `report.json` and DB dumps on failure go to `E2E_SHOTS` (default `/tmp/pte_e2e`). Real headset/microphone acceptance still has to be done by hand in the desktop app.

## Status

The M1 vertical slice, its H1–H6 hardening, and the M2 Repeat Sentence study slice are implemented as a local-first desktop app. The contract is `docs/PTE_SPRINT_M2_STUDY_EXPERIENCE_PRD_V1.0.md`. There is no backend: all data, including recordings, lives in IndexedDB inside the WebView. Item types: RA, RS and WFD, with original content in `src/exams/pte-academic/bank.ts` (`BANK_VERSION`). The bank has two isolated pools. The **assessment** pool is reserved for strict baseline and retest. The **learning** pool (`l*` ids) is for lessons and practice. Every item has a `familyId`, `band` and content/asset hashes. `independentReview` stays `pending` until a human reviews it, which is a release gate. Stimulus audio uses the platform `speechSynthesis`.

**Speech recognition (spoken-item content scoring)** runs only after a recording is finished, never live in the exam UI. It goes `services.spokenEvidence` → `audio/nativeAsr.ts` → Tauri command `speech_transcribe` (`src-tauri/src/speech.rs`; the request body is raw 16 kHz WAV and the header `x-locale` selects the language) → `src-tauri/swift/Speech.swift`. `build.rs` compiles that Swift file with `xcrun swiftc` into a static lib and links Speech.framework, so building needs the Xcode Command Line Tools.
- **macOS 26+** uses `SpeechAnalyzer` + `SpeechTranscriber`. No permission prompt is needed, but the English model is reserved per app and must be downloaded once through `speech_prepare` (the button on the device-check page). Until then the status is `model: notInstalled`.
- **macOS 12–15** uses `SFSpeechRecognizer` with `requiresOnDeviceRecognition`. It needs user authorization and an installed dictation model.
- Recognition is **on-device only, with no server fallback** (recordings are promised to stay on the Mac). Never pass the reference text as `contextualStrings`: that would bias recognition and inflate content scores.
- Scoring runs in the background after an exam (`scoreSession`) and announces new results with a `pte:outcomes-changed` window event.
- In the browser build, the Web Speech live transcript is the fallback. With no transcript at all, spoken items score `partial` until the learner self-checks in Review. Both paths create new outcome revisions.
- `PTE_ASR_SELFTEST=<wav>` (plus `PTE_ASR_SELFTEST_OUT`) makes the app run one transcription and exit. That's the hook `scripts/asr-selftest.sh` uses.

**Web vs desktop.** It's the same code; `isDesktop()` (checks `__TAURI_INTERNALS__`) gates the native ASR. In the browser, data lives in that origin's IndexedDB, and 我的 → 数据与隐私 has export (optionally including base64 audio) and import (merge or replace; outcomes stay append-only) for moving data between the two.

**Debug mode** (`src/debug/`): enable with `?debug=1`, in 我的 → 调试, or by default under `npm run web`.
- It adds a floating inspector with tabs for environment/ASR status, live session state, the event stream, outcome JSON and store counts. In the exam it docks top-right so it never covers the Next button.
- It can set `timeScale` (0.25 / 0.1) for new sessions. This shortens waiting phases only, never answer windows.
- Sessions with `timeScale` are created `comparable: false` and are excluded from the learner model and the review queue.

**Leaving early:** `abandon()` marks the session `abandoned` and keeps the submitted answers, which then get scored. Never leave a session `in_progress` when the user exits, or `AppProvider` will "crash-resume" back into it on the next launch.

## Product in one line

PTE Sprint is an AI-native PTE Academic prep platform built around a **Learn → Test → Review → Repeat** loop. It runs realistic mock exams on the user's own computer and headset, follows with evidence-based diagnosis and targeted practice, then verifies progress with a retest on *unseen* items of the same skill. Desktop web comes first. iPhone and foldable layouts come later.

## Stack and layout

React 18 + TypeScript + Vite, wrapped in Tauri 2 (`src-tauri/`, a minimal Rust shell whose only custom commands are the speech ones). `src-tauri/Info.plist` carries `NSMicrophoneUsageDescription`, and `entitlements.plist` grants audio input. Without these, macOS denies the microphone. The PRD's future backend (PostgreSQL, task queue, model gateway) does not exist yet.

Code map (`src/`):
- `exam-core/session.ts`: a pure state machine. Each transition takes `(session, now)` and returns `{session, events}`. `ExamPlayer.tsx` serialises transitions through a queue and persists events and the session *before* updating the UI.
- `exams/pte-academic/`: `spec.ts` (timings, `OFFICIAL_SPEC_VERSION`) and `bank.ts` (questions, unseen-first picking).
- `assessment/`: deterministic scoring that produces `VerifiedOutcome`.
  - `score.ts` is the entry point. `analyzeSamples` computes acoustic metrics from PCM.
  - `content.ts` matches what was said against the reference. It runs `normalize.ts` first (numbers ↔ words, UK ↔ US spelling, contractions). It then runs a repair pass using `phonetic.ts`: words that sound alike count as `near` (half credit, "possible misrecognition", never blamed on the learner). Low mean ASR confidence (< 0.6) or degenerate repetition makes the transcript untrusted: content is not scored and the learner is asked to self-check.
  - `fluency.ts` combines acoustic pauses with ASR word timing (speech rate; "stretched" words, because SpeechAnalyzer folds silence into the previous word). The recognizer drops fillers and repetitions, so those can't be detected.
  - WFD keeps exact spelling but accepts UK/US variants. A wrong word form is reported as `word_substitution`, not misspelling. Surplus words beyond the reference length each cancel one correct word after a 1-word tolerance (anti-padding).
  - Content weight: `CONTENT_WEIGHT` = RA 0.55 / RS 0.75. Every threshold is internal and uncalibrated (PRD §9).
- `evidence/policy.ts`: the single Evidence Policy. It turns outcomes into per-metric `SkillEvidence`, with separate eligibility for diagnosis, baseline and retest, plus reason codes (SEEN_ITEM, ASSISTED, AUDIO_INVALID, INTERRUPTED, DEBUG…). Exposure (first-seen) comes from the `exposures` store, which is first-write-wins.
- `learner/model.ts`, `review/items.ts`, `sprint/engine.ts`: the skill states (computed from SkillEvidence), the mistake lifecycle, and the planner. Reviews are projected from retest facts: only targeted, unseen and family-distinct retests count. All three are pure and unit-tested.
- `sprint/assessment.ts`: AssessmentPlan (frozen baseline refs) and SprintOutcome (median and threshold protocol, revisioned and recomputed after re-scoring). The RS protocol numbers live in `config/trial.ts` as trial parameters, not facts.
- `learning/`: the Lesson Runtime (`lesson.ts`: resumable runs, idempotent step submits, deterministic branch rules), the fixed RS chunking course (`rsCourse.ts`), the step evaluator, and the Study Kit generator. Lesson performance is training evidence only.
- `coach/tools.ts`: Coach tool executor. It needs a grant and scope, refuses during a strict exam, and the model can't call apply tools. Receipts are idempotent. A card shows "已保存" only once a receipt exists.
- `app/study.ts`: wires these together: propose, confirm or discard RS sprint candidates (hash, expiry and stale-base checks); the kit; lessons; and the plan baseline and retest papers (`startPlanTest`).
- `audio/`: recorder (MediaRecorder with silence auto-stop), TTS with a watchdog so a missing `onend` never hangs an exam, and ASR.
- `storage/db.ts`: IndexedDB v2. Outcomes use `add`, so they are append-only. Events are keyed by `event_id`, which dedupes them.
  - `commitTransition` writes the session snapshot, events, exposures and recording binding in one transaction.
  - That transaction checks the session revision and the per-window lease. A second window becomes read-only; a crashed window's lease lapses after `LEASE_MS`, and then the reloaded window takes over and runs `resume`.
  - Command receipts make confirmations replay-safe.
- `app/`: services tying the modules together (scoring a finished session, updating reviews, completing Sprint tasks) and the React store with simple route state.
- `ui/`: pages plus `exam/ExamPlayer.tsx`.

The PRD's target module boundaries, of which `src/` is the first cut:

| Module | Responsibility / constraint |
|---|---|
| `exam-core` / `question-runtime` | Deterministic state machine, clock, mode policies, audio I/O, submission. **Must not depend on an LLM.** |
| `exams/pte-academic` | Item types, rules, sections, blueprints, rubrics. Versioned config (`official_spec_version`), frozen once an exam starts. |
| `assessment` / `learner-model` | Scoring, verified outcomes, skill estimates. Versioned independently and run as async jobs. |
| `learning` / `review` / `sprint` | Teaching, review queues, Sprint planning. **Never rewrite exam evidence.** |
| `tutor-agent` / `question-factory` | AI Coach tool calls, plan candidates, content generation and human review. |
| `apps/web`, `desktop`, `ios` | UI, device adaptation, offline cache, permissions. |

Learning mode and strict exam mode share the same Question Runtime. They differ only in mode policy: practice allows replay, retry, and hints, while strict mock mode forbids them.

## Invariants to preserve in any implementation

These rules run through the whole PRD and are easy to break by accident:

- **Strict mock mode means no assistance.** No AI Coach, hints, translation, answer preview, replay, or redo. The server must also refuse Coach calls during a strict exam session.
- **Timers** use a monotonic clock with an absolute deadline. Backgrounding the app, losing the network, or crashing must not reset or pause the timer. Interruptions are logged as events, and the session is marked `interrupted` or not comparable.
- **Submissions are idempotent.** Next, timeout, and end-of-recording must never create duplicate attempts. Answers are saved locally and synced once the connection is back.
- **Exam setup** locks the paper: question order, rule version, and asset hashes are fixed. The exam cannot start if any asset is missing or the device check failed.
- **No fabricated scores.** If scoring fails, show `pending`, `failed`, or `partial` and offer a retry. A zero score must never stand in for a failed evaluation. Re-scoring creates a new version, and the Coach can never overwrite scoring records.
- **Score tiers stay separate:** raw metrics, practice scores (internal scale, labeled), predicted PTE score (not shipped until calibrated), and official scores (entered by the user). Never derive a 10–90 total from simple averages.
- **Sprint plan changes** are proposed as candidates (`propose_sprint`) and take effect only after the user confirms (`apply_sprint`, idempotent and audited). Plan versions are immutable, so edits affect only future tasks.
- **Improvement evidence** comes only from unseen items of the same skill. Repeating an original item counts as consolidation, not as proof of improvement.
- **Diagnoses** keep observed facts separate from inferred causes and include evidence references and a confidence level. If there are too few samples, the skill state is `unknown`.
- **Content** must be original or licensed. No leaked real exam items, and no copying of Pearson's UI or branding. Do not claim the 3-type slice is a "full PTE mock". A full mock requires all 22 scored item types.

## Key state machines and contracts

- Sprint: `draft → active → assessment_due → assessing → reviewing → completed → next_sprint`, plus `paused`, `cancelled`, and `incomplete`.
- Exam runtime: `preflight → ready → section_intro → question_intro → prepare/stimulus → answering → submitting → submitted → next/section_end → completed`. Which transitions are allowed depends on the item type, and not every item passes through every state.
- Mistake lifecycle: `new → diagnosed → practicing → due → retested → improved/unresolved`. An item can be reopened if the user gets it wrong again.
- Event envelope: `event_id, session_id, attempt_id, sequence, type, occurred_at, monotonic_ms, payload_version, payload`. Events are deduplicated by order and validated against the state on the server. Recordings are stored by reference and never placed inline in events.
- `VerifiedLearningOutcome`: `attempt_id, evidence_refs, metrics, rubric_version, evaluator_version, confidence, verification_status, invalid_reason`.

## Conventions

- Exam content and test instructions are in English. Explanations follow the user's language preference, starting with Chinese and English.
- Numeric thresholds, prices, and timings in the PRD are hypotheses, marked "建议" (suggested) or "待验证" (to be validated). Do not hard-code them as facts. Before implementing an item type, check its timing and rules against the official Pearson pages cited in PRD §15.
