// Farm check's own findings, worked out on the phone from the records. Pure functions, no I/O and no AI:
// they work offline and give the same answer every time. The AI, when allowed, explains and adds to them.
//
// Three kinds of signal:
//   animal     several weaker signs about one animal that together deserve a look
//   spread     the same sign in several animals close together (tagged or only written in the notes)
//   herd_drop  many cows down on the same day: feed, water, heat or milking rather than one sick cow
//
// Nothing here diagnoses. Every signal lists the records behind it and how sure it is.

import { type Cattle, displayName } from '../animals/model';
import type { CareData, HealthRecord } from '../care/model';
import { OUTBREAK_DAYS, type Reminder } from '../care/reminders';
import { sessionsOn, suddenDrop, usualSessions } from '../production/alerts';
import { addDays, decline, type DeclineRule, litres, type MilkRow, perAnimal } from '../production/calc';

export type Confidence = 'low' | 'medium' | 'high';
export type SignalKind = 'animal' | 'spread' | 'herd_drop';

/** What a piece of evidence is, so the screen can show it with the right icon. */
export type EvidenceKind = 'milk' | 'health' | 'temperature' | 'calving' | 'repeat' | 'answer' | 'case';

export interface Evidence {
  kind: EvidenceKind;
  text: string;
  /** The day it is from, when it has one. */
  date?: string;
  /** The record it comes from, when there is one. */
  healthId?: string;
  cattleId?: string;
}

export interface FollowUp {
  text: string;
  options: string[];
}

export interface Signal {
  /** Changes when there is newer evidence, so a dismissed signal comes back only with something new. */
  key: string;
  kind: SignalKind;
  title: string;
  detail: string;
  confidence: Confidence;
  cattleIds: string[];
  evidence: Evidence[];
  /** A fact the records do not hold that would change how sure this is. */
  question: FollowUp | null;
  /** For a spread: what was seen. */
  sign?: SignId;
  /** The few figures that matter most, shown large. */
  stats: { label: string; value: string; tone?: 'danger' }[];
  /** What the farmer can do, in order. */
  steps: string[];
}

export interface SignalInput {
  animals: Cattle[];
  milk: MilkRow[];
  care: CareData;
  declineRule: DeclineRule;
  today: string;
}

/** What the farmer has said about earlier signals, by key. */
export type Answers = Record<string, { verdict?: string | null; answer?: string | null } | undefined>;

// --- Signs written in the notes ------------------------------------------------------------------

export const SIGNS = {
  respiratory: { label: 'coughing or hard breathing', words: /\bcough\w*|\b(?:hard|fast|noisy|difficult\w*|heavy|laboured|labored) breath\w*|\bbreath\w* (?:hard|fast|heavily)|\bnasal discharge|\brunny nose|\bnose (?:is )?running/i },
  diarrhoea: { label: 'loose dung', words: /\bdiarrh?o?ea|\bscour(?:s|ing)?\b|\b(?:loose|watery|bloody) (?:dung|stools?|manure|f(?:a)?eces)/i },
  lameness: { label: 'limping or sore feet', words: /\blimp\w*|\blame(?:ness)?\b|\bsore (?:foot|feet|hoof|hooves)|\bswollen (?:foot|feet|hoof|hooves)|\bfoot rot/i },
  mastitis: { label: 'udder or milk changes', words: /\bmastitis|\bclots?\b|\b(?:hot|hard|swollen|sore|painful)\b[^.;,]{0,20}\b(?:udder|quarter|teat)s?|\b(?:udder|quarter|teat)s?\b[^.;,]{0,20}\b(?:hot|hard|swollen|sore|painful)|\bblood in (?:the |her )?milk/i },
  tick_borne: { label: 'ticks or swollen glands', words: /\bswollen (?:glands?|lymph\w*)|\bticks?\b|\beast coast fever|\bECF\b|\bred(?:dish)? urine/i },
  mouth_sores: { label: 'blisters, mouth sores or drooling', words: /\bblisters?|\bmouth sores?|\bsores? (?:in|on) (?:the |her |his )?mouth|\bdrool\w*|\bsalivat\w*|\bfoot and mouth/i },
  skin_lumps: { label: 'lumps on the skin', words: /\b(?:skin )?(?:lumps?|nodules?)\b|\blumpy skin/i },
  fever: { label: 'fever', words: /\bfever(?:ish)?\b|\bhigh temperature/i },
  off_feed: { label: 'not eating', words: /\boff (?:her |his |their )?(?:feed|food)|\b(?:not|stopped|refus\w+(?: to)?) eat\w*|\b(?:poor|no|lost|loss of) appetite|\bwon.t eat/i },
} as const;
export type SignId = keyof typeof SIGNS;

