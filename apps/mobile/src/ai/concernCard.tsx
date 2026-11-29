// One concern on Farm check, laid out so it reads at a glance and still has the whole story: what it is
// and how sure, the figures that matter, the animals, the milk trend, the evidence in order, what to do,
// a question when a fact is missing, and "Was this right?".

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { type Href, router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { dayLabel } from '../production/format';
import { ChipButton, Expander } from '../ui/form';
import { Avatar, IconBadge, type IconName, type Tint } from '../ui/kit';
import { minTouch, radius, shadow, spacing, type, useTheme } from '../ui/theme';
import { type Feedback, type Verdict, VERDICT_LABELS } from './feedbackModel';
import type { Confidence, EvidenceKind, FollowUp } from './signals';

export const CONFIDENCE: Record<Confidence, { label: string; tint: Tint; filled: number }> = {
  high: { label: 'Quite sure', tint: 'red', filled: 3 },
  medium: { label: 'Worth checking', tint: 'straw', filled: 2 },
  low: { label: 'Not sure yet', tint: 'sky', filled: 1 },
};

const TINT_COLOR = { green: 'primary', sky: 'info', straw: 'attention', red: 'danger' } as const;
const TINT_SOFT = { green: 'primarySoft', sky: 'infoSoft', straw: 'attentionSoft', red: 'dangerSoft' } as const;

const EVIDENCE_ICON: Record<EvidenceKind | 'check', IconName> = {
  milk: 'water-outline',
  health: 'stethoscope',
  temperature: 'thermometer',
  calving: 'baby-bottle-outline',
  repeat: 'history',
  answer: 'comment-check-outline',
  case: 'clipboard-text-outline',
  check: 'magnify',
};

/** How sure, in words and as a three-step meter. */
export function ConfidenceMeter({ value }: { value: Confidence }) {
  const t = useTheme();
  const c = CONFIDENCE[value];
  const color = t[TINT_COLOR[c.tint]];
  return (
    <View accessible accessibilityLabel={`How sure: ${c.label}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
      <View style={{ flexDirection: 'row', gap: 3 }}>
        {[1, 2, 3].map((i) => (
          <View key={i} style={{ width: 14, height: 6, borderRadius: 3, backgroundColor: i <= c.filled ? color : t.border }} />
        ))}
      </View>
      <Text style={{ color, ...type.caption, fontWeight: '700' }}>{c.label}</Text>
    </View>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'danger' }) {
  const t = useTheme();
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={{ flex: 1, minWidth: 90, padding: spacing.sm + 2, borderRadius: radius.control, backgroundColor: tone ? t.dangerSoft : t.background, gap: 2 }}>
      <Text style={{ color: t.textMuted, ...type.micro }}>{label}</Text>
      <Text style={{ color: tone ? t.danger : t.text, ...type.figure, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </View>
  );
}

function AnimalChip({ id, name }: { id: string; name: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}`}
      onPress={() => router.push({ pathname: '/animal/[id]', params: { id } })}
      android_ripple={{ color: t.ripple }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingLeft: 3, paddingRight: spacing.sm + 2, minHeight: 36, borderRadius: radius.chip, borderWidth: 1, borderColor: t.border, overflow: 'hidden' }}
    >
      <Avatar name={name} size={28} />
      <Text style={{ color: t.text, ...type.secondary, fontWeight: '600' }}>{name}</Text>
    </Pressable>
  );
}

