import { describe, expect, it } from 'vitest';
import { animalSignals, diseaseWatch, farmSignals, herdDropSignal, type SignalInput, signsIn, spreadSignals } from '../src/ai/signals';
import { computeReminders } from '../src/care/reminders';
import { milkAlerts } from '../src/production/alerts';
import { addDays, DEFAULT_DECLINE_RULE } from '../src/production/calc';
import { cow, emptyCare, health, milkFor, type Planted, PLANTED, rng, testFarm, TODAY } from './testFarm';

const ago = (d: number) => addDays(TODAY, -d);
const input = (extra: Partial<SignalInput> = {}): SignalInput => ({
  animals: ['Nomsa', 'Chanda', 'Inonge', 'Musonda'].map((id) => cow(id)),
  milk: [],
  care: emptyCare(),
  declineRule: DEFAULT_DECLINE_RULE,
  today: TODAY,
  ...extra,
});

describe('signs in the notes', () => {
  it('reads what farmers write', () => {
    expect(signsIn('Coughing and runny nose')).toEqual(['respiratory']);
    expect(signsIn('Left rear quarter hot and swollen, clots in the milk.')).toEqual(['mastitis']);
    expect(signsIn('Limping on the front left leg.')).toEqual(['lameness']);
    expect(signsIn('Watery dung, off her feed')).toEqual(['diarrhoea', 'off_feed']);
    expect(signsIn('Drooling, blisters on the tongue')).toEqual(['mouth_sores']);
    expect(signsIn('not eating since yesterday')).toEqual(['off_feed']);
  });

  it('leaves out signs the note says are absent', () => {
    expect(signsIn('No cough, eating well')).toEqual([]);
    expect(signsIn('Checked after calving, no fever')).toEqual([]);
    expect(signsIn('Udder is not swollen')).toEqual([]);
    expect(signsIn('No longer limping')).toEqual([]);
    expect(signsIn('No fever but coughing at night')).toEqual(['respiratory']);
  });

  it('does not read signs into ordinary words', () => {
    expect(signsIn('Milked early, sold to the school. Ear tag replaced.')).toEqual([]);
    expect(signsIn('Moved to the river paddock')).toEqual([]);
  });
});