const SIGN_IDS = Object.keys(SIGNS) as SignId[];
/** General signs need more animals before they mean anything together. */
const SPREAD_MIN: Partial<Record<SignId, number>> = { off_feed: 3 };
/** Signs a vet or the district veterinary office should hear about early. */
const REPORTABLE: SignId[] = ['mouth_sores', 'skin_lumps'];
/** Above the usual range for cattle (about 38.0 to 39.3 °C). */
export const FEVER_C = 39.5;
const HIGH_FEVER_C = 40.5;

const NEGATED = /\b(?:no|not|without|never|none|stopped|isn.t|wasn.t|hasn.t|no longer)\b[^.;,]{0,18}$/i;

/** The signs a piece of writing mentions, leaving out ones it says are absent ("no cough"). */
export function signsIn(text: string): SignId[] {
  return SIGN_IDS.filter((id) => {
    const words = new RegExp(SIGNS[id].words.source, 'gi');
    for (const m of text.matchAll(words)) {
      const before = text.slice(0, m.index).split(/[.;,\n]|\bbut\b/i).pop() ?? '';
      // "Udder is not swollen" has the "not" inside the match; "not eating" is the sign itself.
      const deniedInside = id !== 'off_feed' && /\b(?:not|no|isn.t|aren.t)\b/i.test(m[0]);
      if (!deniedInside && !NEGATED.test(before)) return true;
    }
    return false;
  });
}

interface Case {
  record: HealthRecord;
  /** Signs the farmer tagged (the kind of problem), and ones only found in the writing. */
  tagged: SignId[];
  written: SignId[];
}

export function casesFrom(care: CareData, today: string, days: number): Case[] {
  return care.health
    .filter((h) => !h.deleted_at && h.condition_status !== 'ruled_out' && h.reported_on > addDays(today, -days) && h.reported_on <= today)
    .map((record) => {
      const tagged = record.condition && record.condition in SIGNS ? [record.condition as SignId] : [];
      const written = signsIn([record.observations, record.suspected_issue, record.confirmed_diagnosis, record.notes].filter(Boolean).join('. '));
      if (record.temperature_c && Number(record.temperature_c) >= FEVER_C && !written.includes('fever')) written.push('fever');
      return { record, tagged, written: written.filter((s) => !tagged.includes(s)) };
    });
}

// --- Spread ----------------------------------------------------------------------------------------

/** The same window as the tagged outbreak warning, so the two never disagree about what is recent. */
export const SPREAD_DAYS = OUTBREAK_DAYS;
const list = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const level = (n: number, medium: number, high: number): Confidence => (n >= high ? 'high' : n >= medium ? 'medium' : 'low');