function Heading({ children }: { children: string }) {
  const t = useTheme();
  return <Text style={{ color: t.textMuted, ...type.micro, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' }}>{children}</Text>;
}

export interface ConcernView {
  key: string;
  source: 'signal' | 'ai';
  icon: IconName;
  title: string;
  why: string;
  confidence: Confidence;
  stats?: { label: string; value: string; tone?: 'danger' }[];
  animals: { id: string; name: string }[];
  evidence: { kind: EvidenceKind | 'check'; text: string; date?: string }[];
  steps: string[];
  callVet?: boolean;
  question: FollowUp | null;
  saved?: Feedback;
}

const EVIDENCE_SHOWN = 4;

export function ConcernCard({ c, chart, actions, below, onFeedback }: { c: ConcernView; chart?: ReactNode; actions?: ReactNode; below?: ReactNode; onFeedback: (f: Partial<Feedback>) => void }) {
  const t = useTheme();
  const [allEvidence, setAllEvidence] = useState(false);
  const conf = CONFIDENCE[c.confidence];
  const accent = t[TINT_COLOR[conf.tint]];
  const evidence = allEvidence ? c.evidence : c.evidence.slice(0, EVIDENCE_SHOWN);

  return (
    <View style={{ flexDirection: 'row', backgroundColor: t.surface, borderRadius: radius.card, overflow: 'hidden', ...shadow }}>
      <View style={{ width: 5, backgroundColor: accent }} />
      <View style={{ flex: 1, padding: spacing.md, gap: spacing.md }}>
        {/* What it is, and how sure */}
        <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
          <IconBadge icon={c.icon} tint={conf.tint} size={44} />
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text accessibilityRole="header" style={{ color: t.text, ...type.sectionTitle }}>
              {c.title}
            </Text>
            <ConfidenceMeter value={c.confidence} />
          </View>
        </View>

        {c.stats?.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {c.stats.map((s) => (
              <Stat key={s.label} {...s} />
            ))}
          </View>
        ) : null}

        <Text style={{ color: t.text, ...type.body }}>{c.why}</Text>

        {c.animals.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {c.animals.slice(0, 8).map((a) => (
              <AnimalChip key={a.id} {...a} />
            ))}
          </View>
        ) : null}

        {chart}

        {/* The evidence, oldest first, as a short timeline */}
        {c.evidence.length ? (
          <View style={{ gap: spacing.sm }}>
            <Heading>What the records show</Heading>
            {evidence.map((e, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View style={{ alignItems: 'center' }}>
                  <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: t[TINT_SOFT[conf.tint]], alignItems: 'center', justifyContent: 'center' }}>
                    <MaterialCommunityIcons name={EVIDENCE_ICON[e.kind]} size={16} color={accent} importantForAccessibility="no" />
                  </View>
                  {i < evidence.length - 1 ? <View style={{ flex: 1, width: 2, backgroundColor: t.border, marginVertical: 2 }} /> : null}
                </View>
                <View style={{ flex: 1, paddingBottom: i < evidence.length - 1 ? spacing.xs : 0, gap: 1 }}>
                  {e.date ? <Text style={{ color: t.textMuted, ...type.micro }}>{dayLabel(e.date)}</Text> : null}
                  <Text style={{ color: t.text, ...type.bodySmall }}>{e.text}</Text>
                </View>
              </View>
            ))}
            {c.evidence.length > EVIDENCE_SHOWN ? (
              <Expander icon="format-list-bulleted" label={allEvidence ? 'Show fewer' : `Show all ${c.evidence.length}`} open={allEvidence} onToggle={() => setAllEvidence((v) => !v)} />
            ) : null}
          </View>
        ) : null}

        {/* What to do */}
        {c.steps.length || c.callVet ? (
          <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.control, backgroundColor: t.primarySoft }}>
            <Heading>What to do</Heading>
            {c.callVet ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <MaterialCommunityIcons name="phone-outline" size={20} color={t.danger} importantForAccessibility="no" />
                <Text style={{ flex: 1, color: t.danger, ...type.bodySmall, fontWeight: '700' }}>Call your vet about this.</Text>
              </View>
            ) : null}
            {c.steps.map((s, i) => (
              <View key={s} style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
                <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ color: t.onPrimary, ...type.caption, fontWeight: '700' }}>{i + 1}</Text>
                </View>
                <Text style={{ flex: 1, color: t.text, ...type.bodySmall }}>{s}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* One fact the records do not have */}
        {c.question && !c.saved?.answer ? (
          <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radius.control, borderWidth: 1, borderColor: t.info, backgroundColor: t.infoSoft }}>
            <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' }}>
              <MaterialCommunityIcons name="help-circle-outline" size={22} color={t.info} importantForAccessibility="no" />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: t.info, ...type.micro, fontWeight: '700' }}>ONE QUESTION</Text>
                <Text style={{ color: t.text, ...type.cardTitle }}>{c.question.text}</Text>
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {c.question.options.map((o) => (
                <ChipButton key={o} label={o} onPress={() => onFeedback({ question: c.question!.text, answer: o, answered_on: new Date().toISOString().slice(0, 10) })} />
              ))}
            </View>
          </View>
        ) : null}
        {c.saved?.answer ? (
          <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
            <MaterialCommunityIcons name="comment-check-outline" size={18} color={t.textMuted} importantForAccessibility="no" />
            <Text style={{ flex: 1, color: t.textMuted, ...type.caption }}>
              {c.saved.question} You answered: {c.saved.answer}.
            </Text>
          </View>
        ) : null}

        {actions}
        {below}

        {/* Was it right? */}
        <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: spacing.sm, gap: spacing.xs }}>
          {c.saved?.verdict ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: minTouch - 12 }}>
              <MaterialCommunityIcons name="check-circle-outline" size={18} color={t.primary} importantForAccessibility="no" />
              <Text style={{ color: t.textMuted, ...type.caption }}>You said: {VERDICT_LABELS[c.saved.verdict].toLowerCase()}. Thank you.</Text>
            </View>
          ) : (
            <>
              <Text style={{ color: t.textMuted, ...type.caption }}>Was this right? Your answer helps the app learn.</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                {(Object.keys(VERDICT_LABELS) as Verdict[]).map((v) => (
                  <ChipButton key={v} label={VERDICT_LABELS[v]} onPress={() => onFeedback({ verdict: v })} />
                ))}
              </View>
            </>
          )}
        </View>
      </View>
    </View>
  );
}

/** A big tappable row that looks like the start of a chat, leading to Ask your farm. */
export function AskBar({ href = '/ask' as Href, hint = 'Ask about your animals, milk or money' }: { href?: Href; hint?: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Ask your farm"
      accessibilityHint="Opens a chat about your farm records"
      onPress={() => router.push(href)}
      android_ripple={{ color: t.ripple }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.md, paddingRight: 6, minHeight: 56, borderRadius: 28, backgroundColor: t.surface, borderWidth: 1, borderColor: t.border, overflow: 'hidden', ...shadow }}
    >
      <MaterialCommunityIcons name="message-text-outline" size={22} color={t.primary} importantForAccessibility="no" />
      <Text style={{ flex: 1, color: t.textMuted, ...type.body }} numberOfLines={1}>
        {hint}
      </Text>
      <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }}>
        <MaterialCommunityIcons name="send" size={20} color={t.onPrimary} importantForAccessibility="no" />
      </View>
    </Pressable>
  );
}
