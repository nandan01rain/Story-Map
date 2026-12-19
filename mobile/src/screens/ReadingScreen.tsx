import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  type Limits, type PlanScene, type Price, TRIAL_SCENES, estimateLines, plural, qualityLine, sceneStateWords,
} from '../lib/readingRecord';
import type { SignedInStackParamList } from '../navigation/types';
import { useAssistantStore } from '../store/assistantStore';
import { useReadingStore } from '../store/readingStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Reading'>;
type Show = 'look' | 'unread' | 'all';
const FIELDS = [['rpm', 'Requests a minute'], ['tpm', 'Tokens a minute'], ['rpd', 'Requests a day'], ['tpd', 'Tokens a day'], ['in', '$ per million in'], ['out', '$ per million out']] as const;

// Reading scenes into the record (impact build R3): what it would cost, a trial of scenes the WRITER picks, their
// go-ahead, then the rest, one scene at a time. Every word and number comes from lib/readingRecord.ts, which the
// web's Reading tab (studio.html) shares. Nothing read counts until it is kept, on SceneRecordScreen.
export default function ReadingScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const enabled = useAssistantStore((s) => s.enabled);
  const config = useAssistantStore((s) => s.config);
  const saveConfig = useAssistantStore((s) => s.saveConfig);
  const store = useReadingStore();
  const mine = store.projectId === projectId;
  const plan = mine ? store.plan : null;
  const { waiting, run, load, start, pause } = store;
  const running = !!run?.running;

  const [picks, setPicks] = useState<string[]>([]);
  const [find, setFind] = useState('');
  const [show, setShow] = useState<Show | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<Record<string, string> | null>(null);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    void load(projectId);
    // Back from a scene: only what waits can have changed.
    return navigation.addListener('focus', () => { void useReadingStore.getState().refreshWaiting(projectId); });
  }, [enabled, projectId, load, navigation]);

  if (!enabled) return <View style={styles.screen}><Text style={styles.empty}>Reading uses the assistant, which is off. Turn it on at the top right of the project page.</Text></View>;
  if (!plan) {
    return <View style={styles.screen}>{store.loading || !mine ? <ActivityIndicator color={colors.gold} style={{ marginTop: 60 }} /> : <Text style={styles.empty}>{store.error || 'The plan could not be loaded.'}</Text>}</View>;
  }

  const current = plan.estimates.find((e) => e.current);
  const others = plan.estimates.filter((e) => !e.current);
  const trial = plan.trial.read < plan.trial.need;
  const left = Math.min(TRIAL_SCENES, plan.trial.need - plan.trial.read);
  const shown: Show = show ?? (Object.keys(waiting).length ? 'look' : 'all');
  const scenes = plan.scenes.filter((s) => (!find || s.title.toLowerCase().includes(find.toLowerCase()))
    && (shown === 'look' ? !!waiting[s.id] : shown === 'unread' ? s.state !== 'read' : true));

  const stored = current ? config.reading_limits?.[current.key] : undefined;
  const fields: Record<string, string> = limits ?? {
    rpm: String(current?.limits.rpm ?? ''), tpm: String(current?.limits.tpm ?? ''), rpd: String(current?.limits.rpd ?? ''), tpd: String(current?.limits.tpd ?? ''),
    in: String(stored?.price?.in ?? ''), out: String(stored?.price?.out ?? ''),
  };

  const go = async (body: Record<string, unknown>) => { await start(projectId, body); setPicks([]); setShow(null); };
  const look = (s: PlanScene) => navigation.navigate('SceneRecord', { projectId, source: { type: s.type, id: s.id }, title: s.title });
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const pick = (s: PlanScene) => setPicks((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : p.length < left ? [...p, s.id] : p));

  async function saveLimits() {
    if (!current) return;
    const n = (v: string) => { const x = Number(v.replace(/[,\s]/g, '')); return v.trim() && Number.isFinite(x) && x >= 0 ? x : undefined; };
    const one: Limits & { price?: Price } = { rpm: n(fields.rpm), tpm: n(fields.tpm), rpd: n(fields.rpd), tpd: n(fields.tpd) };
    const [pin, pout] = [n(fields.in), n(fields.out)];
    if (pin !== undefined && pout !== undefined) one.price = { in: pin, out: pout };
    const err = await saveConfig({ ...config, reading_limits: { ...(config.reading_limits ?? {}), [current.key]: one } });
    setSaveError(err ?? '');
    setLimits(null);
    await load(projectId);
  }

  function goAhead() {
    if (!current || !plan?.model) return;
    const model = plan.model, due = plan.counts.due;
    Alert.alert(`Read ${plural(due, 'scene')} with ${current.label} · ${current.model}?`,
      `${estimateLines(current).join('\n')}\n\nYou can pause at any time. If many more scenes become due, you are asked again.`, [
        { text: 'Not yet', style: 'cancel' },
        {
          text: 'Go ahead',
          onPress: async () => {
            const err = await saveConfig({ ...config, reading_go: { ...(config.reading_go ?? {}), [projectId]: { model, at: new Date().toISOString(), scenes: due, tokens: current.input + current.output } } });
            setSaveError(err ?? '');
            if (!err) await go({});
          },
        },
      ]);
  }

  const estimate = (e: typeof others[number]) => estimateLines(e).map((l) => <Text key={l} style={styles.line}>{l}</Text>);
  const header = (
    <View>
      <Text style={styles.lede}>
        The model reads your scenes and lists who is there, where, what passes between people, what happens and what
        somebody learns, each with your own words as proof. Nothing counts until you keep it.
      </Text>
      {!!(store.error || saveError) && <Text style={styles.error}>{saveError || store.error}</Text>}

      {current && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{current.label} · {current.model}</Text>
          {estimate(current)}
          <Pressable onPress={() => toggle('limits')} hitSlop={8}><Text style={styles.link}>My limits and price {open.limits ? '▴' : '▾'}</Text></Pressable>
          {open.limits && (
            <View>
              <View style={styles.fields}>
                {FIELDS.map(([k, label]) => (
                  <View key={k} style={styles.field}>
                    <Text style={styles.small}>{label}</Text>
                    <TextInput style={styles.input} value={fields[k]} keyboardType="numeric" placeholder="none" placeholderTextColor={colors.textFaint}
                      onChangeText={(v) => setLimits({ ...fields, [k]: v })} accessibilityLabel={label} />
                  </View>
                ))}
              </View>
              <Button label="Save these" onPress={() => void saveLimits()} styles={styles} />
            </View>
          )}
        </View>
      )}
      {others.length > 0 && (
        <View>
          <Pressable onPress={() => toggle('others')} hitSlop={8}><Text style={styles.link}>What your other tested models would take {open.others ? '▴' : '▾'}</Text></Pressable>
          {open.others && others.map((e) => <View key={e.key} style={styles.card}><Text style={styles.cardTitle}>{e.label} · {e.model}</Text>{estimate(e)}</View>)}
        </View>
      )}

      {!plan.model ? (
        <View style={[styles.card, styles.ask]}>
          <Text style={styles.line}>{plan.modelProblem ?? plan.blocked}</Text>
          <Button label="Assistant settings" solid onPress={() => navigation.navigate('AssistantSettings')} styles={styles} />
        </View>
      ) : trial ? (
        <View style={[styles.card, styles.ask]}>
          <Text style={styles.line}>
            <Text style={styles.cardTitle}>First, a trial. </Text>
            Choose up to {plural(left, 'scene')} in the list below; only those are read. Then look at each one beside what was
            taken from it, and decide whether this model is good enough for the rest. {plan.trial.read} of {plan.trial.need} read so far.
          </Text>
          <Button label={picks.length ? `Read these ${picks.length}` : 'Read the ones I choose'} solid disabled={!picks.length || running} styles={styles}
            onPress={() => void go({ scope: 'trial', picks: plan.scenes.filter((s) => picks.includes(s.id)).map((s) => ({ type: s.type, id: s.id })) })} />
        </View>
      ) : plan.blocked ? (
        <View style={[styles.card, styles.ask]}>
          <Text style={styles.line}><Text style={styles.cardTitle}>Next, the full read. </Text>{plan.blocked} Look at the trial scenes first, then at the figures above.</Text>
          <Button label={`Go ahead with ${plural(plan.counts.due, 'scene')}…`} solid disabled={running} onPress={goAhead} styles={styles} />
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.line}>{plan.counts.due ? `${plural(plan.counts.due, 'scene')} to read${plan.counts.changed ? ` (${plan.counts.changed} edited since)` : ''}.` : 'Every scene is read as it stands. An edited scene shows here to be read again.'}</Text>
          {plan.counts.due > 0 && <Button label={plan.counts.due === plan.counts.changed ? 'Read what changed' : 'Read them'} solid disabled={running} onPress={() => void go({})} styles={styles} />}
        </View>
      )}

      {run && (
        <View style={styles.card}>
          <Text style={styles.line}>{run.line}</Text>
          {running && (
            <View style={styles.runRow}>
              <Button label="Pause" onPress={pause} styles={styles} />
              <Text style={styles.small}>{run.read} read{run.left !== null ? ` · ${run.left} left` : ''} · keep the app open</Text>
            </View>
          )}
        </View>
      )}

      <Text style={styles.h}>Scenes</Text>
      <Text style={styles.small}>{plan.counts.read} read · {plan.counts.changed} edited since · {plan.counts.unread} not read{plan.counts.failed ? ` · ${plan.counts.failed} failed` : ''}</Text>
      <View style={styles.chips}>
        {([['look', 'To look at'], ['unread', 'Not read'], ['all', 'All']] as [Show, string][]).map(([k, l]) => (
          <Pressable key={k} style={[styles.chip, shown === k && styles.chipOn]} onPress={() => setShow(k)}><Text style={[styles.chipText, shown === k && styles.chipTextOn]}>{l}</Text></Pressable>
        ))}
      </View>
      <TextInput style={styles.input} value={find} onChangeText={setFind} placeholder="Find a scene" placeholderTextColor={colors.textFaint} />
    </View>
  );

  const noted = (id: string, title: string, under: string | null) => (
    <View key={id} style={styles.row}><View style={{ flex: 1 }}><Text style={styles.title}>{title || 'Untitled'}</Text><Text style={styles.small}>{under}</Text></View></View>
  );
  const footer = (
    <View style={{ paddingBottom: 40 }}>
      {plan.quality.length > 0 && (
        <>
          <Text style={styles.h}>How well each model kept to your words</Text>
          <Text style={styles.small}>Thrown away means the words it gave as proof are not in the scene, or the item did not hold together. In the trial scenes you can look at them.</Text>
          {plan.quality.map((x) => <View key={x.model} style={styles.card}><Text style={styles.line}>{qualityLine(x)}</Text></View>)}
        </>
      )}
      {plan.leftOut.length > 0 && (
        <>
          <Pressable onPress={() => toggle('left')}><Text style={styles.h}>Not read: {plan.leftOut.length} {open.left ? '▴' : '▾'}</Text></Pressable>
          {open.left && plan.leftOut.map((x) => noted(x.id, x.title, x.why))}
        </>
      )}
      {plan.otherLive.length > 0 && (
        <>
          <Pressable onPress={() => toggle('live')}><Text style={styles.h}>Other live versions: {plan.otherLive.length} {open.live ? '▴' : '▾'}</Text></Pressable>
          {open.live && <Text style={styles.small}>These scenes have more than one live version. Only the newest is read.</Text>}
          {open.live && plan.otherLive.map((x) => noted(x.id, x.title, `${plural(x.versions, 'other version')} not read`))}
        </>
      )}
    </View>
  );

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.inner}
      keyboardShouldPersistTaps="handled"
      data={scenes}
      keyExtractor={(s) => `${s.type}:${s.id}`}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      ListEmptyComponent={<Text style={styles.none}>{shown === 'look' ? 'Nothing is waiting for you.' : 'None.'}</Text>}
      renderItem={({ item: s }) => {
        const w = waiting[s.id];
        const canOpen = s.state === 'read' || s.state === 'changed' || !!w;
        const canPick = trial && !running && ['unread', 'changed', 'failed'].includes(s.state);
        const on = picks.includes(s.id);
        return (
          <Pressable style={styles.row} disabled={!canPick && !canOpen} accessibilityRole={canPick ? 'checkbox' : 'button'}
            accessibilityState={canPick ? { checked: on } : undefined} onPress={() => (canPick ? pick(s) : look(s))}>
            {canPick && <View style={[styles.box, on && styles.boxOn]}>{on && <Text style={styles.tick}>✓</Text>}</View>}
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{s.title || 'Untitled'}</Text>
              <Text style={[styles.small, !!w && { color: colors.gold }]}>{sceneStateWords(s, w)}</Text>
            </View>
            {canPick && canOpen && <Pressable hitSlop={10} onPress={() => look(s)}><Text style={styles.link}>Look</Text></Pressable>}
            {s.state === 'failed' && !running && <Pressable hitSlop={10} onPress={() => void go({ scope: 'trial', picks: [{ type: s.type, id: s.id }], retry: true })}><Text style={styles.link}>Try again</Text></Pressable>}
            {!canPick && canOpen && <Text style={styles.link}>›</Text>}
          </Pressable>
        );
      }}
    />
  );
}

