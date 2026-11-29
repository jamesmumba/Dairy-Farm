import { describe, expect, it } from 'vitest';
import { farmSignals } from '../src/ai/signals';
import { watchTiles } from '../src/ai/watchTiles';
import type { Reminder } from '../src/care/reminders';
import { addDays, DEFAULT_DECLINE_RULE } from '../src/production/calc';
import type { ReportInput } from '../src/reports/build';
import { cow, emptyCare, health, milkFor, rng, TODAY } from './testFarm';

const ago = (d: number) => addDays(TODAY, -d);
const farm = (care = emptyCare(), factor?: (id: string, date: string) => number): ReportInput => ({
  animals: ['Nomsa', 'Chanda', 'Inonge', 'Musonda'].map((id) => cow(id)),
  breeds: [],
  milk: milkFor(['Nomsa', 'Chanda', 'Inonge', 'Musonda'], rng(9), 0.02, factor),
  care,
  finance: { customers: [], sales: [], payments: [], expenses: [], prices: [], movements: [], allocations: [] } as unknown as ReportInput['finance'],
  declineRule: DEFAULT_DECLINE_RULE,
  today: TODAY,
  now: `${TODAY}T08:00:00Z`,
  farmDate: (iso) => iso.slice(0, 10),
});
const reminder = (kind: Reminder['kind'], urgency: Reminder['urgency'], title = '') => ({ kind, urgency, title }) as Reminder;
const tiles = (input: ReportInput, reminders: Reminder[] = []) => Object.fromEntries(watchTiles(input, farmSignals(input), reminders).map((t) => [t.key, t]));

describe('what Farm check watched', () => {
  it('on a quiet farm, says every area is fine, with a milk trend', () => {
    const all = tiles(farm());
    expect(Object.values(all).map((t) => t.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    expect(all.spread.value).toBe('None seen');
    expect(all.milk.spark).toHaveLength(14);
    for (const t of Object.values(all)) expect(t.href).toMatch(/^\//);
  });

  it('marks what needs a look or action', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(2), { observations: 'Coughing' }), health('Chanda', ago(1), { observations: 'Coughing' })] };
    const all = tiles(farm(care, (_, d) => (d === ago(1) ? 0.7 : 1)), [reminder('outbreak', 'active', '2 animals with coughing or hard breathing'), reminder('vaccination', 'overdue'), reminder('vaccination', 'upcoming'), reminder('withdrawal', 'active'), reminder('expected_calving', 'upcoming')]);
    // The same warnings Home shows, so the tile and Home never disagree.
    expect(all.spread).toMatchObject({ status: 'act', value: '1 warning', note: '2 animals with coughing or hard breathing' });
    expect(all.sick).toMatchObject({ status: 'look', value: '2 animals' });
    expect(all.milk.status).toBe('act');
    expect(all.vaccinations).toMatchObject({ status: 'act', value: '1 overdue', note: '1 more due within 30 days' });
    expect(all.withdrawal).toMatchObject({ status: 'act', value: '1 cow' });
    expect(all.breeding).toMatchObject({ status: 'look', value: '1 due' });
  });

  it('without milk records, says so instead of a figure', () => {
    expect(tiles({ ...farm(), milk: [] }).milk).toMatchObject({ value: 'No records', status: 'ok', spark: undefined });
  });
});
