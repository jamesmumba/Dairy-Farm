import { type Href, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { AllowAi, ConfidencePill, confirmStop, RefLinks, UncheckedNote, UsageLine } from '../ai/parts';
import { buildDigest, type Ref } from '../ai/digest';
import { saveFeedback, useFeedback } from '../ai/feedback';
import { type Feedback, type Verdict, VERDICT_LABELS } from '../ai/feedbackModel';
import type { Confidence, FollowUp, Signal } from '../ai/signals';
import { type Concern, concernKey, type FarmCheckReply, runAi, saveCheck, useAiRun, useAiStatus, useCurrency, useFarmSignals, useSavedCheck } from '../ai/store';
import { formatDateTime } from '../lib/dates';
import { getJson, setJson } from '../lib/localDb';
import { useReportInput } from '../reports/useReportInput';
import { Button, ChipButton, Notice } from '../ui/form';
import { Card, IconLine, ListGroup, ListRow, SectionHeader } from '../ui/kit';
import { spacing, type, useTheme } from '../ui/theme';
import { useSyncRefresh } from '../ui/useSyncRefresh';

// Farm check: what the app has noticed in the records (worked out on the phone, offline), and the AI's
// weekly review when the farmer has allowed it. Each concern shows its evidence, how sure it is, a
// question when a fact is missing, something to do, and a way to say whether it was right.

const MAX_SHOWN = 3;
const WEEK_MS = 7 * 86_400_000;
const AUTO_TRIED = 'ai.autoTried';
const AUTO_RETRY_MS = 6 * 3_600_000;

function Question({ ask, onAnswer }: { ask: FollowUp; onAnswer: (a: string) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ color: t.text, ...type.cardTitle }}>{ask.text}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {ask.options.map((o) => (
          <ChipButton key={o} label={o} onPress={() => onAnswer(o)} />
        ))}
      </View>
    </View>
  );
}

/** Was it right? Kept on the phone and sent when connected. */
function Verdicts({ saved, onPick }: { saved?: Feedback; onPick: (v: Verdict) => void }) {
  const t = useTheme();
  if (saved?.verdict) {
    return (
      <IconLine icon="check-circle-outline" color={t.textMuted} textStyle={type.caption}>
        You said: {VERDICT_LABELS[saved.verdict].toLowerCase()}. Thank you.
      </IconLine>
    );
  }
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ color: t.textMuted, ...type.caption }}>Was this right?</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {(Object.keys(VERDICT_LABELS) as Verdict[]).map((v) => (
          <ChipButton key={v} label={VERDICT_LABELS[v]} onPress={() => onPick(v)} />
        ))}
      </View>
    </View>
  );
}

interface View3 {
  key: string;
  source: 'signal' | 'ai';
  title: string;
  why: string;
  confidence: Confidence;
  question: FollowUp | null;
  saved?: Feedback;
}

function ConcernCard({ c, children }: { c: View3; children?: React.ReactNode }) {
  const t = useTheme();
  const say = (extra: Partial<Feedback>) => saveFeedback({ concern_key: c.key, source: c.source, confidence: c.confidence, title: c.title, ...extra });
  return (
    <Card gap={spacing.sm}>
      <ConfidencePill value={c.confidence} />
      <Text accessibilityRole="header" style={{ color: t.text, ...type.cardTitle }}>
        {c.title}
      </Text>
      <Text style={{ color: t.text, ...type.bodySmall }}>{c.why}</Text>
      {children}
      {c.question && !c.saved?.answer ? (
        <Question ask={c.question} onAnswer={(answer) => say({ question: c.question!.text, answer, answered_on: new Date().toISOString().slice(0, 10) })} />
      ) : null}
      {c.saved?.answer ? (
        <Text style={{ color: t.textMuted, ...type.caption }}>
          {c.saved.question} You answered: {c.saved.answer}.
        </Text>
      ) : null}
      <Verdicts saved={c.saved} onPick={(verdict) => say({ verdict })} />
    </Card>
  );
}

/** What to do about the animals concerned. */
function AnimalActions({ ids, names, herd }: { ids: string[]; names: Map<string, string>; herd?: boolean }) {
  if (!ids.length) return null;
  const one = ids.length === 1 ? ids[0] : null;
  return (
    <ListGroup>
      {one && !herd ? <ListRow icon="stethoscope" title="Record what you see" subtitle="A health concern on this animal" onPress={() => router.push({ pathname: '/care/[kind]/new', params: { kind: 'health', cattle_id: one } } as Href)} /> : null}
      {herd ? null : ids.slice(0, 4).map((id) => <ListRow key={id} icon="medical-bag" title={`Vet summary: ${names.get(id) ?? 'animal'}`} subtitle="One page to show or send to your vet" onPress={() => router.push(`/vet-summary/${id}` as Href)} />)}
      {herd ? <ListRow icon="chart-line-variant" title="Milk production" subtitle="See each cow’s milk" onPress={() => router.push('/production')} /> : null}
    </ListGroup>
  );
}

