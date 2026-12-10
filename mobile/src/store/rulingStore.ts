import { create } from 'zustand';

import { supabase } from '../lib/supabase';

// RULINGS (2026-12-10, handoff §59): the writer's decisions, in the writer's own words, and the
// wording each one retires. The sweep (sweep_ruling() in 20261210b_rulings.sql -- plain search, no
// AI) finds every place a retired term still appears; the impact summary lists them, and each can
// be marked "fine" with a reason, which is kept. Nothing here is ever deleted: a ruling that no
// longer holds is marked withdrawn or superseded, a term withdrawn, and the database has no rule
// that lets anyone delete a row.

export type RulingRef = { type: 'document' | 'ruling'; id: string };

/** A ruling's wording before an edit, kept by the database (rulings_keep_history), oldest first. */
export type RulingWording = { label: string; statement: string; replaces_text: string; replaced_at: string };

export type Ruling = {
  id: string;
  project_id: string;
  label: string;
  ruled_on: string;
  statement: string;
  replaces_text: string;
  replaces_refs: RulingRef[];
  applies_from: 'always' | 'chapter';
  applies_chapter_id: string | null;
  status: 'active' | 'superseded' | 'withdrawn';
  /** Written only by the database: the old wording, dated, every time it is edited. */
  history?: RulingWording[];
  created_at: string;
  updated_at?: string;
};

export type RetiredTerm = { id: string; ruling_id: string; term: string; note: string; status: 'active' | 'withdrawn' };

/** One place a retired term still appears, as sweep_ruling() returns it. */
export type SweepHit = {
  hit_key: string;
  term: string;
  source_kind: 'chapter' | 'scene' | 'document' | 'page' | 'sketch' | 'storyboard' | 'character';
  source_id: string;
  /** What to open: the chapter for a chapter scene, the sketch for a sketch version. */
  open_id: string;
  field: string;
  title: string | null;
  book: number | null;
  rank: number | null;
  before_ruling: boolean;
  snippet: string;
  match_text: string;
  dismissed: boolean;
  reason: string | null;
};

export type RulingDraft = {
  label: string;
  ruled_on: string;
  statement: string;
  replaces_text: string;
  replaces_refs: RulingRef[];
  applies_from: 'always' | 'chapter';
  applies_chapter_id: string | null;
  terms: { term: string; note: string }[];
};

