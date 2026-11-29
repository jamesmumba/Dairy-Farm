// What is sent to the AI: a compact summary of the farm, made on the phone with the same calculations
// as the reports. Pure. Items the AI may point to carry a short `ref`; `refs` maps it back to a screen.
//
// Left out on purpose: customers, payees, sellers, vets and other people's names, phone numbers,
// addresses, photos, medicine doses and the farmer's own name and contact details. Free text the farmer
// wrote is included (that is where the signs are), with customers' names and phone numbers removed.

import { type Cattle, displayName } from '../animals/model';
import { CONDITION_LABELS, RECOVERY_LABELS } from '../care/model';
import { summarize as summarizeMoney, toCents } from '../finance/calc';
import { CATEGORY_LABELS } from '../finance/model';
import { addDays, dailyTotals, lastMonthRange, litres, perAnimal, periodRange, summarize as summarizeMilk } from '../production/calc';
import type { Report, ReportInput } from '../reports/build';
import type { Feedback } from './feedbackModel';
import type { Signal } from './signals';

export interface Ref {
  label: string;
  href: string;
}
export interface Digest {
  digest: Record<string, unknown>;
  refs: Record<string, Ref>;
}

const MAX_CHARS = 95_000;
const NOTE_CHARS = 240;
const num = (cl: number | null | undefined) => (cl === null || cl === undefined ? null : Number(litres(cl)));
const cents = (c: number) => Number((c / 100).toFixed(2));

/** Free text without phone numbers or customers' names, and not too long. */
export function redact(text: string | null | undefined, names: string[]): string | null {
  if (!text?.trim()) return null;
  // Nine digits or more is a phone number; a date is not.
  let out = text.trim().replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => (m.replace(/\D/g, '').length >= 9 && !/\d{4}-\d{2}-\d{2}/.test(m) ? '[number]' : m));
  for (const name of names) {
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped.length >= 3) out = out.replace(new RegExp(`(?<!\\w)${escaped}(?!\\w)`, 'gi'), '[customer]');
  }
  return out.length > NOTE_CHARS ? `${out.slice(0, NOTE_CHARS)}…` : out;
}

const compact = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '')) as Partial<T>;

