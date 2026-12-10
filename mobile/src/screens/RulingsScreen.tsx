import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { SignedInStackParamList } from '../navigation/types';
import { type Ruling, useRulingStore } from '../store/rulingStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Rulings'>;

// The rulings ledger (2026-12-10, handoff §59): the writer's decisions, newest first, each with
// the wording it retires. Tapping one opens its impact summary -- every place that wording is
// still in the story.
export default function RulingsScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { rulings, terms, loading, missing, error, fetch } = useRulingStore();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  useEffect(() => {
    const unsub = navigation.addListener('focus', () => fetch(projectId));
    fetch(projectId);
    return unsub;
  }, [navigation, projectId, fetch]);

  if (missing) {
    return (
      <View style={styles.screen}>
        <Text style={styles.empty}>Rulings need supabase/migrations/20261210b_rulings.sql pasted into the Supabase SQL editor once.</Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <FlatList
        data={rulings}
        keyExtractor={(r) => r.id}
        contentContainerStyle={styles.list}
        ItemSeparatorComponent={() => <View style={styles.rule} />}
        ListEmptyComponent={
          loading ? <ActivityIndicator color={colors.gold} style={{ marginTop: 40 }} /> : (
            <Text style={styles.empty}>{error ?? 'No rulings yet. A ruling is a decision in your words, and the old wording it retires — then you see everywhere that wording still is.'}</Text>
          )
        }
        renderItem={({ item }) => (
          <Row ruling={item} terms={terms.filter((t) => t.ruling_id === item.id && t.status === 'active').map((t) => t.term)} styles={styles}
            onPress={() => navigation.navigate('RulingImpact', { projectId, rulingId: item.id })} />
        )}
      />
      <View style={[styles.actions, { paddingBottom: insets.bottom + 14 }]}>
        <Pressable style={styles.newBtn} onPress={() => navigation.navigate('RulingNew', { projectId })}>
          <Text style={styles.newText}>+ New ruling</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Row({ ruling, terms, styles, onPress }: { ruling: Ruling; terms: string[]; styles: Styles; onPress: () => void }) {
  return (
    <Pressable style={[styles.row, ruling.status !== 'active' && styles.rowDim]} onPress={onPress}>
      <View style={styles.rowHead}>
        <Text style={styles.label} numberOfLines={2}>{ruling.label || 'Untitled ruling'}</Text>
        <Text style={styles.date}>{ruling.ruled_on}</Text>
      </View>
      {ruling.status !== 'active' && <Text style={styles.status}>{ruling.status.toUpperCase()}</Text>}
      <Text style={styles.statement} numberOfLines={3}>{ruling.statement}</Text>
      {terms.length > 0 && (
        <View style={styles.terms}>
          {terms.map((t) => <Text key={t} style={styles.term}>{t}</Text>)}
        </View>
      )}
    </Pressable>
  );
}

type Styles = ReturnType<typeof makeStyles>;
function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    list: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 30 },
    rule: { height: 1, backgroundColor: colors.borderDim },
    row: { paddingVertical: 14, gap: 5 },
    rowDim: { opacity: 0.55 },
    rowHead: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
    label: { flex: 1, color: colors.text, fontFamily: FONTS.heading, fontSize: 16 },
    date: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11 },
    status: { color: colors.error, fontFamily: FONTS.mono, fontSize: 10, letterSpacing: 0.5 },
    statement: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21 },
    terms: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
    term: { color: colors.text, fontFamily: FONTS.body, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: withOpacity(colors.error, 0.16), textDecorationLine: 'line-through' },
    empty: { color: colors.textFaint, fontFamily: FONTS.literaryItalic, fontStyle: 'italic', fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
    actions: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.borderDim },
    newBtn: { backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    newText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15.5 },
  });
}
