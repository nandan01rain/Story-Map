import { usePreventRemove } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import BranchBar from '../components/BranchBar';
import PickSheet, { type PickOption } from '../components/PickSheet';
import Purpose from '../components/Purpose';
import {
  type ArcEdit, type ArcMarks, type ArcPage, type Beat, KINDS, LINKS, type Owner, ROLES, STATUSES, type ScenePick, arcLine, askBulk, askMerge, changed, decisionsOf, linkWords,
  loadArc, loadOwners, loadScenes, loadText, marked, mergeArcs, newLine, newLink, orderLine, partWord, restore, roleWord, saveArcs, sentences, unlink, whenWords,
} from '../lib/arcRecord';
import { plural } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useArcsStore } from '../store/arcsStore';
import { useHere } from '../store/branchStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Arc'>;
type Picking = 'owner' | 'merge' | 'link' | 'scene' | null;
type Adding = { scene: ScenePick; lines: string[]; quote: string; role: string; note: string };

// One arc and its lines in story order (impact build R5). Keep, change or set aside as many as you like, then save
// them together. What is set aside stays here, under its own heading. Words and rules: lib/arcRecord.ts.
export default function ArcScreen({ route, navigation }: Props) {
  const { projectId, arcId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const branch = useHere(projectId);
  const all = useArcsStore((s) => (s.projectId === projectId && s.branch === branch ? s.arcs : null));
  const refresh = useArcsStore((s) => s.load);
  const arc = all?.find((a) => a.id === arcId);

  const [page, setPage] = useState<ArcPage | null>(null);
  const [marks, setMarks] = useState<ArcMarks>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [aside, setAside] = useState(false);
  const [picking, setPicking] = useState<Picking>(null);
  const [owners, setOwners] = useState<Owner[]>([]);
  const [scenes, setScenes] = useState<ScenePick[]>([]);
  const [linkKind, setLinkKind] = useState('depends_on');
  const [adding, setAdding] = useState<Adding | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    const [p] = await Promise.all([loadArc(supabase, projectId, branch, arcId), refresh(projectId, branch)]);
    setPage(p);
  }, [projectId, branch, arcId, refresh]);
  useEffect(() => { void reload(); }, [reload]);

  const nMarked = Object.keys(marks).length;
  usePreventRemove(nMarked > 0 && !busy, ({ data }) => {
    Alert.alert('Leave these marks?', 'What you marked here is not saved yet.', [{ text: 'Stay', style: 'cancel' }, { text: 'Leave', style: 'destructive', onPress: () => navigation.dispatch(data.action) }]);
  });

  async function act(work: Promise<string | null>, then?: () => void) {
    setBusy(true);
    const err = await work;
    setError(err ?? '');
    if (!err) { then?.(); await reload(); }
    setBusy(false);
  }
  const send = (items: Record<string, unknown>[], then?: () => void) => void act(saveArcs(supabase, projectId, branch, items).then((r) => r.error), then);

  if (!arc || !page) return <View style={styles.screen}>{all && page && !arc ? <Text style={styles.empty}>This arc is not here any more.</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;

  const live = page.beats.filter((b) => !b.retired_at), gone = page.beats.filter((b) => b.retired_at);
  const open = live.filter((b) => !b.confirmed && !marks[b.id]);
  const m = marks[arc.id], title = m?.edit?.title ?? arc.title, change = (edit: ArcEdit) => setMarks((x) => changed(x, 'arc', arc.id, edit));
  const usable = (all ?? []).filter((a) => a.id !== arc.id && !a.retired_at);

  async function openPicker(what: Picking) {
    setError('');
    if (what === 'owner') { const r = await loadOwners(supabase, projectId, branch); if (r.error) return setError(r.error); setOwners(r.owners); }
    if (what === 'scene' && !scenes.length) { const r = await loadScenes(supabase, projectId, branch); if (r.error) return setError(r.error); setScenes(r.scenes); }
    return setPicking(what);
  }
  async function picked(o: PickOption) {
    const what = picking;
    setPicking(null);
    if (what === 'owner') return change({ owner_id: o.id || null });
    if (what === 'link') return send([newLink(arcId, linkKind, o.id)]);
    if (what === 'merge') {
      const w = askMerge(arc!.title, o.label);
      return Alert.alert(w.ask, w.why, [{ text: 'Cancel', style: 'cancel' }, { text: w.yes, onPress: () => void act(mergeArcs(supabase, projectId, branch, arcId, o.id), () => { setMarks({}); navigation.replace('Arc', { projectId, arcId: o.id }); }) }]);
    }
    const scene = scenes.find((s) => s.id === o.id);
    if (!scene) return undefined;
    const r = await loadText(supabase, projectId, scene.id);
    if (r.error) return setError(r.error);
    return setAdding({ scene, lines: sentences(r.text), quote: '', role: 'setup', note: '' });
  }
  function keepRest() {
    const w = askBulk(open.length, 'line');
    Alert.alert(w.ask, w.why, [{ text: 'Cancel', style: 'cancel' }, { text: w.yes, onPress: () => setMarks((x) => open.reduce((y, b) => marked(y, 'beat', b.id, 'confirm'), x)) }]);
  }

  const beatCard = (b: Beat) => {
    const k = marks[b.id], on = editing === b.id, role = k?.edit?.role ?? b.role, note = k?.edit?.note ?? b.note;
    return (
      <View key={b.id} style={styles.beat}>
        <View style={[styles.dot, b.confirmed && { backgroundColor: colors.gold }]} />
        <View style={[styles.item, b.confirmed && { backgroundColor: 'transparent' }]}>
          <Text style={styles.role}>{roleWord(role)}{b.confirmed ? '' : <Text style={styles.small}>  not kept yet</Text>}</Text>
          <Text style={[styles.quote, k?.decision === 'retire' && styles.dropped]}>“{b.quote}”</Text>
          {!!note && !on && <Text style={styles.line}>{note}</Text>}
          <Text style={styles.small}>{b.title || 'Untitled'} · {whenWords(b)}</Text>
          {!b.quote_there && <Text style={styles.warn}>These words are no longer in the scene. Keep the line, or set it aside and choose another.</Text>}
          {on && (
            <View style={{ gap: 8, marginTop: 8 }}>
              <View style={styles.acts}>{ROLES.map(([r, l]) => <Chip key={r} label={l} on={role === r} onPress={() => setMarks((x) => changed(x, 'beat', b.id, { role: r }))} styles={styles} />)}</View>
              <TextInput style={styles.input} multiline value={note} onChangeText={(v) => setMarks((x) => changed(x, 'beat', b.id, { note: v }))} placeholder="What it does here, in your words" placeholderTextColor={colors.textFaint} accessibilityLabel="Note" />
            </View>
          )}
          <View style={styles.acts}>
            {!b.confirmed && <Chip label="Keep" on={k?.decision === 'confirm'} onPress={() => setMarks((x) => marked(x, 'beat', b.id, 'confirm'))} styles={styles} />}
            <Chip label="Set aside" on={k?.decision === 'retire'} onPress={() => setMarks((x) => marked(x, 'beat', b.id, 'retire'))} styles={styles} />
            <Chip label={on ? 'Close' : 'Change'} on={on} onPress={() => setEditing(on ? null : b.id)} styles={styles} />
          </View>
        </View>
      </View>
    );
  };

  const body = arc.merged_into ? (
    <><Text style={styles.line}>{arcLine(arc, all ?? [])}. Its lines, links and notes are there now.</Text>
      <Chip label="Open that one" onPress={() => navigation.replace('Arc', { projectId, arcId: arc.merged_into as string })} styles={styles} /></>
  ) : (
    <>
      {arc.retired_at ? <Chip label="Bring back" onPress={() => send([restore('arc', arc.id)])} styles={styles} /> : (
        <View style={styles.acts}>
          {!arc.confirmed && <Chip label="Keep this arc" on={m?.decision === 'confirm'} onPress={() => setMarks((x) => marked(x, 'arc', arc.id, 'confirm'))} styles={styles} />}
          <Chip label="Set aside" on={m?.decision === 'retire'} onPress={() => setMarks((x) => marked(x, 'arc', arc.id, 'retire'))} styles={styles} />
          <Chip label={editing === arc.id ? 'Close' : 'Change'} on={editing === arc.id} onPress={() => setEditing(editing === arc.id ? null : arc.id)} styles={styles} />
          {usable.length > 0 && <Chip label="Same as…" onPress={() => void openPicker('merge')} styles={styles} />}
        </View>
      )}
      {!arc.confirmed && !arc.retired_at && <Text style={styles.warn}>Not kept yet. Until it is, nothing uses it, whatever lines of it you keep.</Text>}
      {editing === arc.id && (
        <View style={styles.card}>
          <TextInput style={styles.input} value={title} onChangeText={(v) => change({ title: v })} accessibilityLabel="Title" />
          <View style={styles.acts}>{KINDS.map(([k, l]) => <Chip key={k} label={l} on={(m?.edit?.kind ?? arc.kind) === k} onPress={() => change({ kind: k })} styles={styles} />)}</View>
          <View style={styles.acts}>{STATUSES.map(([k, l]) => <Chip key={k} label={l} on={(m?.edit?.status ?? arc.status) === k} onPress={() => change({ status: k })} styles={styles} />)}</View>
          <Pressable onPress={() => void openPicker('owner')} hitSlop={8}><Text style={styles.link}>{m?.edit?.owner_id !== undefined ? `Belongs to ${owners.find((o) => o.id === m.edit?.owner_id)?.name ?? 'nobody'}` : arc.owner_label ? `Belongs to ${arc.owner_label}` : 'Belongs to… (if it has an owner)'}</Text></Pressable>
        </View>
      )}
      <Purpose projectId={projectId} branch={branch} about="arc" id={arc.id} />

      <Text style={styles.h}>Its lines</Text>
      <Text style={styles.small}>{orderLine(page.beats)}</Text>
      {live.map(beatCard)}
      {!arc.retired_at && (adding ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{adding.scene.title}</Text>
          <Text style={styles.small}>Tap the line that belongs to it. You can shorten it below; the words must stay as they are in the scene.</Text>
          <ScrollView style={{ maxHeight: 280 }} nestedScrollEnabled>
            {adding.lines.map((l, i) => <Pressable key={i} onPress={() => setAdding({ ...adding, quote: l })}><Text style={[styles.pick, adding.quote === l && styles.picked]}>{l}</Text></Pressable>)}
          </ScrollView>
          <TextInput style={styles.input} multiline value={adding.quote} onChangeText={(v) => setAdding({ ...adding, quote: v })} placeholder="The line" placeholderTextColor={colors.textFaint} accessibilityLabel="The line" />
          <View style={styles.acts}>{ROLES.map(([r, l]) => <Chip key={r} label={l} on={adding.role === r} onPress={() => setAdding({ ...adding, role: r })} styles={styles} />)}</View>
          <TextInput style={styles.input} multiline value={adding.note} onChangeText={(v) => setAdding({ ...adding, note: v })} placeholder="A note, if you like" placeholderTextColor={colors.textFaint} accessibilityLabel="Note" />
          <View style={styles.acts}>
            {!!adding.quote.trim() && <Chip label="Add this line" on onPress={() => send([newLine(arc.id, adding.scene, adding.role, adding.quote.trim(), adding.note.trim())], () => setAdding(null))} styles={styles} />}
            <Chip label="Cancel" onPress={() => setAdding(null)} styles={styles} />
          </View>
        </View>
      ) : <Pressable onPress={() => void openPicker('scene')} hitSlop={8}><Text style={styles.link}>+ Add a line from a scene</Text></Pressable>)}

      <Text style={styles.h}>Joined to</Text>
      {page.links.map((l) => (
        <View key={l.id} style={styles.linkRow}><Text style={[styles.line, { flex: 1 }]}>{linkWords(l, arc.id, all ?? [])}{l.note ? `: ${l.note}` : ''}</Text><Chip label="Take off" onPress={() => send([unlink(l.id)])} styles={styles} /></View>
      ))}
      {arc.confirmed && !arc.retired_at ? (
        <><Text style={styles.small}>Only you can join two arcs. Choose how, then which.</Text>
          <View style={styles.acts}>{LINKS.map(([k, l]) => <Chip key={k} label={`${l}…`} onPress={() => { setLinkKind(k); void openPicker('link'); }} styles={styles} />)}</View></>
      ) : !page.links.length && <Text style={styles.small}>Keep this arc first, then it can be joined to another.</Text>}

      {gone.length > 0 && <Pressable onPress={() => setAside(!aside)}><Text style={styles.h}>Set aside: {gone.length} {aside ? '▴' : '▾'}</Text></Pressable>}
      {aside && gone.map((b) => (
        <View key={b.id} style={styles.item}><Text style={[styles.quote, { color: colors.textFaint }]}>“{b.quote}”</Text><Text style={styles.small}>{roleWord(b.role)} · {b.title || 'Untitled'} · {whenWords(b)}</Text>
          <View style={styles.acts}><Chip label="Bring back" onPress={() => send([restore('beat', b.id)])} styles={styles} /></View></View>
      ))}
    </>
  );

  const options: PickOption[] = picking === 'owner' ? [{ id: '', label: 'Nobody’s' }, ...owners.map((o) => ({ id: o.id, label: o.name }))]
    : picking === 'scene' ? scenes.map((s) => ({ id: s.id, label: s.title || 'Untitled', under: partWord(s.part) }))
      : (picking === 'link' ? usable.filter((a) => a.confirmed) : usable).map((a) => ({ id: a.id, label: a.title, under: arcLine(a, all ?? []) }));
  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
        <BranchBar projectId={projectId} fixed />
        <Text style={[styles.name, m?.decision === 'retire' && styles.dropped]}>{title}</Text>
        {!arc.merged_into && <Text style={styles.small}>{arcLine(arc, all ?? [])}{arc.model ? ` · proposed by ${arc.model.slice(arc.model.indexOf(':') + 1)}` : ''}</Text>}
        {!!(error || page.error) && <Text style={styles.error}>{error || page.error}</Text>}
        {body}
      </ScrollView>
      {(nMarked > 0 || open.length > 1) && (
        <View style={[styles.foot, { paddingBottom: insets.bottom + 10 }]}>
          {nMarked > 0 && <Pressable style={[styles.save, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => send(decisionsOf(marks), () => { setMarks({}); setEditing(null); })}><Text style={styles.saveText}>{busy ? 'Saving…' : `Save ${plural(nMarked, 'decision')}`}</Text></Pressable>}
          {open.length > 1 && <Pressable style={{ alignItems: 'center' }} disabled={busy} onPress={keepRest}><Text style={styles.link}>Mark the {nMarked ? 'other ' : ''}{open.length} lines as kept…</Text></Pressable>}
        </View>
      )}
      {picking && <PickSheet title={picking === 'owner' ? 'Whose is it?' : picking === 'scene' ? 'Which scene?' : picking === 'merge' ? 'The same as which?' : 'Which arc?'} options={options} onPick={(o) => void picked(o)} onClose={() => setPicking(null)} />}
    </View>
  );
}

