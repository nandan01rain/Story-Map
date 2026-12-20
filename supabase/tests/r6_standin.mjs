// A stand-in for a model asked about one piece of a change check (impact build R6). It can read the synthetic saga's
// planted lines because each is written from a fixed sentence. The first time it is asked about a piece it plants four
// faults beside what it really found: a line nobody wrote, a flag with no evidence, a verdict, and a scene it was not
// asked about. Used by r6_check.mjs and scripts/reading-harness.mjs. It says nothing of how well a real model does.
export const INVENTED = 'the invented herald burns the bridge at dawn';

export function checkLikeAModel(prompt, { faults = true } = {}) {
  const [ref = '', ask = ''] = prompt.split('Scenes to LOOK AT, in story order:');
  const scenes = (t) => [...t.matchAll(/(?:^|\n)(S\d+): "[^\n]*"[^\n]*\n([\s\S]*?)(?=\n\n---\n\nS\d+: "|\n\nYou have answered this once|$)/g)].map((m) => ({ label: m[1], text: m[2] }));
  const look = scenes(ask), beside = scenes(ref.split('For reference only:')[1] ?? '');
  const lines = (s) => s.text.split(/\n|(?<=\.)\s+/).map((l) => l.replace(/^⟦synthetic-saga⟧ /, ''));
  const hits = [];
  // Somebody learns where a thing is from somebody who is gone; later they go there for it.
  const lessons = beside.flatMap((s) => lines(s).map((l) => ({ s, l, m: l.match(/^(Character-\d{3}) learns from (Character-\d{3}) that (Object-\d{3}) is kept at (Place-\d{3})\.$/) })).filter((x) => x.m));
  for (const { s, l, m } of lessons) {
    for (const t of look) {
      const use = lines(t).find((x) => x === `${m[1]} goes to ${m[4]} for ${m[3]}.`);
      if (use) hits.push({ kind: 'knowledge_break', arc: '', places: [{ scene: t.label, quote: use }], evidence: [{ scene: s.label, quote: l }], says: `${m[1]} goes where ${m[2]} told them to.`, question: `Who tells ${m[1]} where ${m[3]} is, if ${m[2]} does not?`, options: ['Somebody else tells them', 'They do not go'], unsure: '' });
    }
  }
  const asked = /You have answered this once/.test(prompt);
  if (faults && !asked) {
    const t = look[0], e = beside[0] ?? look[1], plain = (s) => lines(s).at(-1);
    const base = { kind: 'other', arc: '', says: 'A placeholder remark.', question: 'What should happen here?', options: [], unsure: '' };
    hits.push({ ...base, places: [{ scene: t.label, quote: INVENTED }], evidence: [{ scene: e.label, quote: plain(e) }] });
    hits.push({ ...base, places: [{ scene: t.label, quote: plain(t) }], evidence: [] });
    hits.push({ ...base, places: [{ scene: t.label, quote: plain(t) }], evidence: [{ scene: e.label, quote: plain(e) }], says: 'This is a great scene and nothing breaks.' });
    if (beside[0]) hits.push({ ...base, places: [{ scene: beside[0].label, quote: plain(beside[0]) }], evidence: [{ scene: t.label, quote: plain(t) }] });
  }
  return { hits: asked ? [] : hits, cannot_tell: [] };
}
