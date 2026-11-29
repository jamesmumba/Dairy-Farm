import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { type Href, router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { AskBar, ConcernCard, type ConcernView } from '../ai/concernCard';
import { buildDigest, type Ref } from '../ai/digest';
import { saveFeedback, useFeedback } from '../ai/feedback';
import type { Feedback } from '../ai/feedbackModel';
import { AllowAi, confirmStop, RefLinks, UncheckedNote, UsageMeter } from '../ai/parts';
import { WatchGrid } from '../ai/watch';
import { watchTiles } from '../ai/watchTiles';
import { useReminders } from '../care/useReminders';
import type { Signal } from '../ai/signals';
import { concernKey, type FarmCheckReply, runAi, saveCheck, useAiRun, useAiStatus, useCurrency, useFarmSignals, useSavedCheck } from '../ai/store';
import { displayName } from '../animals/model';
import { formatDateTime } from '../lib/dates';
import { getJson, setJson } from '../lib/localDb';
import { addDays, dailyTotals, summarize } from '../production/calc';
import { dayLabel, L } from '../production/format';
import { useReportInput } from '../reports/useReportInput';
import { BarChart } from '../ui/BarChart';
import { Button, ChipButton, Notice } from '../ui/form';
import { ListGroup, ListRow, SectionHeader } from '../ui/kit';
import { radius, shadow, spacing, type, useTheme } from '../ui/theme';
import { useSyncRefresh } from '../ui/useSyncRefresh';

// Farm check: what the app has noticed in the records (worked out on the phone, offline), and the AI's
// weekly review when the farmer has allowed it. A summary first, then each concern in full.

const MAX_SHOWN = 3;
const WEEK_MS = 7 * 86_400_000;
const AUTO_TRIED = 'ai.autoTried';
const AUTO_RETRY_MS = 6 * 3_600_000;
const KIND_ICON = { spread: 'virus-outline', animal: 'cow', herd_drop: 'chart-line-variant' } as const;

/** The deep green summary at the top: how many things need a look, and how the farm is doing. */
function Summary({ count, checked, chips }: { count: number; checked: string | null; chips: { icon: React.ComponentProps<typeof MaterialCommunityIcons>['name']; text: string }[] }) {
  const t = useTheme();
  return (
    <View style={{ backgroundColor: t.hero, borderRadius: radius.card, padding: spacing.md + 4, gap: spacing.md, ...shadow }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' }}>
          <MaterialCommunityIcons name={count ? 'clipboard-alert-outline' : 'clipboard-check-outline'} size={28} color={t.onHero} importantForAccessibility="no" />
        </View>
        <View style={{ flex: 1, gap: 2 }} accessible>
          <Text accessibilityRole="header" style={{ color: t.onHero, ...type.headline }}>
            {count ? `${count} thing${count === 1 ? '' : 's'} worth a look` : 'All clear'}
          </Text>
          <Text style={{ color: t.heroMuted, ...type.bodySmall }}>{count ? 'Most urgent first.' : 'Nothing in your records adds up to a concern.'}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {chips.map((c) => (
          <View key={c.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.sm + 2, paddingVertical: 6, borderRadius: radius.chip, backgroundColor: 'rgba(255,255,255,0.14)' }}>
            <MaterialCommunityIcons name={c.icon} size={16} color={t.onHero} importantForAccessibility="no" />
            <Text style={{ color: t.onHero, ...type.secondary, fontWeight: '600' }}>{c.text}</Text>
          </View>
        ))}
      </View>
    </View>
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
  const { reminders } = useReminders();
  const name = useMemo(() => new Map(input.animals.map((a) => [a.id, displayName(a)])), [input.animals]);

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

  const say = (key: string, source: 'signal' | 'ai', title: string, confidence: Feedback['confidence']) => (f: Partial<Feedback>) =>
    saveFeedback({ concern_key: key, source, confidence, title, ...f });

  // The farm at a glance: animals, open health concerns, and milk this week against last.
  const { today, care, animals, milk } = input;
  const active = animals.filter((a) => a.status === 'active').length;
  const openHealth = care.health.filter((h) => !h.deleted_at && !['recovered', 'died'].includes(h.recovery_status) && h.condition_status !== 'ruled_out').length;
  const week = summarize(milk, addDays(today, -7), addDays(today, -1)).totalCl;
  const before = summarize(milk, addDays(today, -14), addDays(today, -8)).totalCl;
  const change = before ? Math.round(((week - before) / before) * 100) : null;

  const aiConcerns = (saved?.reply.concerns ?? [])
    .map((c) => ({ c, key: concernKey(c, saved!.reply.generated_at) }))
    .filter(({ key }) => feedback[key]?.verdict !== 'not_a_problem');
  const animalsIn = (refs: string[], map: Record<string, Ref>) => [...new Set(refs.flatMap((r) => (map[r]?.href.startsWith('/animal/') ? [map[r].href.slice('/animal/'.length)] : [])))];

  const signalView = (s: Signal): ConcernView => ({
    key: s.key,
    source: 'signal',
    icon: KIND_ICON[s.kind],
    title: s.title,
    why: s.detail,
    confidence: s.confidence,
    stats: s.stats,
    animals: s.kind === 'animal' ? [] : s.cattleIds.map((id) => ({ id, name: name.get(id) ?? 'Animal' })),
    evidence: s.evidence.map((e) => ({ kind: e.kind, text: e.text, date: e.date })),
    steps: s.steps,
    question: s.question,
    saved: feedback[s.key],
  });

  /** Her daily milk over two weeks, so a drop is seen and not only read. */
  const milkChart = (id: string) => {
    const days = dailyTotals(milk.filter((m) => m.cattle_id === id), addDays(today, -14), addDays(today, -1));
    if (days.filter((d) => d.recorded).length < 5) return null;
    return <BarChart title={`${name.get(id) ?? 'Her'} milk, last 14 days`} bars={days.map((d) => ({ key: d.date, label: dayLabel(d.date), short: String(Number(d.date.slice(8))), value: d.cl, missing: !d.recorded }))} format={L} height={72} />;
  };

  const signalActions = (s: Signal) => {
    if (s.kind === 'herd_drop') return <ListGroup><ListRow icon="chart-line-variant" title="See each cow’s milk" href="/production" /></ListGroup>;
    const one = s.kind === 'animal' ? s.cattleIds[0] : null;
    return (
      <ListGroup>
        {one ? <ListRow icon="stethoscope" title="Record what you see" subtitle={`A health concern on ${name.get(one)}`} onPress={() => router.push({ pathname: '/care/[kind]/new', params: { kind: 'health', cattle_id: one } } as Href)} /> : null}
        {s.cattleIds.slice(0, one ? 1 : 3).map((id) => (
          <ListRow key={id} icon="medical-bag" title={`Vet summary: ${name.get(id)}`} subtitle="One page to show or send to your vet" onPress={() => router.push({ pathname: '/vet-summary/[id]', params: { id } })} />
        ))}
      </ListGroup>
    );
  };

  const shown = showAll ? signals : signals.slice(0, MAX_SHOWN);
  const total = signals.length + aiConcerns.length;

  return (
    <ScrollView refreshControl={<RefreshControl {...refreshControl} />} style={{ backgroundColor: t.background }} contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl }}>
      <Summary
        count={total}
        checked={saved ? formatDateTime(saved.reply.generated_at) : null}
        chips={[
          { icon: 'cow', text: `${active} animals` },
          { icon: 'stethoscope', text: `${openHealth} open concern${openHealth === 1 ? '' : 's'}` },
          ...(change !== null ? [{ icon: (change >= 0 ? 'trending-up' : 'trending-down') as 'trending-up', text: `Milk ${change >= 0 ? '+' : ''}${change}% this week` }] : []),
        ]}
      />
      {status?.consented ? <AskBar /> : null}

      <AllowAi status={status} allow={allow} />
      {status?.consented && status.available ? (
        <View style={{ backgroundColor: t.surface, borderRadius: radius.card, overflow: 'hidden', ...shadow }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2, backgroundColor: t.primarySoft }}>
            <MaterialCommunityIcons name="text-box-search-outline" size={22} color={t.primary} importantForAccessibility="no" />
            <Text accessibilityRole="header" style={{ flex: 1, color: t.primary, ...type.cardTitle }}>
              This week, in short
            </Text>
            <Text style={{ color: t.primary, ...type.micro, fontWeight: '700' }}>WRITTEN BY AI</Text>
          </View>
          <View style={{ padding: spacing.md, gap: spacing.sm }}>
            {busy ? <Notice title="Writing your review">Reading your records. This can take a minute.</Notice> : null}
            {error ? <Notice tone="error">{error}</Notice> : null}
            {saved ? (
              <>
                {saved.reply.summary.map((s, i) =>
                  i === 0 ? (
                    <Text key={s} style={{ color: t.text, ...type.sectionTitle }}>
                      {s}
                    </Text>
                  ) : (
                    <View key={s} style={{ flexDirection: 'row', gap: spacing.sm }}>
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.primary, marginTop: 9 }} />
                      <Text style={{ flex: 1, color: t.text, ...type.body }}>{s}</Text>
                    </View>
                  ),
                )}
                <UncheckedNote show={saved.reply.unchecked_figures} />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: t.border }}>
                  <MaterialCommunityIcons name={aiConcerns.length ? 'lightbulb-on-outline' : 'check-decagram-outline'} size={20} color={aiConcerns.length ? t.attention : t.primary} importantForAccessibility="no" />
                  <Text style={{ flex: 1, color: t.textMuted, ...type.caption }}>
                    {aiConcerns.length ? `${aiConcerns.length} more to look at, below` : 'Nothing more for you to look at'} · {formatDateTime(saved.reply.generated_at)}
                  </Text>
                  {canRun && !busy ? <ChipButton icon="refresh" label="Review again" onPress={() => void check()} /> : null}
                </View>
              </>
            ) : !busy ? (
              <>
                <Text style={{ color: t.text, ...type.body }}>A short read of your week: milk, health and money, and anything worth a look.</Text>
                {canRun ? <Button label="Write my review" onPress={() => void check()} /> : null}
              </>
            ) : null}
          </View>
        </View>
      ) : null}

      {signals.length ? <SectionHeader title="Noticed in your records" /> : null}
      {signals.length ? (
        shown.map((s) => (
          <ConcernCard
            key={s.key}
            c={signalView(s)}
            chart={s.kind === 'animal' && s.evidence.some((e) => e.kind === 'milk') ? milkChart(s.cattleIds[0]) : null}
            actions={signalActions(s)}
            onFeedback={say(s.key, 'signal', s.title, s.confidence)}
          />
        ))
      ) : null}
      {signals.length > MAX_SHOWN && !showAll ? <Button label={`Show ${signals.length - MAX_SHOWN} more`} variant="text" onPress={() => setShowAll(true)} /> : null}

      {aiConcerns.length ? <SectionHeader title="From the AI review" /> : null}
      {aiConcerns.map(({ c, key }) => (
        <ConcernCard
          key={key}
          c={{
            key,
            source: 'ai',
            icon: c.action === 'call_vet' ? 'phone-alert-outline' : 'lightbulb-on-outline',
            title: c.title,
            why: c.why,
            confidence: c.confidence,
            animals: animalsIn(c.refs, saved!.refs).map((id) => ({ id, name: name.get(id) ?? 'Animal' })),
            evidence: [],
            steps: c.checks,
            callVet: c.action === 'call_vet',
            question: c.question,
            saved: feedback[key],
          }}
          below={<RefLinks refs={c.refs} map={saved!.refs} />}
          onFeedback={say(key, 'ai', c.title, c.confidence)}
        />
      ))}

      <SectionHeader title="What Farm check watched" />
      <WatchGrid tiles={watchTiles(input, signals, reminders)} />
      <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
        <MaterialCommunityIcons name="cellphone-check" size={18} color={t.textMuted} importantForAccessibility="no" />
        <Text style={{ flex: 1, color: t.textMuted, ...type.caption }}>Worked out on this phone, also offline. It does not diagnose: when in doubt, call your vet.</Text>
      </View>
      <UsageMeter status={status} onStop={() => confirmStop(allow)} />
    </ScrollView>
  );
}
