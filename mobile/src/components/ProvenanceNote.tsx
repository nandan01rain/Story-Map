import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { NOT_KEPT, type TargetType, provenanceKey, typedShare, useProvenanceStore, viewOf } from '../lib/provenance';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

// Where the text came from (Stage 7, handoff §63), under a chapter or a scene while it is written.
// A large paste shows a note at once -- marked as an assistant's words, or "pasted, source
// unknown" -- and the line below gives the writer's typed share, with the marks behind a tap.
// It shows nothing at all until something has been typed or pasted: a record, never a nag.

const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

export function ProvenanceNote({ type, id, content }: { type: TargetType; id: string; content: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const state = useProvenanceStore();
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => { void useProvenanceStore.getState().load(type, id); }, [type, id]);
  const last = state.lastMark && state.lastMark.key === provenanceKey(type, id) ? state.lastMark : null;
  const fresh = !!last && Date.now() - last.shownAt < 12_000;
  useEffect(() => {
    if (!fresh) return;
    const t = setTimeout(() => tick((n) => n + 1), 12_000);
    return () => clearTimeout(t);
  }, [fresh, last?.shownAt]);

  const p = viewOf(state, type, id);
  const share = typedShare(p);
  const added = p.typed + p.pasted + p.ai_pasted + p.polished;
  if (share === null && !p.marks.length && !fresh) return null;

  return (
    <View style={styles.wrap}>
      {fresh && last && (
        <View style={[styles.banner, last.mark.kind === 'ai_text' && styles.bannerAi]}>
          <Text style={styles.bannerText}>
            {last.mark.kind === 'ai_text'
              ? `Pasted ${last.mark.chars} characters — this matches an assistant reply${last.mark.matched_at ? ` from ${day(last.mark.matched_at)}` : ''}. Marked as assistant text.`
              : `Pasted ${last.mark.chars} characters — pasted, source unknown. Marked.`}
            {last.kept ? '' : `\n${NOT_KEPT}`}
          </Text>
        </View>
      )}
      <Pressable onPress={() => setOpen(!open)} hitSlop={6}>
        <Text style={styles.line}>
          {share !== null ? `Typed by you: ${Math.round(share * 100)}% of ${added.toLocaleString()} characters added` : 'Nothing typed here yet'}
          {p.created_at ? ` since ${day(p.created_at)}` : ''}
          {p.marks.length ? ` · ${p.marks.length} marked ${p.marks.length === 1 ? 'paste' : 'pastes'}` : ''} {open ? '▾' : '▸'}
        </Text>
      </Pressable>
      {open && (
        <View style={styles.list}>
          <Text style={styles.small}>
            Typed {p.typed.toLocaleString()} · pasted, source unknown {p.pasted.toLocaleString()} · pasted from an assistant {p.ai_pasted.toLocaleString()} · changed by an accepted edit {p.polished.toLocaleString()} (characters). Retyping cannot be told from typing.
          </Text>
          {p.marks.map((m, i) => (
            <View key={i} style={styles.mark}>
              <Text style={[styles.markHead, m.kind === 'ai_text' && styles.markAi]}>
                {m.kind === 'ai_text' ? 'Assistant text' : 'Pasted, source unknown'} · {day(m.at)} · {m.chars} characters
                {content.includes(m.text) ? '' : ' · no longer in the text as pasted'}
              </Text>
              <Text style={styles.excerpt} numberOfLines={2}>{m.text}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrap: { gap: 6, paddingVertical: 4 },
    banner: { borderRadius: 8, borderWidth: 1, borderColor: colors.borderDim, backgroundColor: withOpacity(colors.gold, 0.08), padding: 10 },
    bannerAi: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.16) },
    bannerText: { color: colors.text, fontFamily: FONTS.body, fontSize: 13.5, lineHeight: 19 },
    line: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 12.5 },
    list: { gap: 8 },
    small: { color: colors.textFaint, fontSize: 12, lineHeight: 17 },
    mark: { borderLeftWidth: 2, borderLeftColor: colors.borderDim, paddingLeft: 8 },
    markHead: { color: colors.textDim, fontFamily: FONTS.bodySemiBold, fontSize: 12.5 },
    markAi: { color: colors.gold },
    excerpt: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 12.5, fontStyle: 'italic' },
  });
}
