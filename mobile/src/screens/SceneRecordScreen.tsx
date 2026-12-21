import { usePreventRemove } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import FoggedSheet from '../components/FoggedSheet';
import Purpose from '../components/Purpose';
import {
  type Edit, INTERACTION_TYPES, type Marks, type RecordItem, type SceneRecord, VALENCES, bulkWords, decisionsFor, droppedWords, foldName,
  loadScene, paragraphs, plural, saveDecisions, saveShouldHave,
} from '../lib/readingRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useReadingStore } from '../store/readingStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'SceneRecord'>;

// "What I took from this scene" (impact build R3, step 7): the scene above, what was read from it below. Tapping an
// item marks its words in the scene. Keep, change or drop as many as you like, then save them together; whatever is
// not marked stays waiting. The web's version is openRecord() in studio.html, on the same lib/readingRecord.ts.
export default function SceneRecordScreen({ route, navigation }: Props) {
  const { projectId, source, title } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const waiting = useReadingStore((s) => s.waiting);
  const plan = useReadingStore((s) => s.plan);

  const [scene, setScene] = useState<SceneRecord | null>(null);
  const [marks, setMarks] = useState<Marks>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [folding, setFolding] = useState<RecordItem | null>(null);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const textRef = useRef<ScrollView>(null);
  const paraY = useRef<Record<number, number>>({});

  const reload = useCallback(async () => {
    setScene(await loadScene(supabase, projectId, source));
    void useReadingStore.getState().refreshWaiting(projectId);
  }, [projectId, source]);
  useEffect(() => { void reload(); }, [reload]);

  const marked = Object.keys(marks).length;
  usePreventRemove(marked > 0 && !busy, ({ data }) => {
    Alert.alert('Leave these marks?', 'What you marked here is not saved yet.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Leave', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ]);
  });

  const items = useMemo(() => (scene?.groups ?? []).flatMap((g) => g.items), [scene]);
  const quote = items.find((i) => i.id === selected)?.quote ?? '';
  const paras = useMemo(() => paragraphs(scene?.text ?? '', quote), [scene, quote]);
  const open = items.filter((i) => (!i.kept || i.gone) && !marks[i.id]);
  const next = plan?.scenes.find((s) => s.id !== source.id && waiting[s.id]);

  // The marked words come into view.
  useEffect(() => {
    const p = paras.find((x) => x.has);
    if (p && paraY.current[p.key] !== undefined) textRef.current?.scrollTo({ y: Math.max(0, paraY.current[p.key] - 30), animated: true });
  }, [paras]);

  const mark = (id: string, decision: 'confirm' | 'dismiss', notAName = false) => setMarks((m) => {
    const was = m[id], out = { ...m };
    if (was && was.decision === decision && !!was.notAName === notAName) delete out[id];
    else out[id] = { decision, edit: was?.edit, ...(notAName ? { notAName } : {}) };
    return out;
  });
  // A change is also a yes: what the writer has put right, they mean to keep.
  const change = (id: string, edit: Edit) => setMarks((m) => ({ ...m, [id]: { decision: 'confirm', edit: { ...m[id]?.edit, ...edit } } }));

  async function act(work: Promise<string | null>, clears = false) {
    setBusy(true);
    const err = await work;
    setError(err ?? '');
    if (!err && clears) { setMarks({}); setEditing(null); }
    await reload();
    setBusy(false);
  }
  const decide = (batch: Record<string, unknown>[], clears = false) => void act(saveDecisions(supabase, projectId, batch), clears);

  async function shouldHave(index: number) {
    const trial = scene?.trial;
    if (!trial || busy) return;
    setBusy(true);
    const r = await saveShouldHave(supabase, trial, index, !trial.dropped[index].shouldHave);
    setError(r.error ?? '');
    setScene((s) => (s ? { ...s, trial: r.trial } : s));
    setBusy(false);
  }
  // The count first, and Cancel beside it: marking many at once skips the looking that this screen is for.
  function keepRest() {
    const w = bulkWords(open.length);
    Alert.alert(w.ask, w.why, [
      { text: 'Cancel', style: 'cancel' },
      { text: w.yes, onPress: () => setMarks((m) => ({ ...m, ...Object.fromEntries(open.map((i) => [i.id, { decision: 'confirm' as const }])) })) },
    ]);
  }

  function fold(into: SceneRecord['names'][number]) {
    const from = folding?.newName;
    setFolding(null);
    if (!from) return;
    Alert.alert(`The same as ${into.name}?`, `“${from.name}” becomes another name for “${into.name}”. Everything read about “${from.name}” moves across, in every scene.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Yes, the same', onPress: () => void act(foldName(supabase, projectId, from.id, into)) },
    ]);
  }

  if (!scene) return <View style={styles.screen}><ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} /></View>;
  const namesFor = (i: RecordItem) => scene.names.filter((n) => n.kind === i.kind && n.node_id !== i.newName?.id);

  function card(i: RecordItem) {
    const m = marks[i.id], settled = i.kept && !i.gone, changing = editing === i.id;
    const isName = i.kind === 'character' || i.kind === 'location' || i.kind === 'faction';
    return (
      <View key={i.id} style={[styles.item, selected === i.id && { borderColor: colors.gold }, settled && { backgroundColor: 'transparent' }]}>
        <Pressable onPress={() => setSelected(i.id)}>
          <Text style={[styles.itemText, m?.decision === 'dismiss' && styles.dropped]}>
            {(i.newName && m?.edit?.label) || i.text}{i.kind === 'interaction' ? `: ${m?.edit?.description ?? i.description}` : ''}
            {i.newName ? <Text style={styles.small}>  new name</Text> : null}{settled ? <Text style={styles.small}>  kept</Text> : null}
          </Text>
          {i.kind === 'interaction' && <Text style={styles.small}>{m?.edit?.interaction_type ?? i.type} · {m?.edit?.valence ?? i.valence}</Text>}
          {i.gone && <Text style={styles.warn}>You kept this, but its line is no longer in the scene. Keep it or drop it.</Text>}
          {!!i.quote && <Text style={styles.quote}>“{i.quote}”</Text>}
        </Pressable>
        {i.learners.length > 0 && (
          <View style={styles.acts}>
            <Text style={styles.small}>Learnt by</Text>
            {i.learners.map((l) => (
              <Chip key={l.id} label={`${l.name}  ×`} styles={styles} onPress={() => Alert.alert(`Take ${l.name} off this?`, undefined, [
                { text: 'Cancel', style: 'cancel' }, { text: 'Take off', onPress: () => decide([{ table: 'edge', id: l.id, decision: 'dismiss' }]) }])} />
            ))}
          </View>
        )}
        {changing && (
          <View style={{ gap: 8, marginTop: 8 }}>
            {i.newName && <TextInput style={styles.input} value={m?.edit?.label ?? i.newName.name} onChangeText={(v) => change(i.id, { label: v })} accessibilityLabel="Name" />}
            {i.kind === 'interaction' && <Choice list={INTERACTION_TYPES} value={m?.edit?.interaction_type ?? i.type} onPick={(v) => change(i.id, { interaction_type: v })} styles={styles} />}
            {i.kind === 'interaction' && <Choice list={VALENCES} value={m?.edit?.valence ?? i.valence} onPick={(v) => change(i.id, { valence: v })} styles={styles} />}
            {i.description !== undefined && <TextInput style={styles.input} multiline value={m?.edit?.description ?? i.description} onChangeText={(v) => change(i.id, { description: v })} accessibilityLabel="In your words" />}
          </View>
        )}
        <View style={styles.acts}>
          {settled ? (
            <Chip label="Put back to decide" onPress={() => decide([{ table: i.table, id: i.id, decision: 'candidate' }])} styles={styles} />
          ) : (
            <>
              <Chip label="Keep" on={m?.decision === 'confirm'} onPress={() => mark(i.id, 'confirm')} styles={styles} />
              <Chip label={isName ? 'Not here' : 'Drop'} on={m?.decision === 'dismiss' && !m.notAName} onPress={() => mark(i.id, 'dismiss')} styles={styles} />
              {!!i.newName && <Chip label="Not a name" on={!!m?.notAName} onPress={() => mark(i.id, 'dismiss', true)} styles={styles} />}
              {(!!i.newName || i.description !== undefined) && <Chip label={changing ? 'Close' : 'Change'} on={changing} onPress={() => setEditing(changing ? null : i.id)} styles={styles} />}
              {!!i.newName && namesFor(i).length > 0 && <Chip label="Same as…" onPress={() => { setFind(''); setFolding(i); }} styles={styles} />}
            </>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.top}>
        <Text style={styles.name} numberOfLines={2}>{scene.title || title || 'Untitled'}</Text>
        {!scene.error && <Text style={styles.small}>{open.length ? `${open.length} to decide` : 'Nothing left to decide'}</Text>}
      </View>
      {!!(scene.error || error) && <Text style={styles.error}>{error || scene.error}</Text>}

      <ScrollView ref={textRef} style={styles.text} contentContainerStyle={styles.textInner}>
        {paras.map((p) => (
          <Text key={p.key} style={styles.prose} onLayout={(e) => { paraY.current[p.key] = e.nativeEvent.layout.y; }}>
            {p.parts.map((x, k) => <Text key={k} style={x.on ? styles.on : undefined}>{x.text}</Text>)}
          </Text>
        ))}
      </ScrollView>

      <ScrollView style={styles.record} contentContainerStyle={styles.recordInner} keyboardShouldPersistTaps="handled">
        {!scene.error && <Purpose projectId={projectId} branch={null} about={source.type} id={source.id} quiet />}
        {!scene.error && !items.length && <Text style={styles.small}>Nothing was taken from this scene.</Text>}
        {scene.groups.map((g) => <View key={g.kind}><Text style={styles.h}>{g.title}</Text>{g.items.map(card)}</View>)}
        {!!scene.trial?.dropped.length && (
          <View>
            <Text style={styles.h}>Thrown away: {scene.trial.dropped.length}</Text>
            <Text style={styles.small}>These did not pass the checks, so they were not kept. Mark any that is true of this scene and should have been.</Text>
            {scene.trial.dropped.map((d, k) => {
              const w = droppedWords(d);
              return (
                <View key={k} style={[styles.item, { backgroundColor: 'transparent' }]}>
                  <Text style={styles.itemText}>{w.text}</Text>
                  {!!w.quote && <Text style={styles.quote}>“{w.quote}”</Text>}
                  <Text style={styles.small}>{d.why}</Text>
                  <View style={styles.acts}><Chip label="Should have been kept" on={!!d.shouldHave} onPress={() => void shouldHave(k)} styles={styles} /></View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <View style={[styles.foot, { paddingBottom: insets.bottom + 10 }]}>
        {marked > 0 ? (
          <Pressable style={[styles.save, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => decide(decisionsFor(scene.groups, marks), true)}>
            <Text style={styles.saveText}>{busy ? 'Saving…' : `Save ${plural(marked, 'decision')}`}</Text>
          </Pressable>
        ) : next ? (
          <Pressable style={styles.plain} onPress={() => navigation.replace('SceneRecord', { projectId, source: { type: next.type, id: next.id }, title: next.title })}>
            <Text style={styles.plainText}>Next scene to look at ›</Text>
          </Pressable>
        ) : null}
        {open.length > 0 && (
          <Pressable style={styles.plain} disabled={busy} onPress={keepRest}>
            <Text style={styles.plainText}>Mark the other {open.length} as kept…</Text>
          </Pressable>
        )}
      </View>

      {folding && (
        <FoggedSheet onClose={() => setFolding(null)}>
          <View style={styles.sheet}>
            <Text style={styles.name}>Who is “{folding.newName?.name}”?</Text>
            <TextInput style={styles.input} value={find} onChangeText={setFind} placeholder="Find a name" placeholderTextColor={colors.textFaint} />
            <FlatList
              keyboardShouldPersistTaps="handled"
              data={namesFor(folding).filter((n) => n.name.toLowerCase().includes(find.trim().toLowerCase()))}
              keyExtractor={(n) => n.node_id ?? n.cast_id ?? n.name}
              renderItem={({ item: n }) => <Pressable style={styles.nameRow} onPress={() => fold(n)}><Text style={styles.itemText}>{n.name}</Text></Pressable>}
            />
          </View>
        </FoggedSheet>
      )}
    </View>
  );
}

type Styles = ReturnType<typeof makeStyles>;
function Chip({ label, on, onPress, styles }: { label: string; on?: boolean; onPress: () => void; styles: Styles }) {
  return <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }}><Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text></Pressable>;
}
function Choice({ list, value, onPick, styles }: { list: string[]; value?: string; onPick: (v: string) => void; styles: Styles }) {
  return <View style={styles.acts}>{list.map((x) => <Chip key={x} label={x} on={x === value} onPress={() => onPick(x)} styles={styles} />)}</View>;
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    top: { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.borderDim, gap: 2 },
    name: { color: colors.text, fontFamily: FONTS.heading, fontSize: 16 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19, paddingHorizontal: 16, paddingVertical: 8 },
    text: { flex: 1, borderBottomWidth: 1, borderBottomColor: colors.border },
    textInner: { paddingHorizontal: 16, paddingVertical: 12 },
    prose: { color: colors.text, fontFamily: FONTS.literary, fontSize: 16, lineHeight: 25, marginBottom: 11 },
    on: { backgroundColor: withOpacity(colors.gold, 0.38) },
    record: { flex: 1.35 },
    recordInner: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 24 },
    h: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 14.5, marginTop: 16 },
    item: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 9, padding: 11, marginTop: 8, backgroundColor: colors.panel },
    itemText: { color: colors.text, fontSize: 14.5, lineHeight: 21 },
    dropped: { opacity: 0.5, textDecorationLine: 'line-through' },
    quote: { color: colors.textDim, fontFamily: FONTS.literaryItalic, fontSize: 13.5, lineHeight: 20, borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 9, marginTop: 4 },
    warn: { color: colors.gold, fontSize: 12.5, lineHeight: 18, marginTop: 3 },
    acts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7, marginTop: 8 },
    chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 15, paddingHorizontal: 12, paddingVertical: 7 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16) },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipTextOn: { color: colors.gold },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    foot: { borderTopWidth: 1, borderTopColor: colors.borderDim, paddingHorizontal: 16, paddingTop: 10, gap: 6 },
    save: { backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    saveText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    plain: { paddingVertical: 8, alignItems: 'center' },
    plainText: { color: colors.gold, fontSize: 14 },
    sheet: { width: '100%', maxHeight: '75%', backgroundColor: colors.panel, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 10 },
    nameRow: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
  });
}
