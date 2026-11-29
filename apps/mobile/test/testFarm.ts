// Made-up farms with known problems planted in them, to measure what Farm check finds and what it
// raises for nothing. Everything is seeded, so a farm is the same every time.

import type { Cattle } from '../src/animals/model';
import type { CareData, HealthRecord } from '../src/care/model';
import { addDays, DEFAULT_DECLINE_RULE, type MilkRow } from '../src/production/calc';
import type { SignalInput } from '../src/ai/signals';

export const TODAY = '2026-11-20';

/** A small seeded random number generator (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const emptyCare = (): CareData => ({ health: [], visits: [], treatments: [], breeding: [], checks: [], calvings: [], vaccinations: [], schedules: [], actions: [] });

export const cow = (id: string, extra: Partial<Cattle> = {}): Cattle =>
  ({
    id,
    ear_tag: null,
    name: id,
    breed_id: null,
    sex: 'female',
    birth_date: '2021-01-01',
    birth_date_estimated: false,
    weight_kg: null,
    dam_id: null,
    sire_id: null,
    reproductive_status: 'open',
    production_status: 'lactating',
    herd_group: null,
    notes: null,
    status: 'active',
    status_date: null,
    status_details: null,
    deleted_at: null,
    version: 1,
    ...extra,
  }) as Cattle;

let n = 0;
export const health = (cattle_id: string, reported_on: string, extra: Partial<HealthRecord> = {}): HealthRecord => ({
  id: `h${++n}`,
  cattle_id,
  first_symptoms_on: null,
  reported_on,
  observations: null,
  suspected_issue: null,
  confirmed_diagnosis: null,
  condition_status: 'suspected',
  condition: null,
  severity: null,
  urgent: false,
  temperature_c: null,
  responsible_person: null,
  follow_up_on: null,
  recovery_status: 'ongoing',
  notes: null,
  deleted_at: null,
  delete_reason: null,
  version: 1,
  ...extra,
});

/** Morning and evening milk for each cow over four weeks, with `noise` (0.06 = up to 6% either way). */
export function milkFor(ids: string[], random: () => number, noise: number, factor: (id: string, date: string) => number = () => 1): MilkRow[] {
  const rows: MilkRow[] = [];
  for (const id of ids) {
    const base = 7 + random() * 5;
    for (let i = 28; i >= 1; i--) {
      const date = addDays(TODAY, -i);
      for (const session of ['morning', 'evening'] as const) {
        const q = base * (session === 'evening' ? 0.75 : 1) * (1 - noise + random() * 2 * noise) * factor(id, date);
        rows.push({ id: `${id}${date}${session}`, cattle_id: id, production_date: date, session, quantity: q.toFixed(1), status: 'valid', restricted: false });
      }
    }
  }
  return rows;
}

export type Planted = 'none' | 'untagged_spread' | 'tagged_spread' | 'combined_signs' | 'herd_drop' | 'sudden_drop';
export const PLANTED: Planted[] = ['none', 'untagged_spread', 'tagged_spread', 'combined_signs', 'herd_drop', 'sudden_drop'];

export interface TestFarm {
  planted: Planted;
  input: SignalInput;
  /** The animals the planted problem is about. */
  animals: string[];
}

const COUGHS = ['Coughing since last night', 'Breathing hard after walking to water', 'Runny nose and a dry cough'];
/** Ordinary notes every farm has: nothing spreading, some mentioning a sign only to rule it out. */
const ROUTINE = ['Hoof trimmed, walking well', 'Small cut on the left leg from the fence', 'Checked after calving, no fever and eating well', 'Dehorning wound healing, not swollen'];

export function testFarm(planted: Planted, seed: number): TestFarm {
  const random = rng(seed * 7919 + PLANTED.indexOf(planted));
  const ids = Array.from({ length: 10 }, (_, i) => `Cow${i + 1}`);
  const pick = [...ids].sort(() => random() - 0.5);
  const care = emptyCare();
  // Background: two or three ordinary records on other animals.
  for (let i = 0; i < 3; i++) care.health.push(health(pick[9 - i], addDays(TODAY, -2 - Math.floor(random() * 18)), { observations: ROUTINE[Math.floor(random() * ROUTINE.length)], severity: 'low', recovery_status: 'recovered' }));
  const yesterday = addDays(TODAY, -1);
  let factor: (id: string, date: string) => number = () => 1;
  let animals: string[] = [];

  if (planted === 'untagged_spread') {
    animals = pick.slice(0, 3);
    animals.forEach((id, i) => care.health.push(health(id, addDays(TODAY, -6 + i * 2), { observations: COUGHS[i], severity: 'low', recovery_status: 'recovering' })));
  } else if (planted === 'tagged_spread') {
    animals = pick.slice(0, 2);
    animals.forEach((id, i) => care.health.push(health(id, addDays(TODAY, -5 + i), { condition: 'diarrhoea', severity: 'moderate' })));
  } else if (planted === 'combined_signs') {
    animals = [pick[0]];
    care.calvings.push({ id: 'cal', dam_id: pick[0], calf_id: null, calved_on: addDays(TODAY, -6), outcome: 'live', complications: null, dry_off_on: null, observations: null, deleted_at: null, delete_reason: null, version: 1 });
    care.health.push(health(pick[0], addDays(TODAY, -1), { observations: 'Off her feed this morning', severity: 'low' }));
    factor = (id, date) => (id === pick[0] && date >= addDays(TODAY, -2) ? 0.82 : 1);
  } else if (planted === 'herd_drop') {
    animals = pick.slice(0, 8);
    factor = (id, date) => (animals.includes(id) && date === yesterday ? 0.78 : 1);
  } else if (planted === 'sudden_drop') {
    animals = [pick[0]];
    factor = (id, date) => (id === pick[0] && date === yesterday ? 0.55 : 1);
  }
  return { planted, animals, input: { animals: ids.map((id) => cow(id)), milk: milkFor(ids, random, 0.06, factor), care, declineRule: DEFAULT_DECLINE_RULE, today: TODAY } };
}
