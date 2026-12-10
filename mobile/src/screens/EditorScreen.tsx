import { ProvenanceNote } from '../components/ProvenanceNote';
import { useProvenanceStore } from '../lib/provenance';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  InteractionManager,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AssistantButton } from '../components/AssistantButton';
import Icon from '../components/Icon';
import type { SignedInStackParamList } from '../navigation/types';
import { ANNOTATION_COLORS, bookName, chapterNumberInBook, wordCount } from '../lib/storyData';
import { loadWritingAlign, type WritingAlign } from '../lib/writingPrefs';
import { diffSummary, diffWords, type DiffPart } from '../lib/textDiff';
import { fetchCharacterGraph, type GraphNode } from '../lib/characterGraph';
import { useAssistantStore } from '../store/assistantStore';
import { type Annotation, type FlagType, useChapterStore } from '../store/chapterStore';
import { pageTitle, usePageStore } from '../store/pageStore';
import { useStoryboardStore } from '../store/storyboardStore';
import { treatmentTitle, useTreatmentStore } from '../store/treatmentStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Editor'>;

const AUTOSAVE_DELAY_MS = 1200;
// Added to a text input's measured content height when it is sized explicitly (see
// inputHeight). Slack in this direction is harmless -- a few px of air at the foot -- and
// slack in the other direction is the bug: a field a pixel shorter than its text can scroll.
const INPUT_SLACK = 6; // matches the PWA's editorSaveTimer exactly (index.html)
const FLAG_LABELS: Record<FlagType, string> = { plant: '🌱 Plant', reveal: '⚡ Reveal', note: '📜 Note' };
const LINE_HEIGHT = 27;
const TEXTINPUT_TOP_OFFSET = 96; // position label + toolbar height, above the TextInput itself
const EDITOR_PADDING = 20;

