import { describe, expect, it } from 'vitest';
import { animalDigest, buildDigest, careSpend, redact, reportFacts } from '../src/ai/digest';
import { type Feedback, mergeFeedback, mergeFromServer } from '../src/ai/feedbackModel';
import { farmSignals } from '../src/ai/signals';
import type { Customer, Expense, Sale } from '../src/finance/model';
import { addDays, DEFAULT_DECLINE_RULE } from '../src/production/calc';
import { financeReport, healthReport, type ReportInput } from '../src/reports/build';
import { cow, emptyCare, health, milkFor, rng, TODAY } from './testFarm';

const ago = (d: number) => addDays(TODAY, -d);
const farm = (): ReportInput => {
  const care = emptyCare();
  care.health.push(
    health('Nomsa', ago(3), { observations: 'Coughing. Mrs Grace Banda saw it, call +260 955 302 774', temperature_c: '39.9', responsible_person: 'Dr Phiri' }),
    health('Chanda', ago(2), { observations: 'Coughing' }),
  );
  care.treatments.push({ id: 't1', cattle_id: 'Nomsa', health_record_id: null, medication: 'Oxytetracycline', dosage_instructions: '20 ml daily', administered_by: 'Dr Phiri', started_on: ago(2), completed_on: null, requires_milk_withdrawal: true, withdrawal_period_text: null, withdrawal_ends_at: '2026-11-28T10:00:00Z', withdrawal_source: null, withdrawal_cleared_at: null, withdrawal_clearance_note: null, notes: null, deleted_at: null, delete_reason: null, version: 1 });
  const customer = { id: 'c1', name: 'Grace Banda', phone: '+260955302774', address: 'Next door' } as Customer;
  const sale = { id: 's1', customer_id: 'c1', sale_at: `${ago(1)}T08:00:00Z`, quantity: '10', price_per_litre: '12', currency: 'ZMW', total: '120.00', status: 'completed', payment_method: 'cash', notes: 'Secret note' } as Sale;
  const expense = { id: 'e1', expense_date: ago(2), category: 'veterinary_care', amount: '700.00', currency: 'ZMW', payee: 'Dr Phiri', payment_status: 'paid', status: 'active', notes: 'Paid at the clinic', care_kind: 'treatment', care_id: 't1' } as Expense;
  return {
    animals: [cow('Nomsa', { herd_group: 'River kraal', acquisition_source: 'Mr Zulu', status_details: null }), cow('Chanda', { herd_group: 'River kraal' }), cow('Inonge')],
    breeds: [],
    milk: milkFor(['Nomsa', 'Chanda', 'Inonge'], rng(1), 0.03),
    care,
    finance: { customers: [customer], prices: [], sales: [sale], payments: [], allocations: [], movements: [], expenses: [expense] } as unknown as ReportInput['finance'],
    declineRule: DEFAULT_DECLINE_RULE,
    today: TODAY,
    now: `${TODAY}T08:00:00Z`,
    farmDate: (iso) => iso.slice(0, 10),
  };
};

