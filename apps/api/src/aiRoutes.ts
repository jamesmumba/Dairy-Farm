import { z } from 'zod';
import { AiRun, aiRequest, checkReply } from './ai.js';
import { type AiService, AiUnavailable, mayUse } from './aiModel.js';
import { audit, type Db, inTransaction, type Queryable } from './db.js';
import { HttpError, parse } from './http.js';
import type { Router } from './router.js';
import { isoDate } from './validation.js';

// Nothing the farmer asks or the AI answers is stored: only consent, counts and the farmer's verdicts.

/** Requests per farm, and for the whole service, each calendar month (UTC), so the cost cannot run away. */
export interface AiLimits {
  perFarm: number;
  total: number;
}
export const DEFAULT_AI_LIMITS: AiLimits = { perFarm: 40, total: 200 };

const Consent = z.object({ allow: z.boolean(), may_train: z.boolean().optional() }).strict();
const FeedbackItem = z
  .object({
    concern_key: z.string().min(1).max(200),
    source: z.enum(['signal', 'ai']),
    confidence: z.enum(['low', 'medium', 'high']).nullable().optional(),
    verdict: z.enum(['useful', 'not_a_problem', 'vet_confirmed']).nullable().optional(),
    question: z.string().max(300).nullable().optional(),
    answer: z.string().max(200).nullable().optional(),
    answered_on: isoDate.nullable().optional(),
  })
  .strict();
const Feedback = z.object({ items: z.array(FeedbackItem).min(1).max(100) }).strict();

/** A request counts once answered, or while it may still be running; one the server cut off does not. */
const COUNTED = `(status = 'done' or (status = 'running' and created_at > now() - interval '3 minutes'))`;
const MONTH = `(date_trunc('month', now() at time zone 'utc') at time zone 'utc')`;

async function usage(client: Queryable, owner: string, service: string | null) {
  const { rows } = await client.query<{ consented: boolean; used: number; total: number; running: number; resets_on: string }>(
    `select coalesce((select consent_at is not null and consent_for = $2::text from public.ai_settings where owner_id = $1), false) as consented,
            (select count(*)::int from public.ai_requests where owner_id = $1 and ${COUNTED} and created_at >= ${MONTH}) as used,
            (select count(*)::int from public.ai_requests where ${COUNTED} and created_at >= ${MONTH}) as total,
            (select count(*)::int from public.ai_requests where owner_id = $1 and status = 'running' and created_at > now() - interval '3 minutes') as running,
            ((date_trunc('month', now() at time zone 'utc') + interval '1 month')::date)::text as resets_on`,
    [owner, service],
  );
  return rows[0];
}

