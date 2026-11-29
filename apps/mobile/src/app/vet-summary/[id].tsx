import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { animalDigest, type Ref } from '../../ai/digest';
import { AllowAi, RefLinks, UncheckedNote } from '../../ai/parts';
import { runAi, useAiRun, useAiStatus, useCurrency, useFarmSignals, type VetNoteReply } from '../../ai/store';
import { vetSummary } from '../../ai/vetSummary';
import { exportReport } from '../../reports/exportFile';
import { useReportInput } from '../../reports/useReportInput';
import { useAuth } from '../../state/auth';
import { Button, Expander, Notice } from '../../ui/form';
import { Card, Details, SectionHeader } from '../../ui/kit';
import { MissingRecord } from '../../ui/ProblemView';
import { spacing, type, useTheme } from '../../ui/theme';

// One page about one animal for the vet, from the records alone, so it works without internet or AI.
// A short written note can be added by the AI and goes into the shared PDF with it.

export default function VetSummary() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const input = useReportInput();
  const currency = useCurrency();
  const signals = useFarmSignals();
  const { account } = useAuth();
  const { status, refresh, allow } = useAiStatus();
  const { busy, error, result, run } = useAiRun<VetNoteReply>();
  const [refs, setRefs] = useState<Record<string, Ref>>({});
  const [noteOpen, setNoteOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const report = useMemo(() => vetSummary(input, id, signals), [input, id, signals]);
  if (!report) return <MissingRecord what="animal" />;

  async function write() {
    const d = animalDigest(input, currency, id, signals);
    setRefs(d.refs);
    await run(() => runAi<VetNoteReply>('vet_note', d.digest));
    void refresh();
  }
  const share = () =>
    Alert.alert('Share this summary?', 'The file has this animal’s health records, treatments and milk. Share it only with people you trust, such as your vet.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Share PDF',
        onPress: async () => {
          setSharing(true);
          try {
            const note = result ? [{ title: 'Note (written by AI, not checked by a vet)', columns: [{ key: 'note', label: 'Note' }], rows: [{ note: result.note }], empty: '' }] : [];
            await exportReport({ ...report, tables: [...note, ...report.tables] }, 'pdf', account?.farm_name ?? null);
          } catch {
            Alert.alert('Could not create the file', 'Try again.');
          } finally {
            setSharing(false);
          }
        },
      },
    ]);

  return (
    <ScrollView style={{ backgroundColor: t.background }} contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl }}>
      <Text accessibilityRole="header" style={{ color: t.text, ...type.headline }}>
        {report.filters.Animal}
      </Text>
      <Button label="Share with the vet (PDF)" onPress={share} busy={sharing} />
      {report.missing.map((m) => (
        <Notice key={m} tone="attention">
          {m}
        </Notice>
      ))}
      <Details rows={report.summary.map((s) => [s.label, s.note ? `${s.value} (${s.note})` : s.value])} />

      <Expander icon="text-box-outline" label="Add a short written note" open={noteOpen} onToggle={() => setNoteOpen((o) => !o)} />
      {noteOpen ? (
        <>
          <AllowAi status={status} allow={allow} />
          {status?.consented && status.available ? (
            <Card gap={spacing.sm}>
              {busy ? <Text style={{ color: t.textMuted, ...type.bodySmall }}>Reading the records. This can take a minute.</Text> : null}
              {error ? <Notice tone="error">{error}</Notice> : null}
              {result ? (
                <>
                  <Text selectable style={{ color: t.text, ...type.body }}>
                    {result.note}
                  </Text>
                  <UncheckedNote show={result.unchecked_figures} />
                  <RefLinks refs={result.refs} map={refs} />
                </>
              ) : null}
              <Button label={result ? 'Write it again' : 'Write the note'} variant="secondary" onPress={() => void write()} busy={busy} />
            </Card>
          ) : null}
        </>
      ) : null}

      {report.tables.map((table) => (
        <View key={table.title} style={{ gap: spacing.sm }}>
          <SectionHeader title={table.title} />
          {table.rows.length ? (
            <Card gap={spacing.sm}>
              {table.rows.map((row, i) => (
                <View key={i} style={{ gap: 2, paddingTop: i ? spacing.sm : 0, borderTopWidth: i ? 1 : 0, borderTopColor: t.border }}>
                  {table.columns
                    .filter((c) => row[c.key])
                    .map((c, j) => (
                      <Text key={c.key} style={{ color: j === 0 ? t.textMuted : t.text, ...(j === 0 ? type.caption : type.bodySmall) }}>
                        {j > 1 ? `${c.label}: ` : ''}
                        {row[c.key]}
                      </Text>
                    ))}
                </View>
              ))}
            </Card>
          ) : (
            <Text style={{ color: t.textMuted, ...type.bodySmall }}>{table.empty}</Text>
          )}
        </View>
      ))}
      <Text style={{ color: t.textMuted, ...type.caption }}>{report.definitions[0]}</Text>
    </ScrollView>
  );
}