describe('what is sent to the AI', () => {
  const input = farm();
  const { digest, refs } = buildDigest(input, 'ZMW', farmSignals(input));
  const text = JSON.stringify(digest);

  it('has the farm’s figures from the app’s own calculations', () => {
    expect(digest).toMatchObject({ today: TODAY, herd: { active: 3, in_milk: 3 }, money: { this_month_so_far: { sales: 120, expenses: 700, sales_minus_expenses: -580 }, customers_owe_now: 120 } });
    const nomsa = (digest.animals as Record<string, unknown>[])[0];
    expect(nomsa).toMatchObject({ name: 'Nomsa', group: 'River kraal', care_cost_last_90_days: 700 });
    expect(nomsa.milk_l_per_day_last_7).toBeGreaterThan(5);
    expect(careSpend(input, 'ZMW', ago(90)).get('Nomsa')).toBe(70000);
    expect(text).toContain('39.9');
    const milk = digest.milk_summary as Record<string, unknown>;
    expect(milk).toMatchObject({ cows_milked_last_7_days: 3, cows_milked_7_days_before: 3 });
    expect(typeof milk.last_7_days_l).toBe('number');
    expect((milk.cows_that_changed_most as unknown[]).length).toBeGreaterThan(0);
  });

  it('leaves people, contact details and doses out', () => {
    for (const secret of ['Banda', '955', 'Phiri', 'Zulu', 'Next door', 'Secret note', '20 ml', 'clinic']) expect(text.includes(secret), secret).toBe(false);
    expect(text).toContain('[customer]');
    expect(text).toContain('[number]');
  });

  it('gives every citable item a ref that opens a screen', () => {
    const cited = [...text.matchAll(/"ref":"([A-Z]\d+)"/g)].map((m) => m[1]);
    expect(cited.length).toBeGreaterThan(6);
    for (const r of cited) expect(refs[r].href, r).toMatch(/^\//);
    expect(new Set(cited).size).toBe(cited.length);
  });

  it('passes on answers and dismissed concerns', () => {
    const d = buildDigest(input, 'ZMW', [], [
      { concern_key: 'a', source: 'ai', question: 'Is she eating?', answer: 'No', answered_on: TODAY },
      { concern_key: 'b', source: 'signal', verdict: 'not_a_problem', title: 'Chanda: several signs' },
    ]).digest;
    expect(d).toMatchObject({ answers: [{ question: 'Is she eating?', answer: 'No' }], not_problems: ['Chanda: several signs'] });
  });

  it('keeps a very large farm within what the server accepts', () => {
    const many = Array.from({ length: 300 }, (_, i) => cow(`Animal number ${i}`));
    const care = emptyCare();
    for (let i = 0; i < 400; i++) care.health.push(health(many[i % 300].id, ago(i % 150), { observations: 'x'.repeat(400), notes: 'y'.repeat(400) }));
    const big = buildDigest({ ...input, animals: many, care, milk: milkFor(many.slice(0, 120).map((a) => a.id), rng(2), 0.05) }, 'ZMW');
    expect(JSON.stringify(big.digest).length).toBeLessThanOrEqual(100_000);
  });

  it('for a vet note, sends one animal only', () => {
    const one = JSON.stringify(animalDigest(input, 'ZMW', 'Nomsa', farmSignals(input)).digest);
    expect(one).toContain('Oxytetracycline');
    expect(one).not.toContain('"money"');
    expect(JSON.parse(one).health).toHaveLength(1);
  });

  it('for a report, leaves out tables and columns that name people', () => {
    const f = { from: ago(30), to: TODAY, currency: 'ZMW' };
    const money = JSON.stringify(reportFacts(financeReport(input, f)));
    for (const secret of ['Banda', 'Phiri', 'clinic', 'Secret']) expect(money.includes(secret), secret).toBe(false);
    expect(reportFacts(financeReport(input, f)).lines.length).toBeGreaterThan(3);
    expect(JSON.stringify(reportFacts(healthReport(input, f)))).not.toContain('Phiri');
  });
});

describe('redacting free text', () => {
  it('removes numbers and names, and shortens', () => {
    expect(redact('Ask Joe Tembo on 0977 123 456', ['Joe Tembo'])).toBe('Ask [customer] on [number]');
    expect(redact('Milk 12.5 L on 2026-11-02', [])).toBe('Milk 12.5 L on 2026-11-02');
    expect(redact('  ', [])).toBeNull();
    expect(redact('a'.repeat(500), [])!.length).toBeLessThan(260);
  });
});

describe('feedback between phones', () => {
  const item: Feedback = { concern_key: 'k', source: 'signal', verdict: 'useful' };
  it('adds a verdict without losing the answer', () => {
    const all = mergeFeedback({ k: { concern_key: 'k', source: 'signal', answer: 'Yes', question: 'Q' } }, { ...item, answer: undefined });
    expect(all.k).toMatchObject({ answer: 'Yes', verdict: 'useful' });
  });
  it('takes the server’s copy, except over something not yet sent', () => {
    expect(mergeFromServer({ k: { ...item, title: 'Mine' } }, [{ ...item, verdict: 'vet_confirmed' }]).k).toMatchObject({ verdict: 'vet_confirmed', title: 'Mine' });
    expect(mergeFromServer({ k: { ...item, unsent: true } }, [{ ...item, verdict: 'vet_confirmed' }]).k.verdict).toBe('useful');
  });
});
