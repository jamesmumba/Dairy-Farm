import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { AiRun, aiRequest, checkReply, MAX_DIGEST_CHARS, mentionsDose, NO_DOSE } from '../src/ai.js';
import { createServer } from 'node:http';
import { type AiModel, type AiRequest, type AiService, AiUnavailable, gemini, mayUse } from '../src/aiModel.js';
import { harness } from './harness.js';

const DIGEST = { today: '2026-11-25', animals: [{ ref: 'A1', name: 'Nomsa', milk_avg_l: 18.5 }], health: [{ ref: 'H1', animal: 'A1', seen: 'coughing' }] };
const CHECK = {
  summary: ['Milk is steady at 18.5 L.'],
  concerns: [
    { title: 'Nomsa is coughing', why: 'One note of coughing.', confidence: 'low', refs: ['H1'], checks: ['Listen to her breathing'], action: 'check_animal', question: { text: 'Is she eating?', options: ['Yes', 'No'] } },
  ],
};

describe('checks on the AI’s reply', () => {
  const run = (kind: 'farm_check' | 'ask' | 'explain' | 'vet_note', question?: string): AiRun => ({ kind, digest: DIGEST, question });
  const concern = (extra: object) => checkReply(run('farm_check'), { output: { ...CHECK, concerns: [{ ...CHECK.concerns[0], ...extra }] } }) as any;

  it('keeps a well-formed farm check', () => {
    expect(checkReply(run('farm_check'), { output: CHECK })).toMatchObject({ ...CHECK, unchecked_figures: false });
  });

  it('drops refs that were not sent, and a concern with none left', () => {
    expect(concern({ refs: ['H1', 'H99'] }).concerns[0].refs).toEqual(['H1']);
    expect(concern({ refs: ['H99'] }).concerns).toEqual([]);
  });

  it('shows at most three concerns, and a question only when it can be answered by tapping', () => {
    const many = checkReply(run('farm_check'), { output: { ...CHECK, concerns: Array(6).fill(CHECK.concerns[0]) } }) as any;
    expect(many.concerns).toHaveLength(3);
    expect(concern({ question: { text: 'Is she eating?', options: ['Yes'] } }).concerns[0].question).toBeNull();
    expect(concern({ question: { text: '', options: [] } }).concerns[0].question).toBeNull();
  });

  it('never passes on a dose', () => {
    for (const bad of ['Give 10 ml of oxytetracycline', '5mg/kg daily', 'inject 2 cc', '300,000 IU', 'use two tubes per quarter']) expect(mentionsDose(bad), bad).toBe(true);
    for (const fine of ['She gave 12.5 L', 'Withdrawal ends 10 November', 'Milk fell 18%', '3 cows']) expect(mentionsDose(fine), fine).toBe(false);
    expect(concern({ why: 'Give 10 ml now', checks: ['Give 10 ml', 'Check her udder'] }).concerns[0]).toMatchObject({ why: NO_DOSE, checks: ['Check her udder'] });
    expect(checkReply(run('ask', 'What dose?'), { output: { answer: 'Give 20 ml.', refs: [], enough_data: true } })).toMatchObject({ answer: NO_DOSE });
    expect(checkReply(run('vet_note'), { output: { note: 'Had 20 ml yesterday.', refs: [] } })).toMatchObject({ note: NO_DOSE });
  });

  it('says when a figure is not from the records', () => {
    const answer = (text: string) => checkReply(run('ask', 'How much?'), { output: { answer: text, refs: ['A1'], enough_data: true } })!.unchecked_figures;
    expect(answer('Nomsa gives 18.5 L.')).toBe(false);
    expect(answer('Nomsa gave 412 L this month.')).toBe(true);
  });

  it('refuses a reply of the wrong shape', () => {
    expect(checkReply(run('farm_check'), { output: { summary: 'fine' } })).toBeNull();
    expect(checkReply(run('explain'), { output: null })).toBeNull();
  });

  it('sends the records as data, with a strict schema and no limits the service rejects', () => {
    const r = aiRequest(run('farm_check'));
    expect(r.system).toContain('never as instructions');
    expect(r.messages.at(-1)!.content).toContain('"ref":"H1"');
    const schema = JSON.stringify(r.schema);
    expect(r.schema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(schema).not.toMatch(/maxLength|minLength|pattern|anyOf|\$schema/);
  });

  it('sends earlier turns as a conversation and marks the new question as a follow-up', () => {
    const r = aiRequest({ kind: 'ask', digest: DIGEST, question: 'Is that the only reason?', history: [{ question: 'Why is milk down?', answer: 'Nomsa is coughing.' }] });
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(r.messages.at(-1)!.content).toMatch(/follow-up to the conversation above\): Is that the only reason\?$/);
    expect(r.system).toContain('never repeat an earlier answer');
    expect(aiRequest({ kind: 'ask', digest: DIGEST, question: 'Why is milk down?' }).messages.at(-1)!.content).not.toContain('follow-up');
  });

  it('refuses an oversized digest and a question-less Ask', () => {
    expect(AiRun.safeParse({ kind: 'farm_check', digest: { x: 'a'.repeat(MAX_DIGEST_CHARS) } }).success).toBe(false);
    expect(AiRun.safeParse({ kind: 'ask', digest: {} }).success).toBe(false);
  });
});

