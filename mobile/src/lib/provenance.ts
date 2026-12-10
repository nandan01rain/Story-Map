// Provenance: where the text came from (Stage 7, handoff §63). A record to help the writer keep his
// own rule -- it may fix, never add -- not a lock: nothing here blocks typing or pasting, and
// retyping an assistant's words cannot be told from typing.
//
// Per chapter and per scene it counts characters typed, pasted, pasted from an assistant reply, and
// changed by an accepted polish edit, and keeps every large paste as a mark. On the phone a paste is
// recognised by size alone (a TextInput reports the new text, not how it arrived): one change that
// inserts PASTE_THRESHOLD characters or more is a paste. So a small paste counts as typing, and
// dictation that drops in a long sentence counts as a paste of unknown source.
//
// The pure parts (insertedText, matchPaste) are tested in supabase/tests/stage7_authorship.ts.

import { create } from 'zustand';
import { supabase } from './supabase';

export * from './provenanceRules';
import { type Mark, type Output, type Provenance, type TargetType, PASTE_THRESHOLD, RECENT_DAYS, insertedText, markFor } from './provenanceRules';

const key = (type: TargetType, id: string) => `${type}:${id}`;
const EMPTY: Provenance = { typed: 0, pasted: 0, ai_pasted: 0, polished: 0, marks: [] };
type Pending = Provenance & { projectId: string; type: TargetType; id: string };

type State = {
  rows: Record<string, Provenance>;
  pending: Record<string, Pending>;
  /** False once the database has said the record does not exist (20261212 unrun). */
  supported: boolean;
  /** The last large paste, for the note shown where it happened. */
  lastMark: { key: string; mark: Mark; kept: boolean; shownAt: number } | null;
  outputs: { projectId: string; fetchedAt: number; list: Output[] } | null;
  load: (type: TargetType, id: string) => Promise<void>;
  /** Call from onChangeText with the text before and after. */
  recordChange: (projectId: string, type: TargetType, id: string, prev: string, next: string) => void;
  recordPaste: (projectId: string, type: TargetType, id: string, text: string) => Promise<Mark>;
  recordPolish: (projectId: string, type: TargetType, id: string, chars: number) => void;
  flush: () => Promise<void>;
};

let timer: ReturnType<typeof setTimeout> | null = null;
const missing = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202' || e.code === '42883' || /text_provenance|add_provenance|assistant_output_hashes/.test(e.message ?? ''));

export const useProvenanceStore = create<State>((set, get) => {
  const pend = (projectId: string, type: TargetType, id: string, add: Partial<Provenance>) => {
    const k = key(type, id);
    const p = get().pending[k] ?? { ...EMPTY, marks: [], projectId, type, id };
    const next: Pending = {
      ...p,
      typed: p.typed + (add.typed ?? 0),
      pasted: p.pasted + (add.pasted ?? 0),
      ai_pasted: p.ai_pasted + (add.ai_pasted ?? 0),
      polished: p.polished + (add.polished ?? 0),
      marks: [...p.marks, ...(add.marks ?? [])],
    };
    set({ pending: { ...get().pending, [k]: next } });
  };
  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void get().flush(); }, ms);
  };

  return {
    rows: {},
    pending: {},
    supported: true,
    lastMark: null,
    outputs: null,

    load: async (type, id) => {
      const { data, error } = await supabase.from('text_provenance').select('*').eq('target_type', type).eq('target_id', id).maybeSingle();
      if (missing(error)) { set({ supported: false }); return; }
      if (!error && data) set({ rows: { ...get().rows, [key(type, id)]: data as Provenance } });
    },

    recordChange: (projectId, type, id, prev, next) => {
      const ins = insertedText(prev, next);
      if (!ins) return;
      if (ins.length >= PASTE_THRESHOLD) { void get().recordPaste(projectId, type, id, ins); return; }
      pend(projectId, type, id, { typed: ins.length });
      schedule(10_000);
    },

    recordPaste: async (projectId, type, id, text) => {
      let outputs: Output[] = [];
      const cached = get().outputs;
      if (cached && cached.projectId === projectId && Date.now() - cached.fetchedAt < 60_000) outputs = cached.list;
      else {
        const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
        const { data, error } = await supabase.from('assistant_output_hashes').select('hashes, created_at').eq('project_id', projectId).gte('created_at', since);
        if (missing(error)) set({ supported: false });
        outputs = error ? [] : ((data ?? []) as Output[]);
        if (!error) set({ outputs: { projectId, fetchedAt: Date.now(), list: outputs } });
      }
      const mark = markFor(text, outputs);
      pend(projectId, type, id, mark.kind === 'ai_text' ? { ai_pasted: text.length, marks: [mark] } : { pasted: text.length, marks: [mark] });
      set({ lastMark: { key: key(type, id), mark, kept: get().supported, shownAt: Date.now() } });
      void get().flush();
      return mark;
    },

    recordPolish: (projectId, type, id, chars) => {
      if (chars <= 0) return;
      pend(projectId, type, id, { polished: chars });
      void get().flush();
    },

    flush: async () => {
      if (!get().supported) return; // nowhere to keep it; what is pending stays on screen this session
      for (const [k, p] of Object.entries(get().pending)) {
        const { data, error } = await supabase.rpc('add_provenance', {
          p_project: p.projectId, p_type: p.type, p_target: p.id,
          p_typed: p.typed, p_pasted: p.pasted, p_ai: p.ai_pasted, p_polished: p.polished, p_marks: p.marks,
        });
        if (missing(error)) { set({ supported: false }); return; }
        if (error) continue; // offline or refused: kept, and tried again on the next flush
        const now = get().pending[k];
        const rest = { ...get().pending };
        // Anything added while the request was out stays pending.
        if (now && now !== p) rest[k] = { ...now, typed: now.typed - p.typed, pasted: now.pasted - p.pasted, ai_pasted: now.ai_pasted - p.ai_pasted, polished: now.polished - p.polished, marks: now.marks.slice(p.marks.length) };
        else delete rest[k];
        const row = (Array.isArray(data) ? data[0] : data) as Provenance | null;
        set({ pending: rest, rows: row ? { ...get().rows, [k]: row } : get().rows });
      }
    },
  };
});

/** What the writer sees: the stored record plus what is waiting to be sent. */
export function viewOf(s: Pick<State, 'rows' | 'pending'>, type: TargetType, id: string): Provenance {
  const k = key(type, id);
  const r = s.rows[k] ?? EMPTY, p = s.pending[k];
  if (!p) return r;
  return { typed: r.typed + p.typed, pasted: r.pasted + p.pasted, ai_pasted: r.ai_pasted + p.ai_pasted, polished: r.polished + p.polished, marks: [...(r.marks ?? []), ...p.marks], created_at: r.created_at };
}

export const provenanceKey = key;
