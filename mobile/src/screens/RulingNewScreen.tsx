import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { isRetiredDoc } from '../lib/history';
import { bookName, byReadingOrder } from '../lib/storyData';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { useChapterStore } from '../store/chapterStore';
import { useDocumentStore } from '../store/documentStore';
import { type RulingRef, useRulingStore } from '../store/rulingStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'RulingNew'>;

/** An Alert as a question: resolves true for the second button, false for Not now or a dismiss. */
const ask = (title: string, message: string, yes: string) =>
  new Promise<boolean>((resolve) =>
    Alert.alert(title, message, [
      { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
      { text: yes, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// A ruling in the writer's own words, in about a minute: what was decided, what it replaces, from
// when, and the old wording it retires. Nothing is filled in for them; only the date has a default.
export default function RulingNewScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const user = useAuthStore((s) => s.user);
  const { rulings, create, retireDocuments, supersede } = useRulingStore();
  const { documents, fetchDocuments } = useDocumentStore();
  const { chapters, fetchChapters } = useChapterStore();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [label, setLabel] = useState('');
  const [ruledOn, setRuledOn] = useState(today());
  const [statement, setStatement] = useState('');
  const [replaces, setReplaces] = useState('');
  const [refs, setRefs] = useState<RulingRef[]>([]);
  const [appliesFrom, setAppliesFrom] = useState<'always' | 'chapter'>('always');
  const [chapterId, setChapterId] = useState<string | null>(null);
  const [terms, setTerms] = useState([{ term: '', note: '' }]);
  const [picking, setPicking] = useState<'document' | 'ruling' | 'chapter' | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    navigation.setOptions({ title: 'New ruling' });
    if (!documents.some((d) => d.project_id === projectId)) void fetchDocuments(projectId);
    if (!chapters.some((c) => c.project_id === projectId)) void fetchChapters(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const docs = documents.filter((d) => d.project_id === projectId && !isRetiredDoc(d));
  const projectChapters = useMemo(() => chapters.filter((c) => c.project_id === projectId).sort(byReadingOrder), [chapters, projectId]);
  const has = (r: RulingRef) => refs.some((x) => x.type === r.type && x.id === r.id);
  const toggle = (r: RulingRef) => setRefs(has(r) ? refs.filter((x) => !(x.type === r.type && x.id === r.id)) : [...refs, r]);
  const refName = (r: RulingRef) => (r.type === 'document' ? documents.find((d) => d.id === r.id)?.title : rulings.find((x) => x.id === r.id)?.label) || 'Untitled';
  const chapter = projectChapters.find((c) => c.id === chapterId);

  async function save() {
    if (!user || saving) return;
    if (!statement.trim()) return Alert.alert('The ruling itself', 'Write what you decided, in your own words.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ruledOn)) return Alert.alert('The date', 'As yyyy-mm-dd.');
    if (appliesFrom === 'chapter' && !chapterId) return Alert.alert('From which chapter?', 'Choose the chapter it holds from, or choose Always.');
    setSaving(true);
    const { ruling, error } = await create({
      projectId, userId: user.id,
      draft: { label: label.trim(), ruled_on: ruledOn, statement: statement.trim(), replaces_text: replaces.trim(), replaces_refs: refs, applies_from: appliesFrom, applies_chapter_id: chapterId, terms },
    });
    setSaving(false);
    if (error && !ruling) return Alert.alert('Not saved', error);
    if (error) Alert.alert('Saved, with a problem', error);
    const docIds = refs.filter((r) => r.type === 'document').map((r) => r.id);
    if (docIds.length && (await ask(
      `Retire the ${docIds.length === 1 ? 'document' : `${docIds.length} documents`} it replaces?`,
      'They are kept exactly as they are, marked retired by this ruling: out of search unless you ask for history, and out of what the assistants read.',
      'Retire',
    ))) {
      const r = await retireDocuments(ruling!.id, docIds);
      if (r.error) Alert.alert('Not retired', r.error);
      void fetchDocuments(projectId);
    }
    // Earlier rulings it links that are still in force: offer to mark them superseded. Nothing else
    // about them changes -- their words, terms and dismissals all stay.
    const earlier = refs.filter((r) => r.type === 'ruling' && rulings.find((x) => x.id === r.id)?.status === 'active').map((r) => r.id);
    if (earlier.length && (await ask(
      earlier.length === 1 ? `Mark "${refName({ type: 'ruling', id: earlier[0] })}" superseded?` : `Mark the ${earlier.length} earlier rulings superseded?`,
      'It stays in the ledger with everything it recorded, marked superseded. You can see it any time.',
      'Mark',
    ))) {
      const r = await supersede(earlier);
      if (r.error) Alert.alert('Not marked', r.error);
    }
    navigation.replace('RulingImpact', { projectId, rulingId: ruling!.id });
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.k}>Label</Text>
        <TextInput style={styles.input} value={label} onChangeText={setLabel} placeholder="e.g. R12 — the ferryman" placeholderTextColor={colors.textFaint} />

        <Text style={styles.k}>Date</Text>
        <TextInput style={[styles.input, styles.mono]} value={ruledOn} onChangeText={setRuledOn} placeholder="yyyy-mm-dd" placeholderTextColor={colors.textFaint} keyboardType="numbers-and-punctuation" />

        <Text style={styles.k}>The ruling, in your words</Text>
        <TextInput style={[styles.input, styles.tall]} value={statement} onChangeText={setStatement} multiline placeholder="What you decided." placeholderTextColor={colors.textFaint} />

        <Text style={styles.k}>What it replaces</Text>
        <TextInput style={[styles.input, styles.mid]} value={replaces} onChangeText={setReplaces} multiline placeholder="Optional: the old idea, in a line." placeholderTextColor={colors.textFaint} />
        <View style={styles.chips}>
          {refs.map((r) => (
            <Pressable key={`${r.type}:${r.id}`} style={styles.chipOn} onPress={() => toggle(r)}>
              <Text style={styles.chipOnText} numberOfLines={1}>{r.type === 'ruling' ? 'Ruling: ' : ''}{refName(r)}  ✕</Text>
            </Pressable>
          ))}
          <Pressable style={styles.chip} onPress={() => setPicking(picking === 'document' ? null : 'document')}><Text style={styles.chipText}>+ a document</Text></Pressable>
          {rulings.length > 0 && <Pressable style={styles.chip} onPress={() => setPicking(picking === 'ruling' ? null : 'ruling')}><Text style={styles.chipText}>+ an earlier ruling</Text></Pressable>}
        </View>
        {picking === 'document' && (
          <ScrollView style={styles.pick} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {docs.map((d) => (
              <Pressable key={d.id} onPress={() => toggle({ type: 'document', id: d.id })} style={styles.pickRow}>
                <Text style={[styles.pickText, has({ type: 'document', id: d.id }) && styles.pickOn]} numberOfLines={1}>{has({ type: 'document', id: d.id }) ? '✓ ' : ''}{d.title}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        {picking === 'ruling' && (
          <ScrollView style={styles.pick} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {rulings.map((r) => (
              <Pressable key={r.id} onPress={() => toggle({ type: 'ruling', id: r.id })} style={styles.pickRow}>
                <Text style={[styles.pickText, has({ type: 'ruling', id: r.id }) && styles.pickOn]} numberOfLines={1}>{has({ type: 'ruling', id: r.id }) ? '✓ ' : ''}{r.label || r.statement.slice(0, 60)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        <Text style={styles.k}>Applies</Text>
        <View style={styles.chips}>
          <Pressable style={appliesFrom === 'always' ? styles.chipOn : styles.chip} onPress={() => setAppliesFrom('always')}>
            <Text style={appliesFrom === 'always' ? styles.chipOnText : styles.chipText}>Always — it rewrites the past</Text>
          </Pressable>
          <Pressable style={appliesFrom === 'chapter' ? styles.chipOn : styles.chip} onPress={() => { setAppliesFrom('chapter'); setPicking('chapter'); }}>
            <Text style={appliesFrom === 'chapter' ? styles.chipOnText : styles.chipText}>{chapter ? `From ${bookName(chapter.book)} · ${chapter.title || 'Untitled'}` : 'From a chapter on'}</Text>
          </Pressable>
        </View>
        {picking === 'chapter' && (
          <ScrollView style={styles.pick} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {projectChapters.map((c) => (
              <Pressable key={c.id} onPress={() => { setChapterId(c.id); setPicking(null); }} style={styles.pickRow}>
                <Text style={[styles.pickText, c.id === chapterId && styles.pickOn]} numberOfLines={1}>{bookName(c.book)} · {c.title || 'Untitled'}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        <Text style={styles.k}>Wording it retires</Text>
        <Text style={styles.hint}>Old names, phrases or facts. Each is looked for as a whole word, in any case, with plurals and possessives.</Text>
        {terms.map((t, i) => (
          <View key={i} style={styles.termRow}>
            <TextInput style={[styles.input, { flex: 1 }]} value={t.term} onChangeText={(v) => setTerms(terms.map((x, j) => (j === i ? { ...x, term: v } : x)))} placeholder="The old word" placeholderTextColor={colors.textFaint} />
            <TextInput style={[styles.input, { flex: 1.3 }]} value={t.note} onChangeText={(v) => setTerms(terms.map((x, j) => (j === i ? { ...x, note: v } : x)))} placeholder="Note (optional)" placeholderTextColor={colors.textFaint} />
          </View>
        ))}
        <Pressable onPress={() => setTerms([...terms, { term: '', note: '' }])} hitSlop={8}><Text style={styles.link}>+ another</Text></Pressable>

        <Pressable style={styles.save} onPress={save} disabled={saving}>
          {saving ? <ActivityIndicator color="#2b1a05" /> : <Text style={styles.saveText}>Save the ruling, then see its impact</Text>}
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    body: { padding: 18, paddingBottom: 60, gap: 6 },
    k: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 12, letterSpacing: 1.5, marginTop: 12, textTransform: 'uppercase' },
    hint: { color: colors.textFaint, fontSize: 12, lineHeight: 17 },
    input: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9, color: colors.text, fontFamily: FONTS.body, fontSize: 15 },
    mono: { fontFamily: FONTS.mono, fontSize: 14 },
    tall: { minHeight: 96, textAlignVertical: 'top', fontFamily: FONTS.literary, fontSize: 16, lineHeight: 23 },
    mid: { minHeight: 56, textAlignVertical: 'top' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
    chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5 },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipOn: { borderWidth: 1, borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16), borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5, maxWidth: '100%' },
    chipOnText: { color: colors.text, fontSize: 13 },
    pick: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, maxHeight: 260, overflow: 'hidden', marginTop: 4 },
    pickRow: { paddingVertical: 9, paddingHorizontal: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.borderDim },
    pickText: { color: colors.textDim, fontSize: 14 },
    pickOn: { color: colors.gold },
    termRow: { flexDirection: 'row', gap: 6 },
    link: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13.5, marginTop: 4 },
    save: { marginTop: 22, backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    saveText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15 },
  });
}
