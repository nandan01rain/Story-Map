import { create } from 'zustand';

import { supabase } from '../lib/supabase';

// THE DECISION RECORD (2026-12-11, handoff §60): every decision the writer makes in the app, in the
// writer's words, dated, never deleted and never rewritten (20261211_decisions.sql enforces both).
// Rulings, their wording, terms and the places marked fine are logged BY THE DATABASE as they
// change; nothing here writes those. What the writer writes here: an open question ("undecided"),
// its settling, and a correction to any entry. The questioner (Stage 6) reads the same table, so it
// can say "you decided this on [date] because [reason]".

export type DecisionKind =
  | 'ruling' | 'ruling_wording' | 'ruling_status' | 'term_retired' | 'term_withdrawn' | 'marked_fine'
  | 'undecided' | 'settled' | 'correction' | 'flag_dismissed' | 'flag_overridden';

/** What an open question (or anything else) can be about. */
export type DecisionSourceKind = 'ruling' | 'chapter' | 'scene' | 'sketch' | 'character' | 'document' | 'page' | 'storyboard' | 'flag' | 'branch';

export type Decision = {
  id: string;
  project_id: string;
  kind: DecisionKind;
  subject: string;
  reason: string;
  decided_on: string;
  source_kind: DecisionSourceKind | null;
  source_id: string | null;
  ruling_id: string | null;
  quote: string;
  detail: Record<string, unknown>;
  status: 'recorded' | 'open' | 'settled';
  refers_to: string | null;
  settled_by: string | null;
  settled_on: string | null;
  created_at: string;
};

export const KIND_LABEL: Record<DecisionKind, string> = {
  ruling: 'Ruling made',
  ruling_wording: 'Ruling reworded',
  ruling_status: 'Ruling no longer in force',
  term_retired: 'Wording retired',
  term_withdrawn: 'Retired wording withdrawn',
  marked_fine: 'Marked fine',
  undecided: 'Undecided',
  settled: 'Settled',
  correction: 'Correction',
  flag_dismissed: 'Flag dismissed',
  flag_overridden: 'Flag overridden',
};

/** The filter chips: groups of kinds. */
export const KIND_GROUPS: { key: string; label: string; kinds: DecisionKind[] }[] = [
  { key: 'all', label: 'All', kinds: [] },
  { key: 'questions', label: 'Questions', kinds: ['undecided', 'settled'] },
  { key: 'rulings', label: 'Rulings', kinds: ['ruling', 'ruling_wording', 'ruling_status', 'term_retired', 'term_withdrawn'] },
  { key: 'fine', label: 'Marked fine', kinds: ['marked_fine', 'flag_dismissed', 'flag_overridden'] },
  { key: 'corrections', label: 'Corrections', kinds: ['correction'] },
];

const MISSING = 'The decision record needs supabase/migrations/20261211_decisions.sql pasted into the Supabase SQL editor once.';
const missing = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205');

/** What a question is about; the title is kept with it, as it read when the question was asked. */
type Source = { kind: DecisionSourceKind; id: string; title: string } | null;

type State = {
  projectId: string | null;
  decisions: Decision[];
  loading: boolean;
  missing: boolean;
  error: string | null;
  fetch: (projectId: string) => Promise<void>;
  /** An open question, in the writer's words, optionally about something. */
  addQuestion: (p: { projectId: string; userId: string; subject: string; source: Source }) => Promise<{ error: string | null }>;
  /** Settles an open question with the writer's answer. The database marks the question settled. */
  settle: (p: { projectId: string; userId: string; question: Decision; reason: string }) => Promise<{ error: string | null }>;
  /** A correction beside an entry; the entry itself is never changed. */
  correct: (p: { projectId: string; userId: string; entry: Decision; text: string }) => Promise<{ error: string | null }>;
};

export const useDecisionStore = create<State>((set, get) => ({
  projectId: null,
  decisions: [],
  loading: false,
  missing: false,
  error: null,

  fetch: async (projectId) => {
    if (get().projectId !== projectId) set({ projectId, decisions: [] });
    set({ loading: true, error: null });
    const { data, error } = await supabase
      .from('decisions')
      .select('*')
      .eq('project_id', projectId)
      .order('decided_on', { ascending: false })
      .order('created_at', { ascending: false });
    if (missing(error)) return set({ loading: false, missing: true });
    if (error) return set({ loading: false, error: error.message });
    set({ loading: false, missing: false, decisions: (data ?? []) as Decision[] });
  },

  addQuestion: async ({ projectId, userId, subject, source }) => {
    const { error } = await supabase.from('decisions').insert({
      user_id: userId, project_id: projectId, kind: 'undecided', subject: subject.trim(),
      source_kind: source?.kind ?? null, source_id: source?.id ?? null,
      ruling_id: source?.kind === 'ruling' ? source.id : null,
      detail: source ? { title: source.title } : {},
    });
    if (error) return { error: missing(error) ? MISSING : error.message };
    await get().fetch(projectId);
    return { error: null };
  },

  settle: async ({ projectId, userId, question, reason }) => {
    const { error } = await supabase.from('decisions').insert({
      user_id: userId, project_id: projectId, kind: 'settled', subject: question.subject, reason: reason.trim(),
      source_kind: question.source_kind, source_id: question.source_id, ruling_id: question.ruling_id, refers_to: question.id,
    });
    if (error) return { error: error.message };
    await get().fetch(projectId);
    return { error: null };
  },

  correct: async ({ projectId, userId, entry, text }) => {
    const { error } = await supabase.from('decisions').insert({
      user_id: userId, project_id: projectId, kind: 'correction', subject: entry.subject, reason: text.trim(),
      source_kind: entry.source_kind, source_id: entry.source_id, ruling_id: entry.ruling_id, refers_to: entry.id,
    });
    if (error) return { error: error.message };
    await get().fetch(projectId);
    return { error: null };
  },
}));

/** One line on what an entry did, beyond its subject and reason: "superseded", "“Kael” → withdrawn". */
export function decisionDetail(d: Decision): string | null {
  const det = d.detail as { from?: unknown; to?: unknown; term?: string };
  if (d.kind === 'ruling_status') return `${String(det.from ?? '')} → ${String(det.to ?? '')}`;
  if (d.kind === 'ruling_wording') {
    const from = det.from as { label?: string; statement?: string } | undefined;
    if (!from) return null;
    return `Was: ${from.statement || from.label || ''}`;
  }
  // A flag of the change check: which change, and whether it was fine or dealt with (the database logs both as one kind).
  if (d.source_kind === 'flag') return `${det.to === 'resolved' ? 'Dealt with. ' : d.kind === 'flag_overridden' ? 'Going ahead; the flag stays open. ' : ''}The change: ${String((d.detail as { change?: string }).change ?? '')}`;
  return null;
}
