import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { type Href, router, useNavigation } from 'expo-router';
import { type ComponentRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { buildDigest, type Ref } from '../ai/digest';
import { useFeedback } from '../ai/feedback';
import { AllowAi, UsageLine } from '../ai/parts';
import { aiProblem, type AskReply, runAi, useAiStatus, useCurrency, useFarmSignals } from '../ai/store';
import { useReportInput } from '../reports/useReportInput';
import { useAuth } from '../state/auth';
import { minTouch, radius, shadow, spacing, type, useFieldFill, useTheme } from '../ui/theme';
import { useKeyboardOffset } from '../ui/useKeyboardOffset';

// Ask your farm, as a chat: the farmer's questions on the right, answers from the records on the left with
// the records they came from. The conversation stays on this screen only; nothing is stored, and the
// assistant cannot change anything.

const IDEAS = ['Which cow costs me most?', 'What changed this week?', 'Why is milk up or down?', 'Where did my money go this month?', 'Which animals need a vet?'];
const MAX_HISTORY = 3;
const MAX_REFS = 4;

type Message =
  | { id: number; from: 'farmer'; text: string }
  | { id: number; from: 'farm'; reply: AskReply; refs: Record<string, Ref> }
  | { id: number; from: 'problem'; text: string; question: string };

/** The assistant's face: the app's green with a sprout. */
function Face({ size = 32 }: { size?: number }) {
  const t = useTheme();
  return (
    <View importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.hero, alignItems: 'center', justifyContent: 'center' }}>
      <MaterialCommunityIcons name="sprout" size={size * 0.56} color={t.onHero} />
    </View>
  );
}

/** Three dots that rise in turn while the records are read. */
function Typing() {
  const t = useTheme();
  const [dots] = useState(() => [0, 1, 2].map(() => new Animated.Value(0)));
  useEffect(() => {
    const loops = dots.map((d, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 160),
          Animated.timing(d, { toValue: 1, duration: 320, useNativeDriver: true }),
          Animated.timing(d, { toValue: 0, duration: 320, useNativeDriver: true }),
          Animated.delay((2 - i) * 160),
        ]),
      ),
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [dots]);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }} accessible accessibilityLabel="Reading your records" accessibilityLiveRegion="polite">
      <Face />
      <View style={{ backgroundColor: t.surface, borderRadius: 18, borderBottomLeftRadius: 4, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2, gap: 4, ...shadow }}>
        <View style={{ flexDirection: 'row', gap: 5, height: 14, alignItems: 'center' }}>
          {dots.map((d, i) => (
            <Animated.View key={i} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.primary, opacity: d.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }), transform: [{ translateY: d.interpolate({ inputRange: [0, 1], outputRange: [0, -4] }) }] }} />
          ))}
        </View>
        <Text style={{ color: t.textMuted, ...type.micro }}>Reading your records</Text>
      </View>
    </View>
  );
}

function FarmerBubble({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={{ alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: t.primary, borderRadius: 18, borderBottomRightRadius: 4, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 2 }}>
      <Text selectable style={{ color: t.onPrimary, ...type.body }}>
        {text}
      </Text>
    </View>
  );
}

function FarmBubble({ children, tone }: { children: React.ReactNode; tone?: 'problem' }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, maxWidth: '92%' }}>
      <Face />
      <View style={{ flexShrink: 1, backgroundColor: tone ? t.dangerSoft : t.surface, borderRadius: 18, borderBottomLeftRadius: 4, padding: spacing.md, gap: spacing.sm, ...shadow }}>{children}</View>
    </View>
  );
}