export default function FarmCheck() {
  const t = useTheme();
  const refreshControl = useSyncRefresh();
  const input = useReportInput();
  const currency = useCurrency();
  const signals = useFarmSignals();
  const feedback = useFeedback();
  const saved = useSavedCheck();
  const { status, refresh, allow } = useAiStatus();
  const { busy, error, run } = useAiRun<FarmCheckReply>();
  const [showAll, setShowAll] = useState(false);
  const names = new Map(input.animals.map((a) => [a.id, a.name || a.ear_tag || 'animal']));

  const check = async () => {
    const { digest, refs } = buildDigest(input, currency, signals, Object.values(feedback));
    const reply = await run(() => runAi<FarmCheckReply>('farm_check', digest));
    if (reply) saveCheck({ reply, refs });
    void refresh();
  };

  // The weekly review: once, when the page is opened and the last one is over a week old.
  const canRun = !!status?.consented && status.available && status.used < status.limit;
  const due = !saved || Date.parse(input.now) - Date.parse(saved.reply.generated_at) > WEEK_MS;
  const started = useRef(false);
  const hasRecords = input.animals.length > 0;
  useEffect(() => {
    if (started.current || !canRun || !due || !hasRecords) return;
    started.current = true;
    // After a failed try, not again on its own for a while: "Write my review" is still there.
    const tried = getJson<string>(AUTO_TRIED);
    if (tried && Date.now() - Date.parse(tried) < AUTO_RETRY_MS) return;
    setJson(AUTO_TRIED, new Date().toISOString());
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once when it first becomes possible
  }, [canRun, due, hasRecords]);

  const shown = showAll ? signals : signals.slice(0, MAX_SHOWN);
  const signalView = (s: Signal): View3 => ({ key: s.key, source: 'signal', title: s.title, why: s.detail, confidence: s.confidence, question: s.question, saved: feedback[s.key] });
  const aiConcerns = (saved?.reply.concerns ?? [])
    .map((c) => ({ c, key: concernKey(c, saved!.reply.generated_at) }))
    .filter(({ key }) => feedback[key]?.verdict !== 'not_a_problem');
  const aiView = (c: Concern, key: string): View3 => ({ key, source: 'ai', title: c.title, why: c.why, confidence: c.confidence, question: c.question, saved: feedback[key] });
  const animalsIn = (refs: string[], map: Record<string, Ref>) => [...new Set(refs.flatMap((r) => (map[r]?.href.startsWith('/animal/') ? [map[r].href.slice('/animal/'.length)] : [])))];

  return (
    <ScrollView refreshControl={<RefreshControl {...refreshControl} />} style={{ backgroundColor: t.background }} contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl }}>
      <SectionHeader title="Noticed in your records" />
      {signals.length ? (
        shown.map((s) => (
          <ConcernCard key={s.key} c={signalView(s)}>
            <View style={{ gap: 2 }}>
              {s.evidence.map((e, i) => (
                <Text key={i} style={{ color: t.textMuted, ...type.secondary }}>
                  • {e.text}
                </Text>
              ))}
            </View>
            <AnimalActions ids={s.cattleIds} names={names} herd={s.kind === 'herd_drop'} />
          </ConcernCard>
        ))
      ) : (
        <Notice tone="success" title="Nothing new">
          No signs that add up to a concern. Your usual reminders still appear in Notifications.
        </Notice>
      )}
      {signals.length > MAX_SHOWN && !showAll ? <Button label={`Show ${signals.length - MAX_SHOWN} more`} variant="text" onPress={() => setShowAll(true)} /> : null}
      <Text style={{ color: t.textMuted, ...type.caption }}>Worked out on this phone, also offline. It does not diagnose: when in doubt, call your vet.</Text>

      <SectionHeader title="Weekly review" />
      <AllowAi status={status} allow={allow} />
      {error ? <Notice tone="error">{error}</Notice> : null}
      {busy ? <Notice title="Writing your review">Reading your records. This can take a minute.</Notice> : null}
      {saved ? (
        <>
          <Card gap={spacing.sm}>
            <Text style={{ color: t.textMuted, ...type.caption }}>{formatDateTime(saved.reply.generated_at)}</Text>
            {saved.reply.summary.map((s) => (
              <Text key={s} style={{ color: t.text, ...type.body }}>
                {s}
              </Text>
            ))}
            <UncheckedNote show={saved.reply.unchecked_figures} />
            <Text style={{ color: t.textMuted, ...type.micro }}>Written by AI from your records. It can be wrong.</Text>
          </Card>
          {aiConcerns.map(({ c, key }) => (
            <ConcernCard key={key} c={aiView(c, key)}>
              {c.checks.map((x) => (
                <Text key={x} style={{ color: t.textMuted, ...type.secondary }}>
                  • {x}
                </Text>
              ))}
              {c.action === 'call_vet' ? (
                <IconLine icon="phone-outline" color={t.danger}>
                  Call your vet about this.
                </IconLine>
              ) : null}
              <RefLinks refs={c.refs} map={saved.refs} />
              {c.action === 'review_records' ? null : <AnimalActions ids={animalsIn(c.refs, saved.refs)} names={names} />}
            </ConcernCard>
          ))}
          {!aiConcerns.length ? <Text style={{ color: t.textMuted, ...type.bodySmall }}>No further concerns in this review.</Text> : null}
        </>
      ) : null}
      {canRun && !busy ? <Button label={saved ? 'Review again now' : 'Write my review'} variant="secondary" onPress={() => void check()} /> : null}
      {status?.consented ? (
        <ListGroup>
          <ListRow icon="message-question-outline" title="Ask your farm" subtitle="A question about your animals, milk or money" href="/ask" />
        </ListGroup>
      ) : null}
      <UsageLine status={status} />
      {status?.consented ? <Button label="Stop using the AI" variant="text" onPress={() => confirmStop(allow)} /> : null}
    </ScrollView>
  );
}
