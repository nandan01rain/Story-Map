import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { type StoryCast, type StoryEvent, type StoryLink, type StoryThread } from '../store/storyboardStore';
import { FONTS } from '../theme';
import { CharacterPicture } from './CharacterCard';

// THE REEL (2026-12-08), after the classroom sequencing sheet ("My Movie Reel"): one book's notes
// in order along a strip of film, each frame illustrated, each with its own card beneath saying
// what happens. The same notes as the wall, read the other way: not where they hang but in what
// order they come. A frame's picture is the first of its characters who has one; a frame with
// none shows its number in its character's colour. The threads it carries are pegs on the film.
// Tap a frame or its card to open the note; hold to edit it. Twin of studio.html's drawReel().

const CELL = 176;
const WIN_H = 124;
const FILM = '#2f2116';

export default function SequenceReel({
  events,
  cast,
  threads,
  links,
  chapterLabel,
  onOpen,
  onEdit,
}: {
  events: StoryEvent[];
  cast: StoryCast[];
  threads: StoryThread[];
  links: StoryLink[];
  chapterLabel: (id: string | null) => string | null;
  onOpen: (e: StoryEvent) => void;
  onEdit: (e: StoryEvent) => void;
}) {
  const castOf = new Map(cast.map((c) => [c.id, c]));
  const peopleOf = (e: StoryEvent) =>
    [...new Set([...(e.character_ids ?? []), ...(e.cast_id ? [e.cast_id] : [])])].map((id) => castOf.get(id)).filter((c): c is StoryCast => !!c);
  const threadsOf = (e: StoryEvent) =>
    links.filter((k) => k.event_id === e.id).map((k) => threads.find((t) => t.id === k.thread_id)).filter((t): t is StoryThread => !!t);
  const holes = Array.from({ length: 9 }, (_, i) => i);

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.reel}>
      {events.map((e, i) => {
        const people = peopleOf(e);
        const face = people.find((c) => c.image_path) ?? null;
        const lead = castOf.get(e.cast_id ?? '') ?? people[0] ?? null;
        const ch = chapterLabel(e.chapter_id);
        return (
          <View key={e.id} style={styles.cell}>
            <Pressable onPress={() => onOpen(e)} onLongPress={() => onEdit(e)} delayLongPress={450}>
              <View style={[styles.film, i === 0 && styles.filmFirst, i === events.length - 1 && styles.filmLast]}>
                <View style={styles.holes}>{holes.map((h) => <View key={h} style={styles.hole} />)}</View>
                <View style={styles.window}>
                  {face ? (
                    <CharacterPicture member={face} size={CELL - 20} height={WIN_H} radius={2} />
                  ) : (
                    <View style={[styles.blank, { backgroundColor: lead?.color ?? '#efe2c2' }]}>
                      <Text style={styles.blankNo}>{i + 1}</Text>
                    </View>
                  )}
                  <View style={styles.pegs}>
                    {threadsOf(e).map((t) => <View key={t.id} style={[styles.peg, { backgroundColor: t.color }]} />)}
                  </View>
                  <Text style={styles.no}>{String(i + 1).padStart(2, '0')}</Text>
                </View>
                <View style={styles.holes}>{holes.map((h) => <View key={h} style={styles.hole} />)}</View>
              </View>
            </Pressable>
            <Pressable onPress={() => onOpen(e)} onLongPress={() => onEdit(e)} delayLongPress={450} style={styles.card}>
              <Text style={styles.title} numberOfLines={2}>{e.title || 'Untitled'}</Text>
              {people.length > 0 && <Text style={styles.who} numberOfLines={1}>{people.map((c) => c.name).join(', ')}</Text>}
              <Text style={styles.summary} numberOfLines={7}>{e.summary || ' '}</Text>
              {ch && <Text style={styles.ch} numberOfLines={1}>→ {ch}</Text>}
            </Pressable>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  reel: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 30 },
  cell: { width: CELL },
  // The film runs unbroken from frame to frame; only its two ends are rounded.
  film: { backgroundColor: FILM, paddingVertical: 4, paddingHorizontal: 0 },
  filmFirst: { borderTopLeftRadius: 6, borderBottomLeftRadius: 6 },
  filmLast: { borderTopRightRadius: 6, borderBottomRightRadius: 6 },
  holes: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 4 },
  hole: { width: 9, height: 7, borderRadius: 2, backgroundColor: 'rgba(242,227,191,0.8)' },
  window: { marginVertical: 5, marginHorizontal: 10, height: WIN_H, borderRadius: 2, overflow: 'hidden', backgroundColor: '#f4e6c3' },
  blank: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  blankNo: { fontFamily: FONTS.handBold, fontSize: 64, color: 'rgba(43,33,24,0.55)' },
  pegs: { position: 'absolute', top: 5, left: 6, flexDirection: 'row', gap: 4 },
  peg: { width: 10, height: 10, borderRadius: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.8)' },
  no: { position: 'absolute', bottom: 3, right: 6, fontFamily: FONTS.mono, fontSize: 10, color: '#fff', textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 3 },
  // Its card beneath: lined, written in the hand.
  card: { marginTop: 10, marginHorizontal: 6, minHeight: 170, backgroundColor: '#fbf6ea', borderWidth: 1, borderColor: '#5a4632', borderRadius: 3, paddingHorizontal: 9, paddingVertical: 8 },
  title: { fontFamily: FONTS.handBold, fontSize: 19, lineHeight: 20, color: '#2b2118' },
  who: { fontFamily: FONTS.handBody, fontSize: 13, color: '#8a6420', marginTop: 2 },
  summary: { fontFamily: FONTS.handBody, fontSize: 14.5, lineHeight: 19, color: '#1f3a5f', marginTop: 4 },
  ch: { fontFamily: FONTS.handBold, fontSize: 14, color: '#a3271b', marginTop: 6 },
});
