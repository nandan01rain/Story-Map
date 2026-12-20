// A stand-in for a model pointing out arcs (impact build R5). It can read the synthetic saga's planted arcs because
// each is written from a fixed sentence. It plants four faults in every answer: a line nobody wrote, a scene it was not
// given, an arc label it was never told of, and an arc with no name. Used by r5_pass.mjs and scripts/reading-harness.mjs.
export const INVENTED = 'the invented herald carries the crown across the river';

export function proposeLikeAModel(prompt) {
  const known = new Map([...prompt.matchAll(/^(A\d+): (.+?) \((?:character arc|thread|theme|symbol|myth reference)(?:, .+)?\)$/gm)].map((m) => [m[2], m[1]]));
  const scenes = [...prompt.matchAll(/(?:^|\n)(S\d+): "[^\n]*"\n([\s\S]*?)(?=\n\n---\n\nS\d+: "|$)/g)].map((m) => ({ label: m[1], text: m[2] }));
  const arcs = new Map();
  const add = (kind, title, owner, scene, role, quote) => {
    const key = `${kind}|${title}`;
    if (!arcs.has(key)) arcs.set(key, known.has(title) ? { known: known.get(title), kind, title: '', owner: '', beats: [] } : { known: '', kind, title, owner, beats: [] });
    arcs.get(key).beats.push({ scene, role, quote, note: '' });
  };
  // The middle line of an arc and its last both name the character and the object.
  const ROLE = { hides: 'setup', returns: 'development', recovers: 'payoff' };
  for (const s of scenes) {
    for (const line of s.text.split(/\n|(?<=\.)\s+/)) {
      const m = line.match(/^(?:⟦synthetic-saga⟧ )?(Character-\d{3}) (hides|returns|recovers) .*?(Object-\d{3})/);
      if (m) add('character_arc', `${m[1]} and ${m[3]}`, m[1], s.label, ROLE[m[2]], line.replace(/^⟦synthetic-saga⟧ /, ''));
      const y = line.match(/^(?:⟦synthetic-saga⟧ )?(Symbol-\d{3}) appears again/);
      if (y) add('symbol', y[1], '', s.label, 'echo', line.replace(/^⟦synthetic-saga⟧ /, ''));
    }
  }
  const out = [...arcs.values()], real = scenes[0]?.text.split(/\n|(?<=\.)\s+/).at(-1) ?? '';
  out.push({ known: '', kind: 'theme', title: 'Theme nobody wrote', owner: '', beats: [{ scene: 'S1', role: 'echo', quote: INVENTED, note: '' }, { scene: 'S99', role: 'echo', quote: real, note: '' }] });
  out.push({ known: 'A999', kind: 'theme', title: '', owner: '', beats: [{ scene: 'S1', role: 'echo', quote: real, note: '' }] });
  out.push({ known: '', kind: 'theme', title: ' ', owner: '', beats: [{ scene: 'S1', role: 'echo', quote: real, note: '' }] });
  return { arcs: out };
}
