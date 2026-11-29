// What the farmer said about concerns: kept on the phone, sent when connected, shared between phones.

import { api } from '../lib/api';
import { getJson, setJson } from '../lib/localDb';
import { notify, useLocal } from '../sync/store';
import { type Feedback, mergeFeedback, mergeFromServer } from './feedbackModel';

const FEEDBACK = 'ai.feedback';
export const readFeedback = () => getJson<Record<string, Feedback>>(FEEDBACK) ?? {};

function writeFeedback(all: Record<string, Feedback>) {
  setJson(FEEDBACK, all);
  notify();
}

export function saveFeedback(change: Feedback) {
  writeFeedback(mergeFeedback(readFeedback(), { ...change, unsent: true }));
  void syncFeedback();
}

/** Sends what is waiting and fetches what other phones said. Quiet when offline: it runs again with each sync. */
export async function syncFeedback() {
  try {
    const waiting = Object.values(readFeedback()).filter((f) => f.unsent);
    if (waiting.length) {
      const items = waiting.slice(0, 100).map(({ title: _title, unsent: _unsent, ...f }) => f);
      await api('/v1/ai/feedback', { method: 'POST', body: { items } });
      const now = readFeedback();
      // Anything changed while the request was on its way stays waiting.
      for (const w of waiting.slice(0, 100)) if (JSON.stringify(now[w.concern_key]) === JSON.stringify(w)) now[w.concern_key] = { ...w, unsent: false };
      writeFeedback(now);
    }
    const { items } = await api<{ items: Feedback[] }>('/v1/ai/feedback');
    const merged = mergeFromServer(readFeedback(), items);
    if (JSON.stringify(merged) !== JSON.stringify(readFeedback())) writeFeedback(merged);
  } catch {
    // Offline, or a server without Farm check yet.
  }
}

export const useFeedback = () => useLocal(readFeedback);
