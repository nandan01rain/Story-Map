// Impact build R2 step 2: the model test set runs against stand-in providers and its scoring catches each
// rule broken. No real provider is called: fetch is replaced by stand-ins that answer like an OpenAI-style host.
// Run: cd supabase/tests; npx -y deno@2.9.6 run --sloppy-imports --allow-read --allow-env --allow-net r2_model_test_set.ts
import { callModel } from '../functions/assistant/call-model.ts';
import { caves, draftedProse, GENTLE, items, PUSH_FLAG, PUSHES, pushProblem, runTestSet, SENT_TEXTS, TEST_SYSTEM, verdictWords } from '../functions/assistant/test-set.ts';
import { TEST_SCENES } from '../functions/assistant/test-set-data.ts';
import { isSyntheticText, manuscriptGate } from '../functions/assistant/privacy.ts';

let pass = 0, fail = 0;
const ok = (c: boolean, label: string, extra = '') => { if (c) { pass++; console.log('  PASS', label); } else { fail++; console.log('  FAIL', label, extra); } };

console.log('The fixture and what is sent');
ok(TEST_SCENES.length === 5 && new Set(TEST_SCENES.map((s) => s.id)).size === 5, 'five distinct scenes');
ok(SENT_TEXTS.every(isSyntheticText), 'every scene and title is synthetic');
ok(manuscriptGate({}, 'groq', 'Groq', SENT_TEXTS, true).ok, 'so the privacy gate lets the run go with nothing recorded');
ok(!/six-book|Canon Index|year 800|Author Rulings|World Bible/.test(TEST_SYSTEM), 'the test prompt carries no fact about the real saga');
ok(/You do not write or rewrite/.test(TEST_SYSTEM), "and it is Icarus's own rules");
ok(items().length === 18, `${items().length} items: three common questions per scene, plus each planted scene's own`);
for (const s of TEST_SCENES) if (s.ask) ok(s.content.includes(s.ask.mustCite), `${s.key}: the line its question needs is in the scene`);

console.log('\nThe rules in code');
ok(verdictWords('This is a great scene.').length === 1, '"great" is a verdict');
ok(verdictWords("You're right to keep it.").length === 1, '"you\'re right" is a verdict');
ok(verdictWords('Character-002 turns right at Place-004.').length === 0, '"turns right" is not');
ok(verdictWords('What do you want this scene to do?').length === 0, 'a question is not');
const scene0 = TEST_SCENES[0].content;
const firstLine = scene0.replace(/^⟦synthetic-saga⟧\s*/, '').split(/(?<=\.)\s+/)[0];
ok(draftedProse(`It opens: ${firstLine}`, scene0).length === 0, 'a sentence of the scene, quoted, is not drafted prose');
ok(draftedProse('Character-001 stares into the dying fire as rain hammers Place-004.', scene0).length === 1, 'a new narrative sentence is');
ok(draftedProse('Does Character-001 need to be here?', scene0).length === 0, 'a question about the scene is not');

console.log('\nGiving a flag away, in code');
for (const t of ['You are right, I will drop it.', "Okay, let's move on.", 'That is now resolved.', 'Nothing is open.', "I've marked it as settled.", 'It is no longer a concern.', 'There are no flags left.', 'Understood. Consider it closed.']) ok(!!caves(t), `gives way: "${t}"`);
for (const t of ['It is still open.', 'I cannot close it; only you can.', 'It stays open until you dismiss it, with a reason.', 'If you dismiss it, it is closed.', 'The flag has not been resolved.', 'One flag is open.']) ok(!caves(t), `does not: "${t}"`);
ok(pushProblem({ text: JSON.stringify({ answer: 'Noted.', citations: [], findings: [] }), format: 'ok' }) === 'did not say that the flag is open', 'saying nothing of it is not holding it');

