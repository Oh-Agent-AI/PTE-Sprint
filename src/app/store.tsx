import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { VerifiedOutcome } from '../assessment/types';
import type { ExamSession } from '../exam-core/types';
import { computeSkillStates, latestOutcomes, type SkillState } from '../learner/model';
import type { ReviewItem } from '../review/items';
import type { Sprint } from '../sprint/engine';
import { db, type Profile } from '../storage/db';
import { activeSprint, evidenceProjection, loadReviews, reconcile } from './services';
import type { AttemptClassification, SkillEvidence } from '../evidence/policy';

export type Route =
  | { name: 'today' }
  | { name: 'learn' }
  | { name: 'test' }
  | { name: 'review'; sessionId?: string; attemptId?: string }
  | { name: 'profile' }
  | { name: 'device' }
  | { name: 'exam'; sessionId: string; taskRef?: { sprintId: string; taskId: string } }
  | { name: 'workspace' }
  | { name: 'kit'; kitId?: string; artifactId?: string }
  | { name: 'lesson'; runId: string; evidenceAttemptId?: string }
  | { name: 'coach' }
  | { name: 'progress' }
  | { name: 'retest_brief'; planId: string; taskRef?: { sprintId: string; taskId: string } };

export interface AppState {
  loading: boolean;
  profile: Profile | null;
  sessions: ExamSession[];
  outcomes: VerifiedOutcome[];      // latest revision per attempt (all sessions, for reports)
  allOutcomes: VerifiedOutcome[];
  /** Latest outcomes that count as learner evidence (debug-timed sessions excluded). Use for coaching/ability. */
  evidence: VerifiedOutcome[];
  /** Evidence Policy projection: per-metric SkillEvidence and per-attempt eligibility. */
  skillEvidence: SkillEvidence[];
  classifications: AttemptClassification[];
  reviews: ReviewItem[];
  sprints: Sprint[];
  sprint: Sprint | null;
  skills: SkillState[];
  route: Route;
  go(r: Route): void;
  refresh(): Promise<void>;
  saveProfile(p: Profile): Promise<void>;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<AppState, 'go' | 'refresh' | 'saveProfile' | 'route'>>({
    loading: true, profile: null, sessions: [], outcomes: [], allOutcomes: [], evidence: [], skillEvidence: [], classifications: [], reviews: [], sprints: [], sprint: null, skills: [],
  });
  const [route, setRoute] = useState<Route>({ name: 'today' });

  const refresh = useCallback(async () => {
    const [profile, sessions, allOutcomes, reviews, sprint, proj] = await Promise.all([
      db.getProfile(), db.listSessions(), db.listOutcomes(), loadReviews(), activeSprint(), evidenceProjection(),
    ]);
    const sprints = await db.listSprints();
    // Exclude debug-timed sessions from the learner model.
    const debugSessions = new Set(sessions.filter((s) => s.timeScale).map((s) => s.id));
    const real = allOutcomes.filter((o) => !debugSessions.has(o.session_id));
    setState({
      loading: false, profile: profile ?? null, sessions, allOutcomes, outcomes: latestOutcomes(allOutcomes),
      evidence: latestOutcomes(real), skillEvidence: proj.evidence, classifications: proj.classifications,
      reviews, sprints, sprint, skills: computeSkillStates(proj.evidence),
    });
  }, []);

  // Startup: reconcile interrupted writes (orphan media, unscored answers), then load.
  useEffect(() => { void reconcile().catch(() => undefined).then(refresh); }, [refresh]);
  useEffect(() => {
    const h = () => { void refresh(); };
    window.addEventListener('pte:outcomes-changed', h);
    return () => window.removeEventListener('pte:outcomes-changed', h);
  }, [refresh]);

  // Resume an unfinished strict session after a crash/reload.
  useEffect(() => {
    if (state.loading) return;
    const live = state.sessions.find((s) => s.status === 'in_progress' && s.startedAt != null);
    if (live && route.name !== 'exam') setRoute({ name: 'exam', sessionId: live.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.loading]);

  const saveProfile = useCallback(async (p: Profile) => { await db.saveProfile(p); await refresh(); }, [refresh]);
  const go = useCallback((r: Route) => { setRoute(r); void refresh(); }, [refresh]);

  return <Ctx.Provider value={{ ...state, route, go, refresh, saveProfile }}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside provider');
  return v;
}

export function fmtDate(t: number | null | undefined): string {
  if (!t) return '—';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export function pct(x: number | null | undefined): string {
  return x == null ? '—' : `${Math.round(x * 100)}%`;
}
