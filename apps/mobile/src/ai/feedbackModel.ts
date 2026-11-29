// What the farmer said about a concern. Mirrors apps/api/src/aiRoutes.ts, plus what only this phone needs.

export type Verdict = 'useful' | 'not_a_problem' | 'vet_confirmed';

export interface Feedback {
  concern_key: string;
  source: 'signal' | 'ai';
  confidence?: 'low' | 'medium' | 'high' | null;
  verdict?: Verdict | null;
  question?: string | null;
  answer?: string | null;
  answered_on?: string | null;
  /** This phone only: what the concern was about, so the AI can be told it was dismissed. */
  title?: string;
  /** This phone only: not on the server yet. */
  unsent?: boolean;
}

export const VERDICT_LABELS: Record<Verdict, string> = { useful: 'Useful', not_a_problem: 'Not a problem', vet_confirmed: 'Vet confirmed' };

/** A change on top of what is already known about a concern. */
export function mergeFeedback(all: Record<string, Feedback>, change: Feedback): Record<string, Feedback> {
  const was = all[change.concern_key];
  const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined && v !== null)) as unknown as Feedback;
  return { ...all, [change.concern_key]: { ...was, ...set } };
}

/** The server's copy, without losing what this phone has not sent yet. */
export function mergeFromServer(all: Record<string, Feedback>, items: Feedback[]): Record<string, Feedback> {
  const out = { ...all };
  for (const i of items) if (!out[i.concern_key]?.unsent) out[i.concern_key] = { ...out[i.concern_key], ...i };
  return out;
}
