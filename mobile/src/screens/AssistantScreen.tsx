import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import Icon from '../components/Icon';
import { type AgentName, type AssistantSource, type ChatTurn, type ProposalRef, askAssistant } from '../lib/assistant';
import { PRESETS } from '../lib/assistantModels';
import { branchFlagLine } from '../lib/branchRecord';
import { openLine } from '../lib/impactRecord';
import type { SignedInStackParamList } from '../navigation/types';
import { indexStatus, useAssistantStore } from '../store/assistantStore';
import { useBranchStore } from '../store/branchStore';
import { useChapterStore } from '../store/chapterStore';
import { useImpactStore } from '../store/impactStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Assistant'>;

type Finding = {
  summary: string;
  evidence?: { quote: string; source?: string }[];
  needs?: string;
};

type Citation = { quote: string; source?: string };

type Message = ChatTurn & {
  sources?: AssistantSource[];
  agent?: AgentName;
  /** The librarian's reply, parsed: an answer, what it rests on, and what it found when it checked. */
  answer?: string;
  citations?: Citation[];
  findings?: Finding[];
  toolCalls?: string[];
  proposals?: ProposalRef[];
  /** Which model answered, how its passages were found, and anything that degraded (§65). */
  engine?: string;
  notes?: string[];
};

// Icarus answers under a schema, so its reply is JSON rather than prose: { answer, citations,
// findings } since 2026-10-12, { findings } before. If a model ignores the schema -- open-model
// hosts vary on how strictly they honour it -- fall back to showing whatever came back as text
// rather than an empty bubble.
function parseCited(text: string): { answer?: string; citations?: Citation[]; findings?: Finding[] } | null {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      answer: typeof parsed.answer === 'string' ? parsed.answer : undefined,
      citations: Array.isArray(parsed.citations) ? parsed.citations : undefined,
      findings: Array.isArray(parsed.findings) ? parsed.findings : undefined,
    };
  } catch {
    return null;
  }
}

/** "search_library ×2 · read_document" -- what the answer rests on, briefly. */
function describeTools(calls: string[]): string {
  const counts = new Map<string, number>();
  for (const c of calls) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].map(([name, n]) => `${name.replace(/_/g, ' ')}${n > 1 ? ` ×${n}` : ''}`).join(' · ');
}

const AGENT_BLURB: Record<AgentName, string> = {
  icarus: 'The librarian. Finds anything you have written, knows which canon governs, checks the manuscript against itself, and files things — always with its sources. Never touches your prose.',
  daedalus: 'The editor. Structure, parallels, technique and comparable books — and exact edits, proposed for you to accept or reject.',
};