describe('disease watch', () => {
  it('finds the same untagged sign in two animals, and says it came from the notes', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(4), { observations: 'Coughing' }), health('Chanda', ago(1), { observations: 'Breathing hard' })] };
    const [s] = spreadSignals(input({ care }));
    expect(s).toMatchObject({ kind: 'spread', sign: 'respiratory', cattleIds: ['Nomsa', 'Chanda'], confidence: 'low' });
    expect(s.detail).toContain('not tagged');
    expect(s.evidence).toHaveLength(2);
    expect(s.question!.options).toContain('Yes');
  });

  it('is surer when they are tagged, close together in time, and live in one group', () => {
    const animals = [cow('Nomsa', { herd_group: 'River kraal' }), cow('Chanda', { herd_group: 'river kraal ' }), cow('Inonge', { herd_group: 'River kraal' })];
    const care = { ...emptyCare(), health: animals.map((a, i) => health(a.id, ago(3 - i), { condition: 'respiratory' })) };
    const [s] = spreadSignals(input({ animals, care }));
    expect(s).toMatchObject({ confidence: 'high', question: null });
    expect(s.detail).toContain('all in River kraal');
  });

  it('uses the farmer’s answer about whether they live together', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(2), { condition: 'diarrhoea' }), health('Chanda', ago(1), { condition: 'diarrhoea' })] };
    const base = spreadSignals(input({ care }))[0];
    expect(base.confidence).toBe('medium');
    const apart = spreadSignals(input({ care }), { [base.key]: { answer: 'No' } })[0];
    expect(apart).toMatchObject({ confidence: 'low', question: null });
  });

  it('ignores old, ruled-out and removed records, one animal twice, and a lone sign', () => {
    const none = (h: ReturnType<typeof health>[]) => expect(spreadSignals(input({ care: { ...emptyCare(), health: h } }))).toEqual([]);
    none([health('Nomsa', ago(40), { observations: 'Coughing' }), health('Chanda', ago(1), { observations: 'Coughing' })]);
    none([health('Nomsa', ago(2), { observations: 'Coughing', condition_status: 'ruled_out' }), health('Chanda', ago(1), { observations: 'Coughing' })]);
    none([health('Nomsa', ago(2), { observations: 'Coughing', deleted_at: 'x' }), health('Chanda', ago(1), { observations: 'Coughing' })]);
    none([health('Nomsa', ago(2), { observations: 'Coughing' }), health('Nomsa', ago(1), { observations: 'Coughing' })]);
    none([health('Nomsa', ago(2), { observations: 'Off her feed' }), health('Chanda', ago(1), { observations: 'Off her feed' })]);
  });

  it('looks back as far as the tagged outbreak warning, so the two agree', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(25), { condition: 'diarrhoea' }), health('Chanda', ago(24), { condition: 'diarrhoea' })] };
    expect(spreadSignals(input({ care }))).toHaveLength(1);
    const outbreaks = computeReminders(care, new Set(['Nomsa', 'Chanda']), new Date(`${TODAY}T08:00:00Z`)).filter((r) => r.kind === 'outbreak');
    expect(outbreaks).toHaveLength(1);
  });

  it('counts the farmer saying they live together in the figures too', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(2), { condition: 'diarrhoea' }), health('Chanda', ago(1), { condition: 'diarrhoea' })] };
    const s = spreadSignals(input({ care }))[0];
    expect(s.stats.find((x) => x.label === 'Same group')!.value).toBe('Not known');
    expect(spreadSignals(input({ care }), { [s.key]: { answer: 'Yes' } })[0].stats.find((x) => x.label === 'Same group')!.value).toBe('Yes');
  });

  it('counts a high temperature as fever', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(2), { temperature_c: '40.1' }), health('Chanda', ago(1), { temperature_c: '39.7' }), health('Inonge', ago(1), { temperature_c: '38.8' })] };
    expect(spreadSignals(input({ care }))[0]).toMatchObject({ sign: 'fever', cattleIds: ['Nomsa', 'Chanda'] });
  });

  it('says to call the vet for signs the authorities need to hear about', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(2), { observations: 'Blisters on the mouth' }), health('Chanda', ago(1), { observations: 'Drooling' })] };
    expect(spreadSignals(input({ care }))[0].detail).toContain('Call your vet');
  });

  it('adds a reminder only for what the tagged outbreak warning does not already cover', () => {
    const tagged = { ...emptyCare(), health: [health('Nomsa', ago(2), { condition: 'mastitis' }), health('Chanda', ago(1), { condition: 'mastitis' })] };
    const active = new Set(['Nomsa', 'Chanda']);
    const now = new Date(`${TODAY}T08:00:00Z`);
    const outbreaks = computeReminders(tagged, active, now).filter((r) => r.kind === 'outbreak');
    expect(outbreaks).toHaveLength(1);
    expect(diseaseWatch(spreadSignals(input({ care: tagged })), outbreaks, TODAY)).toEqual([]);

    const untagged = { ...emptyCare(), health: [health('Nomsa', ago(2), { observations: 'Coughing' }), health('Chanda', ago(1), { observations: 'Coughing' })] };
    const none = computeReminders(untagged, active, now).filter((r) => r.kind === 'outbreak');
    expect(none).toEqual([]);
    expect(diseaseWatch(spreadSignals(input({ care: untagged })), none, TODAY)).toMatchObject([{ key: 'spread:respiratory', kind: 'outbreak', href: '/farm-check', alert: 'next_reminder' }]);
  });
});

describe('one animal: signs added up', () => {
  const milk = (factor: (id: string, date: string) => number) => milkFor(['Nomsa', 'Chanda', 'Inonge', 'Musonda'], rng(3), 0.02, factor);

  it('a small milk drop alone is nothing; with a note and a recent calving it is worth a look', () => {
    const rows = milk((id, d) => (id === 'Nomsa' && d >= ago(2) ? 0.82 : 1));
    expect(animalSignals(input({ milk: rows }))).toEqual([]);
    const care = {
      ...emptyCare(),
      health: [health('Nomsa', ago(1), { observations: 'Off her feed' })],
      calvings: [{ id: 'c', dam_id: 'Nomsa', calf_id: null, calved_on: ago(6), outcome: 'live' as const, complications: null, dry_off_on: null, observations: null, deleted_at: null, delete_reason: null, version: 1 }],
    };
    const [s] = animalSignals(input({ milk: rows, care }));
    expect(s).toMatchObject({ kind: 'animal', cattleIds: ['Nomsa'], confidence: 'medium' });
    expect(s.evidence.map((e) => e.text).join(' ')).toMatch(/usually.*Off her feed.*Calved/s);
    expect(s.question!.text).toContain('udder');
  });

  it('an answer adds to the evidence and is not asked again', () => {
    const rows = milk((id, d) => (id === 'Nomsa' && d >= ago(2) ? 0.82 : 1));
    const care = { ...emptyCare(), health: [health('Nomsa', ago(1), { observations: 'Off her feed', severity: 'moderate' })] };
    const [s] = animalSignals(input({ milk: rows, care }));
    expect(s.confidence).toBe('medium');
    const [after] = animalSignals(input({ milk: rows, care }), undefined, { [s.key]: { answer: 'Yes' } });
    expect(after.question).toBeNull();
    expect(after.evidence.at(-1)!.text).toContain('You said yes');
  });

  it('a lone sudden drop keeps its own alert and is not repeated here', () => {
    const rows = milk((id, d) => (id === 'Nomsa' && d === ago(1) ? 0.5 : 1));
    expect(milkAlerts(rows, input().animals, emptyCare(), TODAY, DEFAULT_DECLINE_RULE)).toHaveLength(1);
    expect(animalSignals(input({ milk: rows }))).toEqual([]);
  });

  it('a recovered or ruled-out concern does not count', () => {
    const care = { ...emptyCare(), health: [health('Nomsa', ago(1), { severity: 'critical', recovery_status: 'recovered' }), health('Chanda', ago(1), { severity: 'critical', condition_status: 'ruled_out' })] };
    expect(animalSignals(input({ care }))).toEqual([]);
  });
});

