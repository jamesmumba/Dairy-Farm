// The figures behind "What Farm check watched". Pure, so it can be tested without the screen.

import type { Reminder } from '../care/reminders';
import { addDays, dailyTotals, summarize } from '../production/calc';
import type { ReportInput } from '../reports/build';
import type { IconName } from '../ui/kit';
import { casesFrom, type Signal, SPREAD_DAYS } from './signals';

export type Status = 'ok' | 'look' | 'act';

export interface Tile {
  key: string;
  icon: IconName;
  label: string;
  value: string;
  note: string;
  status: Status;
  href: string;
  /** Daily figures for a small trend line. */
  spark?: number[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The tiles, from the records and reminders already on the phone. Pure. */
export function watchTiles(input: ReportInput, signals: Signal[], reminders: Reminder[]): Tile[] {
  const { today, care, animals, milk } = input;
  const active = new Set(animals.filter((a) => a.status === 'active').map((a) => a.id));
  const cases = casesFrom(care, today, SPREAD_DAYS).filter((c) => active.has(c.record.cattle_id) && (c.tagged.length || c.written.length));
  const withSigns = new Set(cases.map((c) => c.record.cattle_id)).size;
  // The warnings Home and Notifications show: tagged outbreaks and Disease watch alike.
  const outbreaks = reminders.filter((r) => r.kind === 'outbreak');
  const spreads = outbreaks.length;
  const open = care.health.filter((h) => !h.deleted_at && active.has(h.cattle_id) && !['recovered', 'died'].includes(h.recovery_status) && h.condition_status !== 'ruled_out');
  const flagged = signals.filter((s) => s.kind === 'animal').length;
  const week = summarize(milk, addDays(today, -7), addDays(today, -1)).totalCl;
  const before = summarize(milk, addDays(today, -14), addDays(today, -8)).totalCl;
  const change = before ? Math.round(((week - before) / before) * 100) : null;
  const herdDrop = signals.some((s) => s.kind === 'herd_drop');
  const of = (kind: Reminder['kind'], urgency?: Reminder['urgency'][]) => reminders.filter((r) => r.kind === kind && (!urgency || urgency.includes(r.urgency))).length;
  const vaccLate = of('vaccination', ['overdue']);
  const vaccSoon = of('vaccination', ['today', 'upcoming']);
  const calvings = of('expected_calving');
  const checks = of('pregnancy_check');
  const withdrawals = of('withdrawal');

  return [
    {
      key: 'spread',
      icon: 'virus-outline',
      label: 'Illness spreading',
      value: spreads ? plural(spreads, 'warning') : 'None seen',
      note: spreads ? outbreaks[0].title + (spreads > 1 ? ` and ${spreads - 1} more` : '') : withSigns ? `${plural(withSigns, 'animal')} unwell in ${SPREAD_DAYS} days, nothing shared` : `No signs of illness in ${SPREAD_DAYS} days`,
      status: spreads ? 'act' : 'ok',
      href: '/reports/herd-health',
    },
    {
      key: 'sick',
      icon: 'stethoscope',
      label: 'Animals unwell',
      value: open.length ? plural(new Set(open.map((h) => h.cattle_id)).size, 'animal') : 'None',
      note: flagged ? `${plural(flagged, 'animal')} with several signs` : open.length ? `${plural(open.length, 'open concern')}, none adding up` : 'No open health concerns',
      status: flagged ? 'act' : open.length ? 'look' : 'ok',
      href: '/reports/health',
    },
    {
      key: 'milk',
      icon: 'water-outline',
      label: 'Milk, last 7 days',
      value: change === null ? 'No records' : `${change >= 0 ? '+' : ''}${change}%`,
      note: herdDrop ? 'Many cows dropped on the same day' : change === null ? 'Record milk to see the trend' : 'Against the 7 days before',
      status: herdDrop || (change !== null && change <= -15) ? 'act' : change !== null && change <= -8 ? 'look' : 'ok',
      href: '/production',
      spark: change === null ? undefined : dailyTotals(milk, addDays(today, -14), addDays(today, -1)).map((d) => d.cl),
    },
    {
      key: 'vaccinations',
      icon: 'needle',
      label: 'Vaccinations',
      value: vaccLate ? `${vaccLate} overdue` : vaccSoon ? `${vaccSoon} due soon` : 'Up to date',
      note: vaccLate && vaccSoon ? `${vaccSoon} more due within 30 days` : vaccLate ? 'Give them, or record that they were given' : vaccSoon ? 'Within the next 30 days' : 'Nothing due in 30 days',
      status: vaccLate ? 'act' : vaccSoon ? 'look' : 'ok',
      href: '/reminders',
    },
    {
      key: 'breeding',
      icon: 'heart-pulse',
      label: 'Calvings and checks',
      value: calvings ? `${calvings} due` : checks ? `${checks} check${checks === 1 ? '' : 's'}` : 'Nothing due',
      note: calvings ? `Calving within 30 days${checks ? `; ${plural(checks, 'pregnancy check')} due` : ''}` : checks ? 'Pregnancy checks due soon' : 'No calvings or checks soon',
      status: calvings || checks ? 'look' : 'ok',
      href: '/reminders',
    },
    {
      key: 'withdrawal',
      icon: 'water-off-outline',
      label: 'Milk withdrawals',
      value: withdrawals ? plural(withdrawals, 'cow') : 'None',
      note: withdrawals ? 'Their milk is not for sale' : 'All milk can be sold',
      status: withdrawals ? 'act' : 'ok',
      href: '/reminders',
    },
  ];
}

