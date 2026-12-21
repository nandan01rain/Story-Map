// What goes with every question (impact build R8, step 2): the rulings in force, the words retired, a line for each arc
// being carried, the flags still open, and the project's handoff notes. Measured, in tokens, and kept inside the budget the
// writer sets for this project; with none set it all goes, and its size is shown.
//
// Rulings, retired words and open flags are never left out to save room: if they alone are over the budget, they go and
// the writer is told. Handoff notes give way first (oldest confirmed first), then arcs (those with fewest lines first).
// Whatever is left out is counted in the text, with the tool that lists it.
import { everyRow, Stop } from './arcs.ts';
import { flagsBlock, type OpenFlag, openFlags } from './flags.ts';
import { textTokens } from './pace.ts';

// deno-lint-ignore no-explicit-any
type Db = any;
type Line = { text: string; keep: number };
type Name = 'rulings' | 'retired' | 'arcs' | 'notes';
export type AlwaysSet = { rulings: Line[]; retired: Line[]; arcs: Line[]; notes: Line[]; filed: string; flags: OpenFlag[] | null };

/** Every row, past the 1,000 the API gives at once. A table that is not there yet has none. */
async function rowsOf(table: string, ask: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string; code?: string } | null }>): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (;;) {
    const { data, error } = await ask(rows.length, rows.length + 999);
    if (error) { if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message)) return rows; throw new Error(`${table}: ${error.message}`); }
    rows.push(...((data ?? []) as Record<string, unknown>[]));
    if ((data ?? []).length < 1000) return rows;
  }
}
const said = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ');

export async function loadAlways(supabase: Db, projectId: string): Promise<AlwaysSet> {
  const from = (table: string, cols: string, order: string) => rowsOf(table, (a, b) => supabase.from(table).select(cols).eq('project_id', projectId).order(order).order('id').range(a, b));
  const [rulings, terms, notes, flags] = await Promise.all([
    from('rulings', 'id, label, ruled_on, statement, replaces_text, applies_from, applies_chapter_id, status', 'ruled_on'),
    from('retired_terms', 'id, term, note, ruling_id, status', 'created_at'),
    from('handoff_notes', 'id, text, confirmed_on, status', 'confirmed_on'),
    openFlags(supabase, projectId),
  ]);
  const live = rulings.filter((r) => r.status === 'active'), alive = new Set(live.map((r) => r.id));
  const later = [...new Set(live.filter((r) => r.applies_from === 'chapter' && r.applies_chapter_id).map((r) => String(r.applies_chapter_id)))];
  const titles = new Map<string, string>();
  for (let i = 0; i < later.length; i += 100) {
    const { data, error } = await supabase.from('chapters').select('id, title').eq('project_id', projectId).in('id', later.slice(i, i + 100));
    if (error) throw new Error(`chapters: ${error.message}`);
    for (const c of data ?? []) titles.set(c.id, c.title);
  }
  let arcs: { id: string; kind: string; title: string; owner_label: string | null; status: string; parts: string[]; confirmed: boolean; retired_at: string | null; merged_into: string | null; kept: number; total: number }[] = [];
  try { arcs = await everyRow(supabase, 'arcs_list', { p_project_id: projectId, p_branch_id: null }); } catch (e) { if (!(e instanceof Stop && e.out.body.needsMigration)) throw e; }
  const kept = arcs.filter((a) => a.confirmed && !a.retired_at && !a.merged_into);
  // Closed ones are filed by book: how many, and where; never their titles.
  const filed = new Map<string, number>();
  for (const a of kept.filter((x) => x.status !== 'active')) { const k = `${a.status}, ${a.parts.join(' ') || 'no lines'}`; filed.set(k, (filed.get(k) ?? 0) + 1); }
  return {
    rulings: live.map((r) => ({
      keep: Infinity,
      text: `- ${r.ruled_on}${said(r.label) ? ` "${said(r.label)}"` : ''}: ${said(r.statement)}${said(r.replaces_text) ? ` (instead of: ${said(r.replaces_text)})` : ''}${r.applies_from === 'chapter' ? ` (from ${titles.has(String(r.applies_chapter_id)) ? `"${titles.get(String(r.applies_chapter_id))}"` : 'a later chapter'} on)` : ''} [ruling ${r.id}]`,
    })),
    retired: terms.filter((t) => t.status === 'active' && alive.has(t.ruling_id)).map((t) => ({ keep: Infinity, text: `- ${said(t.term)}${said(t.note) ? ` (${said(t.note)})` : ''}` })),
    arcs: kept.filter((a) => a.status === 'active').map((a) => ({ keep: a.kept, text: `- "${said(a.title)}", ${a.kind.replaceAll('_', ' ')}${a.owner_label ? ` of ${a.owner_label}` : ''}; ${a.parts.join(', ') || 'no part'}; ${a.kept} ${a.kept === 1 ? 'line' : 'lines'} [arc ${a.id}]` })),
    notes: notes.filter((n) => n.status === 'current').map((n) => ({ keep: Date.parse(String(n.confirmed_on)) || 0, text: `- (last confirmed ${n.confirmed_on}) ${said(n.text)}` })),
    filed: [...filed].map(([k, n]) => `${n} ${k}`).join('; '),
    flags,
  };
}