export function spreadSignals(input: SignalInput, answers: Answers = {}): Signal[] {
  const { today } = input;
  const animal = new Map(input.animals.map((a) => [a.id, a]));
  const cases = casesFrom(input.care, today, SPREAD_DAYS).filter((c) => animal.has(c.record.cattle_id));
  const out: Signal[] = [];
  for (const sign of SIGN_IDS) {
    const hits = cases.filter((c) => c.tagged.includes(sign) || c.written.includes(sign)).sort((a, b) => a.record.reported_on.localeCompare(b.record.reported_on));
    const ids = [...new Set(hits.map((c) => c.record.cattle_id))];
    if (ids.length < (SPREAD_MIN[sign] ?? 2)) continue;
    const first = hits[0].record.reported_on;
    const last = hits[hits.length - 1].record.reported_on;
    const key = `spread:${sign}:${last}:${ids.length}`;
    const groups = ids.map((id) => animal.get(id)!.herd_group?.trim().toLowerCase() || null);
    const answer = answers[key]?.answer;
    const knownTogether = groups.every((g) => g && g === groups[0]);
    const together = knownTogether || answer === 'Yes';
    const apart = (groups.every(Boolean) && new Set(groups).size === groups.length) || answer === 'No';
    const anyTagged = hits.some((c) => c.tagged.includes(sign));
    const score = (ids.length >= 3 ? 2 : 1) + (together ? 1 : 0) + (last <= addDays(first, 7) ? 1 : 0) - (anyTagged ? 0 : 1) - (apart ? 1 : 0);
    const names = ids.map((id) => displayName(animal.get(id)!));
    const group = knownTogether ? animal.get(ids[0])!.herd_group!.trim() : null;
    out.push({
      key,
      kind: 'spread',
      sign,
      title: `${ids.length} animals with ${SIGNS[sign].label}`,
      detail: [
        `${list(names)}, ${first === last ? 'on the same day' : `between ${first} and ${last}`}${group ? `, all in ${group}` : ''}.`,
        anyTagged ? null : 'Found in your notes, not tagged.',
        REPORTABLE.includes(sign) ? 'Call your vet, and keep these animals apart from the rest until they are seen.' : 'Keep sick animals apart if you can, and call your vet if more fall ill.',
      ]
        .filter(Boolean)
        .join(' '),
      confidence: level(score, 2, 4),
      cattleIds: ids,
      stats: [
        { label: 'Animals', value: String(ids.length), tone: 'danger' },
        { label: first === last ? 'Seen on' : 'Over', value: first === last ? first.slice(5).split('-').reverse().join('/') : `${Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1} days` },
        { label: 'Same group', value: together ? 'Yes' : apart ? 'No' : 'Not known' },
      ],
      steps: [
        REPORTABLE.includes(sign) ? 'Call your vet today. These signs may need reporting to the district vet office.' : 'Keep the sick animals apart from the rest if you can.',
        'Look over the rest of the herd, above all animals that share their pen or grazing.',
        REPORTABLE.includes(sign) ? 'Keep these animals apart until the vet has seen them.' : 'Call your vet if more fall ill, or if any get worse.',
      ],
      evidence: hits.map((c) => ({
        kind: 'case' as const,
        date: c.record.reported_on,
        text: `${displayName(animal.get(c.record.cattle_id)!)}: ${c.record.observations || c.record.confirmed_diagnosis || c.record.suspected_issue || SIGNS[sign].label}`,
        healthId: c.record.id,
        cattleId: c.record.cattle_id,
      })),
      question: groups.every(Boolean) || answer ? null : { text: 'Do these animals live or graze together?', options: ['Yes', 'No', 'Not sure'] },
    });
  }
  return out;
}

// --- Milk: each cow against herself and the herd -----------------------------------------------------

export const MILD_DROP_PCT = 12;

/** Yesterday against the cow's usual day, when every usual milking was recorded. */
function yesterdayChange(milk: MilkRow[], cattleId: string, today: string) {
  const cow = milk.filter((r) => r.status === 'valid' && r.cattle_id === cattleId);
  const date = addDays(today, -1);
  const from = addDays(date, -7);
  const to = addDays(date, -1);
  const usual = perAnimal(cow, from, to)[0];
  const day = perAnimal(cow, date, date)[0];
  if (!usual || usual.days < 4 || !usual.avgCl || !day || sessionsOn(cow, date) < usualSessions(cow, from, to)) return null;
  return { date, dayCl: day.totalCl, usualCl: usual.avgCl, pct: Math.round(((day.totalCl - usual.avgCl) / usual.avgCl) * 100) };
}

