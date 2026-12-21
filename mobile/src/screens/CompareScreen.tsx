import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { Chip } from '../components/Controls';
import PickSheet from '../components/PickSheet';
import { type Arc, kindWord } from '../lib/arcRecord';
import { compareLine, type Difference, flagLine, flagsAbout, headOf, loadAbout, loadCompare, loadSideFlags, type SideFlags, sideName, sidesOf, twoSides } from '../lib/branchRecord';
import type { Name } from '../lib/impactRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useBranchStore } from '../store/branchStore';
import { FONTS, type ThemeColors, useTheme } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Compare'>;
type Got = { rows: Difference[]; a: SideFlags; b: SideFlags };

// Two branches, or a branch and the main story, side by side (impact build R7): what differs in the record, and what
// the changes on each side were flagged for; all of it, or what is about one arc or one person.
export default function CompareScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const store = useBranchStore();
  const { load } = store;
  const branches = store.projectId === projectId ? store.branches : null;

  const [a, setA] = useState<string | null>(route.params.a ?? null);
  const [b, setB] = useState<string | null>(route.params.b ?? null);
  const [arc, setArc] = useState<Arc | null>(null);
  const [person, setPerson] = useState<Name | null>(null);
  const [arcs, setArcs] = useState<Arc[]>([]);
  const [names, setNames] = useState<Name[]>([]);
  const [got, setGot] = useState<Got | null>(null);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState<'a' | 'b' | 'arc' | 'person' | null>(null);

  useEffect(() => { void load(projectId); }, [projectId, load]);
  const arcId = arc?.id ?? null, personId = person?.id ?? null;
  useEffect(() => {
    if (a === b) return undefined;
    let live = true;
    setGot(null);
    void Promise.all([loadCompare(supabase, projectId, a, b, { arc: arcId, person: personId }), loadSideFlags(supabase, projectId, a), loadSideFlags(supabase, projectId, b)]).then(([rows, fa, fb]) => {
      if (!live) return;
      const err = rows.error ?? fa.error ?? fb.error;
      setError(err ?? '');
      if (!err) setGot({ rows: rows.rows, a: fa.list, b: fb.list });
    });
    return () => { live = false; };
  }, [projectId, a, b, arcId, personId]);
  useEffect(() => {
    if (a !== b) void loadAbout(supabase, projectId, a, b).then((r) => { setArcs(r.arcs); setNames(r.names); });
  }, [projectId, a, b]);

  if (!branches) return <View style={styles.screen}>{store.error ? <Text style={styles.empty}>{store.error}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;
  const about = { arc: arcId, person }, filtered = !!(arc || person), nameA = sideName(branches, a), nameB = sideName(branches, b);

  const flagsOf = (list: SideFlags, name: string) => {
    const shown = flagsAbout(list, about, arcs);
    return (
      <View>
        <Text style={styles.title}>{name}</Text>
        {!shown.length && <Text style={styles.small}>{filtered ? 'No flag about this.' : 'No change here has a flag.'}</Text>}
        {shown.map((x) => (
          <View key={x.change.id} style={styles.item}>
            <Text style={styles.kind}>{x.change.words}</Text>
            {x.flags.map((f) => <Text key={f.id} style={styles.line}>·  {flagLine(f)}</Text>)}
          </View>
        ))}
      </View>
    );
  };
  const header = (
    <View style={{ gap: 8 }}>
      <View style={styles.acts}><Chip label={`${nameA}  ▾`} onPress={() => setPicking('a')} /><Text style={styles.small}>beside</Text><Chip label={`${nameB}  ▾`} onPress={() => setPicking('b')} /></View>
      <View style={styles.acts}>
        <Chip label={arc ? `About ${arc.title}  ×` : 'About one arc…'} on={!!arc} onPress={() => (arc ? setArc(null) : setPicking('arc'))} />
        <Chip label={person ? `About ${person.label}  ×` : 'About one person…'} on={!!person} onPress={() => (person ? setPerson(null) : setPicking('person'))} />
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {a === b ? <Text style={styles.line}>Choose two that are not the same.</Text> : got ? <Text style={styles.line}>{compareLine(got.rows, filtered)}</Text> : !error && <ActivityIndicator color={colors.gold} />}
    </View>
  );
  const row = (d: Difference) => {
    const t = twoSides(d.kind, d.a, d.b, d);
    return (
      <Pressable style={styles.item} disabled={!d.scene_id} onPress={() => (d.scene_type === 'chapter' ? navigation.navigate('Editor', { chapterId: d.scene_id! }) : navigation.navigate('Treatment', { projectId, treatmentId: d.scene_id! }))}>
        <Text style={styles.kind}>{headOf(d)}</Text>
        <View style={styles.pair}>
          <View style={styles.side}><Text style={styles.small}>{nameA}</Text><Text style={styles.line}>{t.a}</Text></View>
          <View style={[styles.side, styles.right]}><Text style={styles.small}>{nameB}</Text><Text style={styles.line}>{t.b}</Text></View>
        </View>
        {!!t.note && <Text style={styles.small}>{t.note}</Text>}
      </Pressable>
    );
  };
  const options = picking === 'arc' ? arcs.map((x) => ({ id: x.id, label: x.title, under: kindWord(x.kind) })) : picking === 'person' ? names.map((x) => ({ id: x.id, label: x.label })) : sidesOf(branches).map(([id, label]) => ({ id: id ?? '', label }));
  return (
    <View style={styles.screen}>
      <FlatList
        contentContainerStyle={styles.inner} data={got && a !== b ? got.rows : []} keyExtractor={(d) => d.id} renderItem={({ item }) => row(item)} ListHeaderComponent={header}
        ListFooterComponent={got && a !== b ? <View style={{ gap: 8 }}><Text style={styles.head}>What was flagged on each side</Text>{flagsOf(got.a, nameA)}{flagsOf(got.b, nameB)}</View> : null}
      />
      {picking && (
        <PickSheet
          title={picking === 'arc' ? 'Which arc?' : picking === 'person' ? 'Who or what?' : 'Which one?'} options={options} onClose={() => setPicking(null)}
          onPick={(o) => {
            if (picking === 'arc') setArc(arcs.find((x) => x.id === o.id) ?? null);
            else if (picking === 'person') setPerson(names.find((x) => x.id === o.id) ?? null);
            else if (picking === 'a') setA(o.id || null);
            else setB(o.id || null);
            setPicking(null);
          }}
        />
      )}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 60 },
    head: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 16, marginTop: 20 },
    title: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
    kind: { color: colors.gold, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    item: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim, gap: 6 },
    pair: { flexDirection: 'row', gap: 12 },
    side: { flex: 1, gap: 3 },
    right: { borderLeftWidth: 1, borderLeftColor: colors.borderDim, paddingLeft: 12 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19 },
    acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
