// Measures the AI on the made-up test farms (apps/mobile/test/testFarm.ts): for each planted problem,
// how often the farm check names the right animals, and how often it raises something on a quiet farm.
//
//   GEMINI_API_KEY=... npm run ai-eval -- --farms 5
//
// This calls the AI service (free up to Google's limits, then paid): one request per farm and kind (5 farms = 30 requests). It prints the
// tokens used, so the cost can be worked out. Without --yes it only says what it would do.

import { gemini } from '../src/aiModel.js';
import { type AiRun, aiRequest, checkReply } from '../src/ai.js';
import { buildDigest } from '../../mobile/src/ai/digest.js';
import { farmSignals } from '../../mobile/src/ai/signals.js';
import type { ReportInput } from '../../mobile/src/reports/build.js';
import { PLANTED, testFarm } from '../../mobile/test/testFarm.js';

const arg = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const farms = arg('farms', 3);
const requests = farms * PLANTED.length;
if (!process.argv.includes('--yes')) {
  console.log(`This sends ${requests} requests to the AI, which count towards its free limit or your bill. Run again with --yes to go ahead.`);
  process.exit(0);
}
const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('Set GEMINI_API_KEY first.');
const ai = gemini({ apiKey: key, model: process.env.GEMINI_MODEL }).model;

let input = 0;
let output = 0;
const table: Record<string, Record<string, number>> = {};
for (const planted of PLANTED) {
  const row = { farms, found: 0, raised_anything: 0, failed: 0 };
  for (let seed = 1; seed <= farms; seed++) {
    const farm = testFarm(planted, seed);
    const report = { ...farm.input, breeds: [], finance: { customers: [], sales: [], payments: [], expenses: [] }, now: `${farm.input.today}T08:00:00Z`, farmDate: (iso: string) => iso.slice(0, 10) } as unknown as ReportInput;
    // The AI gets no signals here: this arm measures what it finds from the records by itself.
    const run: AiRun = { kind: 'farm_check', digest: buildDigest(report, 'ZMW', process.argv.includes('--with-signals') ? farmSignals(farm.input) : []).digest };
    try {
      const reply = await ai(aiRequest(run));
      input += reply.inputTokens;
      output += reply.outputTokens;
      const result = checkReply(run, reply) as { concerns: { title: string; why: string }[] } | null;
      if (!result) {
        row.failed++;
        continue;
      }
      const text = result.concerns.map((c) => `${c.title} ${c.why}`).join(' ');
      if (result.concerns.length) row.raised_anything++;
      const named = farm.animals.filter((id) => new RegExp(`\\b${id}\\b`).test(text)).length;
      if (farm.animals.length && (planted === 'herd_drop' ? result.concerns.length > 0 && named >= 2 : named === farm.animals.length)) row.found++;
    } catch (err) {
      row.failed++;
      console.error(planted, seed, (err as Error).message);
    }
  }
  table[planted] = row;
}
console.table(table);
console.log(`Tokens: ${input} in, ${output} out.`);
