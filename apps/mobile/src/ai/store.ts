// The phone's side of the AI features: the last farm check (readable offline), whether the AI is allowed,
// and the request itself.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, NetworkError } from '../lib/api';
import { getJson, setJson } from '../lib/localDb';
import { useAuth } from '../state/auth';
import { useReportInput } from '../reports/useReportInput';
import { notify, useLocal } from '../sync/store';
import type { Ref } from './digest';
import { useFeedback } from './feedback';
import { type Answers, type Confidence, farmSignals, type FollowUp, type Signal } from './signals';

// --- Signals ------------------------------------------------------------------------------------------

/** Farm check's own findings, from the records on this phone. Works offline. */
export function useFarmSignals(): Signal[] {
  const input = useReportInput();
  const feedback = useFeedback();
  return useMemo(() => farmSignals(input, feedback as Answers), [input, feedback]);
}

// --- The AI -----------------------------------------------------------------------------------------

export interface AiStatus {
  available: boolean;
  consented: boolean;
  used: number;
  limit: number;
  resets_on: string;
  /** Who the records go to, and whether they may use them (null when the AI is off). */
  company: string | null;
  may_train: boolean | null;
}

export interface Concern {
  title: string;
  why: string;
  confidence: Confidence;
  refs: string[];
  checks: string[];
  action: 'check_animal' | 'call_vet' | 'review_records';
  question: FollowUp | null;
}
interface Reply {
  unchecked_figures: boolean;
  generated_at: string;
}
export type FarmCheckReply = Reply & { summary: string[]; concerns: Concern[] };
export type AskReply = Reply & { answer: string; refs: string[]; enough_data: boolean };
export type ExplainReply = Reply & { what_changed: string; likely_reasons: string[]; refs: string[] };
export type VetNoteReply = Reply & { note: string; refs: string[] };

const STATUS = 'ai.status';

export function useAiStatus() {
  const status = useLocal(() => getJson<AiStatus>(STATUS));
  const keep = (s: AiStatus) => {
    setJson(STATUS, s);
    notify();
  };
  const refresh = useCallback(() => api<AiStatus>('/v1/ai/status').then(keep, () => {}), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Sends the terms the farmer was shown; if they have changed since, the server refuses and they are shown again.
  const allow = useCallback(
    (yes: boolean) =>
      api<AiStatus>('/v1/ai/consent', { method: 'POST', body: yes ? { allow: true, may_train: getJson<AiStatus>(STATUS)?.may_train ?? undefined } : { allow: false } }).then(keep, async (err) => {
        await refresh();
        throw err;
      }),
    [refresh],
  );
  return { status, refresh, allow };
}

/** Long enough for the server's own limit to answer first. */
const AI_TIMEOUT_MS = 130_000;

export const runAi = <T extends Reply>(kind: 'farm_check' | 'ask' | 'explain' | 'vet_note', digest: object, more: { question?: string; history?: { question: string; answer: string }[] } = {}) =>
  api<T>('/v1/ai/run', { method: 'POST', body: { kind, digest, ...more }, timeoutMs: AI_TIMEOUT_MS });

/** What to tell the farmer when a request fails. */
export function aiProblem(err: unknown): string {
  if (err instanceof NetworkError) return 'No connection right now. The AI needs the internet; everything else works offline.';
  if (err instanceof ApiError) return err.status === 404 ? 'The AI is not switched on for this service yet.' : err.message;
  return 'Something went wrong. Try again.';
}

/** Runs one AI request at a time, with its state for the screen. */
export function useAiRun<T>() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<T | null>(null);
  const run = useCallback(async (request: () => Promise<T>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await request();
      setResult(r);
      return r;
    } catch (err) {
      setError(aiProblem(err));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, result, run, setResult };
}

// --- The last farm check ---------------------------------------------------------------------------------

export interface SavedCheck {
  reply: FarmCheckReply;
  refs: Record<string, Ref>;
}
const CHECK = 'ai.farmCheck';

export const useSavedCheck = () => useLocal(() => getJson<SavedCheck>(CHECK));
export function saveCheck(check: SavedCheck) {
  setJson(CHECK, check);
  notify();
}

/** A concern from one farm check: the same concern shown again keeps its answer and verdict. */
export const concernKey = (c: Concern, generatedAt: string) => `ai:${generatedAt.slice(0, 10)}:${c.title.slice(0, 120)}`;

export const useCurrency = () => useAuth().account?.currency ?? 'ZMW';
