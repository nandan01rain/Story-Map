import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button, Chip } from '../components/Controls';
import { impactPlan, impactStart } from '../lib/assistant';
import {
  aboutWords, ASKS, type CheckPage, closed, closedLine, coverageLines, decideFlag, emptyLine, failures, type Flag, flagNotes, fromWords, GUESS, type ImpactPlan, kindOf, layer, LAYERS, loadCheck, lookYourself,
  type Place, placeLine, setAside, shownProblem, touchLine, type Verb, VERBS,
} from '../lib/impactRecord';
import { estimateLines, plural } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';
import type { SignedInStackParamList } from '../navigation/types';
import { useAssistantStore } from '../store/assistantStore';
import { useImpactStore } from '../store/impactStore';
import { FONTS, type ThemeColors, useTheme } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Change'>;

// One change and what it touches (impact build R6), in two layers, each flag with its lines, the earlier lines it rests
// on and a question. A flag is closed only here, by the writer, with a reason. What the check could not see is always
// on the page. Every word and rule is lib/impactRecord.ts, shared with the web.
export default function ChangeScreen({ route, navigation }: Props) {
  const { projectId, changeId, problem } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const enabled = useAssistantStore((s) => s.enabled);
  const store = useImpactStore();
  const { load, ask, pause } = store;
  const change = store.projectId === projectId ? store.changes?.find((c) => c.id === changeId) : undefined;
  const known = !!change, runId = change?.run_id ?? null, run = store.runFor === changeId ? store.run : null, running = !!run?.running;

  const [page, setPage] = useState<CheckPage | null>(null);
  const [plan, setPlan] = useState<ImpactPlan | null>(null);
  const [error, setError] = useState(problem ?? '');
  const [busy, setBusy] = useState(false);
  const [saying, setSaying] = useState<{ id: string; verb: Verb; why: string } | null>(null);
  const [old, setOld] = useState(false);

  const refresh = useCallback(async () => {
    if (!known) return;
    const r = await loadCheck(supabase, projectId, { id: changeId, run_id: runId });
    if (r.error) setError(r.error); else setPage(r);
  }, [projectId, changeId, runId, known]);
  useEffect(() => { void load(projectId); }, [projectId, load]);
  useEffect(() => { void refresh(); return navigation.addListener('focus', () => { void refresh(); }); }, [refresh, navigation]);
  const check = page?.check ?? null, left = check?.work.filter((w) => w.state === 'waiting' || w.state === 'asking').length ?? 0;
  useEffect(() => {
    setPlan(null);
    if (!enabled || !runId || !left || running) return;
    let live = true;
    void impactPlan(projectId, runId).then((p) => { if (live) { setPlan(p.data); if (p.error) setError(p.error); } });
    return () => { live = false; };
  }, [enabled, projectId, runId, left, running]);

  if (!change || !page) {
    const why = error || store.error || (store.changes && !change && store.projectId === projectId ? 'This change is not in the project any more.' : '');
    return <View style={styles.screen}>{why ? <Text style={styles.empty}>{why}</Text> : <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} />}</View>;
  }

  async function again() {
    setBusy(true);
    const r = await impactStart(projectId, changeId, enabled);
    setError(r.error ?? '');
    await load(projectId); // a new check has a new id, and the page follows it
    setBusy(false);
  }
  async function decide(f: Flag, to: Verb | 'reopen', why: string) {
    setBusy(true);
    const err = await decideFlag(supabase, projectId, f.id, to, why);
    setError(err ?? '');
    if (!err) { setSaying(null); await Promise.all([refresh(), load(projectId)]); }
    setBusy(false);
  }
  async function put(aside: boolean) {
    const err = await setAside(supabase, projectId, changeId, aside);
    setError(err ?? '');
    await load(projectId);
    if (!err && aside) navigation.goBack();
  }
  const open = (t: { type: string; id: string }, quote?: string) => {
    if (t.type === 'chapter') navigation.navigate('Editor', { chapterId: t.id, jumpToText: quote });
    else if (t.type === 'treatment') navigation.navigate('Treatment', { projectId, treatmentId: t.id });
    else if (t.type === 'document') navigation.navigate('DocumentReader', { projectId, documentId: t.id });
    else navigation.navigate('Arc', { projectId, arcId: t.id });
  };
  const current = plan?.estimates.find((e) => e.current), others = plan?.estimates.filter((e) => !e.current) ?? [];
  function goAhead() {
    if (!plan?.model || !current || !runId) return;
    const go = { model: plan.model, pieces: plan.pieces };
    Alert.alert(`Ask ${current.label} · ${current.model}?`, `${estimateLines(current, GUESS).slice(0, 3).join('\n')}\n\n${ASKS} You can pause at any time.`, [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Go ahead', onPress: () => void ask(projectId, changeId, runId, go, () => void refresh()) },
    ]);
  }

  const lines = (list: Place[], earlier = false) => list.map((p, i) => (
    <Pressable key={`${p.id}${i}`} style={[styles.quote, earlier && styles.earlier]} onPress={() => open(p, p.quote)} accessibilityRole="button" accessibilityHint="Opens it">
      <Text style={styles.words}>“{p.quote}”</Text><Text style={[styles.small, !p.there && { color: colors.error }]}>{placeLine(p)}  ›</Text>
    </Pressable>
  ));
  const flag = (f: Flag) => (
    <View key={f.id} style={styles.flag}>
      <Text style={styles.kind}>{kindOf(f)}{f.arc_title ? ` · ${f.arc_title}` : ''}</Text>
      {lines(f.places)}
      <Text style={styles.line}>{f.says}</Text>
      {f.evidence.length > 0 && <><Text style={styles.small}>It rests on</Text>{lines(f.evidence, true)}</>}
      <Text style={styles.question}>{f.question}</Text>
      {f.options.map((o) => <Text key={o} style={styles.line}>·  {o}</Text>)}
      {flagNotes(f).map((n) => <Text key={n} style={styles.small}>{n}</Text>)}
      {f.stands !== 'open' ? (
        <><Text style={styles.line}>{closedLine(f)}</Text><View style={styles.chips}><Chip label="Open it again" onPress={() => void decide(f, 'reopen', '')} /></View></>
      ) : (
        <>
          <View style={styles.chips}>{VERBS.map(([v, l]) => <Chip key={v} label={l} on={saying?.id === f.id && saying.verb === v} onPress={() => setSaying(saying?.id === f.id && saying.verb === v ? null : { id: f.id, verb: v, why: '' })} />)}</View>
          {saying?.id === f.id && (
            <View>
              <TextInput style={styles.input} multiline autoFocus value={saying.why} onChangeText={(why) => setSaying({ ...saying, why })} placeholder={VERBS.find(([v]) => v === saying.verb)![2]} placeholderTextColor={colors.textFaint} accessibilityLabel="Your reason" />
              <Button label={busy ? 'Saving…' : 'Save'} solid disabled={busy || !saying.why.trim()} onPress={() => void decide(f, saying.verb, saying.why)} />
            </View>
          )}
        </>
      )}
    </View>
  );
  const shut = closed(page.flags), wrong = shownProblem(page.flags), empty = check ? emptyLine(page.flags, check) : null;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
      <Text style={styles.change}>{change.words}</Text>
      <Text style={styles.small}>{[fromWords(change), aboutWords(change)].filter(Boolean).join(' · ')}</Text>
      {!!error && <Text style={styles.error}>{error}</Text>}
      {!!wrong && <Text style={styles.error}>{wrong}</Text>}
      <Text style={styles.touch}>{!check ? 'Not checked yet.' : empty ?? touchLine(page.flags, check)}</Text>
      {run && (
        <View style={styles.card}>
          <Text style={styles.line}>{run.line}</Text>
          {running && <View style={styles.chips}><Chip label="Pause" onPress={pause} /><Text style={styles.small}>{run.left !== null ? `${plural(run.left, 'thing')} left · ` : ''}keep the app open</Text></View>}
        </View>
      )}
      {enabled && check && left > 0 && !running && (
        <View style={styles.card}>
          <Text style={styles.title}>{plural(left, 'thing')} left to ask a model about</Text>
          <Text style={styles.small}>{ASKS}</Text>
          {!plan ? <ActivityIndicator color={colors.gold} /> : !plan.model ? <><Text style={styles.line}>{plan.modelProblem}</Text><Button label="Assistant settings" onPress={() => navigation.navigate('AssistantSettings')} /></> : current && (
            <>
              <Text style={styles.line}>{current.label} · {current.model}. Use the strongest one you have for this.</Text>
              {estimateLines(current, GUESS).map((l) => <Text key={l} style={styles.line}>{l}</Text>)}
              {others.map((e) => <Text key={e.key} style={styles.small}>{e.label} · {e.model}: {estimateLines(e, GUESS).slice(0, 3).join(' ')}</Text>)}
              {current.tooSmall && <Text style={styles.error}>Some of it is more than this model allows at once. Check it again with this model chosen, and it is cut to fit.</Text>}
              <Button label="Ask it…" solid onPress={goAhead} />
            </>
          )}
        </View>
      )}
      {LAYERS.map(([n, title, under]) => {
        const list = layer(page.flags, n);
        return list.length > 0 && <View key={n}><Text style={styles.head}>{title}  <Text style={styles.small}>{list.length}</Text></Text><Text style={styles.small}>{under}</Text>{list.map(flag)}</View>;
      })}
      {shut.length > 0 && <View><Pressable onPress={() => setOld(!old)} hitSlop={8}><Text style={styles.link}>{plural(shut.length, 'flag')} you closed {old ? '▴' : '▾'}</Text></Pressable>{old && shut.map(flag)}</View>}
      {check && (
        <View style={styles.card}>
          <Text style={styles.title}>What this check could and could not see</Text>
          {coverageLines(check).map((l) => <Text key={l} style={styles.line}>{l}</Text>)}
          {failures(check).map((l, i) => <Text key={`${i}${l}`} style={styles.error}>{l}</Text>)}
          {lookYourself(check).map((g) => (
            <View key={g.why}>
              <Text style={styles.small}>{g.why}:</Text>
              {g.items.map((t) => <Pressable key={t.id} onPress={() => open(t)} accessibilityRole="button"><Text style={styles.link}>{t.title || 'Untitled'}  ›</Text></Pressable>)}
            </View>
          ))}
        </View>
      )}
      <View style={styles.chips}>
        <Button label={busy ? 'Working…' : check ? 'Check it again' : 'Check it'} disabled={busy || running} onPress={() => void again()} />
        <Button label={change.retired_at ? 'Bring this change back' : 'Set this change aside'} disabled={running} onPress={() => void put(!change.retired_at)} />
      </View>
    </ScrollView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 50, gap: 8 },
    change: { color: colors.text, fontFamily: FONTS.literary, fontSize: 19, lineHeight: 27 },
    touch: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 15, lineHeight: 22 },
    head: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 16, marginTop: 14 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, marginTop: 8, backgroundColor: colors.panel, gap: 6 },
    flag: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.borderDim, gap: 7 },
    kind: { color: colors.gold, fontFamily: FONTS.mono, fontSize: 11, letterSpacing: 0.5 },
    quote: { borderLeftWidth: 2, borderLeftColor: colors.gold, paddingLeft: 10, paddingVertical: 2 },
    earlier: { borderLeftColor: colors.border },
    words: { color: colors.text, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 23 },
    title: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5 },
    question: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5, lineHeight: 21 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 6 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.panel, minHeight: 60, textAlignVertical: 'top' },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