interface HerdMilk {
  changes: Map<string, NonNullable<ReturnType<typeof yesterdayChange>>>;
  /** The middle change across the herd when many cows dropped together, else null. */
  dropPct: number | null;
  dropped: string[];
}

function herdMilk(input: SignalInput): HerdMilk {
  const changes: HerdMilk['changes'] = new Map();
  for (const a of input.animals) {
    if (a.status !== 'active' || a.production_status !== 'lactating') continue;
    const c = yesterdayChange(input.milk, a.id, input.today);
    if (c) changes.set(a.id, c);
  }
  const dropped = [...changes].filter(([, c]) => c.pct <= -MILD_DROP_PCT).map(([id]) => id);
  const herd = changes.size >= 3 && dropped.length >= 3 && dropped.length / changes.size >= 0.4;
  const sorted = [...changes.values()].map((c) => c.pct).sort((a, b) => a - b);
  return { changes, dropped, dropPct: herd ? sorted[Math.floor(sorted.length / 2)] : null };
}

export function herdDropSignal(input: SignalInput, herd: HerdMilk = herdMilk(input), answers: Answers = {}): Signal | null {
  if (herd.dropPct === null) return null;
  const date = addDays(input.today, -1);
  const key = `herd_drop:${date}`;
  const share = herd.dropped.length / herd.changes.size;
  const answer = answers[key]?.answer;
  const name = new Map(input.animals.map((a) => [a.id, displayName(a)]));
  return {
    key,
    kind: 'herd_drop',
    title: `${herd.dropped.length} of ${herd.changes.size} cows gave less milk on ${date}`,
    detail: `When many cows drop together, look at feed, water, heat and milking first, not one sick cow.${answer && answer !== 'Nothing changed' ? ` You said what changed: ${answer.toLowerCase()}.` : ''}`,
    confidence: share >= 0.7 ? 'high' : 'medium',
    cattleIds: herd.dropped,
    stats: [
      { label: 'Cows down', value: `${herd.dropped.length} of ${herd.changes.size}`, tone: 'danger' },
      { label: 'Typical change', value: `${herd.dropPct}%`, tone: 'danger' },
      { label: 'Day', value: date.slice(5).split('-').reverse().join('/') },
    ],
    steps: [
      'Check the feed: a new batch, less of it, or a change of field?',
      'Check the water: can every cow reach clean water, and is the trough full?',
      'Think of heat, stress and milking: a hot day, a disturbance, or milking at a different time?',
    ],
    evidence: herd.dropped.map((id) => {
      const c = herd.changes.get(id)!;
      return { kind: 'milk' as const, date: c.date, text: `${name.get(id)}: ${litres(c.dayCl)} L, usually ${litres(c.usualCl)} L (${c.pct}%)`, cattleId: id };
    }),
    question: answer ? null : { text: 'Did anything change before this?', options: ['Feed', 'Water', 'Milking times', 'Nothing changed'] },
  };
}

// --- One animal: signs added up --------------------------------------------------------------------------

const RECENT_DAYS = 21;
const FRESH_DAYS = 21;
const SEVERITY_POINTS = { low: 1, moderate: 2, high: 3, critical: 4 } as const;

