import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { bookName } from '../lib/storyData';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { type SweepHit, hitPlace, splitAtMatch, useRulingStore } from '../store/rulingStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'RulingImpact'>;

const KIND_LABEL: Record<SweepHit['source_kind'], string> = {
  chapter: 'Chapters', scene: 'Chapter scenes', document: 'Documents', page: 'Pages', sketch: 'Scenes', storyboard: 'Storyboard', character: 'Characters',
};

// THE IMPACT SUMMARY (2026-12-10, handoff §59), like a commit summary: what a ruling touches. Counts
// by kind and by book, then every place its retired wording still appears, each with its snippet
// and where it is. A place can be opened, or marked "fine" with a reason -- kept, and shown again
// below. Re-run until nothing is left unresolved. Places before the chapter a ruling applies from
// are listed apart: by the ruling's own terms they are not out of date.
export default function RulingImpactScreen({ route, navigation }: Props) {
  const { projectId, rulingId } = route.params;
  const user = useAuthStore((s) => s.user);
  const { rulings, terms, fetch, sweep, dismiss, setStatus, addTerm, withdrawTerm, editWording } = useRulingStore();
  const ruling = rulings.find((r) => r.id === rulingId) ?? null;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [hits, setHits] = useState<SweepHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [fine, setFine] = useState<SweepHit | null>(null);
  const [reason, setReason] = useState('');
  const [newTerm, setNewTerm] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<{ label: string; statement: string; replaces_text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  async function saveWording() {
    if (!ruling || !editing) return;
    if (!editing.statement.trim()) return Alert.alert('The ruling itself', 'A ruling needs its statement.');
    const same = editing.label.trim() === ruling.label && editing.statement.trim() === ruling.statement && editing.replaces_text.trim() === ruling.replaces_text;
    if (same) return setEditing(null);
    const { error: e } = await editWording(ruling.id, editing);
    if (e) return Alert.alert('Not saved', e);
    setEditing(null);
  }

  const run = useCallback(async () => {
    setRunning(true);
    const res = await sweep(rulingId);
    setRunning(false);
    setError(res.error);
    setHits(res.hits);
  }, [rulingId, sweep]);

  useEffect(() => {
    navigation.setOptions({ title: 'Impact' });
    if (!ruling) void fetch(projectId);
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulingId]);

  const open = (h: SweepHit) => {
    if (h.source_kind === 'chapter') navigation.navigate('Editor', { chapterId: h.open_id, jumpToText: h.match_text });
    else if (h.source_kind === 'scene') navigation.navigate('ChapterDrawer', { chapterId: h.open_id, projectId });
    else if (h.source_kind === 'document') navigation.navigate('DocumentReader', { projectId, documentId: h.open_id });
    else if (h.source_kind === 'page') navigation.navigate('Page', { projectId, pageId: h.open_id });
    else if (h.source_kind === 'sketch') navigation.navigate('Treatment', { projectId, treatmentId: h.open_id });
    else if (h.source_kind === 'storyboard') navigation.navigate('Storyboard', { projectId, eventId: h.open_id });
    else if (h.source_kind === 'character') navigation.navigate('Character', { projectId, characterId: h.open_id });
  };

  async function confirmFine() {
    const h = fine;
    if (!h || !user || !reason.trim()) return;
    setFine(null);
    const { error: e } = await dismiss({ projectId, userId: user.id, rulingId, hit: h, reason });
    setReason('');
    if (e) return Alert.alert('Not saved', e);
    void run();
  }

  const open_ = (hits ?? []).filter((h) => !h.dismissed && !h.before_ruling);
  const before = (hits ?? []).filter((h) => !h.dismissed && h.before_ruling);
  const done = (hits ?? []).filter((h) => h.dismissed);
  const byKind = new Map<string, number>(), byBook = new Map<string, number>();
  for (const h of open_) {
    byKind.set(KIND_LABEL[h.source_kind], (byKind.get(KIND_LABEL[h.source_kind]) ?? 0) + 1);
    const b = h.book != null ? bookName(h.book) : 'Not in a book';
    byBook.set(b, (byBook.get(b) ?? 0) + 1);
  }
  const myTerms = terms.filter((t) => t.ruling_id === rulingId);

  const Hit = ({ h }: { h: SweepHit }) => {
    const [a, m, b] = splitAtMatch(h);
    return (
      <View style={[styles.hit, h.dismissed && styles.hitDone]}>
        <Text style={styles.place} numberOfLines={2}>{hitPlace(h, bookName)}</Text>
        <Text style={styles.snippet} numberOfLines={4}>…{a}<Text style={styles.match}>{m}</Text>{b}…</Text>
        {h.dismissed ? (
          <Text style={styles.reason}>Fine: {h.reason}</Text>
        ) : (
          <View style={styles.hitActions}>
            <Pressable onPress={() => open(h)} hitSlop={8}><Text style={styles.link}>Open</Text></Pressable>
            <Pressable onPress={() => { setFine(h); setReason(''); }} hitSlop={8}><Text style={styles.link}>Fine…</Text></Pressable>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.body}>
        {ruling && (
          <View style={styles.ruling}>
            {editing ? (
              <View style={styles.edit}>
                <Text style={styles.small}>The present wording is kept, dated, under Earlier wording.</Text>
                <TextInput style={styles.editInput} value={editing.label} onChangeText={(v) => setEditing({ ...editing, label: v })} placeholder="Label" placeholderTextColor={colors.textFaint} />
                <TextInput style={[styles.editInput, styles.editTall]} value={editing.statement} onChangeText={(v) => setEditing({ ...editing, statement: v })} multiline placeholder="The ruling, in your words" placeholderTextColor={colors.textFaint} />
                <TextInput style={styles.editInput} value={editing.replaces_text} onChangeText={(v) => setEditing({ ...editing, replaces_text: v })} multiline placeholder="What it replaces (optional)" placeholderTextColor={colors.textFaint} />
                <View style={styles.row}>
                  <Pressable onPress={() => setEditing(null)} hitSlop={8}><Text style={styles.small}>Cancel</Text></Pressable>
                  <View style={{ flex: 1 }} />
                  <Pressable onPress={saveWording} style={styles.doneBtn}><Text style={styles.doneText}>Save wording</Text></Pressable>
                </View>
              </View>
            ) : (
              <>
                <View style={styles.row}>
                  <Text style={styles.label}>{ruling.label || 'Untitled ruling'}</Text>
                  <Text style={styles.date}>{ruling.ruled_on}</Text>
                </View>
                <Text style={styles.statement}>{ruling.statement}</Text>
                {!!ruling.replaces_text && <Text style={styles.replaces}>Replaces: {ruling.replaces_text}</Text>}
                <Pressable onPress={() => setEditing({ label: ruling.label, statement: ruling.statement, replaces_text: ruling.replaces_text })} hitSlop={6}>
                  <Text style={styles.small}>Edit wording</Text>
                </Pressable>
              </>
            )}
            {(ruling.history?.length ?? 0) > 0 && (
              <>
                <Pressable onPress={() => setShowHistory(!showHistory)} hitSlop={6}>
                  <Text style={styles.small}>Earlier wording — {ruling.history!.length} {showHistory ? '▾' : '▸'}</Text>
                </Pressable>
                {showHistory && [...ruling.history!].reverse().map((w, i) => (
                  <View key={i} style={styles.old}>
                    <Text style={styles.date}>Until {w.replaced_at.slice(0, 10)}{w.label ? `  ·  ${w.label}` : ''}</Text>
                    <Text style={styles.oldText}>{w.statement}</Text>
                    {!!w.replaces_text && <Text style={styles.replaces}>Replaces: {w.replaces_text}</Text>}
                  </View>
                ))}
              </>
            )}
            <Text style={styles.applies}>{ruling.applies_from === 'always' ? 'Applies always — it rewrites the past.' : 'Applies from a chapter on.'}{ruling.status !== 'active' ? `  ·  ${ruling.status}` : ''}</Text>
            <View style={styles.terms}>
              {myTerms.map((t) => (
                <Pressable key={t.id} onLongPress={() => t.status === 'active' && Alert.alert(`Withdraw "${t.term}"?`, 'It stays in the record, marked withdrawn, and is no longer swept for.', [
                  { text: 'Cancel', style: 'cancel' }, { text: 'Withdraw', onPress: async () => { await withdrawTerm(t.id); void run(); } }])}>
                  <Text style={[styles.term, t.status !== 'active' && styles.termOff]}>{t.term}{t.note ? `  — ${t.note}` : ''}</Text>
                </Pressable>
              ))}
              {newTerm === null ? (
                <Pressable onPress={() => setNewTerm('')} hitSlop={6}><Text style={styles.link}>+ a term</Text></Pressable>
              ) : (
                <View style={styles.row}>
                  <TextInput style={styles.termInput} value={newTerm} onChangeText={setNewTerm} autoFocus placeholder="Old word" placeholderTextColor={colors.textFaint}
                    onSubmitEditing={async () => { if (user && newTerm.trim()) { await addTerm({ projectId, userId: user.id, rulingId, term: newTerm, note: '' }); void run(); } setNewTerm(null); }} />
                </View>
              )}
            </View>
            <Pressable onPress={() => navigation.navigate('Decisions', { projectId, rulingId: ruling.id })} hitSlop={6}>
              <Text style={styles.small}>Decisions on this ruling ›</Text>
            </Pressable>
            {ruling.status === 'active' && (
              <Pressable onPress={() => Alert.alert('Mark this ruling no longer in force?', 'It stays in the ledger, marked, with everything it recorded.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Superseded', onPress: () => void setStatus(ruling.id, 'superseded') },
                { text: 'Withdrawn', onPress: () => void setStatus(ruling.id, 'withdrawn') },
              ])} hitSlop={6}><Text style={styles.small}>Superseded or withdrawn?</Text></Pressable>
            )}
          </View>
        )}

        <View style={styles.row}>
          <Text style={styles.count}>{hits === null ? '' : open_.length === 0 ? 'Nothing left unresolved.' : `${open_.length} place${open_.length === 1 ? '' : 's'} still use the old wording`}</Text>
          <Pressable onPress={run} disabled={running} hitSlop={8}><Text style={styles.link}>{running ? 'Running…' : 'Re-run'}</Text></Pressable>
        </View>
        {error && <Text style={styles.error}>{error}</Text>}
        {hits === null && <ActivityIndicator color={colors.gold} style={{ marginTop: 20 }} />}

        {open_.length > 0 && (
          <View style={styles.summary}>
            <Text style={styles.sumLine}>{[...byKind].map(([k, n]) => `${k} ${n}`).join('  ·  ')}</Text>
            <Text style={styles.sumLine}>{[...byBook].map(([k, n]) => `${k} ${n}`).join('  ·  ')}</Text>
          </View>
        )}
        {open_.map((h) => <Hit key={h.hit_key} h={h} />)}

        {before.length > 0 && (
          <>
            <Text style={styles.group}>Before the ruling applies — {before.length}</Text>
            <Text style={styles.small}>These come before the chapter it holds from, so by its own terms they are not out of date.</Text>
            {before.map((h) => <Hit key={h.hit_key} h={h} />)}
          </>
        )}

        {done.length > 0 && (
          <>
            <Pressable onPress={() => setShowDone(!showDone)}><Text style={styles.group}>Marked fine — {done.length} {showDone ? '▾' : '▸'}</Text></Pressable>
            {showDone && done.map((h) => <Hit key={h.hit_key} h={h} />)}
          </>
        )}
      </ScrollView>

      <Modal visible={!!fine} transparent animationType="fade" onRequestClose={() => setFine(null)}>
        <KeyboardAvoidingView style={styles.sheetWrap} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setFine(null)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Why is this one fine?</Text>
            <Text style={styles.small} numberOfLines={3}>{fine ? hitPlace(fine, bookName) : ''}</Text>
            <TextInput style={styles.reasonInput} value={reason} onChangeText={setReason} autoFocus multiline placeholder="Your reason — kept with the ruling." placeholderTextColor={colors.textFaint} />
            <View style={styles.row}>
              <Pressable onPress={() => setFine(null)} hitSlop={8}><Text style={styles.small}>Cancel</Text></Pressable>
              <View style={{ flex: 1 }} />
              <Pressable onPress={confirmFine} disabled={!reason.trim()} style={[styles.doneBtn, !reason.trim() && { opacity: 0.4 }]}><Text style={styles.doneText}>Mark fine</Text></Pressable>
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
    body: { padding: 18, paddingBottom: 60, gap: 10 },
    ruling: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.panel, padding: 14, gap: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    label: { flex: 1, color: colors.text, fontFamily: FONTS.heading, fontSize: 16 },
    date: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11 },
    statement: { color: colors.text, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 22 },
    replaces: { color: colors.textDim, fontSize: 13 },
    applies: { color: colors.textFaint, fontSize: 12.5 },
    edit: { gap: 8 },
    editInput: { color: colors.text, fontSize: 15, borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, textAlignVertical: 'top' },
    editTall: { minHeight: 88, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 22 },
    old: { borderLeftWidth: 2, borderLeftColor: colors.borderDim, paddingLeft: 10, gap: 3 },
    oldText: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14, lineHeight: 20 },
    terms: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    term: { color: colors.text, fontSize: 13, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 10, backgroundColor: withOpacity(colors.error, 0.16) },
    termOff: { opacity: 0.45, textDecorationLine: 'line-through' },
    termInput: { minWidth: 140, color: colors.text, borderBottomWidth: 1, borderBottomColor: colors.gold, paddingVertical: 2, fontSize: 14 },
    count: { flex: 1, color: colors.gold, fontFamily: FONTS.heading, fontSize: 14 },
    summary: { gap: 3 },
    sumLine: { color: colors.textDim, fontFamily: FONTS.mono, fontSize: 11.5 },
    hit: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 11, gap: 5 },
    hitDone: { opacity: 0.6, borderStyle: 'dashed' },
    place: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 10.5 },
    snippet: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14, lineHeight: 20 },
    match: { color: colors.text, backgroundColor: withOpacity(colors.error, 0.28) },
    hitActions: { flexDirection: 'row', gap: 22 },
    reason: { color: colors.textDim, fontStyle: 'italic', fontSize: 13 },
    link: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13.5 },
    small: { color: colors.textFaint, fontSize: 12.5 },
    group: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 13, marginTop: 14 },
    error: { color: colors.error, fontSize: 13 },
    sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
    sheet: { backgroundColor: colors.panel, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 10, borderWidth: 1, borderColor: colors.border },
    sheetTitle: { color: colors.text, fontFamily: FONTS.heading, fontSize: 15 },
    reasonInput: { minHeight: 80, color: colors.text, fontSize: 15, textAlignVertical: 'top', borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 10 },
    doneBtn: { backgroundColor: colors.gold, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 9 },
    doneText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
  });
}
