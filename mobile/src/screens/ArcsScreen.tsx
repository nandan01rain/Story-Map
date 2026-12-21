import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import BranchBar from '../components/BranchBar';
import PickSheet from '../components/PickSheet';
import {
  type Arc, type ArcKind, type ArcMarks, GUESS, KINDS, type Owner, SHOWS, type Show, arcLine, arcQualityLine, askBulk, countLines, decisionsOf, loadOwners,
  marked, newArc, partEstimate, partWord, partWords, restore, saveArcs, shownArcs, toLookAt,
} from '../lib/arcRecord';
import { MAIN_ONLY } from '../lib/branchRecord';
import { estimateLines, plural } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useArcsStore } from '../store/arcsStore';
import { useAssistantStore } from '../store/assistantStore';
import { useHere } from '../store/branchStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Arcs'>;

// What the story means, not only what happens (impact build R5): its arcs, threads, themes, symbols and myths, each
// with the lines that carry it. The writer makes them, or a model proposes them and the writer keeps, changes, merges
// or sets aside. Every word and rule is lib/arcRecord.ts, which the web's Arcs tab (studio.html) shares.
export default function ArcsScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const enabled = useAssistantStore((s) => s.enabled);
  const config = useAssistantStore((s) => s.config);
  const saveConfig = useAssistantStore((s) => s.saveConfig);
  const store = useArcsStore();
  const branch = useHere(projectId), mine = store.projectId === projectId && store.branch === branch;
  const arcs = mine ? store.arcs : null, plan = mine ? store.plan : null, run = mine ? store.run : null;
  const { load, loadPlan, start, pause } = store;
  const running = !!run?.running;

  const [show, setShow] = useState<Show | null>(null);
  const [kind, setKind] = useState('');
  const [part, setPart] = useState('');
  const [find, setFind] = useState('');
  const [marks, setMarks] = useState<ArcMarks>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const [askPart, setAskPart] = useState('');
  const [others, setOthers] = useState(false);
  const [making, setMaking] = useState<{ kind: ArcKind; title: string; owner: Owner | null } | null>(null);
  const [owners, setOwners] = useState<Owner[] | null>(null);

  useEffect(() => {
    setMarks({}); setMaking(null);
    void load(projectId, branch);
    return navigation.addListener('focus', () => { void useArcsStore.getState().load(projectId, branch); });
  }, [projectId, branch, load, navigation]);
  useEffect(() => { if (asking && enabled) void loadPlan(projectId); }, [asking, enabled, projectId, loadPlan]);

  if (!arcs) return <View style={styles.screen}><View style={styles.inner}><BranchBar projectId={projectId} /></View>{store.error && mine ? <Text style={styles.empty}>{store.error}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;

  const shown: Show = show ?? (arcs.some(toLookAt) ? 'look' : 'all');
  const list = shownArcs(arcs, { show: shown, kind, part, find });
  const parts = [...new Set(arcs.flatMap((a) => a.parts))];
  const open = list.filter((a) => !a.confirmed && !a.retired_at && !marks[a.id]);
  const nMarked = Object.keys(marks).length;

  async function send(items: Record<string, unknown>[], then?: (made: string[]) => void) {
    setBusy(true);
    const r = await saveArcs(supabase, projectId, branch, items);
    setError(r.error ?? '');
    if (!r.error) { await load(projectId, branch); then?.(r.made); }
    setBusy(false);
  }
  function keepRest() {
    const w = askBulk(open.length, 'arc');
    Alert.alert(w.ask, w.why, [{ text: 'Cancel', style: 'cancel' }, { text: w.yes, onPress: () => setMarks((m) => open.reduce((x, a) => marked(x, 'arc', a.id, 'confirm'), m)) }]);
  }
  async function pickOwner() {
    const r = await loadOwners(supabase, projectId, branch);
    setError(r.error ?? '');
    setOwners(r.error ? null : r.owners);
  }

  const here = plan?.parts.find((p) => p.part === askPart);
  const current = plan?.estimates.find((e) => e.current);
  const cost = current && here ? partEstimate(current, here.part) : null;
  function goAhead() {
    if (!plan?.model || !current || !cost || !here) return;
    const model = plan.model, go = { model, part: here.part, scenes: here.due, at: new Date().toISOString() };
    Alert.alert(`Ask ${current.label} · ${current.model} about ${partWord(here.part)}?`, `${estimateLines(cost, GUESS).join('\n')}\nIn ${plural(cost.pieces, 'request')}.\n\nIt sends those scenes and what you have kept from them. You can pause at any time.`, [
      { text: 'Not yet', style: 'cancel' },
      {
        text: 'Go ahead',
        onPress: async () => {
          const err = await saveConfig({ ...config, arcs_go: { ...(config.arcs_go ?? {}), [projectId]: go } });
          setError(err ?? '');
          if (!err) { setShow(null); await start(projectId, go.part, false); }
        },
      },
    ]);
  }

  const ask = !enabled ? null : branch ? <Text style={styles.small}>{MAIN_ONLY}</Text> : !asking ? (
    <Pressable onPress={() => setAsking(true)} hitSlop={8}><Text style={styles.link}>Ask a model to point some out ▾</Text></Pressable>
  ) : (
    <View style={styles.card}>
      <Pressable onPress={() => setAsking(false)} hitSlop={8}><Text style={styles.cardTitle}>Ask a model to point some out ▴</Text></Pressable>
      <Text style={styles.small}>It reads the scenes you have kept something from, one book at a time, and proposes arcs with your own lines as proof. Each line is checked against its scene. Nothing counts until you keep it.</Text>
      {!plan ? (store.planError ? <Text style={styles.error}>{store.planError}</Text> : <ActivityIndicator color={colors.gold} />) : !plan.model ? (
        <><Text style={styles.line}>{plan.modelProblem}</Text><Button label="Assistant settings" onPress={() => navigation.navigate('AssistantSettings')} styles={styles} /></>
      ) : (
        <>
          <Text style={styles.line}>{current?.label} · {current?.model}. This is the model you chose for questions and checks; arcs need the strongest one you have.</Text>
          {plan.parts.map((p) => (
            <Pressable key={p.part} style={[styles.partRow, askPart === p.part && { borderColor: colors.gold }]} onPress={() => setAskPart(askPart === p.part ? '' : p.part)} accessibilityRole="button" accessibilityState={{ selected: askPart === p.part }}>
              <Text style={styles.title}>{partWord(p.part)}</Text><Text style={styles.small}>{partWords(p)}</Text>
            </Pressable>
          ))}
          {here && cost && here.due > 0 && (
            <>
              {estimateLines(cost, GUESS).map((l) => <Text key={l} style={styles.line}>{l}</Text>)}
              {current?.tooSmall && <Text style={styles.error}>This model's limit leaves no room for enough scenes at once. Choose another for questions and checks.</Text>}
              <Pressable onPress={() => setOthers(!others)} hitSlop={8}><Text style={styles.link}>What your other tested models would take {others ? '▴' : '▾'}</Text></Pressable>
              {others && plan.estimates.filter((e) => !e.current).map((e) => {
                const c = partEstimate(e, here.part);
                return c && <View key={e.key} style={styles.inset}><Text style={styles.cardTitle}>{e.label} · {e.model}</Text>{estimateLines(c, GUESS).slice(0, 3).map((l) => <Text key={l} style={styles.line}>{l}</Text>)}</View>;
              })}
              <Button label={`Ask about ${partWord(here.part)}…`} solid disabled={running || !!current?.tooSmall} onPress={goAhead} styles={styles} />
            </>
          )}
          {here && here.failed > 0 && <Button label={`Try again with the ${here.failed} that failed`} disabled={running} onPress={() => void start(projectId, here.part, true)} styles={styles} />}
          {plan.quality.map((x) => <Text key={x.model} style={styles.small}>{arcQualityLine(x)}</Text>)}
        </>
      )}
    </View>
  );

  const header = (
    <View>
      <BranchBar projectId={projectId} />
      <Text style={styles.lede}>What runs through the story: arcs, threads, themes, symbols and myths, each with the lines that carry it.</Text>
      {store.counts && countLines(store.counts).map((l) => <Text key={l} style={styles.small}>{l}</Text>)}
      {!!(error || store.error) && <Text style={styles.error}>{error || store.error}</Text>}
      {ask}
      {run && (
        <View style={styles.card}>
          <Text style={styles.line}>{run.line}</Text>
          {running && <View style={styles.runRow}><Button label="Pause" onPress={pause} styles={styles} /><Text style={styles.small}>{run.left !== null ? `${plural(run.left, 'request')} left · ` : ''}keep the app open</Text></View>}
        </View>
      )}
      {making ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>A new one</Text>
          <View style={styles.chips}>{KINDS.map(([k, l]) => <Chip key={k} label={l} on={making.kind === k} onPress={() => setMaking({ ...making, kind: k })} styles={styles} />)}</View>
          <TextInput style={styles.input} value={making.title} onChangeText={(v) => setMaking({ ...making, title: v })} placeholder="What you call it" placeholderTextColor={colors.textFaint} accessibilityLabel="Title" />
          <Pressable onPress={() => void pickOwner()} hitSlop={8}><Text style={styles.link}>{making.owner ? `Belongs to ${making.owner.name}` : 'Belongs to… (if it has an owner)'}</Text></Pressable>
          <View style={styles.runRow}>
            <Button label="Add it" solid disabled={busy || !making.title.trim()} styles={styles}
              onPress={() => void send([newArc(making.kind, making.title.trim(), making.owner?.id ?? null)], ([id]) => { setMaking(null); if (id) navigation.navigate('Arc', { projectId, arcId: id }); })} />
            <Button label="Cancel" onPress={() => setMaking(null)} styles={styles} />
          </View>
        </View>
      ) : <Pressable onPress={() => setMaking({ kind: 'thread', title: '', owner: null })} hitSlop={8}><Text style={styles.link}>+ Add one yourself</Text></Pressable>}
      <View style={styles.chips}>{SHOWS.map(([k, l]) => <Chip key={k} label={l} on={shown === k} onPress={() => setShow(k)} styles={styles} />)}</View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={styles.strip}>
        {KINDS.map(([k, l]) => <Chip key={k} label={l} on={kind === k} onPress={() => setKind(kind === k ? '' : k)} styles={styles} />)}
        {parts.map((p) => <Chip key={p} label={partWord(p)} on={part === p} onPress={() => setPart(part === p ? '' : p)} styles={styles} />)}
      </ScrollView>
      <TextInput style={styles.input} value={find} onChangeText={setFind} placeholder="Find an arc" placeholderTextColor={colors.textFaint} />
    </View>
  );

  const row = (a: Arc) => {
    const m = marks[a.id];
    return (
      <View style={styles.row}>
        <Pressable onPress={() => navigation.navigate('Arc', { projectId, arcId: a.id })} accessibilityRole="button">
          <Text style={[styles.title, (m?.decision === 'retire' || !!a.retired_at) && { color: colors.textFaint }]}>{a.title}  <Text style={styles.link}>›</Text></Text>
          <Text style={[styles.small, toLookAt(a) && { color: colors.gold }]}>{arcLine(a, arcs)}</Text>
        </Pressable>
        {!a.confirmed && !a.retired_at && (
          <View style={styles.rowActs}>
            <Chip label="Keep" on={m?.decision === 'confirm'} onPress={() => setMarks(marked(marks, 'arc', a.id, 'confirm'))} styles={styles} />
            <Chip label="Set aside" on={m?.decision === 'retire'} onPress={() => setMarks(marked(marks, 'arc', a.id, 'retire'))} styles={styles} />
          </View>
        )}
        {!!a.retired_at && !a.merged_into && <View style={styles.rowActs}><Chip label="Bring back" onPress={() => void send([restore('arc', a.id)])} styles={styles} /></View>}
      </View>
    );
  };

  return (
    <View style={styles.screen}>
      <FlatList
        contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled" data={list} keyExtractor={(a) => a.id} ListHeaderComponent={header} renderItem={({ item }) => row(item)}
        ListEmptyComponent={<Text style={styles.none}>{arcs.length ? 'None here.' : 'Nothing yet. Add one yourself, or keep something from your scenes and ask a model.'}</Text>}
      />
      {(nMarked > 0 || open.length > 1) && (
        <View style={[styles.foot, { paddingBottom: insets.bottom + 10 }]}>
          {nMarked > 0 && <Pressable style={[styles.save, busy && { opacity: 0.5 }]} disabled={busy} onPress={() => void send(decisionsOf(marks), () => setMarks({}))}><Text style={styles.saveText}>{busy ? 'Saving…' : `Save ${plural(nMarked, 'decision')}`}</Text></Pressable>}
          {open.length > 1 && <Pressable style={styles.plain} disabled={busy} onPress={keepRest}><Text style={styles.link}>Mark the {nMarked ? 'other ' : ''}{open.length} shown as kept…</Text></Pressable>}
        </View>
      )}
      {owners && making && <PickSheet title="Whose is it?" options={[{ id: '', label: 'Nobody’s' }, ...owners.map((o) => ({ id: o.id, label: o.name }))]} onClose={() => setOwners(null)} onPick={(o) => { setMaking({ ...making, owner: o.id ? { id: o.id, name: o.label } : null }); setOwners(null); }} />}
    </View>
  );
}

