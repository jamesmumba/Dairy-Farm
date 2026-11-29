// Pieces shared by the AI screens: asking for permission, the evidence links, and Explain this.

import { type Href, router } from 'expo-router';
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { formatDate } from '../lib/dates';
import { Button, ChipButton, Expander, Notice } from '../ui/form';
import { Card, IconLine, ListGroup, ListRow, Pill } from '../ui/kit';
import { spacing, type, useTheme } from '../ui/theme';
import type { Ref } from './digest';
import type { Confidence } from './signals';
import { aiProblem, type AiStatus, type ExplainReply, runAi, useAiRun, useAiStatus } from './store';

const CONFIDENCE: Record<Confidence, { label: string; tint: 'green' | 'straw' | 'sky' }> = {
  high: { label: 'Quite sure', tint: 'straw' },
  medium: { label: 'Worth checking', tint: 'straw' },
  low: { label: 'Not sure', tint: 'sky' },
};

/** How sure a concern is, in words. */
export function ConfidencePill({ value }: { value: Confidence }) {
  return (
    <View style={{ flexDirection: 'row' }}>
      <Pill label={CONFIDENCE[value].label} tint={CONFIDENCE[value].tint} />
    </View>
  );
}

/** Asks once before any records leave the phone, saying what goes and what does not. */
export function AllowAi({ status, allow }: { status: AiStatus | null; allow: (yes: boolean) => Promise<void> }) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status?.consented) return null;
  if (!status) return <Notice>Connect to the internet to see whether the AI is available.</Notice>;
  if (!status.available) return <Notice title="AI not available">The AI is not switched on right now. Everything the app works out itself still works.</Notice>;
  return (
    <Card>
      <Text accessibilityRole="header" style={{ color: t.text, ...type.cardTitle }}>
        Let the AI read your farm records?
      </Text>
      <Text style={{ color: t.textMuted, ...type.bodySmall }}>
        When you ask it something, and when you open Farm check if the last review is over a week old, a summary of your animals, milk, health notes and money totals is sent to {status.company ?? 'the company that runs the AI'}, and an answer comes back. Customers, payees, phone numbers and photos are left out. Names you wrote in health notes may be included.
      </Text>
      {status.may_train ? (
        <Notice tone="attention" title={`${status.company} may keep and use what is sent`}>
          This is a free service. {status.company} may use your records to improve its products, and its staff may read them. Do not allow it if your farm’s records must stay private.
        </Notice>
      ) : null}
      <Text style={{ color: t.textMuted, ...type.bodySmall }}>
        It can only read. It does not change records, diagnose, or choose medicines. It can be wrong: check with your vet. You can stop it at any time in Farm check.
      </Text>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Button
        label="Allow"
        variant="secondary"
        busy={busy}
        onPress={async () => {
          setBusy(true);
          setError(null);
          try {
            await allow(true);
          } catch (err) {
            setError(aiProblem(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
}

/** Stops the AI, after saying what that means. */
export function confirmStop(allow: (yes: boolean) => Promise<void>) {
  Alert.alert('Stop using the AI?', 'Nothing more is sent. Warnings and everything the app works out itself keep working.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Stop', style: 'destructive', onPress: () => void allow(false).catch((err) => Alert.alert('Could not change this', aiProblem(err))) },
  ]);
}

/** The records an answer rests on, each opening its screen. */
export function RefLinks({ refs, map, title = 'Based on' }: { refs: string[]; map: Record<string, Ref>; title?: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const known = refs.filter((r) => map[r]);
  if (!known.length) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <Expander icon="file-document-outline" label={`${title} ${known.length} record${known.length === 1 ? '' : 's'}`} open={open} onToggle={() => setOpen((o) => !o)} />
      {open ? (
        <ListGroup>
          {known.map((r) => (
            <ListRow key={r} icon="file-document-outline" title={map[r].label} onPress={() => router.push(map[r].href as Href)} />
          ))}
        </ListGroup>
      ) : (
        <Text style={{ color: t.textMuted, ...type.micro }}>Written by AI from your records. It can be wrong.</Text>
      )}
    </View>
  );
}

export function UncheckedNote({ show }: { show: boolean }) {
  const t = useTheme();
  if (!show) return null;
  return (
    <IconLine icon="alert-circle-outline" color={t.textMuted} textStyle={type.caption}>
      Some figures here were worked out by the AI. Check them in Reports.
    </IconLine>
  );
}

/** "Explain this" under a set of figures: asks the AI what changed and why, when the farmer taps it. */
export function ExplainThis({ digest, about }: { digest: () => object; about: string }) {
  const t = useTheme();
  const { status, refresh, allow } = useAiStatus();
  const [open, setOpen] = useState(false);
  const { busy, error, result, run } = useAiRun<ExplainReply>();
  const ask = async () => {
    await run(() => runAi<ExplainReply>('explain', digest()));
    void refresh();
  };
  return (
    <View style={{ gap: spacing.sm }}>
      <Expander
        icon="lightbulb-outline"
        label="Explain this"
        open={open}
        onToggle={() => {
          const next = !open;
          setOpen(next);
          if (next && status?.consented && status.available && !result && !busy) void ask();
        }}
      />
      {!open ? null : !status?.consented || !status.available ? (
        <AllowAi status={status} allow={allow} />
      ) : (
        <Card gap={spacing.sm}>
          {busy ? <Text style={{ color: t.textMuted, ...type.bodySmall }}>Reading your records. This can take a minute.</Text> : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          {result ? (
            <>
              <Text style={{ color: t.text, ...type.body }}>{result.what_changed}</Text>
              {result.likely_reasons.map((r) => (
                <Text key={r} style={{ color: t.text, ...type.bodySmall }}>
                  • {r}
                </Text>
              ))}
              {!result.likely_reasons.length ? <Text style={{ color: t.textMuted, ...type.bodySmall }}>The records do not show why.</Text> : null}
              <UncheckedNote show={result.unchecked_figures} />
              <Text style={{ color: t.textMuted, ...type.micro }}>Written by AI from {about}. It can be wrong.</Text>
            </>
          ) : null}
          {!busy ? <ChipButton icon="refresh" label={result ? 'Explain again' : 'Explain'} onPress={() => void ask()} /> : null}
        </Card>
      )}
    </View>
  );
}

export function UsageLine({ status }: { status: AiStatus | null }) {
  const t = useTheme();
  if (!status?.consented) return null;
  return (
    <Text style={{ color: t.textMuted, ...type.caption }}>
      {status.used} of {status.limit} AI requests used this month. Starts again on {formatDate(status.resets_on)}.
    </Text>
  );
}
