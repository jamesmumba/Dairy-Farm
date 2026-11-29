import { describe, expect, it } from 'vitest';
import { farmSignals } from '../src/ai/signals';
import { vetSummary } from '../src/ai/vetSummary';
import { describe as describeAudit } from '../src/audit/describe';
import { CARE_FORMS, fromRecord, toBody, validate } from '../src/care/forms';
import { addDays, DEFAULT_DECLINE_RULE } from '../src/production/calc';
import { toHtml } from '../src/reports/format';
import type { ReportInput } from '../src/reports/build';
import { cow, emptyCare, health, milkFor, rng, TODAY } from './testFarm';

const ago = (d: number) => addDays(TODAY, -d);
const input = (): ReportInput => {
  const care = emptyCare();
  care.health.push(
    health('Nomsa', ago(2), { condition: 'respiratory', observations: 'Coughing <b>', temperature_c: '39.9', severity: 'moderate' }),
    health('Chanda', ago(1), { condition: 'respiratory' }),
    health('Nomsa', ago(300), { observations: 'Long ago' }),
    health('Nomsa', ago(5), { observations: 'Removed by mistake', deleted_at: 'x' }),
  );
  return { animals: [cow('Nomsa', { herd_group: 'River kraal' }), cow('Chanda')], breeds: [], milk: milkFor(['Nomsa', 'Chanda'], rng(4), 0.03), care, finance: { customers: [], sales: [], payments: [], expenses: [], prices: [], movements: [], allocations: [] } as unknown as ReportInput['finance'], declineRule: DEFAULT_DECLINE_RULE, today: TODAY, now: `${TODAY}T08:00:00Z`, farmDate: (iso) => iso.slice(0, 10) };
};

describe('vet summary', () => {
  const i = input();
  const r = vetSummary(i, 'Nomsa', farmSignals(i))!;

  it('has this animal’s last six months, and similar signs in others', () => {
    const rows = Object.fromEntries(r.tables.map((t) => [t.title, t.rows]));
    expect(rows['Health concerns']).toHaveLength(1);
    expect(rows['Health concerns'][0]).toMatchObject({ temp: '39.9', state: 'Moderate, Ongoing' });
    expect(rows['Milk, last 14 days']).toHaveLength(14);
    expect(rows['Similar signs in other animals'][0].what).toContain('2 animals');
    expect(r.summary.find((s) => s.label === 'Last temperature')!.value).toBe('39.9 °C');
    expect(r.summary.find((s) => s.label === 'Group')!.value).toBe('River kraal');
  });

  it('says what is missing, and is null for an unknown animal', () => {
    expect(vetSummary(i, 'Chanda')!.missing).toEqual(['No temperature has been recorded.']);
    expect(vetSummary(i, 'nobody')).toBeNull();
  });

  it('makes a safe PDF page', () => {
    const html = toHtml(r, 'Munda Wanga');
    expect(html).toContain('Vet summary: Nomsa');
    expect(html).toContain('Coughing &lt;b&gt;');
  });
});

describe('temperature on a health concern', () => {
  const values = { cattle_id: 'c', reported_on: TODAY, condition_status: 'suspected', recovery_status: 'ongoing', urgent: false };
  it('accepts a comma, refuses nonsense, and may be left out', () => {
    expect(toBody(CARE_FORMS.health, { ...values, temperature_c: '39,8' }).temperature_c).toBe('39.8');
    expect(toBody(CARE_FORMS.health, values).temperature_c).toBeNull();
    expect(validate(CARE_FORMS.health, { ...values, temperature_c: '39,8' })).toBeNull();
    expect(validate(CARE_FORMS.health, values)).toBeNull();
    for (const bad of ['398', '52', 'hot']) expect(validate(CARE_FORMS.health, { ...values, temperature_c: bad })![0], bad).toBe('temperature_c');
    expect(fromRecord(CARE_FORMS.health, { temperature_c: '39.8' }).temperature_c).toBe('39.8');
  });
});

describe('audit history', () => {
  it('names AI permission changes', () => {
    const ctx = { animalName: () => null, customerName: () => null, breedName: () => null, milkCattle: () => null, careCattle: () => null, currency: 'ZMW', dateFormat: 'DD/MM/YYYY' } as never;
    const entry = (action: string) => describeAudit({ id: 1, action, entity_table: 'ai_settings', entity_id: 'x', reason: null, before_data: null, after_data: null, occurred_at: '' } as never, ctx)!;
    expect(entry('ai.allowed').title).toBe('AI allowed to read farm records');
    expect(entry('ai.stopped').title).toBe('AI stopped from reading farm records');
  });
});