type Styles = ReturnType<typeof makeStyles>;
function Button({ label, onPress, solid, disabled, styles }: { label: string; onPress: () => void; solid?: boolean; disabled?: boolean; styles: Styles }) {
  return (
    <Pressable style={[styles.btn, solid && styles.btnSolid, disabled && { opacity: 0.45 }]} disabled={disabled} onPress={onPress} accessibilityRole="button">
      <Text style={[styles.btnText, solid && styles.btnTextSolid]}>{label}</Text>
    </Pressable>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { paddingHorizontal: 16, paddingTop: 12 },
    lede: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 14.5, lineHeight: 21 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 10 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, marginTop: 12, backgroundColor: colors.panel, gap: 4 },
    ask: { borderColor: colors.gold },
    cardTitle: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14.5 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20.5 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 6 },
    h: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 15.5, marginTop: 24, marginBottom: 3 },
    fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
    field: { width: '46%' },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    btn: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.gold, borderRadius: 9, paddingHorizontal: 15, paddingVertical: 10, marginTop: 10 },
    btnSolid: { backgroundColor: colors.gold },
    btnText: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    btnTextSolid: { color: '#2b1a05' },
    runRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    chips: { flexDirection: 'row', gap: 8, marginVertical: 10 },
    chip: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 7 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.12) },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipTextOn: { color: colors.gold },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    title: { color: colors.text, fontFamily: FONTS.body, fontSize: 15 },
    box: { width: 22, height: 22, borderRadius: 5, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
    boxOn: { borderColor: colors.gold, backgroundColor: colors.gold },
    tick: { color: '#2b1a05', fontSize: 13, lineHeight: 16 },
    none: { color: colors.textFaint, fontSize: 13.5, paddingVertical: 20 },
    empty: { color: colors.textFaint, fontSize: 14, textAlign: 'center', marginTop: 60, marginHorizontal: 30, lineHeight: 22 },
  });
}
