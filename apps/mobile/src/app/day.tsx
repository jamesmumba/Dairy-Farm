import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { ExplainThis } from '../ai/parts';
import { currenciesOn, dayMoney, money, summarize, toCents } from '../finance/calc';
import { CATEGORY_LABELS, METHOD_LABELS } from '../finance/model';
import { useFinance } from '../finance/useFinance';
import { addDays, litres } from '../production/calc';
import { dayLabel } from '../production/format';
import { useSyncStatus } from '../sync/engine';
import { Button } from '../ui/form';
import { Card, Figure, ListGroup, ListRow, SectionHeader, StatementLine } from '../ui/kit';
import { minTouch, radius, spacing, type, useTheme } from '../ui/theme';

// Money for one day: what was made (milk sold minus what was spent), the cash that came in and went
// out, and every sale, payment and expense behind it. Arrows step through the days; the last week
// sits underneath so a good or bad day stands out.

function dayName(day: string, today: string) {
  if (day === today) return `Today, ${dayLabel(day)}`;
  if (day === addDays(today, -1)) return `Yesterday, ${dayLabel(day)}`;
  return dayLabel(day);
}

function Arrow({ icon, label, onPress, disabled }: { icon: 'chevron-left' | 'chevron-right'; label: string; onPress: () => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: t.ripple, borderless: true }}
      style={{ width: minTouch, height: minTouch, alignItems: 'center', justifyContent: 'center', borderRadius: radius.control, opacity: disabled ? 0.3 : 1 }}
    >
      <MaterialCommunityIcons name={icon} size={28} color={t.primary} />
    </Pressable>
  );
}