export function aiRoutes(v1: Router, { db, ai: service, limits = DEFAULT_AI_LIMITS }: { db: Db; ai?: AiService | null; limits?: AiLimits }) {
  /** The AI for this farm: to an account that may not use it, it is simply not switched on. */
  const aiFor = (owner: string) => (service && mayUse(service, owner) ? service : null);

  async function status(owner: string) {
    const ai = aiFor(owner);
    const u = await usage(db, owner, ai?.id ?? null);
    return {
      available: !!ai && u.total < limits.total,
      consented: u.consented,
      used: u.used,
      limit: limits.perFarm,
      resets_on: u.resets_on,
      company: ai?.company ?? null,
      may_train: ai?.mayTrain ?? null,
    };
  }

  v1.get('/ai/status', async (req) => status(req.farmer.account.id));

  v1.post('/ai/consent', async (req) => {
    const owner = req.farmer.account.id;
    const ai = aiFor(owner);
    const { allow, may_train } = parse(Consent, req.body);
    if (allow) {
      if (!ai) throw new AiUnavailable('The AI is not switched on for this service yet.');
      // The farmer must have been shown the terms now in force, not ones an older screen showed.
      if (may_train !== ai.mayTrain) throw new HttpError(409, 'ai_terms_changed', 'What the AI company may do with your records has changed. Read it again before you allow it.');
    }
    await inTransaction(db, async (client) => {
      await client.query(
        `insert into public.ai_settings (owner_id, consent_at, consent_for) values ($1, case when $2::boolean then now() end, $3)
         on conflict (owner_id) do update set
           consent_at = case when $2::boolean then now() end, consent_for = excluded.consent_for, updated_at = now()`,
        [owner, allow, allow ? ai!.id : null],
      );
      await audit(client, {
        ownerId: owner,
        actorUserId: req.farmer.authUserId,
        action: allow ? 'ai.allowed' : 'ai.stopped',
        entityTable: 'ai_settings',
        entityId: owner,
        after: allow ? { service: ai!.id } : undefined,
      });
    });
    return status(owner);
  });

  v1.post('/ai/run', async (req) => {
    const owner = req.farmer.account.id;
    const ai = aiFor(owner);
    const run = parse(AiRun, req.body);
    if (!ai) throw new AiUnavailable('The AI is not switched on for this service yet.');

    // Counted before the call, one request at a time, so two phones cannot both take the last one.
    const requestId = await inTransaction(db, async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('ai_requests'))`);
      const u = await usage(client, owner, ai.id);
      if (!u.consented) throw new HttpError(403, 'ai_consent_required', 'Allow the AI to read your farm records first.');
      if (u.running > 0) throw new HttpError(409, 'ai_busy', 'The AI is still working on your last request.');
      if (u.used >= limits.perFarm) {
        throw new HttpError(429, 'ai_limit', `You have used this month’s ${limits.perFarm} AI requests. Your warnings and reports still work.`);
      }
      if (u.total >= limits.total) throw new AiUnavailable('The AI has reached its limit for this month.');
      const { rows } = await client.query<{ id: string }>('insert into public.ai_requests (owner_id, kind) values ($1, $2) returning id', [owner, run.kind]);
      return rows[0].id;
    });

    try {
      const reply = await ai.model(aiRequest(run));
      await db.query(`update public.ai_requests set status = 'done', model = $2, input_tokens = $3, output_tokens = $4 where id = $1`, [
        requestId,
        reply.model,
        reply.inputTokens,
        reply.outputTokens,
      ]);
      const result = checkReply(run, reply);
      if (!result) throw new AiUnavailable('The AI’s answer could not be used. Try again.');
      return { ...result, generated_at: new Date().toISOString() };
    } catch (err) {
      // A call that never produced an answer does not use up the farmer's month.
      await db.query(`update public.ai_requests set status = 'failed' where id = $1 and status = 'running'`, [requestId]);
      throw err;
    }
  });

  v1.get('/ai/feedback', async (req) => {
    const { rows } = await db.query(
      `select concern_key, source, confidence, verdict, question, answer, answered_on::text
         from public.ai_feedback where owner_id = $1 and updated_at > now() - interval '180 days' order by updated_at desc limit 500`,
      [req.farmer.account.id],
    );
    return { items: rows };
  });

  // Saving the same verdict twice changes nothing, so retries need no idempotency key.
  v1.post('/ai/feedback', async (req) => {
    const owner = req.farmer.account.id;
    const { items } = parse(Feedback, req.body);
    await inTransaction(db, async (client) => {
      for (const i of items) {
        await client.query(
          `insert into public.ai_feedback (owner_id, concern_key, source, confidence, verdict, question, answer, answered_on)
           values ($1, $2, $3, $4, $5, $6, $7, $8::text::date)
           on conflict (owner_id, concern_key) do update set
             verdict = coalesce(excluded.verdict, ai_feedback.verdict),
             question = coalesce(excluded.question, ai_feedback.question),
             answer = coalesce(excluded.answer, ai_feedback.answer),
             answered_on = coalesce(excluded.answered_on, ai_feedback.answered_on),
             updated_at = now()`,
          [owner, i.concern_key, i.source, i.confidence ?? null, i.verdict ?? null, i.question ?? null, i.answer ?? null, i.answered_on ?? null],
        );
      }
    });
    return { saved: items.length };
  });
}