const ageMonths = (a: Cattle, today: string) =>
  a.birth_date ? Math.max(0, (Number(today.slice(0, 4)) - Number(a.birth_date.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(a.birth_date.slice(5, 7))) : null;

/** Money recorded against each animal's care in the last 90 days, in the farm's currency. */
export function careSpend(input: ReportInput, currency: string, from: string): Map<string, number> {
  const owner = new Map<string, string>();
  const { care } = input;
  for (const rows of [care.health, care.visits, care.treatments, care.breeding, care.checks, care.vaccinations]) for (const r of rows) owner.set(r.id, r.cattle_id);
  for (const c of care.calvings) owner.set(c.id, c.dam_id);
  const out = new Map<string, number>();
  for (const e of input.finance.expenses) {
    const id = e.care_id ? owner.get(e.care_id) : undefined;
    if (id && e.status === 'active' && e.currency === currency && e.expense_date >= from && e.expense_date <= input.today) out.set(id, (out.get(id) ?? 0) + toCents(e.amount));
  }
  return out;
}

export function buildDigest(input: ReportInput, currency: string, signals: Signal[] = [], feedback: Feedback[] = []): Digest {
  const { today, care, finance } = input;
  const refs: Record<string, Ref> = {};
  const counters: Record<string, number> = {};
  const ref = (letter: string, label: string, href: string) => {
    const r = `${letter}${(counters[letter] = (counters[letter] ?? 0) + 1)}`;
    refs[r] = { label, href };
    return r;
  };
  const customers = finance.customers.map((c) => c.name).sort((a, b) => b.length - a.length);
  const note = (t: string | null | undefined) => redact(t, customers);
  const since = (days: number) => addDays(today, -days);
  const live = <T extends { deleted_at: string | null }>(rows: T[]) => rows.filter((r) => !r.deleted_at);

  // Animals, with their milk
  const last7 = new Map(perAnimal(input.milk, since(7), since(1)).map((y) => [y.cattle_id, y]));
  const prev7 = new Map(perAnimal(input.milk, since(14), since(8)).map((y) => [y.cattle_id, y]));
  const last30 = new Map(perAnimal(input.milk, since(30), since(1)).map((y) => [y.cattle_id, y]));
  const spend = careSpend(input, currency, since(90));
  const breed = new Map(input.breeds.map((b) => [b.id, b.name]));
  const herd = input.animals.filter((a) => !a.deleted_at && (a.status === 'active' || (a.status_date ?? '') >= since(180))).slice(0, 300);
  const animalRef = new Map<string, string>();
  const name = (id: string | null | undefined) => {
    const a = id ? input.animals.find((x) => x.id === id) : undefined;
    return a ? displayName(a) : null;
  };
  const animals = herd.map((a) => {
    const r = ref('A', displayName(a), `/animal/${a.id}`);
    animalRef.set(a.id, r);
    const [w, p] = [last7.get(a.id), prev7.get(a.id)];
    return compact({
      ref: r,
      name: displayName(a),
      breed: a.breed_id ? breed.get(a.breed_id) : null,
      sex: a.sex,
      age_months: ageMonths(a, today),
      group: a.herd_group ?? null,
      status: a.status === 'active' ? null : a.status,
      left_on: a.status === 'active' ? null : a.status_date,
      left_because: a.status_reason ?? null,
      milking: a.production_status === 'not_applicable' ? null : a.production_status,
      reproduction: a.reproductive_status === 'not_applicable' ? null : a.reproductive_status,
      milk_l_per_day_last_7: num(w?.avgCl),
      milk_l_per_day_7_before: num(p?.avgCl),
      milk_change_pct: w && p && p.avgCl ? Math.round(((w.avgCl - p.avgCl) / p.avgCl) * 100) : null,
      milk_l_last_30_days: num(last30.get(a.id)?.totalCl),
      care_cost_last_90_days: spend.has(a.id) ? cents(spend.get(a.id)!) : null,
    });
  });
  const of = (id: string) => ({ animal: animalRef.get(id) ?? null, name: name(id) });

  // Health and care
  const health = live(care.health)
    .filter((h) => h.reported_on >= since(180))
    .sort((a, b) => b.reported_on.localeCompare(a.reported_on))
    .slice(0, 80)
    .map((h) =>
      compact({
        ref: ref('H', `${name(h.cattle_id) ?? 'Animal'}: health concern ${h.reported_on}`, `/care/health/${h.id}`),
        ...of(h.cattle_id),
        reported: h.reported_on,
        kind: h.condition ? CONDITION_LABELS[h.condition] : null,
        seen: note(h.observations),
        suspected: note(h.suspected_issue),
        confirmed_by_vet: note(h.confirmed_diagnosis),
        ruled_out: h.condition_status === 'ruled_out' || null,
        temperature_c: h.temperature_c ? Number(h.temperature_c) : null,
        severity: h.severity,
        now: RECOVERY_LABELS[h.recovery_status],
        notes: note(h.notes),
      }),
    );
  const treatments = live(care.treatments)
    .filter((t) => t.started_on >= since(90))
    .slice(0, 60)
    .map((t) =>
      compact({
        ref: ref('T', `${name(t.cattle_id) ?? 'Animal'}: treatment ${t.started_on}`, `/care/treatment/${t.id}`),
        ...of(t.cattle_id),
        given: note(t.medication),
        started: t.started_on,
        completed: t.completed_on,
        milk_withdrawal_ends: t.requires_milk_withdrawal ? t.withdrawal_ends_at : null,
      }),
    );
  const calvings = live(care.calvings)
    .filter((c) => c.calved_on >= since(365))
    .slice(0, 60)
    .map((c) => compact({ ref: ref('C', `${name(c.dam_id) ?? 'Animal'}: calving ${c.calved_on}`, `/care/calving/${c.id}`), ...of(c.dam_id), calved: c.calved_on, outcome: c.outcome, complications: note(c.complications) }));
  const pregnancy = live(care.checks)
    .filter((c) => (c.examined_on ?? c.scheduled_on ?? '') >= since(300))
    .slice(0, 60)
    .map((c) =>
      compact({
        ref: ref('P', `${name(c.cattle_id) ?? 'Animal'}: pregnancy check`, `/care/pregnancy-check/${c.id}`),
        ...of(c.cattle_id),
        due: c.result === 'pending' ? c.scheduled_on : null,
        examined: c.examined_on,
        result: c.result,
        expected_calving: c.expected_calving_on,
      }),
    );
  const overdueDoses = live(care.vaccinations).filter((v) => v.status === 'scheduled' && v.due_on && v.due_on < today);
  const actions = live(care.actions)
    .filter((x) => x.action_on >= since(60))
    .slice(0, 40)
    .map((x) => compact({ ref: ref('W', `${name(x.cattle_id) ?? 'Animal'}: what was done ${x.action_on}`, `/care/action/${x.id}`), ...of(x.cattle_id), on: x.action_on, because: note(x.alert_reason), did: x.action_taken, status: x.status, outcome: note(x.outcome) }));

  // Milk: this week against last, and which cows made the difference, so "why" has facts to stand on
  const week = summarizeMilk(input.milk, since(7), since(1));
  const before7 = summarizeMilk(input.milk, since(14), since(8));
  const moved = [...new Set([...last7.keys(), ...prev7.keys()])]
    .map((id) => ({ id, now: last7.get(id)?.totalCl ?? 0, was: prev7.get(id)?.totalCl ?? 0 }))
    .filter((c) => c.now !== c.was)
    .sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was))
    .slice(0, 6);
  const milkSummary = {
    ref: ref('K', 'Milk production', '/production'),
    last_7_days_l: num(week.totalCl),
    the_7_days_before_l: num(before7.totalCl),
    change_pct: before7.totalCl ? Math.round(((week.totalCl - before7.totalCl) / before7.totalCl) * 100) : null,
    cows_milked_last_7_days: week.cows,
    cows_milked_7_days_before: before7.cows,
    l_per_cow_per_day_last_7: num(week.avgPerCowDayCl),
    l_per_cow_per_day_before: num(before7.avgPerCowDayCl),
    held_back_for_withdrawal_last_7_l: num(week.restrictedCl),
    cows_that_changed_most: moved.map((c) =>
      compact({
        animal: animalRef.get(c.id) ?? null,
        name: name(c.id),
        last_7_days_l: num(c.now),
        the_7_days_before_l: num(c.was),
        change_l: num(c.now - c.was),
        why_possible: !c.was ? 'started being milked' : !c.now ? 'not milked this week (dried off, sold or not recorded)' : null,
      }),
    ),
    calved_in_last_30_days: live(care.calvings).filter((c) => c.calved_on >= since(30)).map((c) => compact({ animal: animalRef.get(c.dam_id) ?? null, name: name(c.dam_id), calved: c.calved_on })),
  };

  // Money
  const month = periodRange('month', today);
  const before = lastMonthRange(today);
  const money = (from: string, to: string) => {
    const s = summarizeMoney(currency, from, to, finance, input.farmDate);
    return {
      from,
      to,
      milk_sold_l: num(s.litresCl),
      sales: cents(s.revenueCents),
      received: cents(s.receiptsCents),
      expenses: cents(s.expensesCents),
      sales_minus_expenses: cents(s.operatingResultCents),
      spent_on: Object.fromEntries(s.byCategory.map((c) => [CATEGORY_LABELS[c.category], cents(c.cents)])),
    };
  };
  const owed = summarizeMoney(currency, month.from, today, finance, input.farmDate).outstandingCents;

  const digest: Record<string, unknown> = {
    today,
    currency,
    herd: { active: herd.filter((a) => a.status === 'active').length, in_milk: herd.filter((a) => a.status === 'active' && a.production_status === 'lactating').length },
    signals: signals.slice(0, 8).map((s) => ({ ref: ref('S', s.title, '/farm-check'), title: s.title, detail: s.detail, confidence: s.confidence, evidence: s.evidence.map((e) => note(e.text)) })),
    animals,
    health,
    treatments,
    calvings,
    pregnancy_checks: pregnancy,
    overdue_vaccinations: overdueDoses.map((v) => compact({ ...of(v.cattle_id), vaccine: v.vaccine_name, due: v.due_on })).slice(0, 40),
    actions_taken: actions,
    milk_summary: milkSummary,
    milk_l_by_day: dailyTotals(input.milk, since(28), since(1)).filter((d) => d.recorded).map((d) => [d.date, num(d.cl)]),
    money: { ref: ref('M', 'Money summary', '/finance'), this_month_so_far: money(month.from, today), last_month: money(before.from, before.to), customers_owe_now: cents(owed) },
    answers: feedback.filter((f) => f.answer && f.question).slice(0, 20).map((f) => ({ question: f.question, answer: f.answer, on: f.answered_on ?? null })),
    not_problems: feedback.filter((f) => f.verdict === 'not_a_problem' && f.title).slice(0, 20).map((f) => f.title),
  };

  // A very large farm: keep the newest and leave out the rest, rather than fail.
  for (const [key, keep] of [['milk_l_by_day', 14], ['health', 40], ['treatments', 20], ['actions_taken', 10], ['pregnancy_checks', 20], ['animals', 200], ['animals', 120]] as const) {
    if (JSON.stringify(digest).length <= MAX_CHARS) break;
    const rows = digest[key] as unknown[];
    digest[key] = key === 'milk_l_by_day' ? rows.slice(-keep) : rows.slice(0, keep);
    digest.shortened = true;
  }
  return { digest, refs };
}

