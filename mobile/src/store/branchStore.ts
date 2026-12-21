import { create } from 'zustand';

import { type Branch, type Limit, loadBranches } from '../lib/branchRecord';
import { supabase } from '../lib/supabase';

// Which branch the writer is in (impact build R7), for the arcs and the change check. It always begins in the main
// story, and is not remembered after the app closes: nobody should find themselves writing in a branch by surprise.

type BranchState = {
  projectId: string | null;
  /** Null: the main story. */
  here: string | null;
  branches: Branch[] | null;
  limit: Limit | null;
  error: string;
  load: (projectId: string) => Promise<void>;
  goTo: (projectId: string, id: string | null) => void;
};

export const useBranchStore = create<BranchState>((set, get) => ({
  projectId: null, here: null, branches: null, limit: null, error: '',

  load: async (projectId) => {
    if (get().projectId !== projectId) set({ projectId, here: null, branches: null, limit: null, error: '' });
    const r = await loadBranches(supabase, projectId);
    if (get().projectId !== projectId) return;
    if (r.error) return set({ error: r.error });
    // One that has become the main story is no longer somewhere else to be.
    const here = r.branches.some((b) => b.id === get().here && b.status !== 'adopted') ? get().here : null;
    set({ branches: r.branches, limit: r.limit, error: '', here });
  },

  goTo: (projectId, id) => { if (get().projectId === projectId) set({ here: id }); },
}));

export const useHere = (projectId: string) => useBranchStore((s) => (s.projectId === projectId ? s.here : null));
