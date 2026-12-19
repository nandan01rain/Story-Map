import { create } from 'zustand';

import { readingNext, readingPlan } from '../lib/assistant';
import { type Plan, type RunState, type Waiting, loadWaiting, runReading } from '../lib/readingRecord';
import { supabase } from '../lib/supabase';

// Reading (impact build R3): the plan, what waits for the writer, and the run. A store rather than screen state, so
// a run carries on while the writer looks at the scenes already read. It lives as long as the app does: closing
// the app stops it, and the next run carries on from there, because every scene is saved as it is read.

type ReadingState = {
  projectId: string | null;
  plan: Plan | null;
  waiting: Waiting;
  loading: boolean;
  error: string;
  run: RunState | null;
  load: (projectId: string) => Promise<void>;
  refreshWaiting: (projectId: string) => Promise<void>;
  start: (projectId: string, body: Record<string, unknown>) => Promise<void>;
  pause: () => void;
};

let stop = false;

export const useReadingStore = create<ReadingState>((set, get) => ({
  projectId: null, plan: null, waiting: {}, loading: false, error: '', run: null,

  load: async (projectId) => {
    // Another project's plan is never shown while this one's is fetched, and a run belongs to its project.
    if (get().projectId !== projectId) { stop = true; set({ projectId, plan: null, waiting: {}, run: null }); }
    set({ loading: true });
    const [p, w] = await Promise.all([readingPlan(projectId), loadWaiting(supabase, projectId)]);
    if (get().projectId !== projectId) return;
    set({ plan: p.data ?? get().plan, waiting: w.waiting, error: w.error ?? p.error ?? '', loading: false });
  },

  refreshWaiting: async (projectId) => {
    const w = await loadWaiting(supabase, projectId);
    if (get().projectId === projectId && !w.error) set({ waiting: w.waiting });
  },

  start: async (projectId, body) => {
    if (get().run?.running) return;
    stop = false;
    set({ run: { running: true, read: 0, failed: 0, left: null, line: 'Starting…', scene: null } });
    await runReading({
      next: (b) => readingNext({ projectId, ...b }), body,
      stopped: () => stop || get().projectId !== projectId,
      tick: (run) => { if (get().projectId === projectId) set({ run }); },
    });
    if (get().projectId === projectId) await get().load(projectId);
  },

  pause: () => { stop = true; },
}));
