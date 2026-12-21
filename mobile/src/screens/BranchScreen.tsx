import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button, Chip } from '../components/Controls';
import PickSheet from '../components/PickSheet';
import Purpose from '../components/Purpose';
import { loadScenes, partWord, type ScenePick } from '../lib/arcRecord';
import {
  allOfThem, bothSays, branchLine, type Clash, clashCount, clashesOf, clashSides, type Difference, happensWords, type Happens, headOf, inScene, letGo, loadBranchScene, loadClashes, loadCompare,
  type Move, moveBranch, movesFor, NOT_LATEST, oneThing, SCENES_NOTE, setHappens, stopsAdopting, WHY, WHYS,
} from '../lib/branchRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useBranchStore } from '../store/branchStore';
import { FONTS, type ThemeColors, useTheme } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Branch'>;

// One branch (impact build R7): what differs in it, where it collides with the main story, what happens in its scenes,
// and making it the main story, shelving it or opening it again. Words and rules: lib/branchRecord.ts.
export default function BranchScreen({ route, navigation }: Props) {
  const { projectId, branchId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const store = useBranchStore();
  const { load, goTo } = store;
  const branch = store.projectId === projectId ? store.branches?.find((b) => b.id === branchId) : undefined;
  const status = branch?.status;

  const [diffs, setDiffs] = useState<Difference[] | null>(null);
  const [clashes, setClashes] = useState<Clash[] | null>(null);
  const [showing, setShowing] = useState(false);
  const [move, setMove] = useState<{ to: Move; why: string } | null>(null);
  const [scenes, setScenes] = useState<ScenePick[] | null>(null);
  const [scene, setScene] = useState<ScenePick | null>(null);
  const [happens, setHappensRows] = useState<Happens[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!status || status === 'adopted') return;
    const [d, c] = await Promise.all([loadCompare(supabase, projectId, null, branchId), loadClashes(supabase, projectId, branchId)]);
    setError(d.error ?? c.error ?? '');
    if (!d.error) setDiffs(d.rows);
    if (!c.error) setClashes(c.rows);
  }, [projectId, branchId, status]);
  useEffect(() => { void load(projectId); }, [projectId, load]);
  useEffect(() => { void refresh(); return navigation.addListener('focus', () => { void refresh(); void useBranchStore.getState().load(projectId); }); }, [refresh, navigation, projectId]);

  if (!branch) return <View style={styles.screen}>{store.error || store.branches ? <Text style={styles.empty}>{store.error || 'This branch is not in the project any more.'}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;
  const open = branch.status === 'active';

  async function act(work: Promise<string | null>, then?: () => void | Promise<void>) {
    setBusy(true);
    const err = await work;
    if (!err) { await then?.(); await Promise.all([refresh(), load(projectId)]); }
    setError(err ?? '');
    setBusy(false);
  }
  async function openScene(s: ScenePick) {
    const r = await loadBranchScene(supabase, projectId, branchId, s);
    if (r.error) { setError(r.error); return; }
    setScene(s); setHappensRows(r.rows);
  }
  const say = (items: Record<string, unknown>[]) => { if (scene) void act(setHappens(supabase, projectId, branchId, items), () => openScene(scene)); };
  const workIn = (to: 'Arcs' | 'Changes') => { goTo(projectId, branchId); navigation.navigate(to, { projectId }); };
  const stopped = move?.to.to === 'adopted' && stopsAdopting(clashes ?? []);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
      <Text style={styles.name}>{branch.name}</Text>
      <Text style={styles.small}>{branchLine(branch)}</Text>
      {!!branch.description && <Text style={styles.line}>{branch.description}</Text>}
      {!!branch.change_words && <Text style={styles.line}>Begun to try: {branch.change_words}</Text>}
      {!!branch.reason && <Text style={styles.line}>You said: {branch.reason}</Text>}
      {!!error && <Text style={styles.error}>{error}</Text>}

      {branch.status !== 'adopted' && (
        <View style={styles.acts}>
          <Button label={open ? 'Work on its arcs' : 'Look at its arcs'} solid={open} onPress={() => workIn('Arcs')} />
          <Button label="Its changes and flags" onPress={() => workIn('Changes')} />
          <Button label="Side by side" onPress={() => navigation.navigate('Compare', { projectId, b: branchId })} />
        </View>
      )}
      <View style={styles.acts}>{movesFor(branch).map((m) => <Chip key={m.to} label={m.label} on={move?.to.to === m.to} onPress={() => setMove(move?.to.to === m.to ? null : { to: m, why: '' })} />)}</View>
      {branch.status === 'adopted' && !branch.latest && <Text style={styles.small}>{NOT_LATEST}</Text>}
      {move && (
        <View style={styles.card}>
          <Text style={styles.line}>{move.to.ask}</Text>
          {move.to.to === 'adopted' && clashes && <Text style={styles.line}>{clashCount(clashes.length)}{clashes.length ? ' They are below. Making it the main story settles each one the way this branch has it, except what was added to both.' : ''}</Text>}
          {stopped && <Text style={styles.error}>{WHYS[0][2]}</Text>}
          <TextInput style={styles.input} multiline value={move.why} onChangeText={(why) => setMove({ ...move, why })} placeholder={move.to.needsWhy ? WHY : `${WHY} You can leave it empty.`} placeholderTextColor={colors.textFaint} accessibilityLabel="Your reason" />
          <Button
            label={busy ? 'Working…' : move.to.label} solid disabled={busy || stopped || (move.to.needsWhy && !move.why.trim()) || (move.to.to === 'adopted' && !clashes)}
            onPress={() => void act(moveBranch(supabase, projectId, branchId, move.to.to, move.why, move.to.to === 'adopted' ? clashes!.length : null), () => setMove(null))}
          />
        </View>
      )}

      {branch.status !== 'adopted' && (
        <>
          <Text style={styles.head}>Against the main story</Text>
          <Text style={styles.line}>{!clashes ? 'Looking…' : clashCount(clashes.length)}</Text>
          {clashes && WHYS.map(([why, title, under]) => {
            const list = clashesOf(clashes, why);
            return list.length > 0 && (
              <View key={why}>
                <Text style={styles.title}>{title}: {list.length}</Text><Text style={styles.small}>{under}</Text>
                {list.map((c) => (
                  <View key={c.id} style={styles.item}>
                    <Text style={styles.kind}>{headOf(c)}</Text>
                    {clashSides(c).map(([l, t]) => <Text key={l} style={styles.line}><Text style={styles.small}>{l}: </Text>{t}</Text>)}
                    {open && (c.why === 'main_changed' || c.why === 'main_gone') && <View style={styles.acts}><Chip label="As in the main story" onPress={() => void act(letGo(supabase, projectId, branchId, c))} /></View>}
                  </View>
                ))}
              </View>
            );
          })}

          <Text style={styles.head}>What differs</Text>
          {!diffs ? <Text style={styles.line}>Looking…</Text> : !diffs.length ? <Text style={styles.line}>Nothing yet.</Text> : (
            <Pressable onPress={() => setShowing(!showing)} hitSlop={8}><Text style={styles.link}>{diffs.length} {diffs.length === 1 ? 'thing' : 'things'} {showing ? '▴' : '▾'}</Text></Pressable>
          )}
          {showing && diffs?.map((d) => (
            <View key={d.id} style={styles.item}>
              <Text style={styles.kind}>{headOf(d)}</Text>
              {bothSays(d).map(([l, t]) => <Text key={l} style={styles.line}><Text style={styles.small}>{l}: </Text>{t}</Text>)}
              {open && !!d.a && <View style={styles.acts}><Chip label="As in the main story" onPress={() => void act(letGo(supabase, projectId, branchId, d))} /></View>}
            </View>
          ))}

          <Text style={styles.head}>What happens in a scene</Text>
          <Text style={styles.small}>{SCENES_NOTE}</Text>
          <Pressable onPress={() => void loadScenes(supabase, projectId, branchId).then((r) => { setError(r.error ?? ''); setScenes(r.scenes); })} hitSlop={8}><Text style={styles.link}>{scene ? `${scene.title || 'Untitled'}  ▾` : 'Choose a scene…'}</Text></Pressable>
          {scene && !happens.length && <Text style={styles.line}>You have kept nothing from this scene yet, so there is nothing to say does not hold.</Text>}
          {scene && inScene(happens).map((p) => (
            <View key={p.id} style={styles.acts}><Text style={styles.line}>{p.label}</Text>{open && <Chip label={p.here ? 'None of it, in this branch' : 'As in the main story'} on={!p.here} onPress={() => say(allOfThem(p.id, scene, !p.here))} />}</View>
          ))}
          {scene && happens.map((h) => (
            <View key={h.id} style={styles.item}>
              <Text style={[styles.line, !h.here && styles.off]}>{happensWords(h)}</Text>
              {!!h.quote && <Text style={styles.quote}>“{h.quote}”</Text>}
              {open && <View style={styles.acts}><Chip label={h.here ? 'Not so in this branch' : 'As in the main story'} on={!h.here} onPress={() => say(oneThing(h.id, !h.here))} /></View>}
            </View>
          ))}
          {scene && <Purpose key={scene.id} projectId={projectId} branch={branchId} about={scene.type} id={scene.id} quiet />}
        </>
      )}
      {scenes && <PickSheet title="Which scene?" options={scenes.map((s) => ({ id: s.id, label: s.title || 'Untitled', under: partWord(s.part) }))} onClose={() => setScenes(null)} onPick={(o) => { const s = scenes.find((x) => x.id === o.id); setScenes(null); if (s) void openScene(s); }} />}
    </ScrollView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 60, gap: 8 },
    name: { color: colors.text, fontFamily: FONTS.heading, fontSize: 19 },
    head: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 16, marginTop: 16 },
    title: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5, marginTop: 8 },
    kind: { color: colors.gold, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    item: { paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: colors.borderDim, gap: 5 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5, flexShrink: 1 },
    off: { color: colors.textFaint, textDecorationLine: 'line-through' },
    quote: { color: colors.textDim, fontFamily: FONTS.literaryItalic, fontSize: 13.5, lineHeight: 20 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 6 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, backgroundColor: colors.panel, gap: 8 },
    acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg, minHeight: 60, textAlignVertical: 'top' },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