type Styles = ReturnType<typeof makeStyles>;
function Chip({ label, on, onPress, styles }: { label: string; on?: boolean; onPress: () => void; styles: Styles }) {
  return <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }}><Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text></Pressable>;
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 60 },
    name: { color: colors.text, fontFamily: FONTS.heading, fontSize: 19 },
    h: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 15.5, marginTop: 24, marginBottom: 3 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5, marginTop: 4 },
    warn: { color: colors.gold, fontSize: 12.5, lineHeight: 18, marginTop: 6 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 8 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, marginTop: 12, backgroundColor: colors.panel, gap: 8 },
    cardTitle: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
    beat: { flexDirection: 'row', gap: 10, borderLeftWidth: 1, borderLeftColor: colors.border, marginLeft: 5, paddingTop: 10 },
    dot: { width: 11, height: 11, borderRadius: 6, borderWidth: 1.5, borderColor: colors.gold, backgroundColor: colors.bg, marginLeft: -6, marginTop: 14 },
    item: { flex: 1, borderWidth: 1, borderColor: colors.borderDim, borderRadius: 9, padding: 11, backgroundColor: colors.panel, marginTop: 4 },
    role: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13 },
    quote: { color: colors.text, fontFamily: FONTS.literaryItalic, fontSize: 15, lineHeight: 22, marginTop: 3 },
    dropped: { opacity: 0.5, textDecorationLine: 'line-through' },
    acts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7, marginTop: 8 },
    chip: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.border, borderRadius: 15, paddingHorizontal: 12, paddingVertical: 7 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16) },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipTextOn: { color: colors.gold },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    pick: { color: colors.text, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 23, paddingVertical: 5, paddingHorizontal: 6, borderRadius: 6 },
    picked: { backgroundColor: withOpacity(colors.gold, 0.3) },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 8 },
    linkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
    foot: { borderTopWidth: 1, borderTopColor: colors.borderDim, paddingHorizontal: 16, paddingTop: 10, gap: 4 },
    save: { backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    saveText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15 },
  });
}
