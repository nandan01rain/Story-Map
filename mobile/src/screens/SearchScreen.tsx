import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { isRetiredDoc, searchEverything } from '../lib/history';
import { supabase } from '../lib/supabase';
import { bookName } from '../lib/storyData';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { useChapterStore } from '../store/chapterStore';
import { useProjectStore } from '../store/projectStore';
import { pageTitle, usePageStore } from '../store/pageStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Search'>;

const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 220;
const SNIPPET_PAD = 50;

// Search is not a convenience here, it is what makes the pile safe to deposit into. A page
// nobody can find again in three seconds is a page that was lost the moment it was written,
// which is the exact failure the pages build exists to answer. So this searches everything
// the project holds -- pages, chapters, scenes, documents -- from one box.
//
// Two engines, same results shape:
//
//   * search_everything() (20260826_pages.sql): Postgres full-text, GIN-indexed, ranked,
//     with server-side ts_headline snippets. Handles stemming and phrases and does not drag
//     the whole project over the wire to filter it on the phone.
//
//   * a client-side substring scan, used only when that function is not on the live project
//     yet. It is the search this screen had before, kept because search breaking while a
//     migration sits unapplied is worse than search being naive.
//
// With no projectId it searches EVERY project (the landing page's Explore tab): the same RPC
// once per project, merged by rank. That mode is full-text only -- pulling every project's
// prose onto the phone for a substring scan is not a fallback, it is a download.

type Hit = {
  key: string;
  kind: 'page' | 'chapter' | 'scene' | 'document' | 'treatment' | 'storyboard';
  label: string;
  title: string;
  meta: string;
  /** Pre-split snippet: alternating plain/highlighted runs, starting plain. */
  runs: string[];
  open: () => void;
  /** History: a retired document or a set-aside scene version. Shown only when asked for. */
  retired: boolean;
};

const KIND_LABEL: Record<Hit['kind'], string> = {
  page: 'Page',
  chapter: 'Chapter',
  scene: 'Scene',
  document: 'Document',
  treatment: 'Scene',
  storyboard: 'Storyboard',
};

type RpcRow = {
  kind: Hit['kind'];
  id: string;
  parent_id: string | null;
  title: string | null;
  snippet: string | null;
  rank: number;
  at: string | null;
  /** Treatment versions: live | stale; documents: current | retired. */
  status: string | null;
  retired: boolean;
  /** Filled in client-side, and only when searching every project. */
  project_id?: string;
  project_name?: string;
};

/**
 * ts_headline hands back `<mark>`-wrapped HTML, which React Native cannot render. Split it
 * into alternating plain/marked runs instead. Entities are unescaped because ts_headline
 * escapes the text it wraps, and prose is full of ampersands and quotes.
 */
export function splitHeadline(html: string): string[] {
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  return html.split(/<\/?mark>/).map(unescape);
}

/** Client-fallback snippet: same alternating-runs shape, built around the first match. */
function substringRuns(text: string, query: string): string[] {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return [text.slice(0, 140)];
  const start = Math.max(0, idx - SNIPPET_PAD);
  const end = Math.min(text.length, idx + query.length + SNIPPET_PAD);
  return [
    (start > 0 ? '…' : '') + text.slice(start, idx),
    text.slice(idx, idx + query.length),
    text.slice(idx + query.length, end) + (end < text.length ? '…' : ''),
  ];
}

type SceneRow = { id: string; chapter_id: string; title: string; summary: string | null };
type DocRow = { id: string; title: string; content: string | null; type?: string | null; status?: string | null };