const MISSING = 'Rulings need supabase/migrations/20261210b_rulings.sql pasted into the Supabase SQL editor once.';
const missing = (e: { code?: string; message: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202');

type State = {
  projectId: string | null;
  rulings: Ruling[];
  terms: RetiredTerm[];
  loading: boolean;
  /** The tables are not there yet. */
  missing: boolean;
  error: string | null;
  fetch: (projectId: string) => Promise<void>;
  create: (p: { projectId: string; userId: string; draft: RulingDraft }) => Promise<{ ruling: Ruling | null; error: string | null }>;
  setStatus: (id: string, status: Ruling['status']) => Promise<{ error: string | null }>;
  /** Marks earlier rulings superseded -- only those still active; the rows are otherwise untouched. */
  supersede: (ids: string[]) => Promise<{ error: string | null }>;
  /**
   * Changes a ruling's label, statement or "replaces" text. The database files the old wording,
   * dated, in the ruling's history before the change lands, so nothing is silently overwritten.
   */
  editWording: (id: string, w: { label: string; statement: string; replaces_text: string }) => Promise<{ error: string | null }>;
  addTerm: (p: { projectId: string; userId: string; rulingId: string; term: string; note: string }) => Promise<{ error: string | null }>;
  withdrawTerm: (id: string) => Promise<{ error: string | null }>;
  sweep: (rulingId: string) => Promise<{ hits: SweepHit[]; error: string | null }>;
  dismiss: (p: { projectId: string; userId: string; rulingId: string; hit: SweepHit; reason: string }) => Promise<{ error: string | null }>;
  /** Marks the documents the writer linked as retired by this ruling: out of search and the assistants' reading. */
  retireDocuments: (rulingId: string, documentIds: string[]) => Promise<{ error: string | null }>;
};

export const useRulingStore = create<State>((set, get) => ({
  projectId: null,
  rulings: [],
  terms: [],
  loading: false,
  missing: false,
  error: null,

  fetch: async (projectId) => {
    if (get().projectId !== projectId) set({ projectId, rulings: [], terms: [] });
    set({ loading: true, error: null });
    const [r, t] = await Promise.all([
      supabase.from('rulings').select('*').eq('project_id', projectId).order('ruled_on', { ascending: false }).order('created_at', { ascending: false }),
      supabase.from('retired_terms').select('*').eq('project_id', projectId).order('created_at', { ascending: true }),
    ]);
    if (missing(r.error) || missing(t.error)) return set({ loading: false, missing: true });
    if (r.error || t.error) return set({ loading: false, error: (r.error ?? t.error)!.message });
    set({ loading: false, missing: false, rulings: (r.data ?? []) as Ruling[], terms: (t.data ?? []) as RetiredTerm[] });
  },

  create: async ({ projectId, userId, draft }) => {
    const { terms, ...fields } = draft;
    const { data, error } = await supabase
      .from('rulings')
      .insert({ ...fields, user_id: userId, project_id: projectId, applies_chapter_id: fields.applies_from === 'chapter' ? fields.applies_chapter_id : null })
      .select('*')
      .single();
    if (error) return { ruling: null, error: missing(error) ? MISSING : error.message };
    const ruling = data as Ruling;
    const rows = terms.filter((t) => t.term.trim()).map((t) => ({ user_id: userId, project_id: projectId, ruling_id: ruling.id, term: t.term.trim(), note: t.note.trim() }));
    if (rows.length) {
      const res = await supabase.from('retired_terms').insert(rows);
      if (res.error) return { ruling, error: `The ruling is saved, but its terms are not: ${res.error.message}` };
    }
    await get().fetch(projectId);
    return { ruling, error: null };
  },

  setStatus: async (id, status) => {
    const { error } = await supabase.from('rulings').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
    if (!error) set({ rulings: get().rulings.map((r) => (r.id === id ? { ...r, status } : r)) });
    return { error: error?.message ?? null };
  },

  supersede: async (ids) => {
    if (!ids.length) return { error: null };
    const { error } = await supabase.from('rulings').update({ status: 'superseded', updated_at: new Date().toISOString() }).in('id', ids).eq('status', 'active');
    if (!error) set({ rulings: get().rulings.map((r) => (ids.includes(r.id) && r.status === 'active' ? { ...r, status: 'superseded' } : r)) });
    return { error: error?.message ?? null };
  },

  editWording: async (id, w) => {
    const { data, error } = await supabase
      .from('rulings')
      .update({ label: w.label.trim(), statement: w.statement.trim(), replaces_text: w.replaces_text.trim() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) return { error: error.message };
    set({ rulings: get().rulings.map((r) => (r.id === id ? (data as Ruling) : r)) });
    return { error: null };
  },

  addTerm: async ({ projectId, userId, rulingId, term, note }) => {
    const { data, error } = await supabase
      .from('retired_terms')
      .insert({ user_id: userId, project_id: projectId, ruling_id: rulingId, term: term.trim(), note: note.trim() })
      .select('*')
      .single();
    if (!error) set({ terms: [...get().terms, data as RetiredTerm] });
    return { error: error?.message ?? null };
  },

  withdrawTerm: async (id) => {
    const { error } = await supabase.from('retired_terms').update({ status: 'withdrawn' }).eq('id', id);
    if (!error) set({ terms: get().terms.map((t) => (t.id === id ? { ...t, status: 'withdrawn' } : t)) });
    return { error: error?.message ?? null };
  },

  sweep: async (rulingId) => {
    const { data, error } = await supabase.rpc('sweep_ruling', { p_ruling_id: rulingId });
    if (error) return { hits: [], error: missing(error) ? MISSING : error.message };
    return { hits: (data ?? []) as SweepHit[], error: null };
  },

  dismiss: async ({ projectId, userId, rulingId, hit, reason }) => {
    const { error } = await supabase.from('sweep_dismissals').insert({
      user_id: userId, project_id: projectId, ruling_id: rulingId, hit_key: hit.hit_key, term: hit.term,
      source_kind: hit.source_kind, source_id: hit.source_id, snippet: hit.snippet, reason: reason.trim(),
    });
    // Already dismissed (the unique key): nothing to do.
    if (error && error.code !== '23505') return { error: error.message };
    return { error: null };
  },

  retireDocuments: async (rulingId, documentIds) => {
    if (!documentIds.length) return { error: null };
    const { error } = await supabase
      .from('documents')
      .update({ status: 'retired', retired_by: rulingId, retired_on: new Date().toISOString() })
      .in('id', documentIds);
    return { error: error?.message ?? null };
  },
}));

/** Where a hit is, in words: "Book One · The Ditch · prose". */
export function hitPlace(h: SweepHit, bookName: (i: number) => string): string {
  const kind = { chapter: 'Chapter', scene: 'Chapter scene', document: 'Document', page: 'Page', sketch: 'Scene', storyboard: 'Storyboard note', character: 'Character' }[h.source_kind];
  return [h.book != null ? bookName(h.book) : null, kind, h.title || 'Untitled', h.field].filter(Boolean).join(' · ');
}

/** The snippet split around the match, for highlighting: [before, match, after]. */
export function splitAtMatch(h: SweepHit): [string, string, string] {
  const i = h.snippet.indexOf(h.match_text);
  if (i < 0) return [h.snippet, '', ''];
  return [h.snippet.slice(0, i), h.match_text, h.snippet.slice(i + h.match_text.length)];
}