const HEAD: Record<Name, { title: string; note: string; more: string }> = {
  rulings: { title: 'Rulings in force', note: 'The writer decided these. They stand over anything older.', more: '' },
  retired: { title: 'Words retired by a ruling', note: 'Do not use them; where the text still does, say so.', more: '' },
  arcs: { title: 'Arcs being carried', note: 'Kept by the writer. read_arc gives the lines each rests on and their scenes: read them before you rely on one.', more: 'list_arcs has them' },
  notes: { title: 'Handoff notes', note: "The writer's working notes, each with the day it was last confirmed. They say where the work stands. They are not the story: never cite one, and never take a fact of the story from one.", more: 'in the app, under Memory' },
};
const NAMES: Name[] = ['rulings', 'retired', 'arcs', 'notes'];

export type Written = {
  /** What goes at the head of every question. The flags go beside the question itself, and are counted here. */
  text: string; flags: string; tokens: number; budget: number | null;
  /** What may not be left out is over the budget by itself. */
  over: boolean;
  sections: { name: Name | 'flags'; title: string; count: number; shown: number; tokens: number }[];
};

export function writeAlways(set: AlwaysSet, budget: number | null, provider: string): Written {
  const flags = flagsBlock(set.flags ?? []);
  const shown: Record<Name, Line[]> = { rulings: set.rulings, retired: set.retired, arcs: [...set.arcs], notes: [...set.notes] };
  const part = (n: Name) => {
    const left = set[n].length - shown[n].length;
    if (!set[n].length && !(n === 'arcs' && set.filed)) return '';
    return [`${HEAD[n].title} (${set[n].length}). ${HEAD[n].note}`, ...shown[n].map((l) => l.text), ...(left ? [`[${left} more, left out to keep this short: ${HEAD[n].more}]`] : []), ...(n === 'arcs' && set.filed ? [`Not listed: ${set.filed}. list_arcs has them.`] : [])].join('\n');
  };
  const whole = () => NAMES.map(part).filter(Boolean).join('\n\n');
  const size = (t: string) => textTokens(t.length, provider);
  let text = whole();
  if (budget) {
    for (const n of ['notes', 'arcs'] as Name[]) {
      const order = [...shown[n]].sort((a, b) => a.keep - b.keep);
      while (size(text) + size(flags) > budget && shown[n].length) {
        // About as many as it is over by, at once: one at a time is slow with hundreds.
        let over = (size(text) + size(flags) - budget) * 4;
        while (over > 0 && order.length) { const gone = order.shift()!; shown[n].splice(shown[n].indexOf(gone), 1); over -= gone.text.length + 1; }
        text = whole();
      }
    }
  }
  const tokens = size(text) + size(flags);
  return {
    text, flags, tokens, budget, over: !!budget && tokens > budget,
    sections: [...NAMES.map((n) => ({ name: n, title: HEAD[n].title, count: set[n].length, shown: shown[n].length, tokens: size(part(n)) })),
      { name: 'flags' as const, title: 'Flags still open', count: set.flags?.length ?? 0, shown: (flags.match(/^\d+\. The change: /gm) ?? []).length, tokens: size(flags) }],
  };
}

type Config = { always_budget?: Record<string, number | null> };
export const budgetFor = (meta: Record<string, unknown> | null | undefined, projectId: string): number | null => {
  const n = Number(((meta?.assistant_config ?? {}) as Config).always_budget?.[projectId]);
  return n > 0 ? n : null;
};