export default function SearchScreen({ route, navigation }: Props) {
  // Absent when searching every project -- see the header note.
  const projectId = route.params?.projectId;
  const everywhere = !projectId;
  const user = useAuthStore((s) => s.user);
  const projects = useProjectStore((s) => s.projects);
  const fetchProjects = useProjectStore((s) => s.fetchProjects);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [rows, setRows] = useState<RpcRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [fullText, setFullText] = useState(true);
  // History (retired documents, set-aside scene versions) is left out unless this is on.
  const [history, setHistory] = useState(false);

  const { chapters, fetchChapters } = useChapterStore();
  const { pages, fetchPages } = usePageStore();
  const [scenes, setScenes] = useState<SceneRow[]>([]);
  const [documents, setDocuments] = useState<DocRow[]>([]);
  const fallbackLoaded = useRef(false);

  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  useEffect(() => {
    if (!everywhere) navigation.setOptions({ title: 'Search' });
    else if (projects.length === 0 && user) void fetchProjects(user.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, everywhere]);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [query]);

  // Only paid for if the RPC turns out to be missing -- there is no reason to pull every
  // chapter's prose onto the phone when Postgres is doing the searching.
  const loadFallbackCorpus = useCallback(async () => {
    if (fallbackLoaded.current || !projectId) return;
    fallbackLoaded.current = true;
    if (chapters.length === 0) fetchChapters(projectId);
    fetchPages(projectId);
    const [sceneRes, docRes] = await Promise.all([
      supabase.from('scenes').select('id, chapter_id, title, summary').eq('project_id', projectId),
      supabase.from('documents').select('*').eq('project_id', projectId),
    ]);
    setScenes((sceneRes.data as SceneRow[]) ?? []);
    setDocuments((docRes.data as DocRow[]) ?? []);
  }, [projectId, chapters.length, fetchChapters, fetchPages]);

  useEffect(() => {
    let cancelled = false;
    if (debounced.length < MIN_QUERY_LENGTH) {
      setRows([]);
      return;
    }
    if (!fullText) {
      loadFallbackCorpus();
      return;
    }
    setSearching(true);
    if (everywhere) {
      Promise.all(
        projects.map((p) =>
          searchEverything(p.id, debounced, history)
            .then((data) => data.map((r) => ({ ...r, project_id: p.id, project_name: p.name }) as RpcRow))
            .catch(() => [] as RpcRow[]),
        ),
      ).then((lists) => {
        if (cancelled) return;
        setSearching(false);
        setRows(lists.flat().sort((a, b) => b.rank - a.rank).slice(0, 200));
      });
      return () => {
        cancelled = true;
      };
    }
    searchEverything(projectId, debounced, history)
      .then((data) => {
        if (cancelled) return;
        setSearching(false);
        setRows(data as RpcRow[]);
      })
      .catch(() => {
        if (cancelled) return;
        setSearching(false);
        // The function is not on this project yet. Say so once and switch engines for
        // the rest of the session rather than retrying on every keystroke.
        setFullText(false);
        loadFallbackCorpus();
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, projectId, everywhere, projects, fullText, loadFallbackCorpus, history]);

  // `pid` is the hit's own project. Inside one project that is simply projectId; searching
  // everywhere, a hit may belong to a project whose chapters are not loaded, so its chapters
  // are fetched first and its chapter list is put under the target -- back from the hit then
  // lands inside the project it came from, not on the landing page.
  const open = useCallback(
    (pid: string, projectName: string | undefined, go: () => void) => async () => {
      if (!everywhere) return go();
      await useChapterStore.getState().fetchChapters(pid);
      navigation.navigate('ChapterList', { projectId: pid, projectName: projectName ?? '' });
      go();
    },
    [everywhere, navigation],
  );

  const openers = useMemo(
    () => ({
      page: (pid: string, id: string) => () => navigation.navigate('Page', { projectId: pid, pageId: id }),
      chapter: (_pid: string, id: string) => () => navigation.navigate('Editor', { chapterId: id }),
      scene: (pid: string, chapterId: string) => () => navigation.navigate('ChapterDrawer', { chapterId, projectId: pid }),
      // Straight into the document, rendered, rather than the library list it sits in.
      document: (pid: string, documentId: string) => () => navigation.navigate('DocumentReader', { projectId: pid, documentId }),
      // parent_id is the treatment; the version id in `id` is what matched.
      treatment: (pid: string, treatmentId: string) => () => navigation.navigate('Treatment', { projectId: pid, treatmentId }),
      storyboard: (pid: string, eventId: string) => () => navigation.navigate('Storyboard', { projectId: pid, eventId }),
    }),
    [navigation],
  );

  const hits = useMemo<Hit[]>(() => {
    if (debounced.length < MIN_QUERY_LENGTH) return [];

    if (fullText || everywhere) {
      return rows.map((r) => {
        const pid = r.project_id ?? projectId ?? '';
        const chapter = r.kind === 'scene' ? chapters.find((c) => c.id === r.parent_id) : undefined;
        const target =
          r.kind === 'scene'
            ? openers.scene(pid, r.parent_id ?? '')
            : r.kind === 'document'
              ? openers.document(pid, r.id)
              : r.kind === 'page'
                ? openers.page(pid, r.id)
                : r.kind === 'treatment'
                  ? openers.treatment(pid, r.parent_id ?? '')
                  : r.kind === 'storyboard'
                    ? openers.storyboard(pid, r.id)
                    : openers.chapter(pid, r.id);
        const meta =
          r.kind === 'treatment'
            ? (r.status === 'stale' ? 'set aside' : 'live') + (r.at ? ' · ' + new Date(r.at).toLocaleDateString() : '')
            : r.kind === 'document' && r.retired
              ? 'retired'
            : r.kind === 'page' && r.at
              ? new Date(r.at).toLocaleDateString()
              : chapter
                ? `${bookName(chapter.book)} · ${chapter.title}`
                : '';
        return {
          key: `${r.kind}-${r.id}`,
          kind: r.kind,
          label: KIND_LABEL[r.kind] ?? r.kind,
          title: r.title?.trim() || (r.kind === 'page' ? 'Untitled page' : 'Untitled'),
          meta: [r.project_name, meta].filter(Boolean).join(' · '),
          runs: splitHeadline(r.snippet ?? ''),
          open: open(pid, r.project_name, target),
          retired: r.retired,
        };
      });
    }

    const needle = debounced.toLowerCase();
    const list: Hit[] = [];

    for (const ch of chapters) {
      if (!`${ch.title} ${ch.content ?? ''}`.toLowerCase().includes(needle)) continue;
      list.push({
        key: `chapter-${ch.id}`,
        kind: 'chapter',
        label: KIND_LABEL.chapter,
        title: ch.title,
        meta: `${bookName(ch.book)} · Act ${ch.act}`,
        runs: substringRuns(ch.content || ch.title, debounced),
        open: openers.chapter(projectId ?? '', ch.id),
        retired: false,
      });
    }

    for (const s of scenes) {
      if (!`${s.title} ${s.summary ?? ''}`.toLowerCase().includes(needle)) continue;
      const ch = chapters.find((c) => c.id === s.chapter_id);
      list.push({
        key: `scene-${s.id}`,
        kind: 'scene',
        label: KIND_LABEL.scene,
        title: s.title,
        meta: ch ? `${bookName(ch.book)} · ${ch.title}` : '',
        runs: substringRuns(s.summary || s.title, debounced),
        open: openers.scene(projectId ?? '', s.chapter_id),
        retired: false,
      });
    }

    for (const d of documents) {
      if (!`${d.title} ${d.content ?? ''}`.toLowerCase().includes(needle)) continue;
      const retired = isRetiredDoc(d);
      if (retired && !history) continue;
      list.push({
        key: `document-${d.id}`,
        kind: 'document',
        label: KIND_LABEL.document,
        title: d.title,
        meta: retired ? 'retired' : '',
        runs: substringRuns(d.content || d.title, debounced),
        open: openers.document(projectId ?? '', d.id),
        retired,
      });
    }

    for (const p of pages) {
      if (!(p.content ?? '').toLowerCase().includes(needle)) continue;
      list.push({
        key: `page-${p.id}`,
        kind: 'page',
        label: KIND_LABEL.page,
        title: pageTitle(p) || 'Untitled page',
        meta: new Date(p.updated_at ?? p.created_at).toLocaleDateString(),
        runs: substringRuns(p.content, debounced),
        open: openers.page(projectId ?? '', p.id),
        retired: false,
      });
    }

    return list;
  }, [debounced, fullText, everywhere, projectId, rows, chapters, scenes, documents, pages, openers, open, history]);

  return (
    <View style={styles.screen}>
      <TextInput
        style={styles.input}
        value={query}
        onChangeText={setQuery}
        placeholder={everywhere ? 'Search every project' : "Search everything you've written"}
        placeholderTextColor={colors.textFaint}
        autoFocus
        autoCorrect={false}
        returnKeyType="search"
      />
      <Pressable style={styles.historyRow} onPress={() => setHistory((h) => !h)} hitSlop={6}>
        <View style={[styles.historyBox, history && styles.historyBoxOn]}>{history && <Text style={styles.historyTick}>✓</Text>}</View>
        <Text style={styles.historyText}>Include history — retired documents and set-aside scenes, marked</Text>
      </Pressable>

      {debounced.length < MIN_QUERY_LENGTH ? (
        <View style={styles.centered}>
          <Text style={styles.hint}>Type at least two characters.</Text>
        </View>
      ) : searching && hits.length === 0 ? (
        <View style={styles.centered}>
          <ActivityIndicator color={colors.gold} />
        </View>
      ) : hits.length === 0 ? (
        <View style={styles.centered}>
          <Text style={styles.hint}>Nothing found for "{debounced}".</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.results} keyboardShouldPersistTaps="handled">
          {hits.map((hit) => (
            <Pressable key={hit.key} style={[styles.result, hit.retired && styles.resultRetired]} onPress={hit.open}>
              <Text style={styles.resultType}>
                {hit.label}
                {hit.meta ? ` — ${hit.meta}` : ''}
              </Text>
              {hit.retired && <Text style={styles.retiredBadge}>RETIRED · history, not canon</Text>}
              <Text style={styles.resultTitle} numberOfLines={1}>
                {hit.title}
              </Text>
              <Text style={styles.resultSnippet} numberOfLines={3}>
                {hit.runs.map((run, i) =>
                  i % 2 === 1 ? (
                    <Text key={i} style={styles.mark}>
                      {run}
                    </Text>
                  ) : (
                    run
                  ),
                )}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    input: {
      margin: 16,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 14,
      paddingVertical: 11,
      color: colors.text,
      fontSize: 15,
    },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    hint: { color: colors.textDim, fontSize: 13, textAlign: 'center' },
    results: { paddingHorizontal: 16, paddingBottom: 40 },
    result: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      backgroundColor: colors.panel,
      padding: 14,
      marginBottom: 10,
    },
    resultType: {
      color: colors.textFaint,
      fontFamily: FONTS.mono,
      fontSize: 10,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    resultTitle: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 15, marginTop: 4 },
    resultSnippet: { color: colors.textDim, fontFamily: FONTS.literary, fontSize: 13, lineHeight: 20, marginTop: 6 },
    mark: { color: colors.text, backgroundColor: withOpacity(colors.gold, 0.35) },
    historyRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginTop: -6, marginBottom: 10 },
    historyBox: { width: 18, height: 18, borderRadius: 4, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
    historyBoxOn: { backgroundColor: colors.gold, borderColor: colors.gold },
    historyTick: { color: '#2b1a05', fontSize: 12, lineHeight: 14 },
    historyText: { color: colors.textDim, fontSize: 12.5, flex: 1 },
    resultRetired: { opacity: 0.72, borderStyle: 'dashed' },
    retiredBadge: { alignSelf: 'flex-start', marginTop: 5, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: colors.error, color: colors.error, fontFamily: FONTS.mono, fontSize: 9.5, letterSpacing: 0.5 },
  });
}