export default function DayMoney() {
  const t = useTheme();
  const f = useFinance();
  const sync = useSyncStatus();
  const params = useLocalSearchParams<{ date?: string }>();
  const [day, setDay] = useState(params.date && params.date <= f.today ? params.date : f.today);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const go = (d: string) => {
    setDay(d);
    scroll.current?.scrollTo({ y: 0, animated: true });
  };
  const name = (id: string) => f.customers.find((c) => c.id === id)?.name ?? 'Customer';
  const isToday = day === f.today;
  const week = Array.from({ length: 7 }, (_, i) => addDays(f.today, -i));
  /** One day's totals for "Explain this": no customers or payees. */
  const dayFacts = (cur: string, d: string) => {
    const s = summarize(cur, d, d, f, f.farmDate);
    return { day: d, milk_sold_l: litres(s.litresCl), sales: money(s.revenueCents, cur), number_of_sales: s.salesCount, expenses: money(s.expensesCents, cur), spent_on: s.byCategory.map((c) => ({ category: CATEGORY_LABELS[c.category], amount: money(c.cents, cur) })), made: money(s.operatingResultCents, cur), money_received: money(s.receiptsCents, cur) };
  };

  return (
    <ScrollView ref={scroll} style={{ backgroundColor: t.background }} contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: t.surface, borderRadius: radius.card, borderWidth: 1, borderColor: t.border }}>
        <Arrow icon="chevron-left" label="Day before" onPress={() => go(addDays(day, -1))} />
        <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', color: t.text, ...type.cardTitle }}>
          {dayName(day, f.today)}
        </Text>
        <Arrow icon="chevron-right" label="Day after" onPress={() => go(addDays(day, 1))} disabled={isToday} />
      </View>
      {!isToday ? <Button label="Back to today" variant="text" onPress={() => go(f.today)} /> : null}

      {currenciesOn(day, f.currency, f, f.farmDate).map((cur) => {
        const d = dayMoney(cur, day, f, f.farmDate);
        const s = d.summary;
        const quiet = !d.sales.length && !d.payments.length && !d.expenses.length;
        return (
          <View key={cur} style={{ gap: spacing.md }}>
            {cur !== f.currency ? <SectionHeader title={cur} /> : null}
            <Card>
              <View accessible style={{ gap: 2 }}>
                <Text style={{ color: t.textMuted, ...type.secondary }}>Made {isToday ? 'today' : 'this day'}</Text>
                <Text style={{ color: s.operatingResultCents < 0 ? t.danger : t.text, ...type.display, fontVariant: ['tabular-nums'] }}>
                  {s.operatingResultCents < 0 ? '−' : ''}
                  {money(Math.abs(s.operatingResultCents), cur)}
                </Text>
                <Text style={{ color: t.textMuted, ...type.caption }}>Milk sold minus what was spent. Sales on credit count, even before they are paid.</Text>
              </View>
              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                <Figure label="Milk sold" value={money(s.revenueCents, cur)} note={`${litres(s.litresCl).replace(/\.00$/, '')} L · ${s.salesCount} sale${s.salesCount === 1 ? '' : 's'}`} />
                <Figure label="Spent" value={money(s.expensesCents, cur)} note={`${d.expenses.length} expense${d.expenses.length === 1 ? '' : 's'}`} />
              </View>
            </Card>

            {quiet ? null : <ExplainThis key={`${cur}:${day}`} about="this day’s figures" digest={() => ({ facts: dayFacts(cur, day), before: week.filter((w) => w < day).map((w) => dayFacts(cur, w)) })} />}
            {quiet ? (
              <Text style={{ color: t.textMuted, ...type.bodySmall }}>No sales, payments or expenses recorded on this day.</Text>
            ) : (
              <>
                <SectionHeader title="Cash in and out" />
                <Card gap={0}>
                  <StatementLine first label="Money received" value={money(s.receiptsCents, cur)} />
                  <StatementLine label="Expenses paid" value={money(s.paidOutCents, cur)} />
                  {s.refundsCents ? <StatementLine label="Refunds paid out" value={money(s.refundsCents, cur)} /> : null}
                  <StatementLine label={s.cashCents < 0 ? 'Less cash than this morning' : 'More cash than this morning'} value={money(Math.abs(s.cashCents), cur)} tone={s.cashCents < 0 ? 'danger' : undefined} />
                </Card>

                {d.sales.length ? (
                  <>
                    <SectionHeader title={`Sales (${d.sales.length})`} />
                    <ListGroup>
                      {d.sales.map((x) => (
                        <ListRow
                          key={x.id}
                          icon="cash"
                          title={name(x.customer_id)}
                          subtitle={`${litres(toCents(x.quantity)).replace(/\.00$/, '')} L · ${x.payment_method ? METHOD_LABELS[x.payment_method] : 'Not paid at sale'}`}
                          value={money(toCents(x.total), cur)}
                          href={{ pathname: '/sale/[id]', params: { id: x.id } }}
                        />
                      ))}
                    </ListGroup>
                  </>
                ) : null}

                {d.payments.length ? (
                  <>
                    <SectionHeader title={`Money received (${d.payments.length})`} />
                    <ListGroup>
                      {d.payments.map((p) => (
                        <ListRow
                          key={p.id}
                          icon={p.kind === 'refund' ? 'cash-refund' : 'cash-plus'}
                          tint={p.kind === 'refund' ? 'straw' : 'green'}
                          title={name(p.customer_id)}
                          subtitle={`${p.kind === 'refund' ? 'Refund' : 'Payment'} · ${METHOD_LABELS[p.method]}`}
                          value={money(toCents(p.amount), cur)}
                          href={{ pathname: '/payment/[id]', params: { id: p.id } }}
                        />
                      ))}
                    </ListGroup>
                  </>
                ) : null}

                {d.expenses.length ? (
                  <>
                    <SectionHeader title={`Spent (${d.expenses.length})`} />
                    <ListGroup>
                      {d.expenses.map((e) => (
                        <ListRow
                          key={e.id}
                          icon="receipt"
                          tint={e.payment_status === 'paid' ? 'green' : 'straw'}
                          title={`${CATEGORY_LABELS[e.category]}${e.payee ? ` · ${e.payee}` : ''}`}
                          subtitle={e.payment_status === 'paid' ? 'Paid' : e.payment_status === 'unpaid' ? 'Not paid yet' : 'Partly paid'}
                          value={money(toCents(e.amount), cur)}
                          href={{ pathname: '/expenses/[id]', params: { id: e.id } }}
                        />
                      ))}
                    </ListGroup>
                  </>
                ) : null}
              </>
            )}
          </View>
        );
      })}

      <SectionHeader title="Last 7 days" />
      <ListGroup>
        {week.map((w) => {
          const s = summarize(f.currency, w, w, f, f.farmDate);
          return (
            <ListRow
              key={w}
              icon={w === day ? 'calendar-check' : 'calendar-blank-outline'}
              tint={w === day ? 'green' : 'sky'}
              title={dayName(w, f.today)}
              subtitle={`Sold ${money(s.revenueCents, f.currency)} · spent ${money(s.expensesCents, f.currency)}`}
              value={`${s.operatingResultCents < 0 ? '−' : ''}${money(Math.abs(s.operatingResultCents), f.currency)}`}
              valueTone={s.operatingResultCents < 0 ? 'danger' : undefined}
              onPress={() => go(w)}
            />
          );
        })}
      </ListGroup>

      <Button label="Money summary for a week, month or year" variant="text" onPress={() => router.push('/finance')} />
      <Text style={{ color: t.textMuted, ...type.micro }}>From records on this phone{sync.pending ? `, including ${sync.pending} not yet synced` : ''}.</Text>
    </ScrollView>
  );
}
