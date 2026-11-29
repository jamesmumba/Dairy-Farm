// "What Farm check watched": the farm at a glance in tiles, so Farm check says something useful even when
// nothing adds up to a concern. Each tile is a status (fine, worth a look, needs action), a figure, a
// short note, and a tap through to where the detail is.

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { type Href, router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { radius, shadow, spacing, type, useCardBasis, useTheme } from '../ui/theme';
import type { Tile } from './watchTiles';

const STATUS = {
  ok: { color: 'primary', soft: 'primarySoft', icon: 'check-circle', words: 'Fine' },
  look: { color: 'attention', soft: 'attentionSoft', icon: 'alert-circle', words: 'Worth a look' },
  act: { color: 'danger', soft: 'dangerSoft', icon: 'alert-octagon', words: 'Needs action' },
} as const;

/** Tiny bars for a trend: shape only, the figure above carries the number. */
function Spark({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(1, ...values);
  return (
    <View importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 28 }}>
      {values.map((v, i) => (
        <View key={i} style={{ flex: 1, height: Math.max(2, Math.round((v / max) * 28)), borderRadius: 2, backgroundColor: color, opacity: i === values.length - 1 ? 1 : 0.55 }} />
      ))}
    </View>
  );
}

function TileView({ tile }: { tile: Tile }) {
  const t = useTheme();
  const basis = useCardBasis();
  const s = STATUS[tile.status];
  const color = t[s.color];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${tile.label}: ${tile.value}. ${tile.note}. ${s.words}.`}
      onPress={() => router.push(tile.href as Href)}
      android_ripple={{ color: t.ripple }}
      style={({ pressed }) => ({
        flexBasis: basis,
        flexGrow: 1,
        padding: spacing.md,
        gap: spacing.xs,
        borderRadius: radius.card,
        backgroundColor: t.surface,
        overflow: 'hidden',
        opacity: pressed ? 0.85 : 1,
        borderTopWidth: 4,
        borderTopColor: color,
        ...shadow,
      })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: t[s.soft], alignItems: 'center', justifyContent: 'center' }}>
          <MaterialCommunityIcons name={tile.icon} size={20} color={color} />
        </View>
        <MaterialCommunityIcons name={s.icon} size={20} color={color} />
      </View>
      <Text style={{ color: t.textMuted, ...type.caption, marginTop: spacing.xs }}>{tile.label}</Text>
      <Text style={{ color: tile.status === 'ok' ? t.text : color, ...type.headline, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>
        {tile.value}
      </Text>
      {tile.spark ? <Spark values={tile.spark} color={color} /> : null}
      <Text style={{ color: t.textMuted, ...type.micro }} numberOfLines={2}>
        {tile.note}
      </Text>
    </Pressable>
  );
}

export function WatchGrid({ tiles }: { tiles: Tile[] }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      {tiles.map((tile) => (
        <TileView key={tile.key} tile={tile} />
      ))}
    </View>
  );
}
