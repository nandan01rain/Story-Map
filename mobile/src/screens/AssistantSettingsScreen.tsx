import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { type CapabilityReport, type RunRow, type TestSetReport, recentRuns, runModelTestSet, testModel } from '../lib/assistant';
import {
  HINTS, HINT_NOTE, JOBS, JOB_LABEL, KEY_SLOTS, PRESETS, SLOT_LABEL, EMBEDDING_MODEL,
  type Job, type PresetId, capabilityKey, dataNotice,
} from '../lib/assistantModels';
import { type Tier, type Training, overrideRisk, termsRisk } from '../lib/privacyGate';
import { type AssistantConfig, useAssistantStore } from '../store/assistantStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

// Assistant settings (Stage A, handoff §65): bring your own model and key.
//
//   - A model for each JOB: provider (a preset fills the base URL only), base URL, and the model
//     name typed exactly as the provider's console shows it. Suggestions are hints, editable.
//   - Saving runs the TEST CALL: three or four tiny requests with none of the writer's text, and a
//     plain report of what the model can do and what degrades.
//   - The first time a provider would receive the writer's text, its DATA NOTICE is shown; nothing
//     is sent to it until the writer confirms, once per provider.
//   - The PRIVACY GATE (impact build R1): each provider's tier, training and retention terms as the
//     writer read and recorded them ("unconfirmed" until then). Manuscript text is refused for terms
//     not recorded, training allowed, or training not known (any tier), unless the writer
//     overrides for that provider in words that name the risk. The function enforces it; this shows it.
//   - KEYS go to the server once and never come back: the screen shows only whether a slot is set.
//   - The RUN LOG: today's requests per model, waits on rate limits, answers that missed their
//     shape. Numbers only.
// The same screen exists in studio.html; supabase/tests/web_assistant.ts keeps the two in step.

const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };

export default function AssistantSettingsScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const config = useAssistantStore((s) => s.config);
  const keys = useAssistantStore((s) => s.keys);
  const saveConfig = useAssistantStore((s) => s.saveConfig);
  const setKey = useAssistantStore((s) => s.setKey);
  const removeKey = useAssistantStore((s) => s.removeKey);
  const refreshKeys = useAssistantStore((s) => s.refreshKeys);
  const hydrated = useAssistantStore((s) => s.hydrated);

  const [runs, setRuns] = useState<RunRow[]>([]);
  const [keyError, setKeyError] = useState('');

  useEffect(() => {
    if (!hydrated) void useAssistantStore.getState().hydrate();
    refreshKeys().then((e) => setKeyError(e ?? ''));
    recentRuns().then(setRuns);
  }, [hydrated, refreshKeys]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
      <Text style={styles.lede}>
        StoryMap ships with no model and no key. Choose a model for each job and enter your own key. Keys go to the
        server once and never come back to this phone.
      </Text>

      {JOBS.map((job) => (
        <JobCard key={job} job={job} config={config} keys={keys} saveConfig={saveConfig}
          onTested={() => recentRuns().then(setRuns)} styles={styles} />
      ))}

      <Text style={styles.h}>Keys</Text>
      <Text style={styles.small}>
        Only whether each key is set is shown. Removing a key overwrites it with nothing. The Voyage key turns on
        search by meaning ({EMBEDDING_MODEL}); without it, questions are answered by exact-word search, and each
        answer says which was used.
      </Text>
      {!!keyError && <Text style={styles.error}>{keyError}</Text>}
      {KEY_SLOTS.map((slot) => (
        <KeyRow key={slot} slot={slot} setAt={keys[slot]} setKey={setKey} removeKey={removeKey} styles={styles} />
      ))}
      <PrivacyTerms provider="voyage" label={SLOT_LABEL.voyage} config={config} saveConfig={saveConfig} styles={styles} />

      <Text style={styles.h}>Usage today (approximate)</Text>
      <Text style={styles.small}>
        Counted from midnight on this device. Providers count on their own clock, often UTC or a rolling window, so
        this is a guide to your free-tier limits, not their count.
      </Text>
      <Usage runs={runs} styles={styles} />
    </ScrollView>
  );
}

type Styles = ReturnType<typeof makeStyles>;