describe('the herd dropping together', () => {
  const rows = milkFor(['Nomsa', 'Chanda', 'Inonge', 'Musonda'], rng(5), 0.02, (_, d) => (d === ago(1) ? 0.8 : 1));

  it('is one signal about the herd, not four sick cows', () => {
    const all = farmSignals(input({ milk: rows }));
    expect(all.map((s) => s.kind)).toEqual(['herd_drop']);
    expect(all[0]).toMatchObject({ confidence: 'high', title: expect.stringContaining('4 of 4 cows') });
    expect(all[0].question!.options).toContain('Feed');
  });

  it('is not raised when a milking is missing', () => {
    const missing = rows.filter((r) => !(r.production_date === ago(1) && r.session === 'evening'));
    expect(herdDropSignal(input({ milk: missing }))).toBeNull();
  });
});

describe('the farmer’s verdict', () => {
  it('hides a signal, until there is newer evidence', () => {
    const first = [health('Nomsa', ago(4), { observations: 'Coughing' }), health('Chanda', ago(3), { observations: 'Coughing' })];
    const s = farmSignals(input({ care: { ...emptyCare(), health: first } }))[0];
    const answers = { [s.key]: { verdict: 'not_a_problem' } };
    expect(farmSignals(input({ care: { ...emptyCare(), health: first } }), answers)).toEqual([]);
    const later = [...first, health('Inonge', ago(1), { observations: 'Coughing' })];
    expect(farmSignals(input({ care: { ...emptyCare(), health: later } }), answers)).toHaveLength(1);
  });
});

// The measure: the same made-up farms, with the old warnings only and with the combined signals.
describe('test farms with known problems', () => {
  const FARMS = 40;
  const rulesFind = (f: ReturnType<typeof testFarm>) => {
    const active = new Set(f.input.animals.map((a) => a.id));
    const outbreak = computeReminders(f.input.care, active, new Date(`${TODAY}T08:00:00Z`)).some((r) => r.kind === 'outbreak');
    const alerts = milkAlerts(f.input.milk, f.input.animals, f.input.care, TODAY, f.input.declineRule).map((m) => m.cattleId);
    return { found: outbreak || alerts.some((id) => f.animals.includes(id)), raised: outbreak || alerts.length > 0 };
  };
  const WANT: Partial<Record<Planted, string>> = { untagged_spread: 'spread', tagged_spread: 'spread', combined_signs: 'animal', herd_drop: 'herd_drop' };
  const signalsFind = (f: ReturnType<typeof testFarm>) => {
    const s = farmSignals(f.input);
    return { found: s.some((x) => x.kind === WANT[f.planted] && x.cattleIds.some((id) => f.animals.includes(id))), raised: s.length > 0 };
  };

  it('finds what the rules miss without raising false alarms on quiet farms', () => {
    const table: Record<string, { farms: number; rules: number; withSignals: number }> = {};
    for (const planted of PLANTED) {
      const row = { farms: FARMS, rules: 0, withSignals: 0 };
      for (let seed = 1; seed <= FARMS; seed++) {
        const f = testFarm(planted, seed);
        const [r, s] = [rulesFind(f), signalsFind(f)];
        if (planted === 'none') {
          row.rules += Number(r.raised);
          row.withSignals += Number(r.raised || s.raised);
        } else {
          row.rules += Number(r.found);
          row.withSignals += Number(r.found || s.found);
        }
      }
      table[planted === 'none' ? 'none (false alarms)' : planted] = row;
    }
    if (process.env.SHOW_FARMS) console.table(table);

    expect(table['none (false alarms)'].withSignals).toBe(table['none (false alarms)'].rules);
    expect(table.untagged_spread.rules).toBe(0);
    expect(table.untagged_spread.withSignals).toBe(FARMS);
    expect(table.tagged_spread.withSignals).toBe(FARMS);
    expect(table.combined_signs.withSignals).toBeGreaterThanOrEqual(FARMS * 0.9);
    expect(table.herd_drop.withSignals).toBeGreaterThanOrEqual(FARMS * 0.9);
    expect(table.sudden_drop.withSignals).toBe(table.sudden_drop.rules);
  });
});