// Single always-editing screen now that ReaderScreen (page-level, chrome-free) is the
// real reading surface -- the earlier read/edit mode toggle and the separate "Flag text"
// mode (a modal with its own tap-a-sentence-to-select mechanic) are both gone per
// explicit feedback: reading lives in the Reader now, and flagging should happen inline
// on whatever's selected in the TextInput itself, not behind a second screen.
//
// Flagging now rides on TextInput's own `selection` (start/end indices via
// onSelectionChange) rather than the old tap-sentence mechanic -- simpler, though it
// inherits Android's real, still-unresolved RN platform limitation that multiline
// TextInput drag-to-extend-selection is unreliable (often only ever grows to one word);
// single/double-tap-to-select-word still works, which is enough to flag a phrase.
// Whenever start !== end, a floating "⋮" popup appears near the selection (positioned by
// measuring how many lines of text precede the selection start against an offscreen
// mirror Text, since RN exposes no direct layout API for a caret/selection position) --
// tapping it opens the Plant/Reveal/Note picker directly with that exact substring.
//
// Deferred to Phase 3 (continuity checker / POV tracker), same as the drawer's scene
// fields: linked-plant search for reveals, auto-feeding scene requires/provides, and
// thread-based Mythic Threads. Annotations here store type/text/label(+thread for
// notes) only.
export default function EditorScreen({ route, navigation }: Props) {
  const { chapterId, jumpToText } = route.params;
  const chapter = useChapterStore((s) => s.chapters.find((c) => c.id === chapterId));
  const allChapters = useChapterStore((s) => s.chapters);
  const updateChapter = useChapterStore((s) => s.updateChapter);

  const chapterNumber = useMemo(
    () => (chapter ? chapterNumberInBook(chapter, allChapters) : null),
    [allChapters, chapter],
  );

  const [content, setContent] = useState(chapter?.content ?? '');
  // The input's own content height, so it can be given EXACTLY that height. A multiline
  // TextInput on Android keeps a drag for itself whenever it believes it can scroll
  // internally -- and once it has focus it tends to believe that by a pixel or two, which
  // is what made the page unscrollable with the cursor in it (2026-09-19). scrollEnabled
  // {false} is meant to prevent this and has not been reliable on the new architecture.
  // Sized to its content plus a little slack, the field has nothing to scroll and hands
  // the drag to the ScrollView every time.
  const [inputHeight, setInputHeight] = useState<number | null>(null);
  // Set in the Writer, honoured here: one manuscript, one setting (lib/writingPrefs.ts).
  const [align, setAlign] = useState<WritingAlign>('left');
  useEffect(() => {
    loadWritingAlign().then(setAlign);
  }, []);
  const [annotations, setAnnotations] = useState<Annotation[]>(chapter?.annotations ?? []);
  const [status, setStatus] = useState('');
  const [historyVisible, setHistoryVisible] = useState(false);
  const [trailVisible, setTrailVisible] = useState(false);
  const [flagsVisible, setFlagsVisible] = useState(false);
  const [flagPickerVisible, setFlagPickerVisible] = useState(false);
  const [pendingFlag, setPendingFlag] = useState<{ type: FlagType; text: string } | null>(null);
  const [labelInput, setLabelInput] = useState('');
  const [threadInput, setThreadInput] = useState('');
  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [linesBeforeSelection, setLinesBeforeSelection] = useState(0);

  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const savedContentRef = useRef(chapter?.content ?? '');
  const savedAnnotationsRef = useRef<Annotation[]>(chapter?.annotations ?? []);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textInputRef = useRef<TextInput>(null);
  // A ref, not state -- onScroll fires many times a second while dragging, and setting
  // React state on every one of those forced a re-render per frame, which was fighting
  // the TextInput's own native scroll momentum (reported as "can't scroll down" /
  // inconsistent scrolling once the keyboard and cursor were both active). The popup's Y
  // position only actually needs to be current at the moment a selection changes, which
  // already triggers a render via onSelectionChange -- so reading the ref there is enough.
  const inputScrollYRef = useRef(0);
  // The editor scrolls itself rather than letting the TextInput do it. A multiline
  // TextInput scrolls internally and React Native exposes no way to ask it to reveal the
  // caret -- so once typing passed the fold, the line being written sat behind the keyboard
  // with no way to bring it back except scrolling by hand. Owning the scroll view is what
  // makes "keep the caret visible" expressible at all.
  const scrollRef = useRef<ScrollView | null>(null);
  const scrollAreaRef = useRef<View | null>(null);
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  // How much of the scroll view the keyboard is covering.
  //
  // This cannot be assumed to be zero. Expo SDK 54+ turns on edge-to-edge, which means the
  // window does NOT resize when the keyboard opens -- the scroll view keeps its full height
  // and simply has keys drawn over its lower part. Measuring the viewport with onLayout
  // therefore reports a height that includes the hidden region, and "keep the caret two
  // lines above the bottom" puts it two lines above the bottom of the SCREEN, behind the
  // keyboard. Which is exactly what it did.
  const keyboardOverlapRef = useRef(0);

  // Header shows just the back arrow, nothing else -- per explicit feedback, no title
  // text (the chapter's position/title already appear in the in-page `position` line).
  useLayoutEffect(() => {
    navigation.setOptions({
      title: '',
      headerRight: chapter ? () => <AssistantButton projectId={chapter.project_id} chapterId={chapterId} /> : undefined,
    });
  }, [navigation, chapter?.project_id, chapterId]);

  // ONE snapshot per editing session, not one per autosave. Snapshotting on every 1.2s
  // autosave filled the ten slots with near-identical copies inside a minute of typing, so
  // history held one minute of history. The first persist of a session snapshots the text
  // the screen OPENED with; every later one in the same session does not. Ten sessions of
  // history is what a writer means by history (2026-09-21).
  const sessionSnapshotTaken = useRef(false);
  function snapshotIfChanged(latestContent: string) {
    if (!chapter) return chapter;
    if (sessionSnapshotTaken.current) return null;
    if (latestContent === savedContentRef.current) return null;
    if (!savedContentRef.current || !savedContentRef.current.trim()) return null;
    sessionSnapshotTaken.current = true;
    const version = { content: savedContentRef.current, savedAt: Date.now(), words: wordCount(savedContentRef.current) };
    return [version, ...chapter.versions].slice(0, 10);
  }
  // Which version is being compared with the current text, in the history sheet.
  const [diffIndex, setDiffIndex] = useState<number | null>(null);
  const diffParts: DiffPart[] | null = useMemo(
    () => (diffIndex !== null && chapter ? diffWords(chapter.versions[diffIndex]?.content ?? '', content) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [diffIndex, chapter?.versions],
  );

  async function persist(latestContent: string, latestAnnotations: Annotation[]) {
    if (!chapter) return;
    const newVersions = snapshotIfChanged(latestContent);
    const { error } = await updateChapter(chapterId, {
      content: latestContent,
      annotations: latestAnnotations,
      ...(newVersions ? { versions: newVersions } : {}),
    });
    savedContentRef.current = latestContent;
    savedAnnotationsRef.current = latestAnnotations;
    setStatus(error ? `Not saved: ${error}` : 'Saved.');
    if (!error) setTimeout(() => setStatus((s) => (s === 'Saved.' ? '' : s)), 2000);
    // Keep the assistant's view of this chapter current. A no-op while the assistant is
    // off, and even when on it only re-embeds chunks whose text actually changed -- editing
    // one paragraph costs one embedding, not a whole chapter's worth.
    if (!error) {
      useAssistantStore
        .getState()
        .indexChapter(chapter.project_id, chapterId, chapter.title ?? '', latestContent);
    }
  }

  function scheduleAutosave(nextContent: string, nextAnnotations: Annotation[]) {
    setStatus('Unsaved changes…');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => persist(nextContent, nextAnnotations), AUTOSAVE_DELAY_MS);
  }

  function handleContentChange(text: string) {
    // Provenance (Stage 7): what this change inserted, typed or pasted. Records, never blocks.
    if (chapter) useProvenanceStore.getState().recordChange(chapter.project_id, 'chapter', chapterId, content, text);
    setContent(text);
    scheduleAutosave(text, annotations);
  }

  // Returns the write so callers that depend on the saved copy can wait for it. The
  // Reader jump does: it searches the chapter as the STORE has it, so navigating while the
  // save is still in flight means searching a stale copy of the prose.
  function flushSave(): Promise<void> {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (content !== savedContentRef.current || annotations !== savedAnnotationsRef.current) {
      return persist(content, annotations).then(runGraphExtraction);
    }
    return Promise.resolve();
  }

  // Leaving the editor is the first moment a paragraph is plausibly finished, which is why
  // graph extraction happens here rather than on every autosave. Fire-and-forget: the
  // writer is already navigating away and should never wait on it.
  function runGraphExtraction() {
    if (!chapter) return;
    useAssistantStore.getState().extractGraph({
      projectId: chapter.project_id,
      chapterId,
      title: chapter.title ?? '',
      content,
      book: chapter.book,
      act: chapter.act,
    });
  }

  // The unmount flush has to see the LATEST text, and an effect with no deps captures the
  // first render's `flushSave` -- whose `content` is whatever the chapter held when the
  // screen opened. That closure compared that stale content against `savedContentRef`
  // (a ref, so live, holding what had actually been written) and, seeing them differ,
  // "flushed" the old text over the new. The writing survived only as the version snapshot
  // taken on the way, and restoring it was undone the next time the screen was left, by the
  // same stale closure (2026-09-19). A ref that is reassigned every render is the fix: the
  // cleanup calls whatever `flushSave` is current when the screen actually goes.
  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;
  useEffect(() => {
    return () => {
      flushSaveRef.current();
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Reader highlights live in the same array but are not story flags -- they carry no
  // label and would only pad the Flags list and its count.
  const flagAnnotations = useMemo(
    () => annotations.filter((a): a is Annotation & { type: FlagType } => a.type !== 'highlight'),
    [annotations],
  );

  // A thread has to name whose arc it echoes, so the editor needs the cast. Fetched once
  // when the thread sheet is first opened rather than on mount -- most editing sessions
  // never flag a thread, and this is a network round trip.
  const [cast, setCast] = useState<GraphNode[]>([]);
  const [threadFor, setThreadFor] = useState<Annotation | null>(null);
  const [threadName, setThreadName] = useState('');
  const [threadCharacter, setThreadCharacter] = useState<string | null>(null);

  useEffect(() => {
    if (!threadFor || cast.length > 0 || !chapter) return;
    fetchCharacterGraph(chapter.project_id).then(({ data }) => {
      if (data) setCast(data.nodes.filter((n) => n.type === 'character'));
    });
  }, [threadFor, cast.length, chapter]);

  // Every thread already used in this chapter, so a recurring parallel is picked rather
  // than retyped -- a thread only means anything when the same name is reused.
  const knownThreads = useMemo(
    () => [...new Set(annotations.map((a) => a.thread).filter((t): t is string => !!t))].sort(),
    [annotations],
  );

  // Pairing. The groupings offered are every one already used anywhere in this chapter's
  // flags, so an existing setup is joined rather than a near-duplicate typed. Cross-chapter
  // groupings are not offered here -- the editor only holds one chapter -- which is a real
  // limit worth knowing: a reveal three chapters later has to be joined from its own side.
  const [pairFor, setPairFor] = useState<Annotation | null>(null);
  const [pairSelection, setPairSelection] = useState<{ id: string; label: string }[]>([]);
  const [newPairLabel, setNewPairLabel] = useState('');

  const knownPairs = useMemo(() => {
    const byId = new Map<string, string>();
    for (const a of annotations) {
      for (const p of a.pairs ?? []) if (!byId.has(p.id)) byId.set(p.id, p.label);
      // Anything written before the array shape existed.
      if (a.pairId && !byId.has(a.pairId)) byId.set(a.pairId, a.pairLabel ?? '');
    }
    return [...byId.entries()]
      .map(([id, label]) => ({ id, label }))
      .sort((x, y) => x.label.localeCompare(y.label));
  }, [annotations]);

  function membershipsOf(a: Annotation): { id: string; label: string }[] {
    if (a.pairs && a.pairs.length) return a.pairs;
    if (a.pairId) return [{ id: a.pairId, label: a.pairLabel ?? '' }];
    return [];
  }

  function openPairSheet(a: Annotation) {
    setPairFor(a);
    setPairSelection(membershipsOf(a));
    setNewPairLabel('');
  }

  function togglePair(entry: { id: string; label: string }) {
    setPairSelection((prev) =>
      prev.some((p) => p.id === entry.id)
        ? prev.filter((p) => p.id !== entry.id)
        : [...prev, entry],
    );
  }

  function addNewPair() {
    const label = newPairLabel.trim();
    if (!label) return;
    // Content-free id: the label is what the writer sees and may want to rename later, so it
    // should not also be the key that ties the two ends together.
    const id = `pair-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setPairSelection((prev) => [...prev, { id, label }]);
    setNewPairLabel('');
  }

  function savePairs() {
    if (!pairFor) return;
    const next = annotations.map((a) => {
      if (a.id !== pairFor.id) return a;
      // The legacy single fields are dropped on write, so a flag is never described by both
      // shapes at once.
      const { pairId, pairLabel, ...rest } = a;
      return { ...rest, pairs: pairSelection } as Annotation;
    });
    setAnnotations(next);
    scheduleAutosave(content, next);
    setPairFor(null);
  }

  function openThreadSheet(a: Annotation) {
    setThreadFor(a);
    setThreadName(a.thread ?? '');
    setThreadCharacter(a.characterId ?? null);
  }

  function saveThread(clear = false) {
    if (!threadFor) return;
    const name = threadName.trim();
    const next = annotations.map((a) => {
      if (a.id !== threadFor.id) return a;
      if (clear || !name) {
        // Unmarking leaves an ordinary note behind rather than deleting it: the idea was
        // worth writing down whether or not it turned out to echo anything.
        const { thread, characterId, ...rest } = a;
        return rest as Annotation;
      }
      return { ...a, thread: name, characterId: threadCharacter ?? undefined };
    });
    setAnnotations(next);
    scheduleAutosave(content, next);
    setThreadFor(null);
  }

  // Where the caret sits in the content, and a scroll that brings it back inside the
  // viewport if it has fallen outside. Driven by the same line count the flag popup uses --
  // the off-screen measurer below is already computing it, so this costs nothing new.
  //
  // Only ever scrolls when the caret is actually out of view: scrolling on every keystroke
  // fights the reader when they have deliberately scrolled somewhere else.
  const keepCaretVisible = useCallback(() => {
    // The part of the scroll view you can actually see: its own height, less whatever the
    // keyboard is drawn over.
    const viewport = viewportHeightRef.current - keyboardOverlapRef.current;
    if (!scrollRef.current || viewport <= 0) return;

    const caretTop = EDITOR_PADDING + linesBeforeSelection * LINE_HEIGHT;
    const caretBottom = caretTop + LINE_HEIGHT;
    const scrollY = inputScrollYRef.current;
    // A couple of lines of air, so the caret is never flush against an edge -- you want to
    // see the line you are writing plus a little of what surrounds it.
    const margin = LINE_HEIGHT * 2;

    let next: number | null = null;
    if (caretBottom > scrollY + viewport - margin) next = caretBottom - viewport + margin;
    else if (caretTop < scrollY + margin) next = caretTop - margin;
    if (next === null) return;

    const max = Math.max(0, contentHeightRef.current - viewport);
    scrollRef.current.scrollTo({ y: Math.min(Math.max(0, next), max), animated: true });
  }, [linesBeforeSelection]);

  useEffect(() => {
    keepCaretVisible();
  }, [keepCaretVisible, selection.start, content]);

  // The keyboard's own geometry, which is the only reliable source for how much of the
  // screen it covers. endCoordinates.screenY is its top edge in screen coordinates, so
  // measuring where the scroll view ends gives the overlap directly -- and that arithmetic
  // is correct whether or not the window resized, so it does not have to know which
  // behaviour this Android version and this Expo SDK happen to produce.
  useEffect(() => {
    function onShow(e: { endCoordinates: { screenY: number } }) {
      const node = scrollAreaRef.current;
      if (!node) return;
      node.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        keyboardOverlapRef.current = Math.max(0, y + h - e.endCoordinates.screenY);
        keepCaretVisible();
      });
    }
    function onHide() {
      keyboardOverlapRef.current = 0;
    }
    // *Did* rather than *Will*: on Android the frame is only correct once the keyboard has
    // finished animating, and the two events do not both fire on every Android version.
    const show = Keyboard.addListener('keyboardDidShow', onShow);
    const hide = Keyboard.addListener('keyboardDidHide', onHide);
    return () => {
      show.remove();
      hide.remove();
    };
  }, [keepCaretVisible]);

  const hasSelection = selection.end > selection.start;
  const selectedText = hasSelection ? content.slice(selection.start, selection.end) : null;

  const popupTop = Math.min(
    Math.max(insets.top + 60, TEXTINPUT_TOP_OFFSET + linesBeforeSelection * LINE_HEIGHT - inputScrollYRef.current),
    winHeight - 90,
  );
  const popupLeft = winWidth / 2 - 60;

  // Awaits the flush before navigating: the Reader searches the chapter as the store has
  // it, so leaving while the save is still in flight means it hunts for text that only
  // exists in this screen's state and silently gives up.
  async function viewInReader() {
    if (!selectedText || !chapter) return;
    const text = selectedText;
    const projectId = chapter.project_id;
    await flushSave();
    navigation.navigate('Reader', { projectId, chapterId, jumpToText: text });
  }

  function openFlagPicker() {
    if (!selectedText) return;
    setFlagPickerVisible(true);
  }

  function beginFlag(type: FlagType) {
    if (!selectedText) return;
    setFlagPickerVisible(false);
    setPendingFlag({ type, text: selectedText });
    setLabelInput('');
    setThreadInput('');
  }

  function confirmFlag() {
    if (!pendingFlag) return;
    const annotation: Annotation = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: pendingFlag.type,
      text: pendingFlag.text,
      label: labelInput.trim(),
      ...(pendingFlag.type === 'note' && threadInput.trim() ? { thread: threadInput.trim() } : {}),
    };
    const next = [...annotations, annotation];
    setAnnotations(next);
    scheduleAutosave(content, next);
    setPendingFlag(null);
    setSelection({ start: 0, end: 0 });
  }

  function removeAnnotation(id: string) {
    const next = annotations.filter((a) => a.id !== id);
    setAnnotations(next);
    scheduleAutosave(content, next);
  }

  function restoreVersion(index: number) {
    if (!chapter) return;
    Alert.alert(
      'Restore this version?',
      'Your current text will be replaced (it will be saved to history first).',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          onPress: () => {
            const newVersions = snapshotIfChanged(content) ?? chapter.versions;
            const restored = chapter.versions[index].content;
            setContent(restored);
            updateChapter(chapterId, { content: restored, versions: newVersions });
            savedContentRef.current = restored;
            setStatus('Restored.');
            setHistoryVisible(false);
          },
        },
      ],
    );
  }

  // Jump in from ReaderScreen's "View in Editor": select the exact matched substring so
  // it shows highlighted via the TextInput's own native selection UI. Applied imperatively
  // (setNativeProps, not a controlled `selection` prop) -- a continuously-controlled
  // selection prop is a known way to fight/reset the native selection handles on Android
  // mid-gesture, so it's only ever set here, once, for this one programmatic jump.
  // Waits for InteractionManager (not just one requestAnimationFrame) before touching the
  // TextInput -- firing this while the screen's own push transition/layout is still
  // settling was the likely reason the landing was unreliable (focus + setNativeProps on
  // a TextInput that hasn't finished mounting/laying out doesn't reliably take).
  const consumedJump = useRef<string | null>(null);
  useEffect(() => {
    if (!jumpToText || !content || consumedJump.current === jumpToText) return;
    consumedJump.current = jumpToText;
    const idx = content.indexOf(jumpToText);
    if (idx === -1) return;
    const range = { start: idx, end: idx + jumpToText.length };
    setSelection(range);

    // setSelection, not setNativeProps({selection}): the imperative method moves the
    // native cursor, and Android's EditText scrolls a moved cursor into view. Assigning
    // the prop only restyles the selection where it already is, which is why the jump
    // highlighted the right words but left the view wherever it had opened.
    //
    // Re-applied a couple of times because the first attempt can land before a long
    // chapter has finished laying out, and scroll-to-cursor on an unmeasured text does
    // nothing. Each retry is idempotent -- same range, same result once it takes.
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const apply = () => {
      const input = textInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelection(range.start, range.end);
      attempts += 1;
      if (attempts < 3) retry = setTimeout(apply, 180);
    };
    const task = InteractionManager.runAfterInteractions(apply);
    return () => {
      task.cancel();
      if (retry) clearTimeout(retry);
    };
  }, [jumpToText, content]);

  if (!chapter) return null;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      // Android is deliberately given no behavior. app.json leaves
      // softwareKeyboardLayoutMode at Expo's default of "resize", so the OS already shrinks
      // the window to sit above the keyboard; "height" then subtracted the keyboard a second
      // time and the layout fought itself. iOS does not resize, so it still needs padding.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <Text style={styles.position}>
        {bookName(chapter.book)}, Act {chapter.act}
        {chapterNumber !== null ? `, Chapter ${chapterNumber}` : ''}
      </Text>
      <View style={styles.toolbar}>
        <Pressable onPress={() => navigation.navigate('Reader', { projectId: chapter.project_id, chapterId })}>
          <Text style={styles.toolbarBtn}>Reader</Text>
        </Pressable>
        <Pressable onPress={() => navigation.navigate('ProseReport', { projectId: chapter.project_id, chapterId })}>
          <Text style={styles.toolbarBtn}>Report</Text>
        </Pressable>
        <Pressable
          onPress={() =>
            navigation.navigate('Braid', {
              projectId: chapter.project_id,
              // The chapter node, which carries its scenes, its flags and its moment.
              focusNodeId: chapterId,
            })
          }
        >
          <Text style={styles.toolbarBtn}>Web</Text>
        </Pressable>
        <Text style={styles.status}>{status}</Text>
        <Pressable onPress={() => setTrailVisible(true)}>
          <Text style={styles.toolbarBtn}>Trail</Text>
        </Pressable>
        <Pressable onPress={() => setFlagsVisible(true)}>
          <Text style={styles.toolbarBtn}>Flags{flagAnnotations.length > 0 ? ` (${flagAnnotations.length})` : ''}</Text>
        </Pressable>
        <Pressable onPress={() => setHistoryVisible(true)}>
          <Text style={styles.toolbarBtn}>History</Text>
        </Pressable>
      </View>

      {/* Off-screen mirror of the text up to the selection start, used only to measure how
          many lines precede it (onTextLayout) so the "⋮" popup can land near the
          selection -- RN gives no direct caret/selection layout API. */}
      <Text
        // The width matters and was missing. Absolutely positioned with no width, this Text
        // laid out as a single unbroken line however long the prose was, so the line count
        // it reported was always ~1 -- which silently mispositioned the flag popup and would
        // have defeated the caret tracking above entirely. Constrained to the real input's
        // width so its wrapping matches what is actually on screen.
        style={[styles.editInput, styles.measurer, { width: winWidth }]}
        onTextLayout={(e) => setLinesBeforeSelection(e.nativeEvent.lines.length)}
      >
        {content.slice(0, selection.start)}
      </Text>

      <View ref={scrollAreaRef} style={styles.editScroll} collapsable={false}>
        <ScrollView
          ref={scrollRef}
          style={styles.editScroll}
          contentContainerStyle={styles.editScrollContent}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="none"
          onLayout={(e) => {
            viewportHeightRef.current = e.nativeEvent.layout.height;
          }}
          onContentSizeChange={(_w, h) => {
            contentHeightRef.current = h;
          }}
          onScroll={(e) => {
            inputScrollYRef.current = e.nativeEvent.contentOffset.y;
          }}
          // The flag popup is positioned from this offset, so it has to keep up with a drag
          // rather than only reporting where the scroll settled.
          scrollEventThrottle={16}
        >
          <TextInput
            ref={textInputRef}
            style={[styles.editInput, { textAlign: align }, inputHeight !== null && { height: inputHeight + INPUT_SLACK }]}
            onContentSizeChange={(e) => setInputHeight(e.nativeEvent.contentSize.height)}
            value={content}
            onChangeText={handleContentChange}
            onSelectionChange={(e) => setSelection(e.nativeEvent.selection)}
            multiline
            autoFocus
            // The input must NOT scroll itself. Two scrollers over the same text means the
            // caret can be inside the input's own viewport and still off screen, which is
            // exactly the bug this replaces.
            scrollEnabled={false}
            textAlignVertical="top"
            placeholder="Start writing..."
            placeholderTextColor={colors.textFaint}
          />
        </ScrollView>
        <View style={{ paddingHorizontal: 18 }}>
          <ProvenanceNote type="chapter" id={chapterId} content={content} />
        </View>
      </View>

      {/* The mirror of the Reader's "Editor" action: flag the selection, or follow it into
          the Reader and land on the same words. Both directions now pass the selected
          substring rather than a position, so the destination finds it by searching its own
          copy of the prose -- the same way annotations relocate themselves. */}
      {hasSelection && (
        <View style={[styles.jumpPopup, { top: popupTop, left: popupLeft }]}>
          <Pressable style={styles.jumpPopupBtn} onPress={openFlagPicker}>
            <Icon name="flag" size={16} color="#2b1a05" />
            <Text style={styles.jumpPopupText}>Flag</Text>
          </Pressable>
          <View style={styles.jumpPopupDivider} />
          <Pressable style={styles.jumpPopupBtn} onPress={viewInReader}>
            <Icon name="book-open" size={16} color="#2b1a05" />
            <Text style={styles.jumpPopupText}>Reader</Text>
          </Pressable>
        </View>
      )}

      {/* Plant/Reveal/Note picker -- opened directly from the "⋮" popup on a selection */}
      <Modal visible={flagPickerVisible} animationType="slide" onRequestClose={() => setFlagPickerVisible(false)}>
        <View style={[styles.flagPickerScreen, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.flagPickerHeader}>
            <Text style={styles.modalTitle}>Flag this text</Text>
            <Pressable onPress={() => setFlagPickerVisible(false)} hitSlop={10}>
              <Text style={styles.flagPickerClose}>×</Text>
            </Pressable>
          </View>
          <Text style={styles.modalSelectedText} numberOfLines={4}>
            "{selectedText ?? ''}"
          </Text>
          <Pressable style={styles.flagPickerOption} onPress={() => beginFlag('plant')}>
            <Text style={styles.flagPickerOptionEmoji}>🌱</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.flagPickerOptionTitle}>Plant</Text>
              <Text style={styles.flagPickerOptionDesc}>Something that pays off later</Text>
            </View>
          </Pressable>
          <Pressable style={styles.flagPickerOption} onPress={() => beginFlag('reveal')}>
            <Text style={styles.flagPickerOptionEmoji}>⚡</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.flagPickerOptionTitle}>Reveal</Text>
              <Text style={styles.flagPickerOptionDesc}>Completes an earlier plant</Text>
            </View>
          </Pressable>
          <Pressable style={styles.flagPickerOption} onPress={() => beginFlag('note')}>
            <Text style={styles.flagPickerOptionEmoji}>📜</Text>
            <View style={{ flex: 1 }}>
              <Text style={styles.flagPickerOptionTitle}>Note</Text>
              <Text style={styles.flagPickerOptionDesc}>Subtext, myth, or parallel</Text>
            </View>
          </Pressable>
        </View>
      </Modal>

      {/* Flag label modal -- ports the annotation-modal (index.html, beginMark()) */}
      <Modal visible={!!pendingFlag} transparent animationType="fade" onRequestClose={() => setPendingFlag(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {pendingFlag ? `Flag as ${FLAG_LABELS[pendingFlag.type]}` : ''}
            </Text>
            <Text style={styles.modalSelectedText} numberOfLines={3}>
              "{pendingFlag?.text}"
            </Text>
            <TextInput
              style={[styles.modalInput, styles.modalInputMultiline]}
              value={labelInput}
              onChangeText={setLabelInput}
              placeholder="Label (what does this pay off / complete / mean?)"
              placeholderTextColor={colors.textFaint}
              multiline
              textAlignVertical="top"
              autoFocus
            />
            {pendingFlag?.type === 'note' && (
              <TextInput
                style={[styles.modalInput, styles.modalInputMultiline]}
                value={threadInput}
                onChangeText={setThreadInput}
                placeholder="Thread name (optional -- for recurring motifs)"
                placeholderTextColor={colors.textFaint}
                multiline
                textAlignVertical="top"
              />
            )}
            <View style={styles.modalActions}>
              <Pressable onPress={() => setPendingFlag(null)}>
                <Text style={styles.modalCancel}>Cancel</Text>
              </Pressable>
              <Pressable onPress={confirmFlag}>
                <Text style={styles.modalConfirm}>Flag</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Flags list -- every Plant/Reveal/Note on this chapter, removable. Read mode used
          to show these inline; now it's a small toolbar-triggered list instead. */}
      <Modal visible={flagsVisible} transparent animationType="fade" onRequestClose={() => setFlagsVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Flags</Text>
            {flagAnnotations.length === 0 ? (
              <Text style={styles.modalEmpty}>No flags yet -- select text and tap the "⋮" popup to add one.</Text>
            ) : (
              <ScrollView style={{ maxHeight: 360 }}>
                {flagAnnotations.map((a) => (
                  <View key={a.id} style={styles.flagRow}>
                    <View style={[styles.flagSwatch, { backgroundColor: ANNOTATION_COLORS[a.type] }]} />
                    <View style={styles.flagBody}>
                      <Text style={styles.flagType}>{FLAG_LABELS[a.type]}</Text>
                      <Text style={styles.flagText} numberOfLines={1}>
                        "{a.text}"
                      </Text>
                      {!!a.label && <Text style={styles.flagLabel}>{a.label}</Text>}
                    </View>
                    {/* Which setup/payoff groupings this end belongs to. Offered on plants
                        and reveals only -- a note is not one end of anything. */}
                    {(a.type === 'plant' || a.type === 'reveal') && (
                      <Pressable onPress={() => openPairSheet(a)} hitSlop={8}>
                        <Text style={styles.flagWeb}>
                          {membershipsOf(a).length > 0 ? `⇄${membershipsOf(a).length}` : 'pair'}
                        </Text>
                      </Pressable>
                    )}
                    {/* A mythic thread is a note the writer has marked as echoing a known
                        arc. Offered only on notes, because that is the only place it means
                        anything. */}
                    {a.type === 'note' && (
                      <Pressable onPress={() => openThreadSheet(a)} hitSlop={8}>
                        <Text style={[styles.flagWeb, a.thread && styles.flagThreadOn]}>
                          {a.thread ? '🧭' : 'thread'}
                        </Text>
                      </Pressable>
                    )}
                    {/* Straight to this one flag in the character web -- the same jump the
                        Reader offers, from the list where flags are actually managed. */}
                    <Pressable
                      onPress={() => {
                        setFlagsVisible(false);
                        navigation.navigate('Braid', {
                          projectId: chapter.project_id,
                          focusNodeId: a.id,
                        });
                      }}
                      hitSlop={8}
                    >
                      <Text style={styles.flagWeb}>web</Text>
                    </Pressable>
                    <Pressable onPress={() => removeAnnotation(a.id)} hitSlop={10}>
                      <Text style={styles.flagRemove}>×</Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
            <Pressable onPress={() => setFlagsVisible(false)} style={{ marginTop: 14, alignSelf: 'flex-end' }}>
              <Text style={styles.modalCancel}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Version history -- ports renderVersionList()/restore (index.html) */}
      <Modal visible={pairFor !== null} transparent animationType="slide" onRequestClose={() => setPairFor(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {pairFor?.type === 'plant' ? 'What pays this off' : 'What sets this up'}
            </Text>
            <Text style={styles.flagText} numberOfLines={2}>"{pairFor?.text}"</Text>
            <Text style={styles.threadLabel}>Groupings</Text>
            <Text style={styles.flagLabel}>
              A plant can belong to several, and several plants can share one. Pick every
              grouping this line takes part in.
            </Text>

            <ScrollView style={{ maxHeight: 220 }}>
              <View style={styles.threadChips}>
                {knownPairs.length === 0 && (
                  <Text style={styles.flagLabel}>None in this chapter yet — name one below.</Text>
                )}
                {knownPairs.map((entry) => {
                  const on = pairSelection.some((p) => p.id === entry.id);
                  return (
                    <Pressable
                      key={entry.id}
                      style={[styles.threadChip, on && styles.threadChipOn]}
                      onPress={() => togglePair(entry)}
                    >
                      <Text style={styles.threadChipText}>{entry.label || 'Untitled'}</Text>
                    </Pressable>
                  );
                })}
                {/* Selections made in this sheet that do not exist elsewhere yet. */}
                {pairSelection
                  .filter((p) => !knownPairs.some((k) => k.id === p.id))
                  .map((p) => (
                    <Pressable
                      key={p.id}
                      style={[styles.threadChip, styles.threadChipOn]}
                      onPress={() => togglePair(p)}
                    >
                      <Text style={styles.threadChipText}>{p.label}</Text>
                    </Pressable>
                  ))}
              </View>
            </ScrollView>

            <Text style={styles.threadLabel}>New grouping</Text>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
              <TextInput
                style={[styles.threadInput, { flex: 1 }]}
                value={newPairLabel}
                onChangeText={setNewPairLabel}
                placeholder="e.g. The Durgashtami deadline"
                placeholderTextColor={colors.textFaint}
                onSubmitEditing={addNewPair}
              />
              <Pressable onPress={addNewPair} hitSlop={8}>
                <Text style={styles.modalConfirm}>Add</Text>
              </Pressable>
            </View>

            <View style={styles.threadActions}>
              <View style={{ flex: 1 }} />
              <Pressable onPress={() => setPairFor(null)} hitSlop={8}>
                <Text style={styles.modalCancel}>Cancel</Text>
              </Pressable>
              <Pressable onPress={savePairs} hitSlop={8}>
                <Text style={styles.modalConfirm}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={threadFor !== null} transparent animationType="slide" onRequestClose={() => setThreadFor(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Mythic thread</Text>
            <Text style={styles.flagText} numberOfLines={2}>"{threadFor?.text}"</Text>

            <Text style={styles.threadLabel}>The parallel</Text>
            <TextInput
              style={styles.threadInput}
              value={threadName}
              onChangeText={setThreadName}
              placeholder="e.g. The forbidden chamber"
              placeholderTextColor={colors.textFaint}
              autoFocus
            />
            {knownThreads.length > 0 && (
              <View style={styles.threadChips}>
                {knownThreads.map((t) => (
                  <Pressable key={t} style={styles.threadChip} onPress={() => setThreadName(t)}>
                    <Text style={styles.threadChipText}>{t}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            <Text style={styles.threadLabel}>Whose arc</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.threadChips}>
                {cast.length === 0 ? (
                  <Text style={styles.flagLabel}>No cast yet — add characters in the web first.</Text>
                ) : (
                  cast.map((c) => (
                    <Pressable
                      key={c.id}
                      style={[styles.threadChip, threadCharacter === c.id && styles.threadChipOn]}
                      onPress={() => setThreadCharacter(threadCharacter === c.id ? null : c.id)}
                    >
                      <Text style={styles.threadChipText}>{c.label}</Text>
                    </Pressable>
                  ))
                )}
              </View>
            </ScrollView>

            <View style={styles.threadActions}>
              {!!threadFor?.thread && (
                <Pressable onPress={() => saveThread(true)} hitSlop={8}>
                  <Text style={styles.threadClear}>Unmark</Text>
                </Pressable>
              )}
              <View style={{ flex: 1 }} />
              <Pressable onPress={() => setThreadFor(null)} hitSlop={8}>
                <Text style={styles.modalCancel}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => saveThread()} hitSlop={8}>
                <Text style={styles.modalConfirm}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={historyVisible} transparent animationType="fade" onRequestClose={() => { setDiffIndex(null); setHistoryVisible(false); }}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{diffIndex === null ? 'Version history' : 'Changes since then'}</Text>
            {diffIndex !== null && diffParts ? (
              <>
                <Text style={styles.modalEmpty}>
                  {(() => {
                    const s = diffSummary(diffParts);
                    return `${s.added} words added, ${s.removed} removed, against the version from ${new Date(chapter.versions[diffIndex].savedAt).toLocaleString()}.`;
                  })()}
                </Text>
                <ScrollView style={{ maxHeight: 360 }}>
                  <Text style={styles.diffText}>
                    {diffParts.map((p, i) => (
                      <Text
                        key={i}
                        style={p.kind === 'added' ? styles.diffAdded : p.kind === 'removed' ? styles.diffRemoved : undefined}
                      >
                        {p.text}
                      </Text>
                    ))}
                  </Text>
                </ScrollView>
                <View style={styles.modalActions}>
                  <Pressable onPress={() => setDiffIndex(null)} hitSlop={8}>
                    <Text style={styles.modalCancel}>Back</Text>
                  </Pressable>
                  <Pressable onPress={() => { const i = diffIndex; setDiffIndex(null); restoreVersion(i); }} hitSlop={8}>
                    <Text style={styles.modalConfirm}>Restore this version</Text>
                  </Pressable>
                </View>
              </>
            ) : chapter.versions.length === 0 ? (
              <Text style={styles.modalEmpty}>No earlier saves yet — a version is kept each time you open the chapter and change it.</Text>
            ) : (
              <ScrollView style={{ maxHeight: 320 }}>
                {chapter.versions.map((v, i) => (
                  <View key={i} style={styles.versionRow}>
                    <Pressable style={{ flex: 1 }} onPress={() => setDiffIndex(i)}>
                      <Text style={styles.versionTime}>{new Date(v.savedAt).toLocaleString()} · {v.words.toLocaleString()} words</Text>
                      <Text style={styles.versionPreview} numberOfLines={1}>
                        {v.content.trim().slice(0, 100)}
                      </Text>
                      <Text style={styles.versionCompare}>Compare</Text>
                    </Pressable>
                    <Pressable onPress={() => restoreVersion(i)}>
                      <Text style={styles.modalConfirm}>Restore</Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
            <Pressable onPress={() => setHistoryVisible(false)} style={{ marginTop: 14, alignSelf: 'flex-end' }}>
              <Text style={styles.modalCancel}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <ChapterTrail
        visible={trailVisible}
        chapterId={chapterId}
        projectId={chapter.project_id}
        styles={styles}
        onClose={() => setTrailVisible(false)}
        onOpenPage={(pageId) => {
          setTrailVisible(false);
          navigation.navigate('Page', { projectId: chapter.project_id, pageId });
        }}
        onOpenScene={(treatmentId) => {
          setTrailVisible(false);
          navigation.navigate('Treatment', { projectId: chapter.project_id, treatmentId });
        }}
        onOpenNote={(book, eventId) => {
          setTrailVisible(false);
          navigation.navigate('Storyboard', { projectId: chapter.project_id, book, eventId });
        }}
      />
    </KeyboardAvoidingView>
  );
}

// The chapter's way back up the pipeline (2026-10-12): the page it was written from, the
// scene it was made from, and the storyboard notes that point at it. Each is found from the
// other side's link -- a page or scene records what it BECAME, a note records its chapter --
// so nothing new is stored and nothing can disagree.
function ChapterTrail({
  visible,
  chapterId,
  projectId,
  styles,
  onClose,
  onOpenPage,
  onOpenScene,
  onOpenNote,
}: {
  visible: boolean;
  chapterId: string;
  projectId: string;
  styles: ReturnType<typeof makeStyles>;
  onClose: () => void;
  onOpenPage: (pageId: string) => void;
  onOpenScene: (treatmentId: string) => void;
  onOpenNote: (book: number, eventId: string) => void;
}) {
  const pages = usePageStore((s) => s.pages);
  const treatments = useTreatmentStore((s) => s.treatments);
  const liveVersion = useTreatmentStore((s) => s.liveVersion);
  const events = useStoryboardStore((s) => s.events);
  const boardProject = useStoryboardStore((s) => s.projectId);

  useEffect(() => {
    if (!visible) return;
    if (!pages.some((p) => p.project_id === projectId)) void usePageStore.getState().fetchPages(projectId);
    if (!treatments.some((t) => t.project_id === projectId)) void useTreatmentStore.getState().fetchTreatments(projectId);
    if (boardProject !== projectId) void useStoryboardStore.getState().fetch(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, projectId]);

  const fromPages = pages.filter((p) => p.became_type === 'chapter' && p.became_id === chapterId);
  const fromScenes = treatments.filter((t) => t.became_type === 'chapter' && t.became_id === chapterId);
  const notes = boardProject === projectId ? events.filter((e) => e.chapter_id === chapterId) : [];
  const none = fromPages.length + fromScenes.length + notes.length === 0;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Where this chapter came from</Text>
          {none ? (
            <Text style={styles.modalEmpty}>
              Nothing leads here yet. A page or a scene becomes a chapter with “Make this a chapter”,
              and a storyboard note points here from its “Became” chapter.
            </Text>
          ) : (
            <ScrollView style={{ maxHeight: 360 }}>
              {fromPages.map((p) => (
                <Pressable key={p.id} onPress={() => onOpenPage(p.id)} style={{ paddingVertical: 8 }}>
                  <Text style={styles.toolbarBtn}>{`Page · ${pageTitle(p) || 'Untitled page'}`}</Text>
                </Pressable>
              ))}
              {fromScenes.map((t) => (
                <Pressable key={t.id} onPress={() => onOpenScene(t.id)} style={{ paddingVertical: 8 }}>
                  <Text style={styles.toolbarBtn}>{`Scene · ${treatmentTitle(t, liveVersion(t.id)) || 'Untitled scene'}`}</Text>
                </Pressable>
              ))}
              {notes.map((e) => (
                <Pressable key={e.id} onPress={() => onOpenNote(e.book, e.id)} style={{ paddingVertical: 8 }}>
                  <Text style={styles.toolbarBtn}>{`Storyboard · ${bookName(e.book)} · ${e.title || 'Untitled note'}`}</Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
          <Pressable onPress={onClose} style={{ marginTop: 14, alignSelf: 'flex-end' }}>
            <Text style={styles.modalCancel}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    position: {
      color: colors.textFaint,
      fontFamily: FONTS.mono,
      fontSize: 10.5,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: 16,
      paddingTop: 8,
    },
    toolbar: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderDim,
      gap: 12,
    },
    toolbarBtn: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    versionCompare: { color: colors.gold, fontFamily: FONTS.body, fontSize: 12, marginTop: 3 },
    diffText: { color: colors.text, fontFamily: FONTS.literary, fontSize: 15, lineHeight: 23 },
    diffAdded: { backgroundColor: withOpacity('#2f9d8a', 0.25), color: colors.text },
    diffRemoved: { backgroundColor: withOpacity('#b8542e', 0.25), color: colors.textDim, textDecorationLine: 'line-through' },
    status: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, flex: 1, textAlign: 'center' },
    measurer: { position: 'absolute', left: -9999, top: 0, opacity: 0 },
    editScroll: { flex: 1 },
    // Room to scroll the last line clear of the keyboard. Without it the final paragraph
    // can never be brought above the fold, because there is nothing below it to scroll into.
    editScrollContent: { flexGrow: 1, paddingBottom: 220 },
    editInput: {
      // No flex here any more: inside a ScrollView the input has to be its own height so the
      // scroll view has something to scroll. flex:1 would pin it to the viewport and the
      // text would go back to being clipped.
      color: colors.text,
      fontFamily: FONTS.literary,
      fontSize: 16.5,
      lineHeight: LINE_HEIGHT,
      padding: EDITOR_PADDING,
    },
    jumpPopup: {
      position: 'absolute',
      flexDirection: 'row',
      alignItems: 'center',
      height: 38,
      paddingHorizontal: 4,
      backgroundColor: colors.gold,
      borderRadius: 19,
      shadowColor: '#000',
      shadowOpacity: 0.4,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
      elevation: 6,
    },
    jumpPopupBtn: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, paddingVertical: 2 },
    jumpPopupDivider: { width: 1, alignSelf: 'stretch', backgroundColor: 'rgba(43,26,5,0.25)' },
    jumpPopupText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    flagPickerScreen: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: 20 },
    flagPickerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    flagPickerClose: { color: colors.textDim, fontSize: 26, lineHeight: 26 },
    flagPickerOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 16,
      marginTop: 12,
    },
    flagPickerOptionEmoji: { fontSize: 26 },
    flagPickerOptionTitle: { color: colors.text, fontFamily: FONTS.headingBold, fontSize: 16 },
    flagPickerOptionDesc: { color: colors.textFaint, fontSize: 12, marginTop: 2 },
    flagRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
    flagSwatch: { width: 10, height: 10, borderRadius: 5 },
    flagBody: { flex: 1 },
    flagType: { color: colors.textDim, fontSize: 11 },
    flagText: { color: colors.textDim, fontSize: 13, fontStyle: 'italic' },
    flagLabel: { color: colors.textFaint, fontSize: 12 },
    flagRemove: { color: colors.error, fontSize: 18, paddingHorizontal: 4 },
    flagWeb: { color: colors.gold, fontSize: 11, paddingHorizontal: 6 },
    flagThreadOn: { fontSize: 14 },
    threadLabel: {
      color: colors.textFaint,
      fontFamily: FONTS.mono,
      fontSize: 10,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      marginTop: 14,
      marginBottom: 6,
    },
    threadInput: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.text,
      fontSize: 15,
    },
    threadChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
    threadChip: {
      borderWidth: 1,
      borderColor: colors.borderDim,
      borderRadius: 14,
      paddingVertical: 6,
      paddingHorizontal: 11,
    },
    threadChipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16) },
    threadChipText: { color: colors.textDim, fontSize: 12 },
    threadActions: { flexDirection: 'row', alignItems: 'center', gap: 20, marginTop: 18 },
    threadClear: { color: colors.error, fontSize: 13 },
    modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 24 },
    modalCard: { backgroundColor: colors.panel, borderRadius: 10, padding: 20, borderWidth: 1, borderColor: colors.border },
    modalTitle: { color: colors.text, fontFamily: FONTS.headingBold, fontSize: 16, marginBottom: 10 },
    modalSelectedText: { color: colors.textFaint, fontSize: 13, fontStyle: 'italic', marginBottom: 12 },
    modalInput: {
      backgroundColor: colors.bg,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      padding: 10,
      color: colors.text,
      fontSize: 14,
      marginBottom: 10,
    },
    modalInputMultiline: { minHeight: 76 },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 20, marginTop: 8 },
    modalCancel: { color: colors.textDim, fontSize: 14 },
    modalConfirm: { color: colors.gold, fontSize: 14, fontWeight: '700' },
    modalEmpty: { color: colors.textFaint, fontSize: 13, fontStyle: 'italic' },
    versionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderDim,
    },
    versionTime: { color: colors.textFaint, fontSize: 11 },
    versionPreview: { color: colors.textDim, fontSize: 12.5, fontStyle: 'italic' },
  });
}
