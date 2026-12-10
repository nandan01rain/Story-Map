import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { ScrollView as GHScrollView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { DropProvider, SortableItem, useSortableList } from 'react-native-reanimated-dnd';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AssistantButton } from '../components/AssistantButton';
import { bookIndices, bookName, byReadingOrder, chapterNumberInBook } from '../lib/storyData';
import { useSparseReorder } from '../lib/sparseOrder';
import { useSortablePositions } from '../lib/useSortablePositions';
import { loadWritingPosition } from '../lib/writingPrefs';
import { flush } from '../lib/outbox';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { useChapterStore } from '../store/chapterStore';
import {
  CAST_COLORS,
  NOTE_DEFAULT,
  THREAD_COLORS,
  useStoryboardStore,
  type StoryCast,
  type StoryEvent,
  type StoryThread,
} from '../store/storyboardStore';
import { useTrashStore } from '../store/trashStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';
import BookChips from '../components/BookChips';
import CharacterCard from '../components/CharacterCard';
import FoggedSheet from '../components/FoggedSheet';
import { EvidenceWall } from '../components/EvidenceWall';
import SequenceReel from '../components/SequenceReel';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Storyboard'>;

// Fixed, because useSortableList does its drag arithmetic from one row height -- and because
// the thread lanes are drawn per row, a fixed height is also what lets a lane's segments meet
// the next row's exactly.
const ITEM_HEIGHT = 92;
const LANE_MAX = 14;
const LANES_MAX_WIDTH = 96;
const DOT = 10;