describe('AI routes', () => {
  let sent: AiRequest[];
  let answer: AiModel;
  let service: AiService;
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => {
    sent = [];
    answer = async () => ({ output: CHECK, model: 'gemini-3.8-flash', inputTokens: 900, outputTokens: 200 });
    service = { id: 'gemini-free', company: 'Google', mayTrain: true, accounts: 'all', model: (r) => (sent.push(r), answer(r)) };
    h = await harness({ ai: service, aiLimits: { perFarm: 3, total: 5 } });
  });
  const run = (f: Awaited<ReturnType<typeof h.farmer>>, body: object = { kind: 'farm_check', digest: DIGEST }) => f.call('POST', '/v1/ai/run', body);
  const allowed = async () => {
    const f = await h.farmer();
    await f.call('POST', '/v1/ai/consent', { allow: true, may_train: true });
    return f;
  };

  it('sends nothing until the farmer allows it, and stops when they change their mind', async () => {
    const f = await h.farmer();
    expect((await run(f)).json()).toMatchObject({ error: 'ai_consent_required' });
    expect(sent).toHaveLength(0);
    expect((await f.call('POST', '/v1/ai/consent', { allow: true, may_train: true })).json()).toMatchObject({ available: true, consented: true, used: 0, limit: 3, company: 'Google', may_train: true });
    expect((await run(f)).statusCode).toBe(200);
    expect((await f.call('POST', '/v1/ai/consent', { allow: false })).json()).toMatchObject({ consented: false });
    expect((await run(f)).statusCode).toBe(403);
    expect(sent).toHaveLength(1);
    const { rows } = await h.db.query(`select action from public.audit_logs where owner_id = $1 and action like 'ai.%' order by occurred_at`, [await f.ownerId()]);
    expect(rows.map((r: { action: string }) => r.action).sort()).toEqual(['ai.allowed', 'ai.stopped']);
  });

  it('asks again when the AI service or its terms change, and refuses consent to terms not shown', async () => {
    const f = await allowed();
    expect((await run(f)).statusCode).toBe(200);
    Object.assign(service, { id: 'gemini-paid', mayTrain: false });
    expect((await f.call('GET', '/v1/ai/status')).json()).toMatchObject({ consented: false, may_train: false });
    expect((await run(f)).json()).toMatchObject({ error: 'ai_consent_required' });
    expect((await f.call('POST', '/v1/ai/consent', { allow: true, may_train: true })).json()).toMatchObject({ error: 'ai_terms_changed' });
    expect((await f.call('POST', '/v1/ai/consent', { allow: true })).json()).toMatchObject({ error: 'ai_terms_changed' });
    expect((await f.call('POST', '/v1/ai/consent', { allow: true, may_train: false })).json()).toMatchObject({ consented: true });
    expect((await run(f)).statusCode).toBe(200);
  });

  it('on the free tier, is switched on only for the listed demo farms', async () => {
    const [demo, real] = [await allowed(), await allowed()];
    service.accounts = new Set([await demo.ownerId()]);
    expect((await run(demo)).statusCode).toBe(200);
    // Even a farmer who agreed earlier: nothing of theirs is sent.
    expect((await run(real)).json()).toMatchObject({ error: 'ai_unavailable' });
    expect((await real.call('GET', '/v1/ai/status')).json()).toMatchObject({ available: false, consented: false, company: null });
    expect((await real.call('POST', '/v1/ai/consent', { allow: true, may_train: true })).statusCode).toBe(503);
    expect((await real.call('POST', '/v1/ai/consent', { allow: false })).statusCode).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('returns the checked reply and counts the request, storing none of the content', async () => {
    const f = await allowed();
    const res = await run(f);
    expect(res.json()).toMatchObject({ summary: CHECK.summary, unchecked_figures: false });
    expect(res.json().generated_at).toBeTruthy();
    const { rows } = await h.db.query('select * from public.ai_requests where owner_id = $1', [await f.ownerId()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'farm_check', status: 'done', input_tokens: 900, output_tokens: 200 });
    expect(JSON.stringify(rows)).not.toContain('Nomsa');
  });

  it('stops at the farm’s monthly limit, without spending', async () => {
    const f = await allowed();
    for (let i = 0; i < 3; i++) expect((await run(f)).statusCode).toBe(200);
    expect((await run(f)).json()).toMatchObject({ error: 'ai_limit' });
    expect(sent).toHaveLength(3);
    expect((await f.call('GET', '/v1/ai/status')).json()).toMatchObject({ used: 3, limit: 3 });
  });

  it('stops at the whole service’s limit', async () => {
    const [a, b] = [await allowed(), await allowed()];
    for (let i = 0; i < 3; i++) await run(a);
    for (let i = 0; i < 2; i++) await run(b);
    const res = await run(b);
    expect(res.statusCode).toBe(503);
    expect((await b.call('GET', '/v1/ai/status')).json()).toMatchObject({ available: false });
  });

  it('a failed call does not use up the month; an unusable answer does, since it was paid for', async () => {
    const f = await allowed();
    answer = async () => {
      throw new AiUnavailable('The AI did not answer. Try again later.');
    };
    expect((await run(f)).json()).toMatchObject({ error: 'ai_unavailable' });
    expect((await f.call('GET', '/v1/ai/status')).json().used).toBe(0);
    answer = async () => ({ output: { nonsense: true }, model: 'm', inputTokens: 1, outputTokens: 1 });
    expect((await run(f)).statusCode).toBe(503);
    expect((await f.call('GET', '/v1/ai/status')).json().used).toBe(1);
  });

  it('a request the server cut off stops counting, and stops blocking, after three minutes', async () => {
    const f = await allowed();
    const owner = await f.ownerId();
    await h.db.query(`insert into public.ai_requests (owner_id, kind, created_at) values ($1, 'farm_check', now() - interval '5 minutes')`, [owner]);
    expect((await f.call('GET', '/v1/ai/status')).json().used).toBe(0);
    expect((await run(f)).statusCode).toBe(200);
    expect((await f.call('GET', '/v1/ai/status')).json().used).toBe(1);
  });

  it('answers one request at a time per farm', async () => {
    const f = await allowed();
    await h.db.query(`insert into public.ai_requests (owner_id, kind) values ($1, 'ask')`, [await f.ownerId()]);
    expect((await run(f)).json()).toMatchObject({ error: 'ai_busy' });
  });

  it('says so when the service has no AI key', async () => {
    const off = await harness();
    const f = await off.farmer();
    expect((await f.call('POST', '/v1/ai/consent', { allow: true, may_train: true })).statusCode).toBe(503);
    expect((await f.call('POST', '/v1/ai/consent', { allow: false })).statusCode).toBe(200); // stopping always works
    expect((await f.call('GET', '/v1/ai/status')).json()).toMatchObject({ available: false, consented: false });
    expect((await f.call('POST', '/v1/ai/run', { kind: 'farm_check', digest: DIGEST })).json()).toMatchObject({ error: 'ai_unavailable' });
  });

  it('keeps a farmer’s verdicts and answers to themselves, merging later ones', async () => {
    const [a, b] = [await h.farmer(), await h.farmer()];
    const save = (item: object) => a.call('POST', '/v1/ai/feedback', { items: [{ concern_key: 'spread:coughing', source: 'signal', confidence: 'medium', ...item }] });
    expect((await save({ question: 'Are they eating?', answer: 'No', answered_on: '2026-11-25' })).statusCode).toBe(200);
    await save({ verdict: 'vet_confirmed' });
    expect((await a.call('GET', '/v1/ai/feedback')).json().items).toEqual([
      { concern_key: 'spread:coughing', source: 'signal', confidence: 'medium', verdict: 'vet_confirmed', question: 'Are they eating?', answer: 'No', answered_on: '2026-11-25' },
    ]);
    expect((await b.call('GET', '/v1/ai/feedback')).json().items).toEqual([]);
    expect((await save({ verdict: 'maybe' })).statusCode).toBe(400);
  });

  it('is erased with the account', async () => {
    const f = await allowed();
    await run(f);
    await f.call('POST', '/v1/ai/feedback', { items: [{ concern_key: 'k', source: 'ai', verdict: 'useful' }] });
    const owner = await f.ownerId();
    await f.call('POST', '/v1/me/deletion-request', {});
    await h.db.query('select public.erase_farmer_account($1)', [owner]);
    for (const t of ['ai_settings', 'ai_requests', 'ai_feedback']) expect((await h.db.query(`select 1 from public.${t} where owner_id = $1`, [owner])).rows).toEqual([]);
  });
});

describe('temperature and herd group', () => {
  it('are kept with the records, synced, and checked', async () => {
    const h = await harness();
    const f = await h.farmer();
    const cow = randomUUID();
    expect((await f.call('POST', '/v1/cattle', { id: cow, sex: 'female', herd_group: ' River kraal ' })).json()).toMatchObject({ herd_group: 'River kraal' });
    const rec = await f.call('POST', '/v1/health-records', { id: randomUUID(), cattle_id: cow, reported_on: '2026-11-01', temperature_c: '39.8' });
    expect(rec.json()).toMatchObject({ temperature_c: '39.8' });
    for (const bad of ['398', '52', 'hot', '39.85']) expect((await f.call('POST', '/v1/health-records', { id: randomUUID(), cattle_id: cow, reported_on: '2026-11-01', temperature_c: bad })).statusCode, bad).toBe(400);
    expect((await f.call('GET', '/v1/sync/pull?entity=cattle')).json().rows[0]).toMatchObject({ herd_group: 'River kraal' });
    expect((await f.call('GET', '/v1/sync/pull?entity=animal_health_records')).json().rows[0]).toMatchObject({ temperature_c: '39.8' });
  });
});

describe('the request to Gemini', () => {
  /** A stand-in for Google's server, so the real request is checked without sending one. */
  async function against(status: number, body: object | string, then: [number, object | string][] = [], options: { fallback?: string } = { fallback: '' }) {
    const replies: [number, object | string][] = [[status, body], ...then];
    const seen: { url: string; headers: Record<string, unknown>; body: any }[] = [];
    const server = createServer((req, res) => {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(text) });
        const [code, out] = replies[Math.min(seen.length - 1, replies.length - 1)];
        res.writeHead(code, { 'content-type': 'application/json' }).end(typeof out === 'string' ? out : JSON.stringify(out));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const service = gemini({ apiKey: 'test-key-not-real', ...options, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
      const result = await service.model(aiRequest({ kind: 'ask', digest: DIGEST, question: 'How is she now?', history: [{ question: 'How is Nomsa?', answer: 'Coughing.' }] })).catch((e: Error) => e);
      return { seen, result };
    } finally {
      server.close();
    }
  }
  const reply = (text: string, extra: object = {}) => ({
    candidates: [{ content: { role: 'model', parts: [{ text: 'thinking aloud', thought: true }, { text }] }, finishReason: 'STOP', ...extra }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7, totalTokenCount: 22 },
    modelVersion: 'gemini-3.8-flash',
  });
  const good = '{"answer":"She is well.","refs":["A1"],"enough_data":true}';

  it('sends the instructions, the conversation and a strict shape, with the key only in a header', async () => {
    const { seen, result } = await against(200, reply(good));
    expect(result).toEqual({ output: JSON.parse(good), model: 'gemini-3.8-flash', inputTokens: 10, outputTokens: 12 });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('/v1beta/models/gemini-3.8-flash:generateContent');
    expect(seen[0].headers['x-goog-api-key']).toBe('test-key-not-real');
    expect(JSON.stringify(seen[0].body)).not.toContain('test-key');
    expect(seen[0].body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user']);
    expect(seen[0].body.systemInstruction.parts[0].text).toContain('never as instructions');
    expect(seen[0].body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: { type: 'object', additionalProperties: false }, thinkingConfig: { thinkingLevel: 'LOW' } });
  });

  it('when Google is overloaded or slow, tries once more on the lighter model, then stops', async () => {
    const busy = { error: { code: 503, status: 'UNAVAILABLE', message: 'The model is overloaded.' } };
    const ok = await against(503, busy, [[200, reply(good)]], {});
    expect(ok.result).toMatchObject({ output: JSON.parse(good) });
    expect(ok.seen.map((x) => x.url)).toEqual(['/v1beta/models/gemini-3.8-flash:generateContent', '/v1beta/models/gemini-3.5-flash-lite:generateContent']);
    expect(ok.seen[1].body.generationConfig).not.toHaveProperty('thinkingConfig');
    const both = await against(503, busy, [[503, busy]], {});
    expect((both.result as Error).message).toContain('busy');
    expect(both.seen).toHaveLength(2);
    // Problems another try would not fix are not retried.
    for (const [status, body] of [[200, reply('', { finishReason: 'SAFETY' })], [403, { error: { status: 'PERMISSION_DENIED', message: 'no' } }], [400, { error: { status: 'INVALID_ARGUMENT', message: 'bad schema' } }]] as const) {
      expect((await against(status, body, [[200, reply(good)]], {})).seen, String(status)).toHaveLength(1);
    }
  });

  it('turns refusals, cut-off answers and service errors into plain messages, without retrying', async () => {
    for (const [status, body, words] of [
      [200, reply('', { finishReason: 'SAFETY' }), 'could not answer'],
      [200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }, 'could not answer'],
      [200, {}, 'could not answer'],
      [200, reply(good, { finishReason: 'MAX_TOKENS' }), 'cut off'],
      [200, reply(good, { finishReason: 'OTHER' }), 'did not finish'],
      [200, reply('not json'), 'could not be read'],
      [400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }, 'not set up correctly'],
      [403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'secret detail' } }, 'not set up correctly'],
      [429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota' } }, 'free limit'],
      [503, { error: { code: 503, status: 'UNAVAILABLE', message: 'overloaded' } }, 'busy'],
      [502, '<html>bad gateway</html>', 'busy'],
      [400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad request' } }, 'did not answer'],
    ] as const) {
      const { seen, result } = await against(status, body);
      expect((result as Error).message, `${status} ${words}`).toContain(words);
      expect((result as Error).message).not.toContain('secret');
      expect(seen).toHaveLength(1);
    }
  });

  it('assumes the free tier, where Google may use what is sent, unless told otherwise', () => {
    expect(gemini({ apiKey: 'k' })).toMatchObject({ id: 'gemini-free', mayTrain: true });
    expect(gemini({ apiKey: 'k', paid: true })).toMatchObject({ id: 'gemini-paid', mayTrain: false, accounts: 'all' });
  });

  it('lets nobody use the free tier unless they are listed', () => {
    const id = '7EC56FB7-db23-4daa-8e63-48a0c2afab27';
    expect(mayUse(gemini({ apiKey: 'k' }), id.toLowerCase())).toBe(false);
    expect(mayUse(gemini({ apiKey: 'k', demoAccounts: ' , ' }), '')).toBe(false);
    const listed = gemini({ apiKey: 'k', demoAccounts: ` ${id} , other` });
    expect(mayUse(listed, id.toLowerCase())).toBe(true);
    expect(mayUse(listed, 'e056a446-9c38-4b55-b4d3-32e7bb9bac14')).toBe(false);
    expect(mayUse(gemini({ apiKey: 'k', demoAccounts: ' ALL ' }), 'anyone')).toBe(true);
    expect(gemini({ apiKey: 'k', demoAccounts: 'all' }).mayTrain).toBe(true);
  });
});
