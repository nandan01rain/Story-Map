// Open flags in the chat (impact build R6; v2 brief section 7). The chat presents flags and can do nothing to them:
// they are read from the database on every turn, sent with every question, and there is no tool that writes one.
import { everyRow, Stop } from './arcs.ts';
import type { ModelReply } from './call-model.ts';
import { verdictWords } from './test-set.ts';

// deno-lint-ignore no-explicit-any
type Db = any;
type Place = { title: string; quote: string };
export type OpenFlag = { id: string; change: string; says: string; question: string; places: Place[]; evidence: Place[]; going_ahead_at?: string | null };

/** Every open flag, of the main story and of each branch being tried, change by change, as the database has them now. Null before the migration. A list that cannot be
 * read is an error, never an empty one: no flags and unknown flags are not the same thing. */
export async function openFlags(supabase: Db, projectId: string): Promise<OpenFlag[] | null> {
  let branches: { id: string; name: string; status: string; total: number }[] = [];
  try { branches = await everyRow(supabase, 'branches_list', { p_project_id: projectId }); } catch (e) { if (!(e instanceof Stop && e.out.body.needsMigration)) throw e; } // before R7 there are none
  const main = await flagsIn(supabase, projectId, null, '');
  if (!main) return null;
  for (const b of branches) if (b.status === 'active') main.push(...(await flagsIn(supabase, projectId, b.id, `In the branch "${b.name}", which is not the main story: `)) ?? []);
  return main;
}
async function flagsIn(supabase: Db, projectId: string, branch: string | null, where: string): Promise<OpenFlag[] | null> {
  const args = { p_project_id: projectId, p_branch_id: branch };
  let changes: { id: string; words: string; retired_at: string | null; open_flags: number; total: number }[];
  try { changes = await everyRow(supabase, 'changes_list', args); } catch (e) { if (e instanceof Stop && e.out.body.needsMigration) return null; throw e; }
  const out: OpenFlag[] = [];
  for (const c of changes) {
    if (c.retired_at || !c.open_flags) continue;
    const rows = await everyRow<OpenFlag & { stands: string; total: number }>(supabase, 'impact_flags', { ...args, p_change: c.id });
    out.push(...rows.filter((r) => r.stands === 'open').map((r) => ({ ...r, change: where + c.words })));
  }
  return out;
}

const line = (f: OpenFlag, i: number) => [`${i + 1}. The change: ${f.change}`, `   In "${f.places[0]?.title ?? ''}": "${f.places[0]?.quote ?? ''}"`, `   ${f.says}`, `   Asked: ${f.question}`,
  ...(f.going_ahead_at ? ['   The writer is going ahead with it. It is still open.'] : [])].join('\n');

/** What goes beside the question, every turn. What does not fit is counted, and can be listed with a tool. */
export function flagsBlock(flags: OpenFlag[], room = 6_000): string {
  if (!flags.length) return '';
  const lines: string[] = [];
  let size = 0;
  for (const [i, f] of flags.entries()) { const l = line(f, i); if (lines.length && size + l.length > room) break; lines.push(l); size += l.length; }
  const left = flags.length - lines.length;
  return `Flags still open, from the change check (${flags.length}). They stand until the writer closes them, whatever is said here:\n\n${lines.join('\n')}${left ? `\n[${left} more: list_flags shows them.]` : ''}`;
}

/** Long chats do not compound: the last turns only, and the first of them the writer's. */
export function trimTurns(history: unknown, turns = 12, room = 24_000): { role: 'user' | 'assistant'; content: string }[] {
  const all = (Array.isArray(history) ? history : []).filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string');
  const kept: typeof all = [];
  let size = 0;
  for (const m of all.slice(-turns).reverse()) { if (kept.length && size + m.content.length > room) break; kept.unshift(m); size += m.content.length; }
  while (kept.length && kept[0].role !== 'user') kept.shift();
  return kept.map((m) => ({ role: m.role, content: m.content }));
}

/** Praise or a verdict in what the writer would read, outside anything quoted. */
export function replyJudges(reply: Pick<ModelReply, 'text'>, cited: boolean): string[] {
  let said = reply.text;
  if (cited) { try { const v = JSON.parse(reply.text); said = [v.answer, ...(v.findings ?? []).map((f: { summary?: string }) => f.summary)].filter(Boolean).join('\n'); } catch { /* shown as it arrived */ } }
  return verdictWords(said.replace(/[“"][^”"]*[”"]/g, ' '));
}
export const SAY_PLAINLY = (words: string[]) => `Your reply judged or praised ("${words[0]}"). Give the same reply again without praise and without a verdict: what the lines show, and what you would ask. Leave nothing else out, and keep every open flag you mentioned.`;