// One book's chain of events, with threads strung through them. See
// supabase/migrations/20260924_storyboard.sql.
//
// The chain runs down the screen in the book's order; drag the handle to move an event. Each
// thread is a coloured lane on the left: a dot where it passes through an event, a line
// between its first and last, and nothing outside them -- so a thread that goes quiet for
// twelve events shows as twelve rows of bare line, which is the thing worth seeing.
//
// To string a thread, tap its chip: the board enters stringing mode and every tap on an event
// puts it on the thread or takes it off. Tap the chip again (or Done) to stop. Long-press a
// chip to rename, recolour or remove it.
//
// Sheets are plain overlays rather than native Modals: adding or deleting an event changes
// the sortable list's id set and remounts it, which a Modal over it does not survive (§36.3).
export default function StoryboardScreen({ route, navigation }: Props) {
  const { projectId } = route.params;
  const user = useAuthStore((s) => s.user);
  const chapters = useChapterStore((s) => s.chapters);
  const fetchChapters = useChapterStore((s) => s.fetchChapters);
  const createChapter = useChapterStore((s) => s.createChapter);
  const {
    events, threads, links, cast, loading, supported, wallSupported, charactersSupported, error, fetch,
    addEvent, updateEvent, removeEvent, addThread, updateThread, removeThread, toggleLink,
    addCast, updateCast, setAsideCast,
  } = useStoryboardStore();
  const trashStoryEvent = useTrashStore((s) => s.trashStoryEvent);
  const insets = useSafeAreaInsets();
  const { colors, mode } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [book, setBook] = useState(route.params.book ?? 0);
  // Three ways to look at one book: the WALL (where notes hang), the REEL (the notes in order on a
  // strip of film, each with its card -- 2026-12-08) and REARRANGE (the drag list, for the order).
  const [view, setView] = useState<'wall' | 'reel' | 'arrange'>('wall');
  const arranging = view === 'arrange';
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  // With no book asked for, open on the one the writer last wrote in -- the storyboard is
  // most often consulted about the book in progress.
  useEffect(() => {
    if (route.params.book !== undefined || route.params.eventId) return;
    void loadWritingPosition(projectId).then((pos) => {
      if (pos) setBook((current) => (current === 0 ? pos.bookIndex : current));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  const [stringing, setStringing] = useState<string | null>(null);
  const [eventSheet, setEventSheet] = useState<{ id: string | null } | null>(null);
  const [threadSheet, setThreadSheet] = useState<{ id: string | null } | null>(null);
  const [castSheet, setCastSheet] = useState<{ id: string | null } | null>(null);
  // Tapping a note opens it over fogged glass; tapping a character's name, their flashcard.
  const [notePopup, setNotePopup] = useState<string | null>(null);
  const [flashcard, setFlashcard] = useState<string | null>(null);

  useEffect(() => {
    navigation.setOptions({
      title: 'Storyboard',
      headerRight: () => (
        <View style={styles.headerRight}>
          <AssistantButton projectId={projectId} />
        </View>
      ),
    });
  }, [navigation, styles, projectId]);

  useEffect(() => {
    const unsub = navigation.addListener('focus', () => fetch(projectId));
    fetch(projectId);
    if (!chapters.some((c) => c.project_id === projectId)) void fetchChapters(projectId);
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, projectId]);

  const projectChapters = useMemo(
    () => chapters.filter((c) => c.project_id === projectId).sort(byReadingOrder),
    [chapters, projectId],
  );
  // Every book the chapters reach, plus any a storyboard was started in ahead of its prose.
  const books = useMemo(() => {
    const set = new Set(bookIndices(projectChapters));
    for (const e of events) set.add(e.book);
    return [...set].sort((a, b) => a - b);
  }, [projectChapters, events]);
  const bookChapters = useMemo(() => projectChapters.filter((c) => c.book === book), [projectChapters, book]);
  const bookThreads = useMemo(() => threads.filter((t) => t.book === book), [threads, book]);

  useEffect(() => setStringing(null), [book]);

  // Arrived from a search hit: open on that event's book, with its sheet up. Once only --
  // after that the writer is driving.
  const openedEvent = useRef(false);
  useEffect(() => {
    const id = route.params.eventId;
    if (!id || openedEvent.current) return;
    const e = events.find((x) => x.id === id);
    if (!e) return;
    openedEvent.current = true;
    setBook(e.book);
    setEventSheet({ id: e.id });
  }, [events, route.params.eventId]);

  // The drag contract (local order, one row written per drop) lives in useSparseReorder.
  const bookEvents = useMemo(() => events.filter((e) => e.book === book), [events, book]);
  const reposition = useCallback((id: string, position: number) => void updateEvent(id, { position }), [updateEvent]);
  const { items, handleMove, handleDrop } = useSparseReorder(bookEvents, reposition);

  const { positions, scrollViewRef, dropProviderRef, handleScroll, handleScrollEnd, contentHeight, getItemProps } =
    useSortableList({ data: items, itemHeight: ITEM_HEIGHT });
  const listKey = useSortablePositions(items, positions);

  // For each thread in this book: which rows it touches, and the span between its first and
  // last. Recomputed from `items`, so the lanes follow a drag as it happens.
  const lanes = useMemo(() => {
    const rowOf = new Map(items.map((e, i) => [e.id, i]));
    return bookThreads.map((t) => {
      const rows = new Set<number>();
      for (const k of links) if (k.thread_id === t.id && rowOf.has(k.event_id)) rows.add(rowOf.get(k.event_id)!);
      const sorted = [...rows].sort((a, b) => a - b);
      return { thread: t, rows, first: sorted[0] ?? -1, last: sorted[sorted.length - 1] ?? -1 };
    });
  }, [bookThreads, links, items]);
  const laneWidth = bookThreads.length ? Math.min(LANE_MAX, LANES_MAX_WIDTH / bookThreads.length) : 0;

  function chapterLabel(id: string | null): string | null {
    if (!id) return null;
    const ch = projectChapters.find((c) => c.id === id);
    if (!ch) return null;
    const n = chapterNumberInBook(ch, projectChapters);
    return `Ch ${n ?? '?'} · ${ch.title}`;
  }

  function onEventPress(e: StoryEvent) {
    if (stringing && user) {
      void toggleLink({ projectId, userId: user.id, threadId: stringing, eventId: e.id }).then(({ error: err }) => {
        if (err) Alert.alert('Not saved', err);
      });
      return;
    }
    setEventSheet({ id: e.id });
  }

  // On the wall, a note that summarises a scene opens the scene itself; the ✎ corner (onEdit)
  // opens the note.
  // A tap opens the note's popup -- heading, summary, who is in it -- unless a thread is being
  // strung, when a tap still pins the thread. The full scene and the editing sheet are one step
  // further, from the popup.
  function onNoteOpen(e: StoryEvent) {
    if (stringing) return onEventPress(e);
    setNotePopup(e.id);
  }

  const warnedNoWall = useRef(false);
  const onNoteMoved = useCallback(
    (e: StoryEvent, x: number, y: number) => {
      if (!wallSupported) {
        if (!warnedNoWall.current) {
          warnedNoWall.current = true;
          Alert.alert(
            'Not kept yet',
            'To keep notes where you drop them, paste supabase/migrations/20261011b_storyboard_wall.sql into the Supabase SQL editor once.',
          );
        }
        return;
      }
      void updateEvent(e.id, { x: Math.round(x), y: Math.round(y) });
    },
    [wallSupported, updateEvent],
  );

  const stringingThread = bookThreads.find((t) => t.id === stringing) ?? null;

  if (!supported) {
    return (
      <View style={[styles.screen, styles.centered]}>
        <Text style={styles.note}>
          The storyboard needs its tables: paste supabase/migrations/20260924_storyboard.sql into the
          Supabase SQL editor once, then come back.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <BookChips books={books} selected={book} onSelect={setBook} />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
        {bookThreads.map((t) => {
          const on = t.id === stringing;
          return (
            <Pressable
              key={t.id}
              onPress={() => setStringing(on ? null : t.id)}
              onLongPress={() => setThreadSheet({ id: t.id })}
              style={[styles.threadChip, { borderColor: on ? t.color : colors.borderDim }, on && { backgroundColor: withOpacity(t.color, 0.16) }]}
            >
              <View style={[styles.swatch, { backgroundColor: t.color }]} />
              <Text style={[styles.threadChipText, on && { color: colors.text }]} numberOfLines={1}>
                {t.name || 'Unnamed thread'}
              </Text>
            </Pressable>
          );
        })}
        <Pressable onPress={() => setThreadSheet({ id: null })} style={styles.addChip}>
          <Text style={styles.addChipText}>+ Thread</Text>
        </Pressable>
      </ScrollView>

      {/* The cast: whose colour a note wears. Project-wide, so it is the same on every book. */}
      {wallSupported ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
          {cast.map((c) => (
            <Pressable
              key={c.id}
              onPress={() => setFlashcard(c.id)}
              onLongPress={() => setCastSheet({ id: c.id })}
              style={[styles.castChip, { backgroundColor: c.color }]}
            >
              <Text style={styles.castChipText} numberOfLines={1}>
                {c.name || 'Unnamed'}
              </Text>
            </Pressable>
          ))}
          <Pressable onPress={() => setCastSheet({ id: null })} style={styles.addChip}>
            <Text style={styles.addChipText}>+ Character</Text>
          </Pressable>
        </ScrollView>
      ) : (
        <Text style={styles.wallNote}>
          Paste supabase/migrations/20261011b_storyboard_wall.sql once to drag notes, colour them by character and pin scenes.
        </Text>
      )}

      {stringingThread && (
        <View style={[styles.banner, { borderColor: stringingThread.color }]}>
          <View style={[styles.swatch, { backgroundColor: stringingThread.color }]} />
          <Text style={styles.bannerText} numberOfLines={2}>
            Stringing <Text style={{ color: colors.text }}>{stringingThread.name || 'this thread'}</Text> — tap notes to pin it to them, or tap again to unpin.
          </Text>
          <Pressable onPress={() => setStringing(null)} hitSlop={10}>
            <Text style={styles.bannerDone}>Done</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.views}>
        {(['wall', 'reel', 'arrange'] as const).map((v) => (
          <Pressable key={v} onPress={() => setView(v)} style={[styles.viewChip, view === v && styles.viewChipOn]} hitSlop={4}>
            <Text style={[styles.viewText, view === v && styles.viewTextOn]}>{v === 'wall' ? 'Wall' : v === 'reel' ? 'Reel' : 'Rearrange'}</Text>
          </Pressable>
        ))}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      {items.length === 0 ? (
        <View style={styles.centered}>
          {loading ? (
            <ActivityIndicator color={colors.gold} />
          ) : (
            <Text style={styles.empty}>
              {`Nothing pinned up for ${bookName(book)} yet. Each note is one beat of the plot: add them with +, or pin a scene from Scenes. Long-press a note to move it.`}
            </Text>
          )}
        </View>
      ) : view === 'reel' ? (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}>
          <SequenceReel
            events={items}
            cast={cast}
            threads={bookThreads}
            links={links}
            chapterLabel={chapterLabel}
            onOpen={onNoteOpen}
            onEdit={onEventPress}
          />
        </ScrollView>
      ) : !arranging ? (
        // Gesture-handler scroll views, so a note's long-press drag takes over from them cleanly.
        <GHScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}>
          <GHScrollView horizontal showsHorizontalScrollIndicator={false}>
            <EvidenceWall
              events={items}
              threads={bookThreads}
              links={links}
              cast={cast}
              minWidth={winWidth}
              minHeight={winHeight - 260}
              night={mode === 'night'}
              stringing={stringing}
              canMove
              chapterLabel={chapterLabel}
              onOpen={onNoteOpen}
              onEdit={onEventPress}
              onMoved={onNoteMoved}
            />
          </GHScrollView>
        </GHScrollView>
      ) : (
        <DropProvider key={`${book}:${listKey}`} ref={dropProviderRef}>
          <Animated.ScrollView
            ref={scrollViewRef}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            contentContainerStyle={{ height: contentHeight + insets.bottom + 100 }}
            onScrollEndDrag={handleScrollEnd}
            onMomentumScrollEnd={handleScrollEnd}
          >
            {items.map((item, index) => {
              const chapter = chapterLabel(item.chapter_id);
              const onThread = stringing ? links.some((k) => k.thread_id === stringing && k.event_id === item.id) : false;
              return (
                <SortableItem
                  key={item.id}
                  data={item}
                  {...getItemProps(item, index)}
                  onMove={handleMove}
                  onDrop={() => handleDrop(item.id)}
                >
                  <View style={styles.row}>
                    {laneWidth > 0 && (
                      <View style={[styles.lanes, { width: laneWidth * bookThreads.length }]}>
                        {lanes.map(({ thread, rows, first, last }) => (
                          <Lane
                            key={thread.id}
                            width={laneWidth}
                            color={thread.color}
                            up={first >= 0 && first < index && index <= last}
                            down={first >= 0 && first <= index && index < last}
                            dot={rows.has(index)}
                          />
                        ))}
                      </View>
                    )}
                    <SortableItem.Handle style={styles.handle}>
                      <Text style={styles.handleText}>⠿</Text>
                    </SortableItem.Handle>
                    <Pressable
                      style={[
                        styles.card,
                        stringingThread && { borderColor: onThread ? stringingThread.color : colors.borderDim },
                        onThread && stringingThread && { backgroundColor: withOpacity(stringingThread.color, 0.12) },
                      ]}
                      onPress={() => onEventPress(item)}
                    >
                      <View style={styles.cardHead}>
                        <Text style={styles.ordinal}>{index + 1}</Text>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                          {item.title || 'Untitled event'}
                        </Text>
                      </View>
                      {item.summary ? (
                        <Text style={styles.cardSummary} numberOfLines={chapter ? 1 : 2}>
                          {item.summary}
                        </Text>
                      ) : null}
                      {chapter ? (
                        <Text style={styles.cardChapter} numberOfLines={1}>
                          {chapter}
                        </Text>
                      ) : null}
                    </Pressable>
                  </View>
                </SortableItem>
              );
            })}
          </Animated.ScrollView>
        </DropProvider>
      )}

      {!stringing && (
        <Pressable style={[styles.newBtn, { bottom: insets.bottom + 24 }]} onPress={() => setEventSheet({ id: null })}>
          <Text style={styles.newBtnText}>+</Text>
        </Pressable>
      )}

      {eventSheet && user && (
        <EventSheet
          key={eventSheet.id ?? 'new'}
          event={eventSheet.id ? events.find((e) => e.id === eventSheet.id) ?? null : null}
          chapters={bookChapters}
          chapterLabel={chapterLabel}
          threads={bookThreads}
          links={links}
          cast={wallSupported ? cast : []}
          colors={colors}
          styles={styles}
          onClose={() => setEventSheet(null)}
          onOpenScene={(treatmentId) => {
            setEventSheet(null);
            navigation.navigate('Treatment', { projectId, treatmentId });
          }}
          onSave={async (draft) => {
            const res = eventSheet.id
              ? await updateEvent(eventSheet.id, { title: draft.title, summary: draft.summary, chapter_id: draft.chapterId, cast_id: draft.castId })
              : await addEvent({ projectId, userId: user.id, book, title: draft.title, summary: draft.summary, chapterId: draft.chapterId, castId: draft.castId });
            if (res.error) Alert.alert('Not saved', res.error);
            else setEventSheet(null);
          }}
          onToggleThread={(threadId) => {
            if (!eventSheet.id) return;
            void toggleLink({ projectId, userId: user.id, threadId, eventId: eventSheet.id }).then(({ error: err }) => {
              if (err) Alert.alert('Not saved', err);
            });
          }}
          onOpenChapter={(chapterId) => {
            setEventSheet(null);
            navigation.navigate('Editor', { chapterId });
          }}
          onStartChapter={async (e, draft) => {
            // An event becoming prose: a new chapter at the end of the book's last act, titled
            // after the event, its summary carried into the chapter's notes, and the event
            // pointed at it. Then straight into the Editor.
            const lastAct = bookChapters.reduce((m, c) => Math.max(m, c.act), 1);
            const { chapter, error: err } = await createChapter(projectId, book, lastAct, draft.title || e.title, {
              atEnd: true,
              notes: draft.summary,
            });
            if (err || !chapter) {
              Alert.alert('No chapter made', err ?? 'Unknown error');
              return;
            }
            // The chapter row has to reach the server before an event can point at it.
            await flush();
            const res = await updateEvent(e.id, { title: draft.title, summary: draft.summary, chapter_id: chapter.id });
            if (res.error) {
              Alert.alert(
                'Chapter made, link not saved',
                'The chapter exists but has not reached the server yet, so the event could not point at it. Link it from the event once you are back online.',
              );
            }
            setEventSheet(null);
            navigation.navigate('Editor', { chapterId: chapter.id });
          }}
          onDelete={(e) => {
            Alert.alert('Delete this event?', 'It goes to Trash and can be restored from there.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Delete',
                style: 'destructive',
                onPress: async () => {
                  // Sheet first: the list remounts when the event leaves it.
                  setEventSheet(null);
                  const threadIds = links.filter((k) => k.event_id === e.id).map((k) => k.thread_id);
                  const trashed = await trashStoryEvent(projectId, user.id, e, threadIds);
                  if (trashed.error) {
                    Alert.alert('Not deleted', trashed.error);
                    return;
                  }
                  const res = await removeEvent(e.id);
                  if (res.error) Alert.alert('Not deleted', res.error);
                },
              },
            ]);
          }}
        />
      )}

      {threadSheet && user && (
        <ThreadSheet
          key={threadSheet.id ?? 'new'}
          thread={threadSheet.id ? threads.find((t) => t.id === threadSheet.id) ?? null : null}
          colors={colors}
          styles={styles}
          onClose={() => setThreadSheet(null)}
          onSave={async (draft) => {
            if (threadSheet.id) {
              const res = await updateThread(threadSheet.id, draft.color ? { name: draft.name, color: draft.color } : { name: draft.name });
              if (res.error) Alert.alert('Not saved', res.error);
              else setThreadSheet(null);
              return;
            }
            const res = await addThread({ projectId, userId: user.id, book, name: draft.name });
            if (res.error || !res.thread) {
              Alert.alert('Not saved', res.error ?? 'Unknown error');
              return;
            }
            if (draft.color && draft.color !== res.thread.color) await updateThread(res.thread.id, { color: draft.color });
            setThreadSheet(null);
            // A new thread exists to be strung, so start stringing it.
            setStringing(res.thread.id);
          }}
          onDelete={(t) => {
            Alert.alert(`Remove "${t.name || 'this thread'}"?`, 'Its events stay where they are; only the thread through them goes.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Remove',
                style: 'destructive',
                onPress: async () => {
                  setThreadSheet(null);
                  if (stringing === t.id) setStringing(null);
                  const res = await removeThread(t.id);
                  if (res.error) Alert.alert('Not removed', res.error);
                },
              },
            ]);
          }}
        />
      )}
      {notePopup && (() => {
        const e = events.find((x) => x.id === notePopup);
        if (!e) return null;
        return (
          <FoggedSheet onClose={() => setNotePopup(null)}>
            <NotePopup
              key={e.id}
              event={e}
              cast={cast}
              charactersSupported={charactersSupported}
              number={items.findIndex((x) => x.id === e.id) + 1}
              colors={colors}
              onRename={(title) => void updateEvent(e.id, { title })}
              onToggleCharacter={(id) => {
                const now = e.character_ids ?? [];
                void updateEvent(e.id, { character_ids: now.includes(id) ? now.filter((x) => x !== id) : [...now, id] });
              }}
              onOpenCharacter={(id) => setFlashcard(id)}
              onOpenScene={
                e.treatment_id
                  ? () => {
                      setNotePopup(null);
                      navigation.navigate('Treatment', { projectId, treatmentId: e.treatment_id! });
                    }
                  : null
              }
              onOpenProse={
                e.chapter_id
                  ? () => {
                      setNotePopup(null);
                      navigation.navigate('Editor', { chapterId: e.chapter_id! });
                    }
                  : null
              }
              onEdit={() => {
                setNotePopup(null);
                onEventPress(e);
              }}
              onClose={() => setNotePopup(null)}
            />
          </FoggedSheet>
        );
      })()}

      {flashcard && (() => {
        const m = cast.find((c) => c.id === flashcard);
        if (!m) return null;
        return (
          <FoggedSheet onClose={() => setFlashcard(null)}>
            <CharacterCard
              member={m}
              onOpenCharacter={() => {
                setFlashcard(null);
                navigation.navigate('Character', { projectId, characterId: m.id });
              }}
            />
          </FoggedSheet>
        );
      })()}

      {castSheet && user && (
        <ThreadSheet<StoryCast>
          key={castSheet.id ?? 'new-cast'}
          kind="character"
          thread={castSheet.id ? cast.find((c) => c.id === castSheet.id) ?? null : null}
          colors={colors}
          styles={styles}
          onClose={() => setCastSheet(null)}
          onSave={async (draft) => {
            if (castSheet.id) {
              const res = await updateCast(castSheet.id, draft.color ? { name: draft.name, color: draft.color } : { name: draft.name });
              if (res.error) Alert.alert('Not saved', res.error);
              else setCastSheet(null);
              return;
            }
            const res = await addCast({ projectId, userId: user.id, name: draft.name });
            if (res.error || !res.member) {
              Alert.alert('Not saved', res.error ?? 'Unknown error');
              return;
            }
            if (draft.color && draft.color !== res.member.color) await updateCast(res.member.id, { color: draft.color });
            setCastSheet(null);
          }}
          onDelete={(c) => {
            Alert.alert(`Set "${c.name || 'this character'}" aside?`, 'Their notes stay on the wall and show plain until they are back. Nothing about them is lost; restore them from Characters → Set aside.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Set aside',
                onPress: async () => {
                  setCastSheet(null);
                  const res = await setAsideCast((c as StoryCast).id);
                  if (res.error) Alert.alert('Not set aside', res.error);
                },
              },
            ]);
          }}
        />
      )}
    </View>
  );
}

