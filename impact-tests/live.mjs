// The known-answer runner's real checker (impact build R6): one case goes through the change check the apps use, and what
// it flagged comes back as refs. It is given its database client and the check's own functions, so the same file runs on
// the synthetic story in memory (supabase/tests/r6_check.mjs) and, from the writer's signed-in session, on real cases.
//
// A case's words are the change. Names found in them are taken as changed, or as gone when the case's checker says so
// (`gone`). applies_from: "always", "time:<story time>", "scene:<id>" or "chapter:<id>".
export function liveChecker({ supabase, projectId, branchId = null, gone = [], start, next = null, wait = () => {} }) {
  const rpc = async (fn, args) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw new Error(error.message); return data; };
  const pages = async (fn, args) => { const rows = []; for (;;) { const got = (await rpc(fn, { ...args, p_offset: rows.length })) ?? []; rows.push(...got); if (!rows.length || rows.length >= rows[0].total) return rows; if (!got.length) throw new Error(`Only ${rows.length} of ${rows[0].total} rows came back.`); } };
  const scope = { p_project_id: projectId, p_branch_id: branchId };
  return {
    name: 'the change check',
    async check(c) {
      const [from, at] = c.applies_from.split(/:(.*)/);
      const names = (await pages('change_names', { ...scope, p_words: c.change })).map((n) => ({ id: n.id, label: n.label, how: gone.includes(n.label) ? 'gone' : 'changed' }));
      const changeId = await rpc('save_change', { p: {
        project_id: projectId, branch_id: branchId, words: c.change, names, applies_from: from === 'always' || from === 'time' ? from : 'scene',
        ...(from === 'time' ? { applies_from_story_time: Number(at) } : from === 'always' ? {} : { applies_source_type: from === 'chapter' ? 'chapter' : 'treatment', applies_source_id: at }),
      } });
      const s = await start({ projectId, branchId, changeId });
      if (s.status !== 200) throw new Error(s.body.error);
      for (let i = 0; next && i < 1000; i++) {
        const r = await next({ projectId, branchId, runId: s.body.runId });
        if (r.status !== 200) throw new Error(r.body.error);
        if (r.body.done) break;
        await wait(r.body.waitMs ?? 0);
      }
      const flags = await pages('impact_flags', { ...scope, p_change: changeId });
      const KIND = { treatment: 'scene', chapter: 'chapter', document: 'document' };
      return { flags: [...new Set(flags.flatMap((f) => [...f.places.map((p) => `${KIND[p.type]}:${p.id}`), ...(f.arc_id ? [`arc:${f.arc_id}`] : [])]))].map((ref) => ({ ref })) };
    },
  };
}
