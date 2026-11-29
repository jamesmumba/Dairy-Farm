import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { buildDigest, type Ref } from '../ai/digest';
import { useFeedback } from '../ai/feedback';
import { AllowAi, RefLinks, UncheckedNote, UsageLine } from '../ai/parts';
import { type AskReply, runAi, useAiRun, useAiStatus, useCurrency, useFarmSignals } from '../ai/store';
import { useReportInput } from '../reports/useReportInput';
import { Button, ChipButton, Notice, TextField } from '../ui/form';
import { Card } from '../ui/kit';
import { spacing, type, useTheme } from '../ui/theme';

// Ask your farm: a question answered from the records, with links to the records used. The answers stay
// on this screen only; nothing is stored, and it cannot change anything.

const IDEAS = ['Which cow costs me most?', 'What changed this week?', 'Why is milk up or down?', 'Where did my money go this month?'];
const MAX_HISTORY = 3;

interface Turn {
  question: string;
  reply: AskReply;
  refs: Record<string, Ref>;
}

export default function Ask() {
  const t = useTheme();
  const input = useReportInput();
  const currency = useCurrency();
  const signals = useFarmSignals();
  const feedback = useFeedback();
  const { status, refresh, allow } = useAiStatus();
  const { busy, error, run } = useAiRun<AskReply>();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const ready = !!status?.consented && status.available;

  async function ask(text: string) {
    const q = text.trim();
    if (q.length < 3 || busy) return;
    setAsking(q);
    const { digest, refs } = buildDigest(input, currency, signals, Object.values(feedback));
    const history = turns.slice(-MAX_HISTORY).map((x) => ({ question: x.question, answer: x.reply.answer.slice(0, 2000) }));
    const reply = await run(() => runAi<AskReply>('ask', digest, { question: q, history }));
    if (reply) {
      setTurns((all) => [...all, { question: q, reply, refs }]);
      setQuestion('');
    }
    setAsking('');
    void refresh();
    setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 100);
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.background }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl }}>
        <AllowAi status={status} allow={allow} />
        {!turns.length && ready ? (
          <>
            <Text style={{ color: t.textMuted, ...type.bodySmall }}>Ask about your animals, milk, health records or money. Answers come only from your records and can be wrong. For illness and medicine, ask your vet.</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {IDEAS.map((i) => (
                <ChipButton key={i} label={i} onPress={() => void ask(i)} />
              ))}
            </View>
          </>
        ) : null}
        {turns.map((x, i) => (
          <View key={i} style={{ gap: spacing.sm }}>
            <Text accessibilityRole="header" style={{ color: t.text, ...type.cardTitle }}>
              {x.question}
            </Text>
            <Card gap={spacing.sm}>
              <Text selectable style={{ color: t.text, ...type.body }}>
                {x.reply.answer}
              </Text>
              {!x.reply.enough_data ? <Notice>Your records do not have enough to answer this fully.</Notice> : null}
              <UncheckedNote show={x.reply.unchecked_figures} />
              <RefLinks refs={x.reply.refs} map={x.refs} />
            </Card>
          </View>
        ))}
        {busy ? <Notice title={asking}>Reading your records. This can take a minute.</Notice> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {ready ? (
          <>
            <TextField label="Your question" value={question} onChangeText={setQuestion} multiline maxLength={300} />
            <Button label="Ask" onPress={() => void ask(question)} busy={busy} disabled={question.trim().length < 3} />
          </>
        ) : null}
        <UsageLine status={status} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