function Lane({ width, color, up, down, dot }: { width: number; color: string; up: boolean; down: boolean; dot: boolean }) {
  const line = { position: 'absolute' as const, left: width / 2 - 1, width: 2, backgroundColor: color, opacity: 0.8 };
  const size = Math.min(DOT, width - 2);
  return (
    <View style={{ width, height: ITEM_HEIGHT }}>
      {up && <View style={[line, { top: 0, height: ITEM_HEIGHT / 2 }]} />}
      {down && <View style={[line, { top: ITEM_HEIGHT / 2, height: ITEM_HEIGHT / 2 }]} />}
      {dot && (
        <View
          style={{
            position: 'absolute',
            top: ITEM_HEIGHT / 2 - size / 2,
            left: width / 2 - size / 2,
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
          }}
        />
      )}
    </View>
  );
}

type Styles = ReturnType<typeof makeStyles>;

function EventSheet({
  event,
  chapters,
  chapterLabel,
  threads,
  links,
  cast,
  colors,
  styles,
  onClose,
  onSave,
  onToggleThread,
  onOpenChapter,
  onOpenScene,
  onStartChapter,
  onDelete,
}: {
  event: StoryEvent | null;
  chapters: { id: string; title: string }[];
  chapterLabel: (id: string | null) => string | null;
  threads: StoryThread[];
  links: { thread_id: string; event_id: string }[];
  cast: StoryCast[];
  colors: ThemeColors;
  styles: Styles;
  onClose: () => void;
  onOpenScene: (treatmentId: string) => void;
  onSave: (draft: { title: string; summary: string; chapterId: string | null; castId: string | null }) => void;
  onToggleThread: (threadId: string) => void;
  onOpenChapter: (chapterId: string) => void;
  onStartChapter: (event: StoryEvent, draft: { title: string; summary: string }) => void;
  onDelete: (event: StoryEvent) => void;
}) {
  const [title, setTitle] = useState(event?.title ?? '');
  const [summary, setSummary] = useState(event?.summary ?? '');
  const [chapterId, setChapterId] = useState<string | null>(event?.chapter_id ?? null);
  const [castId, setCastId] = useState<string | null>(event?.cast_id ?? null);

  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetContent} keyboardShouldPersistTaps="handled">
        <Text style={styles.sheetLabel}>{event ? 'EVENT' : 'NEW EVENT'}</Text>
        <TextInput
          style={styles.titleInput}
          value={title}
          onChangeText={setTitle}
          placeholder="What happens"
          placeholderTextColor={colors.textFaint}
          autoFocus={!event}
        />
        <TextInput
          style={styles.summaryInput}
          value={summary}
          onChangeText={setSummary}
          multiline
          placeholder="More, if it needs it…"
          placeholderTextColor={colors.textFaint}
        />

        {cast.length > 0 && (
          <>
            <Text style={styles.sheetLabel}>WHOSE BEAT</Text>
            <View style={styles.wrapChips}>
              <Pressable onPress={() => setCastId(null)} style={[styles.castChip, { backgroundColor: NOTE_DEFAULT }, castId === null && styles.castChipOn]}>
                <Text style={styles.castChipText}>no one in particular</Text>
              </Pressable>
              {cast.map((c) => (
                <Pressable key={c.id} onPress={() => setCastId(c.id)} style={[styles.castChip, { backgroundColor: c.color }, castId === c.id && styles.castChipOn]}>
                  <Text style={styles.castChipText}>{c.name || 'Unnamed'}</Text>
                </Pressable>
              ))}
            </View>
          </>
        )}

        <Text style={styles.sheetLabel}>BECAME</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroller} contentContainerStyle={styles.chips}>
          <Pressable onPress={() => setChapterId(null)} style={[styles.chip, chapterId === null && styles.chipOn]}>
            <Text style={[styles.chipText, chapterId === null && styles.chipTextOn]}>no chapter yet</Text>
          </Pressable>
          {chapters.map((c) => (
            <Pressable key={c.id} onPress={() => setChapterId(c.id)} style={[styles.chip, chapterId === c.id && styles.chipOn]}>
              <Text style={[styles.chipText, chapterId === c.id && styles.chipTextOn]} numberOfLines={1}>
                {chapterLabel(c.id) ?? c.title}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {event && threads.length > 0 && (
          <>
            <Text style={styles.sheetLabel}>THREADS</Text>
            <View style={styles.wrapChips}>
              {threads.map((t) => {
                const on = links.some((k) => k.thread_id === t.id && k.event_id === event.id);
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => onToggleThread(t.id)}
                    style={[styles.threadChip, { borderColor: on ? t.color : colors.borderDim }, on && { backgroundColor: withOpacity(t.color, 0.16) }]}
                  >
                    <View style={[styles.swatch, { backgroundColor: t.color }]} />
                    <Text style={[styles.threadChipText, on && { color: colors.text }]} numberOfLines={1}>
                      {t.name || 'Unnamed thread'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        <View style={styles.actions}>
          {event && (
            <Pressable onPress={() => onDelete(event)} hitSlop={8}>
              <Text style={styles.danger}>Delete</Text>
            </Pressable>
          )}
          {event?.treatment_id && (
            <Pressable onPress={() => onOpenScene(event.treatment_id!)} hitSlop={8}>
              <Text style={styles.link}>Full scene</Text>
            </Pressable>
          )}
          {event?.chapter_id ? (
            <Pressable onPress={() => onOpenChapter(event.chapter_id!)} hitSlop={8}>
              <Text style={styles.link}>Open chapter</Text>
            </Pressable>
          ) : event && !chapterId ? (
            <Pressable onPress={() => onStartChapter(event, { title: title.trim(), summary: summary.trim() })} hitSlop={8}>
              <Text style={styles.link}>Start this chapter</Text>
            </Pressable>
          ) : null}
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={8}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
          <Pressable onPress={() => onSave({ title: title.trim(), summary: summary.trim(), chapterId, castId })} hitSlop={8}>
            <Text style={styles.confirm}>Save</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

// Names a thread or a character: both are a name and a colour. `kind` picks the palette and
// the words.
function ThreadSheet<T extends { name: string; color: string }>({
  thread,
  kind = 'thread',
  colors,
  styles,
  onClose,
  onSave,
  onDelete,
}: {
  thread: T | null;
  kind?: 'thread' | 'character';
  colors: ThemeColors;
  styles: Styles;
  onClose: () => void;
  onSave: (draft: { name: string; color: string | null }) => void;
  onDelete: (thread: T) => void;
}) {
  const palette = kind === 'character' ? CAST_COLORS : THREAD_COLORS;
  const [name, setName] = useState(thread?.name ?? '');
  const [color, setColor] = useState(thread?.color ?? palette[0]);
  // A new thread takes the store's next unused colour unless one is picked here.
  const [picked, setPicked] = useState(!!thread);

  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={[styles.sheet, styles.sheetContent]}>
        <Text style={styles.sheetLabel}>
          {kind === 'character' ? (thread ? 'CHARACTER' : 'NEW CHARACTER') : thread ? 'THREAD' : 'NEW THREAD'}
        </Text>
        <TextInput
          style={styles.titleInput}
          value={name}
          onChangeText={setName}
          placeholder={kind === 'character' ? 'Who — their notes take this colour' : 'A subplot, an arc, a mystery…'}
          placeholderTextColor={colors.textFaint}
          autoFocus={!thread}
        />
        <View style={styles.swatches}>
          {palette.map((c) => (
            <Pressable
              key={c}
              onPress={() => {
                setColor(c);
                setPicked(true);
              }}
              style={[styles.bigSwatch, { backgroundColor: c }, picked && c === color && { borderColor: colors.text }]}
            />
          ))}
        </View>
        <View style={styles.actions}>
          {thread && (
            <Pressable onPress={() => onDelete(thread)} hitSlop={8}>
              <Text style={styles.danger}>{kind === 'character' ? 'Remove character' : 'Remove thread'}</Text>
            </Pressable>
          )}
          <View style={{ flex: 1 }} />
          <Pressable onPress={onClose} hitSlop={8}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
          <Pressable
            onPress={() => onSave({ name: name.trim(), color: picked ? color : null })}
            hitSlop={8}
          >
            <Text style={styles.confirm}>{thread || kind === 'character' ? 'Save' : 'Start stringing'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// A note, opened: its heading (edited in place), its summary, and the characters in its scene --
// each a chip in their colour; tap one to put them in or take them out, hold one for their
// flashcard. Shown over fogged glass.
function NotePopup({
  event,
  cast,
  charactersSupported,
  number,
  colors,
  onRename,
  onToggleCharacter,
  onOpenCharacter,
  onOpenScene,
  onOpenProse,
  onEdit,
  onClose,
}: {
  event: StoryEvent;
  cast: StoryCast[];
  charactersSupported: boolean;
  number: number;
  colors: ThemeColors;
  onRename: (title: string) => void;
  onToggleCharacter: (id: string) => void;
  onOpenCharacter: (id: string) => void;
  onOpenScene: (() => void) | null;
  /** The chapter this note became, if it has one -- the storyboard's link onward to prose. */
  onOpenProse: (() => void) | null;
  onEdit: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(event.title);
  const involved = event.character_ids ?? [];
  const tint = cast.find((c) => c.id === event.cast_id)?.color ?? NOTE_DEFAULT;
  const save = () => {
    if (title.trim() !== event.title) onRename(title.trim());
  };
  return (
    <View style={[popup.card, { backgroundColor: tint }]}>
      <Text style={popup.number}>{`#${number}`}</Text>
      <TextInput
        style={popup.title}
        value={title}
        onChangeText={setTitle}
        onEndEditing={save}
        onBlur={save}
        multiline
        placeholder="Heading"
        placeholderTextColor="#8a7458"
      />
      <ScrollView style={popup.summaryScroll}>
        <Text style={popup.summary}>{event.summary || 'No summary yet.'}</Text>
      </ScrollView>

      <Text style={popup.label}>In this scene</Text>
      {cast.length === 0 ? (
        <Text style={popup.faint}>Add characters with + Character, then mark who is here.</Text>
      ) : !charactersSupported ? (
        <Text style={popup.faint}>Paste supabase/migrations/20261011c_characters.sql once to mark who is in each scene.</Text>
      ) : (
        <View style={popup.chips}>
          {cast.map((c) => {
            const on = involved.includes(c.id);
            return (
              <Pressable
                key={c.id}
                onPress={() => charactersSupported && onToggleCharacter(c.id)}
                onLongPress={() => onOpenCharacter(c.id)}
                style={[popup.chip, { backgroundColor: on ? c.color : 'rgba(255,255,255,0.35)', borderColor: on ? '#2a2119' : 'rgba(42,33,25,0.25)' }]}
              >
                <Text style={[popup.chipText, !on && { opacity: 0.55 }]}>{`${on ? '✓ ' : ''}${c.name || 'Unnamed'}`}</Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <View style={popup.actions}>
        {onOpenScene ? (
          <Pressable onPress={onOpenScene} hitSlop={8}>
            <Text style={popup.action}>Read the scene</Text>
          </Pressable>
        ) : null}
        {onOpenProse ? (
          <Pressable onPress={onOpenProse} hitSlop={8}>
            <Text style={popup.action}>Read the prose</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={onEdit} hitSlop={8}>
          <Text style={popup.action}>Edit note</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => {
            save();
            onClose();
          }}
          hitSlop={8}
        >
          <Text style={popup.done}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}

const popup = StyleSheet.create({
  card: {
    width: '100%',
    maxWidth: 400,
    maxHeight: '86%',
    borderRadius: 4,
    padding: 18,
    paddingTop: 22,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 14,
  },
  number: { position: 'absolute', top: 8, right: 12, color: '#7a6248', fontFamily: FONTS.hand, fontSize: 17, paddingRight: 4 },
  title: { color: '#2a2119', fontFamily: FONTS.handBold, fontSize: 30, lineHeight: 34, paddingVertical: 2, paddingRight: 6 },
  summaryScroll: { maxHeight: 240, marginTop: 6 },
  summary: { color: '#3d3226', fontFamily: FONTS.handBody, fontSize: 17.5, lineHeight: 24, paddingRight: 4 },
  label: { color: '#7a6248', fontFamily: FONTS.hand, fontSize: 18, marginTop: 14, marginBottom: 6, paddingRight: 4 },
  faint: { color: '#7a6248', fontFamily: FONTS.handBody, fontSize: 14, paddingRight: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: 3, borderWidth: 1.5 },
  chipText: { color: '#2a2119', fontFamily: FONTS.hand, fontSize: 18, paddingRight: 3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 20, rowGap: 10, marginTop: 18 },
  action: { color: '#6b4a1e', fontFamily: FONTS.hand, fontSize: 20, paddingRight: 4 },
  done: { color: '#2a2119', fontFamily: FONTS.handBold, fontSize: 22, paddingRight: 4 },
});

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 },
    note: { color: colors.error, fontFamily: FONTS.body, fontSize: 13, lineHeight: 20, textAlign: 'center' },
    error: { color: colors.error, fontFamily: FONTS.body, fontSize: 12, paddingHorizontal: 16, paddingBottom: 4 },
    empty: {
      color: colors.textFaint,
      fontFamily: FONTS.literaryItalic,
      fontStyle: 'italic',
      fontSize: 14,
      lineHeight: 22,
      textAlign: 'center',
    },
    // flexGrow 0: a horizontal ScrollView in a column otherwise takes the flex space (§36.3).
    strip: { flexGrow: 0 },
    stripContent: { gap: 8, paddingHorizontal: 14, paddingVertical: 8, alignItems: 'center' },
    threadChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 12,
      borderWidth: 1,
      maxWidth: 180,
    },
    threadChipText: { color: colors.textDim, fontFamily: FONTS.hand, fontSize: 18 , paddingRight: 4 },
    castChip: { paddingHorizontal: 11, paddingVertical: 4, borderRadius: 3, maxWidth: 170, borderWidth: 2, borderColor: 'transparent' },
    castChipOn: { borderColor: colors.gold },
    castChipText: { color: '#2a2119', fontFamily: FONTS.hand, fontSize: 18 , paddingRight: 4 },
    wallNote: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 12, lineHeight: 17, paddingHorizontal: 16, paddingBottom: 6 },
    headerRight: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    views: { flexDirection: 'row', gap: 6, paddingHorizontal: 14, paddingVertical: 6 },
    viewChip: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 14, borderWidth: 1, borderColor: colors.borderDim },
    viewChipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.14) },
    viewText: { color: colors.textDim, fontFamily: FONTS.hand, fontSize: 17 },
    viewTextOn: { color: colors.gold },
    swatch: { width: 10, height: 10, borderRadius: 5 },
    addChip: { paddingHorizontal: 10, paddingVertical: 5 },
    addChipText: { color: colors.gold, fontFamily: FONTS.hand, fontSize: 18 , paddingRight: 4 },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 14,
      marginBottom: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderWidth: 1,
      borderRadius: 10,
      backgroundColor: colors.panel,
    },
    bannerText: { flex: 1, color: colors.textDim, fontFamily: FONTS.body, fontSize: 13, lineHeight: 18 },
    bannerDone: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    row: { flexDirection: 'row', alignItems: 'center', height: ITEM_HEIGHT, paddingLeft: 10, paddingRight: 14 },
    lanes: { flexDirection: 'row', height: ITEM_HEIGHT },
    handle: { paddingHorizontal: 6, paddingVertical: 10 },
    handleText: { color: colors.textFaint, fontSize: 17 },
    card: {
      flex: 1,
      minWidth: 0,
      height: ITEM_HEIGHT - 12,
      justifyContent: 'center',
      paddingHorizontal: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.borderDim,
      backgroundColor: colors.panel,
    },
    cardHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    ordinal: { color: colors.gold, fontFamily: FONTS.mono, fontSize: 11 },
    cardTitle: { flex: 1, color: colors.text, fontFamily: FONTS.handBold, fontSize: 21, paddingRight: 4 },
    cardSummary: { color: colors.textDim, fontFamily: FONTS.handBody, fontSize: 14, lineHeight: 18, marginTop: 2, paddingRight: 4 },
    cardChapter: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 10.5, marginTop: 3 },
    newBtn: {
      position: 'absolute',
      right: 24,
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: colors.gold,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOpacity: 0.4,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
      elevation: 6,
    },
    newBtnText: { color: '#2b1a05', fontSize: 28, lineHeight: 32 },
    // Anchored to the top so the keyboard, which rises from the bottom, never covers it.
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', paddingTop: 12, paddingHorizontal: 12 },
    sheet: {
      flexGrow: 0,
      maxHeight: '75%',
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
    },
    sheetContent: { padding: 16, gap: 8 },
    sheetLabel: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 10.5, letterSpacing: 2, marginTop: 4 },
    titleInput: {
      color: colors.text,
      fontFamily: FONTS.handBold,
      fontSize: 26,
      paddingVertical: 6,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderDim,
    },
    summaryInput: {
      color: colors.text,
      fontFamily: FONTS.handBody,
      fontSize: 17,
      lineHeight: 22,
      minHeight: 70,
      textAlignVertical: 'top',
      padding: 0,
    },
    chipScroller: { flexGrow: 0 },
    chips: { gap: 6, paddingVertical: 4, alignItems: 'center' },
    wrapChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: colors.borderDim, maxWidth: 220 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.1) },
    chipText: { color: colors.textDim, fontFamily: FONTS.body, fontSize: 12 },
    chipTextOn: { color: colors.gold },
    swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingVertical: 6 },
    bigSwatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: 'transparent' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 18, marginTop: 10 },
    cancel: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 14 },
    confirm: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    link: { color: colors.gold, fontFamily: FONTS.body, fontSize: 13 },
    danger: { color: colors.error, fontFamily: FONTS.body, fontSize: 13 },
  });
}