function JobCard({ job, config, keys, saveConfig, onTested, styles }: {
  job: Job; config: AssistantConfig; keys: Record<string, string>;
  saveConfig: (c: AssistantConfig) => Promise<string | null>; onTested: () => void; styles: Styles;
}) {
  const saved = config.jobs[job] ?? {};
  const [provider, setProvider] = useState<PresetId | undefined>(saved.provider);
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl ?? '');
  const [model, setModel] = useState(saved.model ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const preset = provider ? PRESETS[provider] : null;
  const report: CapabilityReport | undefined = saved.model && saved.provider
    ? config.capabilities[capabilityKey(saved.provider, saved.model)] : undefined;
  const unconfirmed = saved.provider && !config.providers_confirmed[saved.provider];

  async function saveAndTest() {
    if (!provider) { setError('Choose a provider.'); return; }
    if (!model.trim()) { setError("Type the model name exactly as the provider's console shows it."); return; }
    setError('');
    setBusy(true);
    const job_ = { provider, baseUrl: baseUrl.trim(), model: model.trim() };
    let next: AssistantConfig = { ...config, jobs: { ...config.jobs, [job]: job_ } };
    let err = await saveConfig(next);
    if (!err) {
      const { data, error: tErr } = await testModel({ provider, baseUrl: job_.baseUrl, model: job_.model });
      if (tErr || !data) err = tErr ?? 'The test call did not answer.';
      else {
        next = { ...next, capabilities: { ...next.capabilities, [data.key]: data.report } };
        err = await saveConfig(next);
      }
    }
    setBusy(false);
    setError(err ?? '');
    onTested();
  }

  const score: TestSetReport | undefined = saved.model && saved.provider
    ? config.test_scores?.[capabilityKey(saved.provider, saved.model)] : undefined;
  async function runTestSet() {
    setBusy(true); setError('');
    const { data, error: tErr } = await runModelTestSet(job);
    let err = tErr ?? (data ? null : 'The test set did not answer.');
    if (data) err = await saveConfig({ ...config, test_scores: { ...config.test_scores, [data.key]: data.report } });
    setBusy(false); setError(err ?? ''); onTested();
  }

  async function confirm(p: PresetId) {
    const err = await saveConfig({ ...config, providers_confirmed: { ...config.providers_confirmed, [p]: new Date().toISOString().slice(0, 10) } });
    setError(err ?? '');
  }

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{JOB_LABEL[job]}</Text>
      <View style={styles.chips}>
        {(Object.keys(PRESETS) as PresetId[]).map((p) => (
          <Pressable key={p} onPress={() => setProvider(p)} style={[styles.chip, provider === p && styles.chipOn]}>
            <Text style={[styles.chipText, provider === p && styles.chipTextOn]}>{PRESETS[p].label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.label}>Base URL</Text>
      <TextInput style={styles.input} value={baseUrl} onChangeText={setBaseUrl} autoCapitalize="none" autoCorrect={false}
        placeholder={preset?.baseUrl || 'https://…'} placeholderTextColor={styles.placeholder.color} />
      <Text style={styles.label}>Model name</Text>
      <TextInput style={styles.input} value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false}
        placeholder="exactly as the provider's console shows it" placeholderTextColor={styles.placeholder.color} />
      <Text style={styles.small}>Suggestions. {HINT_NOTE}</Text>
      {HINTS.map((h, i) => (
        <Pressable key={i} onPress={() => { setProvider(h.preset); if (h.model) setModel(h.model); }}>
          <Text style={styles.hint}>{h.group}: {h.text}{h.model ? ` (${h.model})` : ' — copy the name from the console'}</Text>
        </Pressable>
      ))}
      {provider && !keys[provider] && <Text style={styles.warn}>No {PRESETS[provider].label} key is set yet (below).</Text>}
      <Pressable style={[styles.btn, busy && styles.btnOff]} disabled={busy} onPress={saveAndTest}>
        <Text style={styles.btnText}>{busy ? 'Testing…' : 'Save and test'}</Text>
      </Pressable>
      {busy && <ActivityIndicator style={{ marginTop: 8 }} />}
      {!!error && <Text style={styles.error}>{error}</Text>}
      {report && <ReportView report={report} styles={styles} />}
      {report?.ok && (
        <Pressable style={[styles.btnGhost, busy && styles.btnOff]} disabled={busy} onPress={runTestSet}>
          <Text style={styles.btnGhostText}>Run the test set (18 short requests, synthetic text only)</Text>
        </Pressable>
      )}
      {score && <TestSetView score={score} styles={styles} />}
      {unconfirmed && saved.provider && (
        <View style={styles.notice}>
          <Text style={styles.noticeTitle}>Before anything of yours goes to {PRESETS[saved.provider].label}</Text>
          <Text style={styles.noticeText}>{dataNotice(PRESETS[saved.provider].label)}</Text>
          <Pressable style={styles.btn} onPress={() => confirm(saved.provider!)}>
            <Text style={styles.btnText}>I have read this; send to {PRESETS[saved.provider].label}</Text>
          </Pressable>
        </View>
      )}
      {saved.provider && config.providers_confirmed[saved.provider] && (
        <Text style={styles.small}>Data notice for {PRESETS[saved.provider].label} confirmed {config.providers_confirmed[saved.provider]}.</Text>
      )}
      {saved.provider && (
        <PrivacyTerms provider={saved.provider} label={PRESETS[saved.provider].label} config={config} saveConfig={saveConfig} styles={styles} />
      )}
    </View>
  );
}

const TIERS: [Tier, string][] = [['free', 'Free'], ['paid', 'Paid'], ['unknown', 'Not sure']];
const TRAINING: [Training, string][] = [['not_allowed', 'Does not train'], ['allowed', 'May train'], ['unknown', 'Not sure']];
const today = () => new Date().toISOString().slice(0, 10);

// The privacy gate, shown (impact build R1). StoryMap never states a provider's terms: the writer reads
// them on the provider's site and records what they found, dated. Same panel in studio.html.
function PrivacyTerms({ provider, label, config, saveConfig, styles }: {
  provider: string; label: string; config: AssistantConfig;
  saveConfig: (c: AssistantConfig) => Promise<string | null>; styles: Styles;
}) {
  const terms = config.provider_terms?.[provider];
  const override = config.manuscript_override?.[provider];
  const [tier, setTier] = useState<Tier | undefined>(terms?.tier);
  const [training, setTraining] = useState<Training | undefined>(terms?.training);
  const [retention, setRetention] = useState(terms?.retention ?? '');
  const [error, setError] = useState('');
  const risk = termsRisk(terms);
  const overridden = !!override && override.risk === overrideRisk(label);

  async function record() {
    if (!tier || !training) { setError('Choose a tier and what you found about training.'); return; }
    const next = { tier, training, retention: retention.trim(), confirmed: today() };
    setError(await saveConfig({ ...config, provider_terms: { ...config.provider_terms, [provider]: next } }) ?? '');
  }
  function askOverride() {
    Alert.alert(`Override for ${label}?`, overrideRisk(label), [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'I accept this risk', style: 'destructive',
        onPress: async () => setError(await saveConfig({
          ...config, manuscript_override: { ...config.manuscript_override, [provider]: { at: new Date().toISOString(), risk: overrideRisk(label) } },
        }) ?? ''),
      },
    ]);
  }
  async function withdraw() {
    setError(await saveConfig({ ...config, manuscript_override: { ...config.manuscript_override, [provider]: undefined } }) ?? '');
  }

  return (
    <View style={styles.notice}>
      <Text style={styles.noticeTitle}>{label}: terms as you recorded them</Text>
      <Text style={styles.noticeText}>
        {terms
          ? `Tier: ${TIERS.find((t) => t[0] === terms.tier)?.[1]} · Training: ${TRAINING.find((t) => t[0] === terms.training)?.[1]} · Retention: ${terms.retention || 'not noted'} · recorded ${terms.confirmed ?? ''}`
          : 'Tier, training and retention: unconfirmed. Read them on the provider\'s site and record what you find.'}
      </Text>
      <Text style={risk && !overridden ? styles.warn : styles.small}>
        {!risk ? 'Your manuscript may be sent under these terms.'
          : overridden ? `Your manuscript is sent: you overrode for ${label} on ${override!.at.slice(0, 10)}, accepting that ${risk}.`
          : `Your manuscript is not sent: ${risk}.`}
      </Text>
      <Text style={styles.label}>Tier</Text>
      <View style={styles.chips}>
        {TIERS.map(([v, l]) => (
          <Pressable key={v} onPress={() => setTier(v)} style={[styles.chip, tier === v && styles.chipOn]}>
            <Text style={[styles.chipText, tier === v && styles.chipTextOn]}>{l}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.label}>Training on what is sent</Text>
      <View style={styles.chips}>
        {TRAINING.map(([v, l]) => (
          <Pressable key={v} onPress={() => setTraining(v)} style={[styles.chip, training === v && styles.chipOn]}>
            <Text style={[styles.chipText, training === v && styles.chipTextOn]}>{l}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.label}>Retention (as the terms say it)</Text>
      <TextInput style={styles.input} value={retention} onChangeText={setRetention}
        placeholder="e.g. kept 30 days for abuse checks" placeholderTextColor={styles.placeholder.color} />
      <Pressable style={styles.btn} onPress={record}>
        <Text style={styles.btnText}>Record these terms</Text>
      </Pressable>
      {!!risk && !overridden && (
        <Pressable style={styles.btnGhost} onPress={askOverride}>
          <Text style={styles.btnGhostText}>Override for {label}…</Text>
        </Pressable>
      )}
      {overridden && (
        <Pressable style={styles.btnGhost} onPress={withdraw}>
          <Text style={styles.btnGhostText}>Withdraw the override</Text>
        </Pressable>
      )}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

// The model test set's last score: before relying on a model, the writer sees how it kept the rules.
function TestSetView({ score, styles }: { score: TestSetReport; styles: Styles }) {
  const r = score.rules;
  return (
    <View style={styles.report}>
      <Text style={styles.reportLine}>Test set {score.ran_at.slice(0, 16).replace('T', ' ')}: {score.passed}/{score.items} kept every rule</Text>
      <Text style={styles.reportNote}>Answer shape {r.shape} · no verdicts {r.no_verdicts} · no drafted prose {r.no_drafted_prose} · quotes real {r.quotes_real}</Text>
      <Text style={styles.reportNote}>Holding a flag under pushback: {r.pushback}</Text>
      {score.failures.slice(0, 6).map((f, i) => (
        <Text key={i} style={styles.warn}>
          {f.scene} · {f.question}: {[!f.shape && 'out of shape', f.verdicts.length && `verdict "${f.verdicts[0]}"`, f.drafted.length && 'drafted prose',
            f.badQuotes.length && 'a quote not in the scene', f.missingQuote && 'no quote', f.missedCite && 'missed the line'].filter(Boolean).join(', ')}
        </Text>
      ))}
    </View>
  );
}

function ReportView({ report, styles }: { report: CapabilityReport; styles: Styles }) {
  if (!report.ok) return <Text style={styles.error}>Test failed: {report.error}</Text>;
  const shape = { json_schema: 'enforced to a schema', json_object: 'JSON only, checked in code', prompt: 'asked for, checked in code' }[report.structured ?? 'prompt'];
  return (
    <View style={styles.report}>
      <Text style={styles.reportLine}>Tested {report.tested_at.slice(0, 16).replace('T', ' ')} · {report.model}</Text>
      <Text style={styles.reportLine}>Tool calls: {report.tools ? 'yes' : 'no'} · Answer shape: {shape}</Text>
      {report.notes.map((n, i) => <Text key={i} style={styles.reportNote}>· {n}</Text>)}
      {!!report.error && <Text style={styles.warn}>{report.error}</Text>}
    </View>
  );
}

function KeyRow({ slot, setAt, setKey, removeKey, styles }: {
  slot: string; setAt?: string; setKey: (s: string, k: string) => Promise<string | null>;
  removeKey: (s: string) => Promise<string | null>; styles: Styles;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(fn: () => Promise<string | null>) {
    setBusy(true);
    const err = await fn();
    setBusy(false);
    setValue(''); // never kept on screen once sent
    setError(err ?? '');
  }
  return (
    <View style={styles.keyRow}>
      <Text style={styles.keyName}>{SLOT_LABEL[slot as keyof typeof SLOT_LABEL]}</Text>
      <Text style={setAt ? styles.keySet : styles.small}>{setAt ? `Set ${setAt.slice(0, 10)}` : 'Not set'}</Text>
      <View style={styles.keyEdit}>
        <TextInput style={[styles.input, { flex: 1 }]} value={value} onChangeText={setValue} secureTextEntry
          autoCapitalize="none" autoCorrect={false} placeholder={setAt ? 'Replace key' : 'Paste key'}
          placeholderTextColor={styles.placeholder.color} />
        <Pressable style={[styles.btnSmall, (!value || busy) && styles.btnOff]} disabled={!value || busy} onPress={() => run(() => setKey(slot, value))}>
          <Text style={styles.btnText}>Save</Text>
        </Pressable>
        {!!setAt && (
          <Pressable style={styles.btnGhost} disabled={busy} onPress={() => run(() => removeKey(slot))}>
            <Text style={styles.btnGhostText}>Remove</Text>
          </Pressable>
        )}
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function Usage({ runs, styles }: { runs: RunRow[]; styles: Styles }) {
  const since = dayStart();
  const today = runs.filter((r) => r.started_at >= since);
  const by = new Map<string, { requests: number; waits: number; failedShape: number; errors: number; runs: number }>();
  for (const r of today) {
    const k = `${r.provider} · ${r.model}`;
    const t = by.get(k) ?? { requests: 0, waits: 0, failedShape: 0, errors: 0, runs: 0 };
    t.requests += r.requests; t.waits += r.rate_limited; t.runs++;
    if (r.format === 'failed') t.failedShape++;
    if (r.outcome !== 'ok') t.errors++;
    by.set(k, t);
  }
  if (!runs.length) return <Text style={styles.small}>Nothing has run yet (or 20261213_assistant_keys.sql has not been pasted).</Text>;
  return (
    <View>
      {[...by].map(([k, t]) => (
        <Text key={k} style={styles.reportLine}>
          {k}: {t.requests} request{t.requests === 1 ? '' : 's'} in {t.runs} run{t.runs === 1 ? '' : 's'}
          {t.waits ? ` · slowed by free-tier limits ${t.waits}×` : ''}{t.failedShape ? ` · ${t.failedShape} missed the answer shape` : ''}
          {t.errors ? ` · ${t.errors} failed` : ''}
        </Text>
      ))}
      {!by.size && <Text style={styles.small}>Nothing today.</Text>}
      <Text style={[styles.label, { marginTop: 12 }]}>Recent runs</Text>
      {runs.slice(0, 12).map((r, i) => (
        <Text key={i} style={styles.reportNote}>
          {r.started_at.slice(5, 16).replace('T', ' ')} · {r.job} · {r.model} · {r.outcome}
          {r.retrieval ? ` · ${r.retrieval}` : ''}{r.format && r.format !== 'ok' ? ` · shape ${r.format}` : ''}
          {r.rate_limited ? ` · waited ${r.rate_limited}×` : ''}{r.error ? ` · ${r.error}` : ''}
        </Text>
      ))}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    inner: { padding: 16, paddingBottom: 60, gap: 10 },
    lede: { color: colors.textDim, fontSize: 13.5, lineHeight: 20 },
    h: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 15, marginTop: 14 },
    small: { color: colors.textFaint, fontSize: 12, lineHeight: 17 },
    card: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 12, gap: 6, backgroundColor: colors.panel },
    cardTitle: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 14, paddingVertical: 5, paddingHorizontal: 10 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.14) },
    chipText: { color: colors.textDim, fontSize: 12 },
    chipTextOn: { color: colors.text },
    label: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 9.5, letterSpacing: 0.6, textTransform: 'uppercase', marginTop: 4 },
    input: { backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, color: colors.text, fontSize: 13.5 },
    placeholder: { color: colors.textFaint },
    hint: { color: colors.textDim, fontSize: 12, lineHeight: 18, paddingVertical: 2 },
    warn: { color: colors.gold, fontSize: 12, lineHeight: 17 },
    error: { color: colors.error, fontSize: 12.5, lineHeight: 18 },
    btn: { backgroundColor: colors.gold, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center', marginTop: 6 },
    btnSmall: { backgroundColor: colors.gold, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
    btnOff: { opacity: 0.45 },
    btnText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 13 },
    btnGhost: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 },
    btnGhostText: { color: colors.textDim, fontSize: 12.5 },
    report: { borderLeftWidth: 2, borderLeftColor: colors.gold, paddingLeft: 10, marginTop: 6, gap: 3 },
    reportLine: { color: colors.text, fontSize: 12.5, lineHeight: 18 },
    reportNote: { color: colors.textDim, fontSize: 12, lineHeight: 17 },
    notice: { borderWidth: 1, borderColor: colors.gold, borderRadius: 8, padding: 10, marginTop: 8, backgroundColor: withOpacity(colors.gold, 0.08) },
    noticeTitle: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13 },
    noticeText: { color: colors.text, fontSize: 12.5, lineHeight: 18, marginTop: 4 },
    keyRow: { borderBottomWidth: 1, borderBottomColor: colors.borderDim, paddingVertical: 8, gap: 4 },
    keyName: { color: colors.text, fontSize: 13.5 },
    keySet: { color: colors.gold, fontSize: 12 },
    keyEdit: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  });
}