/** The records an answer came from, as small chips that open them. */
function Sources({ refs, map }: { refs: string[]; map: Record<string, Ref> }) {
  const t = useTheme();
  const known = refs.filter((r) => map[r]);
  if (!known.length) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <Text style={{ color: t.textMuted, ...type.micro, fontWeight: '700' }}>FROM YOUR RECORDS</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {known.slice(0, MAX_REFS).map((r) => (
          <Pressable
            key={r}
            accessibilityRole="button"
            accessibilityLabel={`Open ${map[r].label}`}
            onPress={() => router.push(map[r].href as Href)}
            hitSlop={6}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', paddingHorizontal: spacing.sm, paddingVertical: 5, borderRadius: radius.chip, backgroundColor: t.primarySoft }}
          >
            <MaterialCommunityIcons name="file-document-outline" size={14} color={t.primary} importantForAccessibility="no" />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: t.primary, ...type.caption, fontWeight: '600' }}>
              {map[r].label}
            </Text>
          </Pressable>
        ))}
        {known.length > MAX_REFS ? <Text style={{ color: t.textMuted, ...type.caption, alignSelf: 'center' }}>and {known.length - MAX_REFS} more</Text> : null}
      </View>
    </View>
  );
}

function Suggestions({ items, onPick, disabled }: { items: string[]; onPick: (q: string) => void; disabled: boolean }) {
  const t = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: spacing.md }}>
      {items.map((q) => (
        <Pressable
          key={q}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => onPick(q)}
          style={{ minHeight: 40, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.chip, borderWidth: 1, borderColor: t.primary, backgroundColor: t.surface, opacity: disabled ? 0.5 : 1 }}
        >
          <Text style={{ color: t.primary, ...type.secondary, fontWeight: '600' }}>{q}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export default function Ask() {
  const t = useTheme();
  const fill = useFieldFill();
  const navigation = useNavigation();
  const { account } = useAuth();
  const input = useReportInput();
  const currency = useCurrency();
  const signals = useFarmSignals();
  const feedback = useFeedback();
  const { status, refresh, allow } = useAiStatus();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const nextId = useRef(1);
  // Which conversation a reply belongs to: a new chat while one is on its way drops that reply.
  const chat = useRef(0);
  const { attach, onLayout: measureTop, offset: keyboardOffset } = useKeyboardOffset();
  const ready = !!status?.consented && status.available;
  const canSend = ready && !busy && text.trim().length >= 3;

  // A fresh start, in the header, once there is something to clear.
  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: messages.length
        ? () => (
            <Pressable accessibilityRole="button" accessibilityLabel="Start a new chat" onPress={() => {
                chat.current++;
                setMessages([]);
                setBusy(false);
              }} hitSlop={8} style={{ minWidth: minTouch - 8, height: 36, alignItems: 'center', justifyContent: 'center' }}>
              <MaterialCommunityIcons name="message-plus-outline" size={22} color={t.text} />
            </Pressable>
          )
        : undefined,
    });
  }, [navigation, messages.length, t.text]);

  async function ask(raw: string) {
    const question = raw.trim();
    if (question.length < 3 || busy || !ready) return;
    const history = messages
      .flatMap((m, i) => (m.from === 'farm' && messages[i - 1]?.from === 'farmer' ? [{ question: (messages[i - 1] as { text: string }).text, answer: m.reply.answer.slice(0, 2000) }] : []))
      .slice(-MAX_HISTORY);
    setMessages((all) => [...all, { id: nextId.current++, from: 'farmer', text: question }]);
    setText('');
    setBusy(true);
    const mine = chat.current;
    try {
      const { digest, refs } = buildDigest(input, currency, signals, Object.values(feedback));
      const reply = await runAi<AskReply>('ask', digest, { question, history });
      if (mine !== chat.current) return;
      setMessages((all) => [...all, { id: nextId.current++, from: 'farm', reply, refs }]);
    } catch (err) {
      if (mine !== chat.current) return;
      setMessages((all) => [...all, { id: nextId.current++, from: 'problem', text: aiProblem(err), question }]);
    } finally {
      if (mine === chat.current) setBusy(false);
      void refresh();
    }
  }

  const first = account?.display_name?.split(' ')[0];
  const lastFarmer = [...messages].reverse().find((m) => m.from === 'farmer') as { text: string } | undefined;
  const suggestions = IDEAS.filter((i) => i !== lastFarmer?.text);

  return (
    <SafeAreaView ref={attach} onLayout={measureTop} edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: t.background }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={keyboardOffset}>
        <ScrollView
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.lg }}
        >
          {!ready ? (
            <AllowAi status={status} allow={allow} />
          ) : (
            <FarmBubble>
              <Text style={{ color: t.text, ...type.body }}>
                {first ? `Hello ${first}. ` : 'Hello. '}Ask me about your animals, milk, health records or money, and I will answer from your records.
              </Text>
              <Text style={{ color: t.textMuted, ...type.caption }}>I can be wrong, and I do not give medicine or doses: for those, ask your vet.</Text>
            </FarmBubble>
          )}

          {messages.map((m) =>
            m.from === 'farmer' ? (
              <FarmerBubble key={m.id} text={m.text} />
            ) : m.from === 'farm' ? (
              <FarmBubble key={m.id}>
                <Text selectable style={{ color: t.text, ...type.body }}>
                  {m.reply.answer}
                </Text>
                {!m.reply.enough_data ? (
                  <View style={{ flexDirection: 'row', gap: spacing.xs, alignItems: 'center' }}>
                    <MaterialCommunityIcons name="information-outline" size={16} color={t.attention} importantForAccessibility="no" />
                    <Text style={{ flex: 1, color: t.attention, ...type.caption }}>Your records do not have enough to answer this fully.</Text>
                  </View>
                ) : null}
                {m.reply.unchecked_figures ? (
                  <View style={{ flexDirection: 'row', gap: spacing.xs, alignItems: 'center' }}>
                    <MaterialCommunityIcons name="alert-circle-outline" size={16} color={t.textMuted} importantForAccessibility="no" />
                    <Text style={{ flex: 1, color: t.textMuted, ...type.caption }}>Some figures were worked out by the AI. Check them in Reports.</Text>
                  </View>
                ) : null}
                <Sources refs={m.reply.refs} map={m.refs} />
              </FarmBubble>
            ) : (
              <FarmBubble key={m.id} tone="problem">
                <Text style={{ color: t.danger, ...type.bodySmall }}>{m.text}</Text>
                <Pressable accessibilityRole="button" onPress={() => void ask(m.question)} disabled={busy} style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36 }}>
                  <MaterialCommunityIcons name="refresh" size={18} color={t.primary} importantForAccessibility="no" />
                  <Text style={{ color: t.primary, ...type.link }}>Ask again</Text>
                </Pressable>
              </FarmBubble>
            ),
          )}
          {busy ? <Typing /> : null}
          {ready ? (
            <View style={{ alignItems: 'center' }}>
              <UsageLine status={status} />
            </View>
          ) : null}
        </ScrollView>

        {ready ? (
          <View style={{ backgroundColor: t.surface, borderTopWidth: 1, borderTopColor: t.border, paddingTop: spacing.sm, paddingBottom: spacing.sm, gap: spacing.sm }}>
            <Suggestions items={suggestions} onPick={(q) => void ask(q)} disabled={busy} />
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, paddingHorizontal: spacing.md }}>
              <TextInput
                accessibilityLabel="Your question"
                placeholder="Ask about your farm…"
                placeholderTextColor={t.textMuted}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={300}
                style={{ flex: 1, minHeight: 48, maxHeight: 120, paddingHorizontal: spacing.md, paddingTop: 13, paddingBottom: 13, borderRadius: 24, backgroundColor: fill, borderWidth: 1, borderColor: t.border, color: t.text, ...type.body }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send"
                accessibilityState={{ disabled: !canSend }}
                disabled={!canSend}
                onPress={() => void ask(text)}
                style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: canSend ? t.primary : t.border, alignItems: 'center', justifyContent: 'center' }}
              >
                <MaterialCommunityIcons name="send" size={22} color={canSend ? t.onPrimary : t.textMuted} />
              </Pressable>
            </View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
