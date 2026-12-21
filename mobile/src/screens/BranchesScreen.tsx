import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button } from '../components/Controls';
import { ABOUT, type Branch, branchLine, GROUPS, limitFrom, limitWords, saveLimit, startBranch } from '../lib/branchRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useBranchStore } from '../store/branchStore';
import { FONTS, type ThemeColors, useTheme } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Branches'>;

// The branches of a project (impact build R7): those being tried, those that became the main story, and those shelved.
// Here the writer also says how big a change has to be before a branch is offered. Every word and rule is
// lib/branchRecord.ts, which the web's Branches tab (studio.html) shares.
export default function BranchesScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const store = useBranchStore();
  const { load } = store;
  const branches = store.projectId === projectId ? store.branches : null;

  const [making, setMaking] = useState<{ name: string; about: string } | null>(null);
  const [size, setSize] = useState<{ arcs: string; scenes: string } | null>(null);
  const [shelved, setShelved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void load(projectId);
    return navigation.addListener('focus', () => { void useBranchStore.getState().load(projectId); });
  }, [projectId, load, navigation]);

  if (!branches) return <View style={styles.screen}>{store.error ? <Text style={styles.empty}>{store.error}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;

  async function begin() {
    if (!making) return;
    setBusy(true);
    const r = await startBranch(supabase, projectId, making.name, making.about, null);
    setError(r.error ?? '');
    if (r.id) { setMaking(null); await load(projectId); navigation.navigate('Branch', { projectId, branchId: r.id }); }
    setBusy(false);
  }
  async function keepSize() {
    if (!size) return;
    const { limit, problem } = limitFrom(size.arcs, size.scenes);
    if (problem) { setError(problem); return; }
    setBusy(true);
    const err = await saveLimit(supabase, projectId, limit);
    setError(err ?? '');
    if (!err) { setSize(null); await load(projectId); }
    setBusy(false);
  }

  const row = (b: Branch) => (
    <Pressable key={b.id} style={styles.row} onPress={() => navigation.navigate('Branch', { projectId, branchId: b.id })} accessibilityRole="button">
      <Text style={styles.title}>{b.name}  <Text style={styles.link}>›</Text></Text>
      {!!b.change_words && <Text style={styles.line}>{b.change_words}</Text>}
      <Text style={[styles.small, b.status === 'active' && b.open_flags > 0 && { color: colors.gold }]}>{branchLine(b)}</Text>
    </Pressable>
  );
  const nShelved = branches.filter((b) => b.status === 'shelved').length;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
      <Text style={styles.lede}>{ABOUT}</Text>
      {!!(error || store.error) && <Text style={styles.error}>{error || store.error}</Text>}
      {making ? (
        <View style={styles.card}>
          <TextInput style={styles.input} value={making.name} onChangeText={(name) => setMaking({ ...making, name })} placeholder="What you call it" placeholderTextColor={colors.textFaint} accessibilityLabel="Name of the branch" />
          <TextInput style={styles.input} multiline value={making.about} onChangeText={(about) => setMaking({ ...making, about })} placeholder="What it tries, if you like" placeholderTextColor={colors.textFaint} accessibilityLabel="What it tries" />
          <View style={styles.acts}><Button label={busy ? 'Beginning…' : 'Begin it'} solid disabled={busy || !making.name.trim()} onPress={() => void begin()} /><Button label="Cancel" onPress={() => setMaking(null)} /></View>
        </View>
      ) : <Pressable onPress={() => setMaking({ name: '', about: '' })} hitSlop={8}><Text style={styles.link}>+ Begin a branch</Text></Pressable>}
      {branches.length > 1 && <Pressable onPress={() => navigation.navigate('Compare', { projectId })} hitSlop={8}><Text style={styles.link}>Put two side by side</Text></Pressable>}
      {!branches.length && <Text style={styles.small}>None yet.</Text>}
      {GROUPS.filter(([k]) => k !== 'shelved').map(([k, l]) => {
        const list = branches.filter((b) => b.status === k);
        return list.length > 0 && <View key={k}><Text style={styles.head}>{l}</Text>{list.map(row)}</View>;
      })}
      {nShelved > 0 && <Pressable onPress={() => setShelved(!shelved)} hitSlop={8}><Text style={styles.head}>Shelved: {nShelved} {shelved ? '▴' : '▾'}</Text></Pressable>}
      {shelved && branches.filter((b) => b.status === 'shelved').map(row)}

      <Text style={styles.head}>When a change is too big</Text>
      <Text style={styles.line}>{limitWords(store.limit)}</Text>
      {size ? (
        <View style={styles.card}>
          <Text style={styles.small}>Offer a branch when a change touches more than this many. Leave either empty to go by the other, or both to never be offered one.</Text>
          <TextInput style={styles.input} value={size.arcs} onChangeText={(arcs) => setSize({ ...size, arcs })} keyboardType="number-pad" placeholder="Arcs" placeholderTextColor={colors.textFaint} accessibilityLabel="Arcs" />
          <TextInput style={styles.input} value={size.scenes} onChangeText={(scenes) => setSize({ ...size, scenes })} keyboardType="number-pad" placeholder="Scenes" placeholderTextColor={colors.textFaint} accessibilityLabel="Scenes" />
          <View style={styles.acts}><Button label={busy ? 'Saving…' : 'Save'} solid disabled={busy} onPress={() => void keepSize()} /><Button label="Cancel" onPress={() => setSize(null)} /></View>
        </View>
      ) : <Pressable onPress={() => setSize({ arcs: String(store.limit?.arcs ?? ''), scenes: String(store.limit?.scenes ?? '') })} hitSlop={8}><Text style={styles.link}>{store.limit ? 'Change it' : 'Say when'}</Text></Pressable>}
    </ScrollView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 50, gap: 6 },
    lede: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21, marginBottom: 6 },
    head: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 15, marginTop: 18 },
    row: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    title: { color: colors.text, fontFamily: FONTS.body, fontSize: 15.5, lineHeight: 22 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 6 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, backgroundColor: colors.panel, gap: 8 },
    acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