/** One animal for the vet note, with anything similar in the herd. */
export function animalDigest(input: ReportInput, currency: string, cattleId: string, signals: Signal[]): Digest {
  const { digest, refs } = buildDigest(input, currency, signals.filter((s) => s.cattleIds.includes(cattleId)));
  const all = digest as Record<string, Record<string, unknown>[]>;
  const me = Object.entries(refs).find(([r, v]) => r.startsWith('A') && v.href === `/animal/${cattleId}`)?.[0];
  const mine = (rows: Record<string, unknown>[]) => rows.filter((r) => r.animal === me);
  return {
    refs,
    digest: {
      today: digest.today,
      animal: all.animals.find((a) => a.ref === me),
      health: mine(all.health),
      treatments: mine(all.treatments),
      calvings: mine(all.calvings),
      pregnancy_checks: mine(all.pregnancy_checks),
      actions_taken: mine(all.actions_taken),
      signals: digest.signals,
    },
  };
}

export interface Fact {
  label: string;
  value: string;
  note?: string;
}

const PEOPLE = /customer|payee|paid to|supplier|veterinarian|\bvet\b|attending|person|details|notes?|reference/i;

/** A report's figures for "Explain this": no table that names people, no notes. */
export function reportFacts(report: Report): { lines: Fact[]; tables: { title: string; rows: Record<string, string>[] }[] } {
  return {
    lines: report.summary.map((s) => ({ label: s.label, value: s.value, ...(s.note ? { note: s.note } : {}) })),
    tables: report.tables
      .filter((t) => t.rows.length && !/customer|payment|sales?$/i.test(t.title))
      .map((t) => {
        const columns = t.columns.filter((c) => !PEOPLE.test(c.label) && !PEOPLE.test(c.key));
        return { title: t.title, rows: t.rows.slice(0, 25).map((r) => Object.fromEntries(columns.map((c) => [c.label, String(r[c.key] ?? '')]))) };
      }),
  };
}
