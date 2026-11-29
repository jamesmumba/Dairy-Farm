// One animal's page for the vet, made from the records alone (no AI, works offline). Pure.
// It has the shape of a report, so it is shown, shared as PDF and logged like one.

import { displayName, PRODUCTION_LABELS, REPRODUCTIVE_LABELS } from '../animals/model';
import { activeWithdrawal, CONDITION_LABELS, RECOVERY_LABELS, SEVERITY_LABELS } from '../care/model';
import { formatDate, formatDateTime } from '../lib/dates';
import { addDays, dailyTotals, litres, perAnimal } from '../production/calc';
import type { Report, ReportInput } from '../reports/build';
import type { Signal } from './signals';

const L = (cl: number) => `${litres(cl)} L`;
const DAYS = 180;

export function vetSummary(input: ReportInput, cattleId: string, signals: Signal[] = []): Report | null {
  const a = input.animals.find((x) => x.id === cattleId);
  if (!a) return null;
  const { today, care } = input;
  const since = addDays(today, -DAYS);
  const live = <T extends { deleted_at: string | null }>(rows: T[]) => rows.filter((r) => !r.deleted_at);
  const mine = <T extends { deleted_at: string | null; cattle_id: string }>(rows: T[]) => live(rows).filter((r) => r.cattle_id === cattleId);
  const milk = input.milk.filter((m) => m.cattle_id === cattleId);
  const avg = (from: string, to: string) => perAnimal(milk, from, to)[0];
  const last7 = avg(addDays(today, -7), addDays(today, -1));
  const before7 = avg(addDays(today, -14), addDays(today, -8));
  const days = dailyTotals(milk, addDays(today, -14), addDays(today, -1)).filter((d) => d.recorded);

  const health = mine(care.health).filter((h) => h.reported_on >= since).sort((x, y) => y.reported_on.localeCompare(x.reported_on));
  const open = health.filter((h) => !['recovered', 'died'].includes(h.recovery_status) && h.condition_status !== 'ruled_out');
  const temps = health.filter((h) => h.temperature_c);
  const treatments = mine(care.treatments).filter((x) => x.started_on >= since).sort((x, y) => y.started_on.localeCompare(x.started_on));
  const visits = mine(care.visits).filter((v) => v.visit_at.slice(0, 10) >= since).sort((x, y) => y.visit_at.localeCompare(x.visit_at));
  const calvings = live(care.calvings).filter((c) => c.dam_id === cattleId).sort((x, y) => y.calved_on.localeCompare(x.calved_on));
  const doses = mine(care.vaccinations).filter((v) => v.status === 'completed' && v.administered_on).sort((x, y) => y.administered_on!.localeCompare(x.administered_on!));
  const withdrawal = activeWithdrawal(care.treatments, cattleId, new Date(input.now));
  const related = signals.filter((s) => s.kind === 'spread' && s.cattleIds.includes(cattleId));
  const name = displayName(a);

  return {
    id: 'vet-summary',
    title: `Vet summary: ${name}`,
    period: { from: since, to: today },
    filters: { Animal: name },
    generatedAt: input.now,
    units: 'litres, kg, °C',
    missing: [
      ...(temps.length ? [] : ['No temperature has been recorded.']),
      ...(a.sex === 'female' && a.production_status === 'lactating' && !last7 ? ['No milk recorded in the last 7 days.'] : []),
    ],
    summary: [
      { label: 'Age', value: a.birth_date ? `${a.birth_date_estimated ? 'About ' : ''}born ${formatDate(a.birth_date)}` : 'Not known' },
      { label: 'Weight', value: a.weight_kg ? `${a.weight_kg} kg` : 'Not recorded' },
      { label: 'Milking', value: PRODUCTION_LABELS[a.production_status] },
      { label: 'Breeding', value: REPRODUCTIVE_LABELS[a.reproductive_status], ...(calvings[0] ? { note: `Last calved ${formatDate(calvings[0].calved_on)}` } : {}) },
      ...(a.herd_group ? [{ label: 'Group', value: a.herd_group }] : []),
      { label: 'Open concerns', value: String(open.length) },
      { label: 'Last temperature', value: temps[0] ? `${temps[0].temperature_c} °C` : 'Not recorded', ...(temps[0] ? { note: formatDate(temps[0].reported_on) } : {}) },
      ...(last7
        ? [{ label: 'Milk, last 7 days', value: `${L(last7.avgCl)} a day`, ...(before7?.avgCl ? { note: `${L(before7.avgCl)} the week before (${Math.round(((last7.avgCl - before7.avgCl) / before7.avgCl) * 100)}%)` } : {}) }]
        : []),
      { label: 'Milk withdrawal', value: withdrawal ? `Until ${formatDateTime(withdrawal.withdrawal_ends_at)}` : 'None now' },
    ],
    tables: [
      {
        title: 'Health concerns',
        columns: [
          { key: 'date', label: 'Date' },
          { key: 'what', label: 'What' },
          { key: 'seen', label: 'Seen' },
          { key: 'temp', label: '°C', numeric: true },
          { key: 'state', label: 'State' },
        ],
        rows: health.map((h) => ({
          date: formatDate(h.reported_on),
          what: [h.confirmed_diagnosis ?? h.suspected_issue ?? (h.condition ? CONDITION_LABELS[h.condition] : 'Health concern'), h.condition_status === 'confirmed' ? '(confirmed)' : h.condition_status === 'ruled_out' ? '(ruled out)' : ''].filter(Boolean).join(' '),
          seen: h.observations ?? '',
          temp: h.temperature_c ?? '',
          state: [h.severity ? SEVERITY_LABELS[h.severity] : null, RECOVERY_LABELS[h.recovery_status]].filter(Boolean).join(', '),
        })),
        empty: 'None in six months.',
      },
      {
        title: 'Treatments',
        columns: [
          { key: 'date', label: 'Started' },
          { key: 'what', label: 'Given' },
          { key: 'how', label: 'As directed' },
          { key: 'until', label: 'Milk withdrawal until' },
        ],
        rows: treatments.map((x) => ({ date: formatDate(x.started_on), what: x.medication, how: x.dosage_instructions ?? '', until: x.requires_milk_withdrawal ? formatDateTime(x.withdrawal_ends_at) : '' })),
        empty: 'None in six months.',
      },
      {
        title: 'Vet visits',
        columns: [
          { key: 'date', label: 'Date' },
          { key: 'why', label: 'Why' },
          { key: 'found', label: 'Found' },
        ],
        rows: visits.map((v) => ({ date: formatDateTime(v.visit_at), why: v.purpose ?? '', found: v.findings ?? '' })),
        empty: 'None in six months.',
      },
      {
        title: 'Milk, last 14 days',
        columns: [
          { key: 'date', label: 'Day' },
          { key: 'litres', label: 'Litres', numeric: true },
        ],
        rows: days.map((d) => ({ date: formatDate(d.date), litres: litres(d.cl) })),
        empty: 'No milk recorded.',
      },
      {
        title: 'Last vaccinations',
        columns: [
          { key: 'date', label: 'Given' },
          { key: 'what', label: 'Vaccine' },
        ],
        rows: doses.slice(0, 6).map((v) => ({ date: formatDate(v.administered_on), what: v.vaccine_name })),
        empty: 'None recorded.',
      },
      {
        title: 'Similar signs in other animals',
        columns: [
          { key: 'what', label: 'What' },
          { key: 'who', label: 'Details' },
        ],
        rows: related.map((s) => ({ what: s.title, who: s.detail })),
        empty: 'None noticed.',
      },
    ],
    definitions: [
      'From the records on this phone for the last six months. It does not diagnose.',
      'Milk is the cow’s daily average on days with records, up to yesterday.',
      'Treatments are as the farmer recorded them.',
    ],
  };
}
