import { create } from 'zustand';

import { impactNext } from '../lib/assistant';
import { type Change, IMPACT_WORDS, loadChanges } from '../lib/impactRecord';
import { type RunState, runReading } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';

// Checking a change (impact build R6): the changes written down, and the run that asks a model about what is left of a
// check. As arcsStore: every answer is saved as it comes, so a run that stops carries on from there. The list, and the
// exact lookups, need no assistant.

type ImpactState = {
  projectId: string | null;
  changes: Change[] | null;
  error: string;
  /** The change being asked about, and how it is going. */
  runFor: string | null;
  run: RunState | null;
  load: (projectId: string) => Promise<void>;
  ask: (projectId: string, change: string, runId: string, go: { model: string; pieces: number }, onFlag: () => void) => Promise<void>;
  pause: () => void;
};

let stop = false;

export const useImpactStore = create<ImpactState>((set, get) => ({
  projectId: null, changes: null, error: '', runFor: null, run: null,

  load: async (projectId) => {
    // Another project's changes are never shown while this one's are fetched, and a run belongs to its project.
    if (get().projectId !== projectId) { stop = true; set({ projectId, changes: null, error: '', runFor: null, run: null }); }
    const r = await loadChanges(supabase, projectId);
    if (get().projectId === projectId) set(r.error ? { error: r.error } : { changes: r.changes, error: '' });
  },

  ask: async (projectId, change, runId, go, onFlag) => {
    if (get().run?.running) return;
    stop = false;
    let seen = 0;
    set({ runFor: change, run: { running: true, read: 0, failed: 0, left: null, line: 'Starting…', scene: null } });
    await runReading({
      next: (b) => impactNext({ projectId, runId, go, ...b }), body: {}, words: IMPACT_WORDS,
      stopped: () => stop || get().projectId !== projectId,
      tick: (run) => {
        if (get().projectId !== projectId) return;
        set({ run });
        if (run.read > seen) { seen = run.read; onFlag(); }
      },
    });
    if (get().projectId === projectId) { onFlag(); await get().load(projectId); }
  },

  pause: () => { stop = true; },
}));