export function animalSignals(input: SignalInput, herd: HerdMilk = herdMilk(input), answers: Answers = {}): Signal[] {
  const { today, care } = input;
  const recentCases = casesFrom(care, today, RECENT_DAYS);
  const yearCases = casesFrom(care, today, 180);
  const out: Signal[] = [];

  for (const a of input.animals) {
    if (a.status !== 'active') continue;
    const evidence: Evidence[] = [];
    const sources = new Set<string>();
    let points = 0;
    let latest = '';
    const stats: Signal['stats'] = [];
    const add = (source: Exclude<EvidenceKind, 'case' | 'repeat' | 'calving' | 'answer'>, n: number, date: string, text: string, extra: Partial<Evidence> = {}) => {
      points += n;
      sources.add(source);
      if (date > latest) latest = date;
      evidence.push({ kind: source, date, text, cattleId: a.id, ...extra });
    };

    // Milk, unless she only moved with the herd.
    const change = herd.changes.get(a.id);
    const withHerd = herd.dropPct !== null && change && change.pct > herd.dropPct - 15;
    let milkSign = false;
    if (a.sex === 'female' && a.production_status === 'lactating' && !withHerd) {
      const drop = suddenDrop(input.milk, a.id, today);
      const fall = decline(input.milk, a.id, today, input.declineRule);
      const pct = drop ? drop.changePct : fall.state === 'decline' ? fall.changePct : change && change.pct <= -MILD_DROP_PCT ? change.pct : null;
      if (drop) add('milk', 3, drop.date, `${litres(drop.dayCl)} L on the day, usually ${litres(drop.usualCl)} L`);
      else if (fall.state === 'decline') add('milk', 2, fall.recent.to, `${litres(fall.recentAvgCl)} L a day over ${input.declineRule.recent_days} days, was ${litres(fall.baselineAvgCl)} L`);
      else if (change && change.pct <= -MILD_DROP_PCT) add('milk', 1, change.date, `${litres(change.dayCl)} L on the day, usually ${litres(change.usualCl)} L`);
      if (pct !== null) stats.push({ label: 'Milk', value: `${Math.round(pct)}%`, tone: 'danger' });
      milkSign = sources.has('milk');
    }

    // Open health concerns, and the temperature with them.
    const open = recentCases.filter((c) => c.record.cattle_id === a.id && !['recovered', 'died'].includes(c.record.recovery_status));
    for (const { record: h, tagged, written } of open) {
      const what = h.confirmed_diagnosis || h.suspected_issue || h.observations || 'Health concern';
      const n = (h.severity ? SEVERITY_POINTS[h.severity] : 1) + (h.urgent ? 1 : 0) + (written.includes('off_feed') ? 1 : 0);
      add('health', n, h.reported_on, what, { healthId: h.id });
      const temp = h.temperature_c ? Number(h.temperature_c) : null;
      if (temp !== null && temp >= FEVER_C) {
        add('temperature', temp >= HIGH_FEVER_C ? 3 : 2, h.reported_on, `Temperature ${h.temperature_c} °C, above the usual 38.0 to 39.3 °C`, { healthId: h.id });
        if (!stats.some((s) => s.label === 'Temperature')) stats.push({ label: 'Temperature', value: `${h.temperature_c} °C`, tone: 'danger' });
      }
      const again = yearCases.filter((c) => c.record.cattle_id === a.id && c.record.id !== h.id && c.record.reported_on < h.reported_on && [...tagged, ...written].some((s) => c.tagged.includes(s)));
      if (again.length) {
        points += 1;
        evidence.push({ kind: 'repeat', date: again[0].record.reported_on, text: `The same kind of problem ${again.length === 1 ? 'once' : `${again.length} times`} before in six months`, cattleId: a.id, healthId: again[0].record.id });
      }
    }

    if (!points) continue;
    // Just calved: the same signs matter more.
    const calved = care.calvings.filter((c) => !c.deleted_at && c.dam_id === a.id && c.calved_on <= today && c.calved_on > addDays(today, -FRESH_DAYS)).sort((x, y) => y.calved_on.localeCompare(x.calved_on))[0];
    if (calved) {
      points += 1;
      const days = Math.round((Date.parse(today) - Date.parse(calved.calved_on)) / 86_400_000);
      evidence.push({ kind: 'calving', date: calved.calved_on, text: `Calved ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}: the first weeks are when problems start`, cattleId: a.id });
      stats.push({ label: 'Calved', value: days === 0 ? 'Today' : `${days} days ago` });
    }

    const key = `animal:${a.id}:${latest}`;
    const answer = answers[key]?.answer;
    const udderKnown = open.some((c) => c.tagged.includes('mastitis') || c.written.includes('mastitis') || /\budder\b/i.test(c.record.observations ?? ''));
    const tempKnown = open.some((c) => c.record.temperature_c);
    const question: FollowUp | null = answer
      ? null
      : milkSign && !udderKnown
        ? { text: `Is ${displayName(a)}’s udder hot, hard or swollen?`, options: ['Yes', 'No', 'Not sure'] }
        : open.length && !tempKnown
          ? { text: `Does ${displayName(a)} feel hot to the touch?`, options: ['Yes', 'No', 'Not sure'] }
          : null;
    if (answer === 'Yes') {
      points += 1;
      sources.add('answer');
      evidence.push({ kind: 'answer', text: 'You said yes when asked about this', cattleId: a.id });
    }

    // One strong sign already has its own alert; this is for several signs that agree, or a serious one.
    if (points < 4 && !(sources.size >= 2 && points >= 3)) continue;
    const agree = sources.size >= 2;
    out.push({
      key,
      kind: 'animal',
      title: `${displayName(a)}: ${agree ? 'several signs together' : 'a serious health concern'}`,
      detail: agree ? 'Each sign alone might be nothing. Together they are worth a look today.' : 'Keep a close eye on this animal.',
      confidence: agree ? level(points, 4, 6) : 'medium',
      cattleIds: [a.id],
      evidence,
      question,
      stats: [...stats, ...(open.length ? [{ label: 'Open concerns', value: String(open.length) }] : [])].slice(0, 3),
      steps: [
        milkSign ? `Look at ${displayName(a)}’s udder and milk: heat, hardness, clots or a change of colour.` : `Look ${displayName(a)} over: eating, breathing, dung and walking.`,
        tempKnown ? `Take ${displayName(a)}’s temperature again to see if it is going up or down.` : `Take ${displayName(a)}’s temperature if you have a thermometer, and add it to the health record.`,
        'Call your vet if there is no improvement by tomorrow, or sooner if things get worse.',
      ],
    });
  }
  return out;
}