// The two assistants share one conversation surface; which one answers is a deliberate
// choice per question rather than something routed automatically. Daedalus costs roughly
// five times what Icarus does per answer, and that is the writer's call to make, not a
// decision to hide behind a router.
export default function AssistantScreen({ route, navigation }: Props) {
  const { projectId, chapterId } = route.params;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const enabled = useAssistantStore((s) => s.enabled);
  const indexing = useAssistantStore((s) => s.indexing);
  const indexProgress = useAssistantStore((s) => s.indexProgress);
  const indexProject = useAssistantStore((s) => s.indexProject);
  const storeError = useAssistantStore((s) => s.lastError);

  const chapter = useChapterStore((s) => s.chapters.find((c) => c.id === chapterId));

  const questionsJob = useAssistantStore((s) => s.config.jobs.questions);
  const hasVoyage = useAssistantStore((s) => !!s.keys.voyage);
  const [agent, setAgent] = useState<AgentName>('icarus');
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [coverage, setCoverage] = useState<{ total: number; embedded: number } | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  // What is open, from the database and not from any reply (impact build R6).
  const impact = useImpactStore();
  const { load: loadFlags } = impact;
  const loadBranches = useBranchStore((s) => s.load), branches = useBranchStore((s) => (s.projectId === projectId ? s.branches : null));
  const goTo = useBranchStore((s) => s.goTo), mainOpen = impact.projectId === projectId && impact.branch === null && impact.changes ? openLine(impact.changes) : null;
  const flagsOpen = [mainOpen, branchFlagLine(branches ?? [])].filter(Boolean).join(' ') || null;
  useEffect(() => {
    if (!enabled) return;
    void loadFlags(projectId, null); void loadBranches(projectId);
    return navigation.addListener('focus', () => { void loadFlags(projectId, null); void loadBranches(projectId); });
  }, [enabled, projectId, loadFlags, loadBranches, navigation]);

  // Proposals wait in their own queue; the header leads to it from any conversation.
  useEffect(() => {
    navigation.setOptions({
      title: 'Assistant',
      headerRight: () => (
        <View style={{ flexDirection: 'row', gap: 18 }}>
          <Pressable onPress={() => navigation.navigate('Reading', { projectId })} hitSlop={10}>
            <Text style={styles.headerLink}>Reading</Text>
          </Pressable>
          <Pressable onPress={() => navigation.navigate('Proposals', { projectId })} hitSlop={10}>
            <Text style={styles.headerLink}>Proposals</Text>
          </Pressable>
        </View>
      ),
    });
  }, [navigation, projectId, styles]);

  useEffect(() => {
    if (enabled) indexStatus(projectId).then(setCoverage);
  }, [projectId, enabled, indexing]);

  async function send() {
    const question = draft.trim();
    if (!question || busy) return;
    setDraft('');
    setError('');
    const history: ChatTurn[] = messages.map(({ role, content }) => ({ role, content }));
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setBusy(true);

    const { reply, error: err } = await askAssistant({
      projectId,
      agent,
      question,
      history,
      // The open chapter travels as implicit context: most questions asked mid-draft are
      // about the passage in front of the writer, and making them paste it would be absurd.
      currentChapter: chapter?.content ? `${chapter.title}\n\n${chapter.content}` : undefined,
    });

    setBusy(false);
    if (err || !reply) {
      setError(err ?? 'No answer came back.');
      return;
    }
    const cited = reply.contract === 'cited' || reply.contract === 'findings' ? parseCited(reply.text) : null;
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        content: reply.text,
        sources: reply.sources,
        agent: reply.agent,
        answer: cited?.answer,
        citations: cited?.citations,
        findings: cited?.findings,
        toolCalls: reply.toolCalls,
        proposals: reply.proposals,
        engine: reply.engine,
        notes: [
          reply.retrieval?.note,
          reply.slowed ? 'Slowed by free-tier limits: it waited on the provider before answering.' : null,
          reply.toolsOff ? 'This model cannot call tools, so it answered from the passages found for the question only.' : null,
          reply.formatNote,
        ].filter((n): n is string => !!n),
      },
    ]);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
  }

  if (!enabled) {
    return (
      <View style={styles.centered}>
        <Icon name="sparkle" size={30} color={colors.gold} />
        <Text style={styles.offTitle}>The assistant is off</Text>
        <Text style={styles.offBody}>
          Turn it on with the Assistant switch at the top of the project page. It stays off by default,
          and while it is off nothing is sent anywhere and nothing is billed.
        </Text>
        <Pressable style={styles.primaryBtn} onPress={() => navigation.goBack()}>
          <Text style={styles.primaryBtnText}>Back</Text>
        </Pressable>
      </View>
    );
  }

  // Embedding needs a Voyage key; without one, questions are answered by word search instead.
  const needsIndex = hasVoyage && coverage !== null && coverage.embedded === 0;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <View style={styles.agentRow}>
        {(['icarus', 'daedalus'] as AgentName[]).map((name) => (
          <Pressable
            key={name}
            style={[styles.agentChip, agent === name && styles.agentChipOn]}
            onPress={() => setAgent(name)}
          >
            <Text style={[styles.agentName, agent === name && styles.agentNameOn]}>
              {name === 'icarus' ? 'Icarus' : 'Daedalus'}
            </Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.agentBlurb}>{AGENT_BLURB[agent]}</Text>

      <Pressable style={styles.modelRow} onPress={() => navigation.navigate('AssistantSettings')}>
        <Text style={styles.modelLabel}>Model</Text>
        <Text style={styles.modelValue} numberOfLines={1}>
          {questionsJob?.model
            ? `${PRESETS[questionsJob.provider ?? 'custom']?.label ?? questionsJob.provider} · ${questionsJob.model}`
            : 'None chosen yet'}
        </Text>
        <Text style={styles.modelChevron}>Settings ›</Text>
      </Pressable>

      {(needsIndex || indexing) && (
        <View style={styles.indexBar}>
          <Text style={styles.indexText}>
            {indexing
              ? `Indexing ${indexProgress?.done ?? 0} of ${indexProgress?.total ?? 0}…`
              : 'Nothing is indexed yet — the assistant can only see what has been indexed.'}
          </Text>
          {!indexing && (
            <Pressable onPress={() => indexProject(projectId)}>
              <Text style={styles.indexBtn}>Index now</Text>
            </Pressable>
          )}
        </View>
      )}

      {!!flagsOpen && (
        <Pressable style={styles.indexBar} onPress={() => { if (!mainOpen) return navigation.navigate('Branches', { projectId }); goTo(projectId, null); return navigation.navigate('Changes', { projectId }); }} accessibilityRole="button">
          <Text style={styles.indexText}>{flagsOpen}</Text>
          <Text style={styles.indexBtn}>See them</Text>
        </Pressable>
      )}

      <ScrollView ref={scrollRef} contentContainerStyle={styles.thread}>
        {messages.length === 0 && (
          <Text style={styles.hint}>
            {agent === 'icarus'
              ? 'Ask where something is, what canon says, or what does not add up. "Where do I say how old Kal was in the ditch?" · "Turn my newest page into a scene." · "Fill in Wren\'s infobox from her bible."'
              : 'Ask what you are weighing, or for an edit. "Would an Icarus parallel work for Dev here, and where should it stop?" · "Tighten the opening of this chapter."'}
          </Text>
        )}

        {messages.map((message, i) => (
          <View
            key={i}
            style={[styles.bubble, message.role === 'user' ? styles.bubbleUser : styles.bubbleAgent]}
          >
            {message.role === 'assistant' && (
              <Text style={styles.bubbleAuthor}>{message.agent === 'daedalus' ? 'Daedalus' : 'Icarus'}</Text>
            )}

            {message.answer !== undefined && <Text style={styles.bubbleText}>{message.answer}</Text>}
            {message.citations?.map((c, ci) => (
              <Text key={`c${ci}`} style={styles.evidence}>
                “{c.quote}”{c.source ? ` — ${c.source}` : ''}
              </Text>
            ))}
            {message.findings ? (
              message.findings.length === 0 ? (
                message.answer === undefined ? <Text style={styles.bubbleText}>Nothing came of this check.</Text> : null
              ) : (
                message.findings.map((finding, fi) => (
                  <View key={fi} style={styles.finding}>
                    <Text style={styles.bubbleText}>{finding.summary}</Text>
                    {finding.evidence?.map((ev, ei) => (
                      <Text key={ei} style={styles.evidence}>
                        “{ev.quote}”{ev.source ? ` — ${ev.source}` : ''}
                      </Text>
                    ))}
                    {!!finding.needs && <Text style={styles.needs}>Needs: {finding.needs}</Text>}
                  </View>
                ))
              )
            ) : message.answer === undefined ? (
              <Text style={styles.bubbleText}>{message.content}</Text>
            ) : null}
            {message.proposals && message.proposals.length > 0 && (
              <Pressable onPress={() => navigation.navigate('Proposals', { projectId })} style={styles.proposed}>
                <Text style={styles.proposedTitle}>
                  {`Proposed ${message.proposals.length} change${message.proposals.length === 1 ? '' : 's'} — review`}
                </Text>
                {message.proposals.map((p) => (
                  <Text key={p.id} style={styles.proposedItem}>· {p.summary}</Text>
                ))}
              </Pressable>
            )}
            {message.toolCalls && message.toolCalls.length > 0 && (
              <Text style={styles.sources}>Looked at: {describeTools(message.toolCalls)}</Text>
            )}
            {message.sources && message.sources.length > 0 && (
              <Text style={styles.sources}>
                Drawn from: {message.sources.map((s) => s.title || 'Untitled').join(' · ')}
              </Text>
            )}
            {message.notes?.map((n, ni) => (
              <Text key={`n${ni}`} style={styles.sources}>{n}</Text>
            ))}
            {!!message.engine && <Text style={styles.sources}>Answered by {message.engine}</Text>}
          </View>
        ))}

        {busy && <ActivityIndicator style={{ marginTop: 12 }} color={colors.gold} />}
        {!!(error || storeError) && <Text style={styles.error}>{error || storeError}</Text>}
      </ScrollView>

      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder={agent === 'icarus' ? 'Ask Icarus to check something…' : 'Ask Daedalus…'}
          placeholderTextColor={colors.textFaint}
          multiline
        />
        <Pressable style={styles.sendBtn} onPress={send} disabled={busy || !draft.trim()}>
          <Icon name="feather" size={18} color="#2b1a05" />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12, backgroundColor: colors.bg },
    offTitle: { color: colors.text, fontFamily: FONTS.heading, fontSize: 19 },
    offBody: { color: colors.textDim, fontSize: 13.5, lineHeight: 21, textAlign: 'center' },
    agentRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 14 },
    agentChip: {
      paddingVertical: 8,
      paddingHorizontal: 16,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
    },
    agentChipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.14) },
    agentName: { color: colors.textDim, fontFamily: FONTS.heading, fontSize: 14 },
    agentNameOn: { color: colors.text },
    agentBlurb: { color: colors.textFaint, fontSize: 11.5, lineHeight: 17, paddingHorizontal: 16, paddingTop: 8 },
    indexBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
      margin: 16,
      padding: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
    },
    indexText: { color: colors.textDim, fontSize: 12, flex: 1, lineHeight: 17 },
    indexBtn: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 12.5 },
    thread: { padding: 16, paddingBottom: 24, gap: 12 },
    hint: { color: colors.textFaint, fontSize: 13, lineHeight: 20, fontStyle: 'italic' },
    bubble: { padding: 13, borderRadius: 10, borderWidth: 1 },
    bubbleUser: { borderColor: colors.borderDim, backgroundColor: colors.panel, alignSelf: 'flex-end', maxWidth: '92%' },
    bubbleAgent: { borderColor: withOpacity(colors.gold, 0.4), backgroundColor: 'transparent' },
    bubbleAuthor: {
      color: colors.gold,
      fontFamily: FONTS.mono,
      fontSize: 10,
      textTransform: 'uppercase',
      letterSpacing: 0.6,
      marginBottom: 6,
    },
    bubbleText: { color: colors.text, fontSize: 14.5, lineHeight: 22 },
    finding: { marginBottom: 14 },
    evidence: {
      color: colors.textDim,
      fontFamily: FONTS.literaryItalic,
      fontSize: 13.5,
      lineHeight: 20,
      marginTop: 7,
      paddingLeft: 10,
      borderLeftWidth: 2,
      borderLeftColor: colors.borderDim,
    },
    needs: { color: colors.textFaint, fontSize: 12, marginTop: 7 },
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 16,
      marginTop: 12,
      paddingVertical: 9,
      paddingHorizontal: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.borderDim,
    },
    modelLabel: {
      color: colors.textFaint,
      fontFamily: FONTS.mono,
      fontSize: 9.5,
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
    modelValue: { color: colors.text, fontSize: 13, flex: 1 },
    modelChevron: { color: colors.textFaint, fontSize: 11 },
    sources: { color: colors.textFaint, fontSize: 11, marginTop: 8, lineHeight: 16 },
    headerLink: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    proposed: { marginTop: 10, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.08) },
    proposedTitle: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13 },
    proposedItem: { color: colors.textDim, fontSize: 12.5, lineHeight: 18, marginTop: 3 },
    error: { color: '#e0764a', fontSize: 12.5, marginTop: 10, lineHeight: 18 },
    composer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 10,
      padding: 12,
      borderTopWidth: 1,
      borderTopColor: colors.borderDim,
      backgroundColor: colors.panel,
    },
    input: {
      flex: 1,
      maxHeight: 120,
      backgroundColor: colors.bg,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.text,
      fontSize: 14.5,
    },
    sendBtn: {
      width: 42,
      height: 42,
      borderRadius: 21,
      backgroundColor: colors.gold,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtn: { backgroundColor: colors.gold, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 22, marginTop: 8 },
    primaryBtnText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 14 },
  });
}
