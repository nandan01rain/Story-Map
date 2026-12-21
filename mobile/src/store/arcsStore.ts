import { create } from 'zustand';

import { type Arc, type ArcPlan, ARC_WORDS, type Counts, loadArcs } from '../lib/arcRecord';
import { arcsNext, arcsPlan } from '../lib/assistant';
import { type RunState, runReading } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';

// Arcs (impact build R5): the list, what asking a model would cost, and the run that asks. As readingStore: the run
// carries on while the writer looks at what it has already proposed, and stops with the app; every answer is saved
// as it comes, so the next run carries on from there. The list itself needs no assistant.

type ArcsState = {
  projectId: string | null;
  /** Which branch the list is of; null is the main story. Asking a model is for the main story only. */
  branch: string | null;
  arcs: Arc[] | null;
  counts: Counts | null;
  error: string;
  plan: ArcPlan | null;
  planError: string;
  run: RunState | null;
  load: (projectId: string, branch: string | null) => Promise<void>;
  loadPlan: (projectId: string) => Promise<void>;
  start: (projectId: string, part: string, retry: boolean) => Promise<void>;
  pause: () => void;
};

let stop = false;

export const useArcsStore = create<ArcsState>((set, get) => ({
  projectId: null, branch: null, arcs: null, counts: null, error: '', plan: null, planError: '', run: null,

  load: async (projectId, branch) => {
    // Another project's arcs are never shown while this one's are fetched, and a run belongs to its project.
    if (get().projectId !== projectId) { stop = true; set({ projectId, branch, arcs: null, counts: null, error: '', plan: null, planError: '', run: null }); }
    if (get().branch !== branch) set({ branch, arcs: null, counts: null, error: '' });
    const r = await loadArcs(supabase, projectId, branch);
    if (get().projectId !== projectId || get().branch !== branch) return;
    set(r.error ? { error: r.error } : { arcs: r.arcs, counts: r.counts, error: '' });
  },

  loadPlan: async (projectId) => {
    const p = await arcsPlan(projectId);
    if (get().projectId === projectId) set({ plan: p.data ?? get().plan, planError: p.error ?? '' });
  },

  start: async (projectId, part, retry) => {
    if (get().run?.running) return;
    stop = false;
    let seen = 0;
    set({ run: { running: true, read: 0, failed: 0, left: null, line: 'Starting…', scene: null } });
    await runReading({
      next: (b) => arcsNext({ projectId, part, ...b }), body: retry ? { retry: true } : {}, words: ARC_WORDS,
      stopped: () => stop || get().projectId !== projectId,
      tick: (run) => {
        if (get().projectId !== projectId) return;
        set({ run });
        if (run.read > seen) { seen = run.read; void get().load(projectId, get().branch); } // what has just been proposed can be looked at
      },
    });
    if (get().projectId === projectId) await Promise.all([get().load(projectId, get().branch), get().loadPlan(projectId)]);
  },

  pause: () => { stop = true; },
}));