// --- All together ------------------------------------------------------------------------------------------

const ORDER: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
const KIND_ORDER: Record<SignalKind, number> = { spread: 0, animal: 1, herd_drop: 2 };

/** Every current signal, surest first; ones the farmer said are not a problem are left out. */
export function farmSignals(input: SignalInput, answers: Answers = {}): Signal[] {
  const herd = herdMilk(input);
  const drop = herdDropSignal(input, herd, answers);
  return [...spreadSignals(input, answers), ...(drop ? [drop] : []), ...animalSignals(input, herd, answers)]
    .filter((s) => answers[s.key]?.verdict !== 'not_a_problem')
    .sort((a, b) => ORDER[a.confidence] - ORDER[b.confidence] || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.cattleIds.length - a.cattleIds.length);
}

/**
 * Disease watch: spreads the tagged outbreak warning does not already cover, as reminders, so they reach Home,
 * Notifications and the phone's own alerts as soon as the record that completes them is saved.
 */
export function diseaseWatch(signals: Signal[], outbreaks: Pick<Reminder, 'key'>[], today: string): Reminder[] {
  const covered = new Set(outbreaks.map((r) => r.key));
  return signals
    .filter((s) => s.kind === 'spread' && !covered.has(`outbreak:${s.sign}`))
    .map((s) => ({
      key: `spread:${s.sign}`,
      kind: 'outbreak',
      urgency: 'active',
      due: today,
      cattleId: '',
      title: s.title,
      detail: s.detail,
      href: '/farm-check',
      notifyOffsets: [],
      alert: 'next_reminder',
    }));
}
