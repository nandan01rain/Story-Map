import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { type About, type Asked, type IntentNote, KEEPS, PURPOSE, loadIntent, noteWhen, saveIntent, shouldAsk } from '../lib/arcRecord';
import { supabase } from '../lib/supabase';
import { FONTS, type ThemeColors, useTheme } from '../theme';

// What a scene or an arc is for, in the writer's words (impact build R5). Asked once: an answer, or "Not now", and it
// is never asked again here; the writer can always add more. If something they said before still stands, they say
// which is current, and nothing is saved until they do. The web's version is drawPurpose() in studio.html.
export default function Purpose({ projectId, branch, about, id, quiet }: { projectId: string; branch: string | null; about: About; id: string; quiet?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [notes, setNotes] = useState<IntentNote[] | null>(null);
  const [text, setText] = useState('');
  const [writing, setWriting] = useState(false);
  const [older, setOlder] = useState(false);
  const [ask, setAsk] = useState<Asked | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await loadIntent(supabase, projectId, branch, about, id);
    if (r.error) setError(r.error); else setNotes(r.notes);
  }, [projectId, branch, about, id]);
  useEffect(() => { void load(); }, [load]);

  async function save(words: string, keep: 'new' | 'old' | 'both' | null = null) {
    setBusy(true);
    const r = await saveIntent(supabase, projectId, branch, about, id, words, keep);
    setError(r.error ?? '');
    setAsk(r.ask);
    if (!r.error && !r.ask) { setText(''); setWriting(false); await load(); }
    setBusy(false);
  }

  // On a scene it is an extra: if it cannot be loaded there, the scene's own screen is not troubled with it.
  if (!notes) return error && !quiet ? <Text style={styles.error}>{error}</Text> : null;
  const now = notes.filter((n) => n.status === 'current'), was = notes.filter((n) => n.status === 'superseded');
  const asking = shouldAsk(notes), open = asking || writing;
  return (
    <View style={styles.box}>
      <Text style={styles.h}>{PURPOSE}</Text>
      {!ask && now.map((n) => <View key={n.id}><Text style={styles.said}>{n.text}</Text><Text style={styles.small}>{noteWhen(n)}</Text></View>)}
      {open && !ask && (
        <>
          <TextInput style={styles.input} multiline value={text} onChangeText={setText} placeholder="In your own words" placeholderTextColor={colors.textFaint} accessibilityLabel={PURPOSE} />
          <View style={styles.acts}>
            <Chip label={busy ? 'Saving…' : 'Save'} disabled={busy || !text.trim()} onPress={() => void save(text)} styles={styles} />
            <Chip label={asking ? 'Not now' : 'Cancel'} disabled={busy} onPress={() => (asking ? void save('') : (setWriting(false), setText('')))} styles={styles} />
          </View>
          {asking && <Text style={styles.small}>Asked once. You can add it whenever you like.</Text>}
        </>
      )}
      {ask && (
        <>
          <Text style={styles.line}>You said this before, and it still stands:</Text>
          {ask.map((a) => <Text key={a.id} style={styles.said}>“{a.text}”</Text>)}
          <Text style={styles.line}>Now you say: “{text.trim()}”. Which is current?</Text>
          <View style={styles.acts}>
            {KEEPS.map(([k, l]) => <Chip key={k} label={l} disabled={busy} onPress={() => void save(text, k)} styles={styles} />)}
            <Chip label="Cancel" disabled={busy} onPress={() => setAsk(null)} styles={styles} />
          </View>
        </>
      )}
      {!open && <Pressable onPress={() => setWriting(true)} hitSlop={8}><Text style={styles.link}>{now.length ? 'Say more, or something new' : 'Say what it is for'}</Text></Pressable>}
      {was.length > 0 && <Pressable onPress={() => setOlder(!older)} hitSlop={8}><Text style={styles.link}>What you said before: {was.length} {older ? '▴' : '▾'}</Text></Pressable>}
      {older && was.map((n) => <View key={n.id}><Text style={[styles.said, { color: colors.textDim }]}>{n.text}</Text><Text style={styles.small}>{noteWhen(n)}</Text></View>)}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function Chip({ label, onPress, disabled, styles }: { label: string; onPress: () => void; disabled?: boolean; styles: ReturnType<typeof makeStyles> }) {
  return <Pressable style={[styles.chip, disabled && { opacity: 0.45 }]} disabled={disabled} onPress={onPress} accessibilityRole="button"><Text style={styles.chipText}>{label}</Text></Pressable>;
}
function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    box: { borderWidth: 1, borderColor: colors.borderDim, borderRadius: 10, padding: 13, marginTop: 12, backgroundColor: colors.panel, gap: 6 },
    h: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 14.5 },
    said: { color: colors.text, fontFamily: FONTS.literary, fontSize: 15.5, lineHeight: 22 },
    line: { color: colors.text, fontSize: 14, lineHeight: 20 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, minHeight: 60, textAlignVertical: 'top', color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    acts: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
    chip: { borderWidth: 1, borderColor: colors.gold, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 7 },
    chipText: { color: colors.gold, fontSize: 13 },
    link: { color: colors.gold, fontSize: 13.5, paddingVertical: 3 },
    error: { color: colors.error, fontSize: 13, lineHeight: 19 },
  });
}
