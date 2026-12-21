import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import BranchBar from '../components/BranchBar';
import { Button, Chip } from '../components/Controls';
import PickSheet from '../components/PickSheet';
import { loadScenes, partWord, type ScenePick } from '../lib/arcRecord';
import { impactStart } from '../lib/assistant';
import {
  aboutWords, type Change, changeLine, type Draft, draftNote, draftProblem, emptyDraft, findNames, FROMS, HOWS, type Name, saveChange, setHow, withNames,
} from '../lib/impactRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useAssistantStore } from '../store/assistantStore';
import { useHere } from '../store/branchStore';
import { useImpactStore } from '../store/impactStore';
import { FONTS, type ThemeColors, useTheme } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Changes'>;

// Check a change (impact build R6): the writer says what they are thinking of changing, and the check finds the lines
// and arcs it touches. Writing one down changes nothing in the story. Every word and rule is lib/impactRecord.ts,
// which the web's Check a change tab (studio.html) shares.
export default function ChangesScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const enabled = useAssistantStore((s) => s.enabled);
  const store = useImpactStore();
  const branch = useHere(projectId);
  const changes = store.projectId === projectId && store.branch === branch ? store.changes : null;
  const { load } = store;

  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [looked, setLooked] = useState('');
  const [names, setNames] = useState<Name[] | null>(null);
  const [scenes, setScenes] = useState<ScenePick[] | null>(null);
  const [aside, setAside] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void load(projectId, branch);
    return navigation.addListener('focus', () => { void useImpactStore.getState().load(projectId, branch); });
  }, [projectId, branch, load, navigation]);
  // Another branch may know other names: the words are looked up again there.
  useEffect(() => { setLooked(''); setNames(null); setScenes(null); }, [branch]);

  /** Who is named in the words: looked up once for each wording, so a name taken out stays out. Null when it failed. */
  async function lookUp(d: Draft): Promise<Draft | null> {
    if (!d.words.trim() || d.words === looked) return d;
    const r = await findNames(supabase, projectId, branch, d.words);
    if (r.error) { setError(r.error); return null; }
    setLooked(d.words);
    setDraft((now) => (now.words === d.words ? withNames(now, r.names) : now));
    return withNames(d, r.names);
  }
  async function check() {
    if (busy) return;
    const problem = draftProblem(draft);
    if (problem) return setError(problem);
    setError(''); setBusy('Checking…');
    const before = draft.names.length, d = await lookUp(draft);
    // Somebody has only just been found: the writer says what becomes of them before anything is checked.
    if (!d || d.names.length > before) return setBusy('');
    const saved = await saveChange(supabase, projectId, branch, d);
    if (!saved.id) { setError(saved.error ?? 'Not saved.'); return setBusy(''); }
    const r = await impactStart(projectId, branch, saved.id, enabled);
    setBusy(''); setDraft(emptyDraft()); setLooked('');
    await load(projectId, branch);
    navigation.navigate('Change', { projectId, changeId: saved.id, problem: r.error ?? undefined });
  }
  async function pickName() { const r = await findNames(supabase, projectId, branch, null); setError(r.error ?? ''); if (!r.error) setNames(r.names); }
  async function pickScene() { const r = await loadScenes(supabase, projectId, branch); setError(r.error ?? ''); if (!r.error) setScenes(r.scenes); }

  if (!changes) return <View style={styles.screen}><View style={styles.inner}><BranchBar projectId={projectId} /></View>{store.error ? <Text style={styles.empty}>{store.error}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;
  const list = changes.filter((c) => !!c.retired_at === aside), nAside = changes.filter((c) => c.retired_at).length;
  const note = draft.words.trim() && draft.words === looked ? draftNote(draft) : null;

  const header = (
    <View>
      <BranchBar projectId={projectId} />
      <Text style={styles.lede}>Say what you are thinking of changing. The check finds the lines and arcs it touches and asks you about them. Nothing in the story changes.</Text>
      <TextInput
        style={[styles.input, styles.words]} multiline value={draft.words} onChangeText={(words) => setDraft({ ...draft, words })} onBlur={() => void lookUp(draft)}
        placeholder="The change, in your own words" placeholderTextColor={colors.textFaint} accessibilityLabel="The change, in your own words"
      />
      {draft.names.map((n) => (
        <View key={n.id} style={styles.name}>
          <Text style={styles.title}>{n.label}</Text>
          <View style={styles.chips}>
            {HOWS.map(([k, l]) => <Chip key={k} label={l} on={n.how === k} onPress={() => setDraft(setHow(draft, n.id, k))} />)}
            <Chip label="Leave out" onPress={() => setDraft(setHow(draft, n.id, null))} />
          </View>
        </View>
      ))}
      <Pressable onPress={() => void pickName()} hitSlop={8}><Text style={styles.link}>+ Somebody else it touches</Text></Pressable>
      <TextInput style={styles.input} value={draft.terms} onChangeText={(terms) => setDraft({ ...draft, terms })} placeholder="Words that no longer hold, if any, with commas" placeholderTextColor={colors.textFaint} accessibilityLabel="Words that no longer hold" />
      <Text style={styles.label}>Where it holds from</Text>
      <View style={styles.chips}>{FROMS.map(([k, l]) => <Chip key={k} label={l} on={draft.from === k} onPress={() => { setDraft({ ...draft, from: k }); if (k === 'scene') void pickScene(); }} />)}</View>
      {draft.from === 'time' && <TextInput style={[styles.input, { marginTop: 8 }]} value={draft.time} onChangeText={(time) => setDraft({ ...draft, time })} keyboardType="numbers-and-punctuation" placeholder="Story time" placeholderTextColor={colors.textFaint} accessibilityLabel="Story time" />}
      {draft.from === 'scene' && <Pressable onPress={() => void pickScene()} hitSlop={8}><Text style={styles.link}>{draft.scene ? `From “${draft.scene.title}” on` : 'Choose the scene…'}</Text></Pressable>}
      {!!note && <Text style={styles.small}>{note}</Text>}
      {!enabled && <Text style={styles.small}>The assistant is off, so only exact lookups will run: no search by meaning, and no model.</Text>}
      {!!(error || store.error) && <Text style={styles.error}>{error || store.error}</Text>}
      <Button label={busy || 'Check it'} solid disabled={!!busy} onPress={() => void check()} />
      <View style={styles.head}>
        <Text style={styles.label}>{aside ? 'Set aside' : 'Checked before'}</Text>
        {(nAside > 0 || aside) && <Pressable onPress={() => setAside(!aside)} hitSlop={8}><Text style={styles.link}>{aside ? 'Back' : `Set aside (${nAside})`}</Text></Pressable>}
      </View>
    </View>
  );
  const row = (c: Change) => (
    <Pressable style={styles.row} onPress={() => navigation.navigate('Change', { projectId, changeId: c.id })} accessibilityRole="button">
      <Text style={styles.title}>{c.words}  <Text style={styles.link}>›</Text></Text>
      {!!aboutWords(c) && <Text style={styles.small}>{aboutWords(c)}</Text>}
      <Text style={[styles.small, c.open_flags > 0 && { color: colors.gold }]}>{changeLine(c)}</Text>
    </Pressable>
  );
  return (
    <View style={styles.screen}>
      <FlatList contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled" data={list} keyExtractor={(c) => c.id} ListHeaderComponent={header} renderItem={({ item }) => row(item)} ListEmptyComponent={<Text style={styles.none}>None yet.</Text>} />
      {names && <PickSheet title="Who or what else?" options={names.filter((n) => !draft.names.some((x) => x.id === n.id)).map((n) => ({ id: n.id, label: n.label }))} onClose={() => setNames(null)} onPick={(o) => { setDraft(withNames(draft, names.filter((n) => n.id === o.id))); setNames(null); }} />}
      {scenes && <PickSheet title="It holds from" options={scenes.map((s) => ({ id: s.id, label: s.title || 'Untitled', under: partWord(s.part) }))} onClose={() => setScenes(null)} onPick={(o) => { const s = scenes.find((x) => x.id === o.id)!; setDraft({ ...draft, from: 'scene', scene: { type: s.type, id: s.id, title: s.title } }); setScenes(null); }} />}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 40 },
    lede: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21, marginBottom: 10 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.panel },
    words: { minHeight: 84, textAlignVertical: 'top', fontFamily: FONTS.literary, fontSize: 16, lineHeight: 23 },
    name: { marginTop: 10, gap: 6 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    label: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5, marginTop: 14, marginBottom: 8 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17, marginTop: 4 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 8 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 8 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
    row: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    title: { color: colors.text, fontFamily: FONTS.body, fontSize: 15.5, lineHeight: 22 },
    none: { color: colors.textFaint, fontSize: 13.5, paddingVertical: 14 },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