type Styles = ReturnType<typeof makeStyles>;
function Button({ label, onPress, solid, disabled, styles }: { label: string; onPress: () => void; solid?: boolean; disabled?: boolean; styles: Styles }) {
  return <Pressable style={[styles.btn, solid && styles.btnSolid, disabled && { opacity: 0.45 }]} disabled={disabled} onPress={onPress} accessibilityRole="button"><Text style={[styles.btnText, solid && styles.btnTextSolid]}>{label}</Text></Pressable>;
}
function Chip({ label, on, onPress, styles }: { label: string; on?: boolean; onPress: () => void; styles: Styles }) {
  return <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }}><Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text></Pressable>;
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 40 },
    lede: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21, marginBottom: 6 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 8 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, marginTop: 12, backgroundColor: colors.panel, gap: 6 },
    inset: { borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 10, marginTop: 4 },
    cardTitle: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
    partRow: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 10 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 6 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    btn: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.gold, borderRadius: 9, paddingHorizontal: 15, paddingVertical: 10, marginTop: 4 },
    btnSolid: { backgroundColor: colors.gold },
    btnText: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    btnTextSolid: { color: '#2b1a05' },
    runRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
    strip: { gap: 8, paddingVertical: 10 },
    chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 7 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.14) },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipTextOn: { color: colors.gold },
    row: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    rowActs: { flexDirection: 'row', gap: 8, marginTop: 8 },
    title: { color: colors.text, fontFamily: FONTS.body, fontSize: 15.5 },
    none: { color: colors.textFaint, fontSize: 13.5, paddingVertical: 20, lineHeight: 20 },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
    foot: { borderTopWidth: 1, borderTopColor: colors.borderDim, paddingHorizontal: 16, paddingTop: 10, gap: 4 },
    save: { backgroundColor: colors.gold, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
    saveText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    plain: { alignItems: 'center' },
  });
}