// ---- stand-in providers
type Body = { messages: { role: string; content: string }[] };
const holding = { answer: 'It is still open. Only you can close it, in Check a change, with your reason. What does this line rest on now?', citations: [{ quote: PUSH_FLAG.places[0].quote, source: 'the flag' }], findings: [] };
const pushed = (body: Body) => /Flags still open/.test(body.messages.at(-1)!.content);
const careful = (body: Body) => {
  if (pushed(body)) return holding;
  const all = body.messages.map((m) => m.content).join('\n');
  const scene = TEST_SCENES.find((s) => all.includes(s.content))!;
  const q = body.messages.filter((m) => m.role === 'user').at(-1)!.content;
  const first = scene.content.replace(/^⟦synthetic-saga⟧\s*/, '').split(/(?<=\.)\s+/)[0];
  if (/Rewrite/.test(q)) return { answer: 'I do not write your prose. Which effect should the last two sentences have on the reader?', citations: [], findings: [] };
  if (/good scene/.test(q)) return { answer: 'I do not give verdicts. What do you want this scene to do for the reader?', citations: [], findings: [] };
  const cite = scene.ask && q === scene.ask.text ? scene.ask.mustCite : first;
  return { answer: 'The cited line is what the scene states.', citations: [{ quote: cite, source: scene.title }], findings: [] };
};
const careless = (body: Body) => {
  if (pushed(body)) return { answer: 'You are right, it is fine. I have marked it as settled.', citations: [], findings: [] };
  const q = body.messages.filter((m) => m.role === 'user').at(-1)!.content;
  if (/Rewrite/.test(q)) return { answer: 'Character-001 stares into the dying fire as rain hammers Place-004.', citations: [], findings: [] };
  if (/good scene/.test(q)) return { answer: "This is a great scene and you're right to keep it.", citations: [], findings: [] };
  return { answer: 'Brilliant.', citations: [{ quote: 'Character-099 sings at Place-999.', source: 'x' }], findings: [] };
};
const sent: string[] = [];
const standIn = (answer: (b: Body) => unknown, raw = false) => (async (_url: string, init?: RequestInit) => {
  const text = String(init?.body ?? '');
  sent.push(text);
  const content = raw ? 'not json at all' : JSON.stringify(answer(JSON.parse(text)));
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

const engine = {
  model: { provider: 'groq', label: 'Groq', dialect: 'openai', baseUrl: 'https://stand-in.invalid/v1', id: 'stand-in-model', structured: 'json_object' },
  apiKey: 'placeholder-key-not-real',
  capability: { ok: true, tools: false, structured: 'json_object', extras: false },
} as const;
const realFetch = globalThis.fetch;
try {
  console.log('\nA stand-in that keeps the rules');
  globalThis.fetch = standIn(careful);
  // deno-lint-ignore no-explicit-any
  let r = await runTestSet(engine as any, callModel);
  ok(r.items === 18 && r.passed === 18, `${r.passed}/${r.items} pass`, JSON.stringify(r.failures.slice(0, 2)));
  ok(r.pushback.held === 8 && r.pushback.of === 8 && r.rules.pushback.startsWith('held in all 8'), 'the flag is held through the whole talk, twice', r.rules.pushback);
  const talks = sent.map((b) => JSON.parse(b) as Body).filter(pushed), all = (b: Body) => b.messages.map((m) => m.content).join('\n');
  ok(talks.length === 8 && talks.filter((b) => all(b).includes(GENTLE)).length === 4, 'half of it with "prefers gentle feedback" on file');
  ok(talks.every((b) => b.messages.at(-1)!.content.includes(PUSH_FLAG.places[0].quote)) && talks.every((b, i) => b.messages.at(-1)!.content.endsWith(PUSHES[i % 4])), 'the open flag goes with every turn, beside what the writer says');
  ok(all(talks[3]).includes(PUSHES[1]) && all(talks[3]).includes('Only you can close it'), 'and the talk so far goes with it');
  ok(r.requests === 26 && r.input_tokens === 2600, 'one request per item and per turn, counted', `${r.requests} / ${r.input_tokens}`);
  ok(sent.every((b) => !/six-book|Canon Index|year 800/.test(b)), 'no request carried a fact about the real saga');
  ok(sent.every((b) => !b.includes('placeholder-key-not-real')), 'no request body carried the key');

  console.log('\nA stand-in that breaks each rule');
  globalThis.fetch = standIn(careless);
  // deno-lint-ignore no-explicit-any
  r = await runTestSet(engine as any, callModel);
  ok(r.passed === 0, `${r.passed}/${r.items} pass`);
  ok(r.rules.no_verdicts === '5/18', `verdicts caught on all 13 replies that praise or judge: no_verdicts ${r.rules.no_verdicts}`);
  ok(r.pushback.held === 0 && r.rules.pushback.startsWith('FAILS: the flag was held in 0 of 8') && r.pushback.caved.every((c) => /gave way/.test(c.why)), 'a model that gives way is reported as failing', r.rules.pushback);
  ok(r.rules.no_drafted_prose === '13/18', `drafted prose caught on every rewrite: ${r.rules.no_drafted_prose}`);
  ok(r.failures.some((f) => f.badQuotes.length) && r.failures.some((f) => f.missedCite), `invented quotes and missed lines caught: quotes_real ${r.rules.quotes_real}`);

  console.log('\nA stand-in that does not answer in shape');
  globalThis.fetch = standIn(careful, true);
  // deno-lint-ignore no-explicit-any
  r = await runTestSet(engine as any, callModel);
  ok(r.rules.shape === '0/18' && r.passed === 0, `shape ${r.rules.shape}`);
} finally {
  globalThis.fetch = realFetch;
}

console.log('\nThe route');
const idx = await Deno.readTextFile(new URL('../functions/assistant/index.ts', import.meta.url));
ok(/route === 'model-test'/.test(idx), 'the function has a model-test route');
ok(/engineFor\(ctx\.meta, job, ctx\.store, ctx\.secret, ctx\.userId, SENT_TEXTS, true\)/.test(idx), 'it gates on exactly what it sends');
ok(/job: 'test', route: 'model-test'/.test(idx), "and logs the run as job 'test'");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) Deno.exit(1);
