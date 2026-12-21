import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isRetiredDoc } from '../lib/history';
import { bookName, byReadingOrder } from '../lib/storyData';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { useChapterStore } from '../store/chapterStore';
import { type Decision, type DecisionSourceKind, KIND_GROUPS, KIND_LABEL, decisionDetail, useDecisionStore } from '../store/decisionStore';
import { useDocumentStore } from '../store/documentStore';
import { useRulingStore } from '../store/rulingStore';
import { useStoryboardStore } from '../store/storyboardStore';
import { useTreatmentStore } from '../store/treatmentStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Decisions'>;

const SOURCE_LABEL: Record<DecisionSourceKind, string> = {
  branch: 'Branch',
  ruling: 'Ruling', chapter: 'Chapter', scene: 'Chapter scene', sketch: 'Scene', character: 'Character', document: 'Document', page: 'Page', storyboard: 'Storyboard note', flag: 'The change it is about',
};
const ATTACH: { kind: DecisionSourceKind; label: string }[] = [
  { kind: 'chapter', label: 'A chapter' }, { kind: 'sketch', label: 'A scene' }, { kind: 'character', label: 'A character' }, { kind: 'document', label: 'A document' },
];

// THE DECISION RECORD (2026-12-11, handoff §60): every decision made in the app, dated, in the
// writer's words. Open questions sit on top until they are settled. Nothing here can be changed or
// deleted -- a mistake gets a correction beside it, and both stay. Opened from Project → Decisions,
// or from a ruling ("Decisions on this ruling"), which narrows it to that ruling.
export default function DecisionsScreen({ route, navigation }: Props) {
  const { projectId, rulingId } = route.params;
  const user = useAuthStore((s) => s.user);
  const { decisions, loading, missing, error, fetch, addQuestion, settle, correct } = useDecisionStore();
  const rulings = useRulingStore((s) => s.rulings);
  const { chapters, fetchChapters } = useChapterStore();
  const { treatments, fetchTreatments } = useTreatmentStore();
  const { cast, fetch: fetchBoard } = useStoryboardStore();
  const { documents, fetchDocuments } = useDocumentStore();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [group, setGroup] = useState('all');
  const [find, setFind] = useState('');
  // The sheet: a new question, settling one, or correcting an entry.
  const [sheet, setSheet] = useState<{ mode: 'ask' } | { mode: 'settle' | 'correct'; entry: Decision } | null>(null);
  const [text, setText] = useState('');
  const [attachKind, setAttachKind] = useState<DecisionSourceKind | null>(null);
  const [attach, setAttach] = useState<{ kind: DecisionSourceKind; id: string; title: string } | null>(null);
  const [attachFind, setAttachFind] = useState('');
  const [saving, setSaving] = useState(false);

  const ruling = rulingId ? rulings.find((r) => r.id === rulingId) : null;

  useEffect(() => {
    navigation.setOptions({ title: ruling ? `Decisions · ${ruling.label || 'ruling'}` : 'Decisions' });
    const unsub = navigation.addListener('focus', () => fetch(projectId));
    void fetch(projectId);
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, rulingId]);

  // What the "attach to" picker lists, loaded only when the writer asks for it.
  useEffect(() => {
    if (attachKind === 'chapter' && !chapters.some((c) => c.project_id === projectId)) void fetchChapters(projectId);
    if (attachKind === 'sketch' && !treatments.some((t) => t.project_id === projectId)) void fetchTreatments(projectId);
    if (attachKind === 'character' && !cast.some((c) => c.project_id === projectId)) void fetchBoard(projectId);
    if (attachKind === 'document' && !documents.some((d) => d.project_id === projectId)) void fetchDocuments(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachKind, projectId]);

  const attachOptions = useMemo(() => {
    const f = attachFind.trim().toLowerCase();
    let all: { id: string; title: string }[] = [];
    if (attachKind === 'chapter') all = chapters.filter((c) => c.project_id === projectId).sort(byReadingOrder).map((c) => ({ id: c.id, title: `${bookName(c.book)} · ${c.title || 'Untitled'}` }));
    if (attachKind === 'sketch') all = treatments.filter((t) => t.project_id === projectId).map((t) => ({ id: t.id, title: t.title || 'Untitled scene' }));
    if (attachKind === 'character') all = cast.filter((c) => c.project_id === projectId).map((c) => ({ id: c.id, title: c.name }));
    if (attachKind === 'document') all = documents.filter((d) => d.project_id === projectId && !isRetiredDoc(d)).map((d) => ({ id: d.id, title: d.title }));
    return (f ? all.filter((o) => o.title.toLowerCase().includes(f)) : all).slice(0, 80);
  }, [attachKind, attachFind, chapters, treatments, cast, documents, projectId]);

  const mine = decisions.filter((d) => d.project_id === projectId && (!rulingId || d.ruling_id === rulingId));
  const byId = new Map(mine.map((d) => [d.id, d]));
  const corrections = new Map<string, Decision[]>();
  for (const d of mine) if (d.kind === 'correction' && d.refers_to) corrections.set(d.refers_to, [...(corrections.get(d.refers_to) ?? []), d]);
  const kinds = KIND_GROUPS.find((g) => g.key === group)?.kinds ?? [];
  const f = find.trim().toLowerCase();
  const matches = (d: Decision) =>
    (!kinds.length || kinds.includes(d.kind)) &&
    (!f || [d.subject, d.reason, d.quote, ...(corrections.get(d.id) ?? []).map((c) => c.reason)].some((s) => s.toLowerCase().includes(f)));

  const open = mine.filter((d) => d.kind === 'undecided' && d.status === 'open' && matches(d));
  // The timeline: corrections and settlings are shown under what they belong to, not on their own --
  // except when the writer filters for them.
  const timeline = mine.filter((d) =>
    !(d.kind === 'undecided' && d.status === 'open') &&
    (group === 'corrections' || d.kind !== 'correction') &&
    !(d.kind === 'settled' && d.refers_to && byId.has(d.refers_to) && group !== 'questions') &&
    matches(d));
  const days: [string, Decision[]][] = [];
  for (const d of timeline) {
    const last = days[days.length - 1];
    if (last && last[0] === d.decided_on) last[1].push(d);
    else days.push([d.decided_on, [d]]);
  }

  async function openSource(d: Decision) {
    const id = d.source_id;
    if (!id || !d.source_kind) return;
    if (d.source_kind === 'ruling') return navigation.navigate('RulingImpact', { projectId, rulingId: id });
    if (d.source_kind === 'chapter') return navigation.navigate('Editor', { chapterId: id });
    if (d.source_kind === 'scene') {
      const { data } = await supabase.from('scenes').select('chapter_id').eq('id', id).maybeSingle();
      if (data?.chapter_id) navigation.navigate('ChapterDrawer', { chapterId: data.chapter_id as string, projectId });
      return;
    }
    if (d.source_kind === 'sketch') {
      // A place marked fine names the scene's version; a question names the scene itself.
      const { data } = await supabase.from('treatment_versions').select('treatment_id').eq('id', id).maybeSingle();
      return navigation.navigate('Treatment', { projectId, treatmentId: (data?.treatment_id as string | undefined) ?? id });
    }
    if (d.source_kind === 'character') return navigation.navigate('Character', { projectId, characterId: id });
    if (d.source_kind === 'document') return navigation.navigate('DocumentReader', { projectId, documentId: id });
    if (d.source_kind === 'page') return navigation.navigate('Page', { projectId, pageId: id });
    // A flag is closed, and opened again, on the page of the change it is about.
    if (d.source_kind === 'flag') return typeof d.detail.change_id === 'string' ? navigation.navigate('Change', { projectId, changeId: d.detail.change_id }) : undefined;
    if (d.source_kind === 'branch') return navigation.navigate('Branch', { projectId, branchId: id });
    if (d.source_kind === 'storyboard') return navigation.navigate('Storyboard', { projectId, eventId: id });
  }

  function startAsk() {
    setText(''); setAttach(rulingId ? { kind: 'ruling', id: rulingId, title: ruling?.label || 'this ruling' } : null);
    setAttachKind(null); setAttachFind(''); setSheet({ mode: 'ask' });
  }

  async function submit() {
    if (!user || !sheet || !text.trim() || saving) return;
    setSaving(true);
    const res =
      sheet.mode === 'ask' ? await addQuestion({ projectId, userId: user.id, subject: text, source: attach })
      : sheet.mode === 'settle' ? await settle({ projectId, userId: user.id, question: sheet.entry, reason: text })
      : await correct({ projectId, userId: user.id, entry: sheet.entry, text });
    setSaving(false);
    if (res.error) return Alert.alert('Not saved', res.error);
    setSheet(null);
  }

  const where = (d: Decision) => {
    if (!d.source_kind) return null;
    const title = (d.detail as { title?: string }).title ?? (d.source_kind === 'ruling' && !rulingId ? rulings.find((r) => r.id === d.source_id)?.label : null);
    return [SOURCE_LABEL[d.source_kind], title].filter(Boolean).join(' · ');
  };

  const Entry = ({ d }: { d: Decision }) => {
    const settledBy = d.settled_by ? mine.find((x) => x.id === d.settled_by) : null;
    const place = where(d);
    const detail = decisionDetail(d);
    const fixes = corrections.get(d.id) ?? [];
    return (
      <View style={[styles.entry, d.kind === 'undecided' && d.status === 'open' && styles.openEntry]}>
        <Text style={styles.kind}>{(d.source_kind === 'branch' ? 'Branch' : KIND_LABEL[d.kind]).toUpperCase()}</Text>
        {!!d.subject && <Text style={styles.subject}>{d.kind === 'term_retired' || d.kind === 'term_withdrawn' || d.kind === 'marked_fine' ? `“${d.subject}”` : d.subject}</Text>}
        {!!d.reason && <Text style={styles.reason}>{d.reason}</Text>}
        {!!detail && <Text style={styles.detail}>{detail}</Text>}
        {!!d.quote && <Text style={styles.quote}>“{d.quote}”</Text>}
        {settledBy && (
          <View style={styles.nested}>
            <Text style={styles.kind}>SETTLED {settledBy.decided_on}</Text>
            <Text style={styles.reason}>{settledBy.reason}</Text>
            {(corrections.get(settledBy.id) ?? []).map((c) => <Text key={c.id} style={styles.fix}>Correction, {c.decided_on}: {c.reason}</Text>)}
          </View>
        )}
        {fixes.map((c) => <Text key={c.id} style={styles.fix}>Correction, {c.decided_on}: {c.reason}</Text>)}
        <View style={styles.actions}>
          {place && <Pressable onPress={() => void openSource(d)} hitSlop={8}><Text style={styles.link}>{place} ›</Text></Pressable>}
          <View style={{ flex: 1 }} />
          {d.kind === 'undecided' && d.status === 'open' && (
            <Pressable onPress={() => { setText(''); setSheet({ mode: 'settle', entry: d }); }} hitSlop={8}><Text style={styles.link}>Settle…</Text></Pressable>
          )}
          <Pressable onPress={() => { setText(''); setSheet({ mode: 'correct', entry: d }); }} hitSlop={8}><Text style={styles.small}>Correct…</Text></Pressable>
        </View>
      </View>
    );
  };

  if (missing) {
    return <View style={styles.screen}><Text style={styles.empty}>The decision record needs supabase/migrations/20261211_decisions.sql pasted into the Supabase SQL editor once.</Text></View>;
  }

  return (
    <View style={styles.screen}>
      <View style={styles.top}>
        <TextInput style={styles.find} value={find} onChangeText={setFind} placeholder="Find in the record" placeholderTextColor={colors.textFaint} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.chips}>
          {KIND_GROUPS.map((g) => (
            <Pressable key={g.key} style={group === g.key ? styles.chipOn : styles.chip} onPress={() => setGroup(g.key)}>
              <Text style={group === g.key ? styles.chipOnText : styles.chipText}>{g.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {loading && !mine.length && <ActivityIndicator color={colors.gold} style={{ marginTop: 30 }} />}
        {error && <Text style={styles.error}>{error}</Text>}
        {open.length > 0 && (
          <>
            <Text style={styles.group}>Still undecided — {open.length}</Text>
            {open.map((d) => <Entry key={d.id} d={d} />)}
          </>
        )}
        {days.map(([day, list]) => (
          <View key={day} style={{ gap: 8 }}>
            <Text style={styles.day}>{day}</Text>
            {list.map((d) => <Entry key={d.id} d={d} />)}
          </View>
        ))}
        {!loading && !error && !open.length && !days.length && (
          <Text style={styles.empty}>{f || group !== 'all' ? 'Nothing in the record matches.' : 'Nothing recorded yet. Rulings and the places you mark fine are recorded here as you make them; an open question can be added below.'}</Text>
        )}
      </ScrollView>
      <View style={[styles.bottom, { paddingBottom: insets.bottom + 14 }]}>
        <Pressable style={styles.newBtn} onPress={startAsk}><Text style={styles.newText}>+ Something undecided</Text></Pressable>
      </View>

      <Modal visible={!!sheet} transparent animationType="fade" onRequestClose={() => setSheet(null)}>
        <KeyboardAvoidingView style={styles.sheetWrap} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSheet(null)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>
              {sheet?.mode === 'ask' ? 'What is undecided?' : sheet?.mode === 'settle' ? 'How is it settled?' : 'The correction'}
            </Text>
            {sheet && sheet.mode !== 'ask' && <Text style={styles.small} numberOfLines={3}>{sheet.entry.subject || sheet.entry.reason}</Text>}
            {sheet?.mode === 'correct' && <Text style={styles.small}>The entry stays as it is; this is kept beside it, dated.</Text>}
            <TextInput style={styles.input} value={text} onChangeText={setText} autoFocus multiline
              placeholder={sheet?.mode === 'ask' ? 'The question, in your words.' : sheet?.mode === 'settle' ? 'Your answer, and why.' : 'What it should say, and why.'}
              placeholderTextColor={colors.textFaint} />
            {sheet?.mode === 'ask' && (
              <>
                {attach ? (
                  <Pressable onPress={() => setAttach(null)} style={styles.chipOn}><Text style={styles.chipOnText} numberOfLines={1}>About: {SOURCE_LABEL[attach.kind]} · {attach.title}  ✕</Text></Pressable>
                ) : (
                  <View style={styles.chipsWrap}>
                    <Text style={styles.small}>About (optional):</Text>
                    {ATTACH.map((a) => (
                      <Pressable key={a.kind} style={attachKind === a.kind ? styles.chipOn : styles.chip} onPress={() => { setAttachKind(attachKind === a.kind ? null : a.kind); setAttachFind(''); }}>
                        <Text style={attachKind === a.kind ? styles.chipOnText : styles.chipText}>{a.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}
                {!attach && attachKind && (
                  <>
                    <TextInput style={styles.find} value={attachFind} onChangeText={setAttachFind} placeholder="Find" placeholderTextColor={colors.textFaint} />
                    <ScrollView style={styles.pick} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                      {attachOptions.map((o) => (
                        <Pressable key={o.id} style={styles.pickRow} onPress={() => { setAttach({ kind: attachKind, id: o.id, title: o.title }); setAttachKind(null); }}>
                          <Text style={styles.pickText} numberOfLines={1}>{o.title}</Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  </>
                )}
              </>
            )}
            <View style={styles.row}>
              <Pressable onPress={() => setSheet(null)} hitSlop={8}><Text style={styles.small}>Cancel</Text></Pressable>
              <View style={{ flex: 1 }} />
              <Pressable onPress={submit} disabled={!text.trim() || saving} style={[styles.doneBtn, (!text.trim() || saving) && { opacity: 0.4 }]}>
                <Text style={styles.doneText}>{sheet?.mode === 'ask' ? 'Record it' : sheet?.mode === 'settle' ? 'Settle' : 'Add correction'}</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    top: { paddingHorizontal: 16, paddingTop: 10, gap: 8 },
    find: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5 },
    chips: { gap: 6, paddingBottom: 4 },
    chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5 },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipOn: { borderWidth: 1, borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16), borderRadius: 14, paddingHorizontal: 11, paddingVertical: 5, maxWidth: '100%' },
    chipOnText: { color: colors.text, fontSize: 13 },
    body: { padding: 16, paddingBottom: 40, gap: 10 },
    group: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 13, marginTop: 4 },
    day: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, marginTop: 10 },
    entry: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 11, gap: 4 },
    openEntry: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.06) },
    kind: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 10, letterSpacing: 0.6 },
    subject: { color: colors.text, fontFamily: FONTS.heading, fontSize: 15 },
    reason: { color: colors.text, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21 },
    detail: { color: colors.textDim, fontSize: 12.5 },
    quote: { color: colors.textDim, fontFamily: FONTS.literaryItalic, fontStyle: 'italic', fontSize: 13.5, lineHeight: 19 },
    nested: { borderLeftWidth: 2, borderLeftColor: colors.gold, paddingLeft: 10, gap: 3, marginTop: 4 },
    fix: { color: colors.textDim, fontSize: 13, fontStyle: 'italic', borderLeftWidth: 2, borderLeftColor: colors.borderDim, paddingLeft: 10, marginTop: 2 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 18, marginTop: 4 },
    link: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13 },
    small: { color: colors.textFaint, fontSize: 12.5 },
    error: { color: colors.error, fontSize: 13 },
    empty: { color: colors.textFaint, fontFamily: FONTS.literaryItalic, fontStyle: 'italic', fontSize: 14, textAlign: 'center', marginTop: 50, marginHorizontal: 24, lineHeight: 22 },
    bottom: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.borderDim },
    newBtn: { backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    newText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15.5 },
    sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
    sheet: { backgroundColor: colors.panel, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 10, borderWidth: 1, borderColor: colors.border, maxHeight: '88%' },
    sheetTitle: { color: colors.text, fontFamily: FONTS.heading, fontSize: 15 },
    input: { minHeight: 84, color: colors.text, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 22, textAlignVertical: 'top', borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 10 },
    pick: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, maxHeight: 220 },
    pickRow: { paddingVertical: 9, paddingHorizontal: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.borderDim },
    pickText: { color: colors.textDim, fontSize: 14 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    doneBtn: { backgroundColor: colors.gold, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 9 },
    doneText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
  });
}
