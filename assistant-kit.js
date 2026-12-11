// The assistant's rules, for the web (2026-12-11, handoff §64): what studio.html's Assistant and
// Proposals tabs check before they apply anything an assistant proposed.
//
// Every function here is a COPY, kept identical in behaviour, of one the server and the phone run:
//   checkPolish / POLISH_LIMITS  supabase/functions/assistant/polish.ts, mobile/src/lib/polish.ts
//                                ("it may fix, never add", Stage 7, handoff §63)
//   findWords / CARD_LINE        supabase/functions/assistant/verbatim.ts, mobile/src/lib/verbatim.ts
//                                (a character's values are the bible's own words, handoff §64)
//   insertedText                 mobile/src/lib/provenanceRules.ts
//   MODELS / estimateCost        mobile/src/lib/assistantModels.ts (the engine picker)
// supabase/tests/web_assistant.ts runs this file against the server's and the phone's copies and
// fails if any answer differs. Change them together.
(function (root) {
  'use strict';

  /* ---------------------------------------------------------------- it may fix, never add */
  const POLISH_LIMITS = { maxInsertedWords: 3, maxNetAddedWords: 2 };
  const PWORD = /[A-Za-z0-9À-ɏͰ-ϿЀ-ӿ'’]+/g;
  const BREAK = /[.!?…]['"”’)\]]*\s+(?=\S)/g;
  const pwords = (s) => (s.match(PWORD) || []).map((w) => w.replace(/^['’]+|['’]+$/g, '')).filter(Boolean);
  function kept(a, b) {
    let prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      const row = new Array(b.length + 1).fill(0);
      for (let j = 1; j <= b.length; j++) row[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
      prev = row;
    }
    return prev[b.length];
  }
  const breaks = (s) => [...s.matchAll(BREAK)].map((m) => [m.index || 0, (m.index || 0) + m[0].length]);

  function checkPolish(find, replace, limits) {
    const problems = [];
    const fw = pwords(find), rw = pwords(replace);
    if (fw.length * rw.length > 4000000) return { ok: false, problems: ['the passage is too long to check: quote only the sentence that changes'] };
    const lower = (w) => w.toLowerCase();
    const inserted = rw.length - kept(fw.map(lower), rw.map(lower));
    const net = rw.length - fw.length;
    if (inserted > limits.maxInsertedWords) problems.push(`it brings in ${inserted} words the passage did not have (at most ${limits.maxInsertedWords})`);
    if (net > limits.maxNetAddedWords) problems.push(`it makes the passage ${net} words longer (at most ${limits.maxNetAddedWords})`);
    const known = new Set(fw.map(lower));
    const newCaps = [...new Set(rw.filter((w) => /^[A-ZÀ-ÞΑ-ΩА-Я]/.test(w) && !known.has(lower(w))))];
    if (newCaps.length) problems.push(`it introduces ${newCaps.map((w) => `"${w}"`).join(', ')}, which the passage does not have`);
    const fb = breaks(find), rb = breaks(replace);
    if (rb.length > fb.length) problems.push('it starts a new sentence');
    else if (rb.length < fb.length) problems.push('it joins or removes sentences');
    else {
      let p = 0;
      while (p < find.length && p < replace.length && find[p] === replace[p]) p++;
      let q = 0;
      while (q < find.length - p && q < replace.length - p && find[find.length - 1 - q] === replace[replace.length - 1 - q]) q++;
      const s = p, e = find.length - q;
      const crosses = fb.some(([b0, b1]) => (s === e ? b0 < s && s < b1 : b0 < e && b1 > s));
      if (crosses) problems.push('it reaches across a sentence break (an edit stays inside one sentence)');
    }
    return problems.length ? { ok: false, problems } : { ok: true };
  }

  /* ---------------------------------------------------------------- word for word */
  const CARD_LINE = '__card';
  const VWORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
  function tokens(text) {
    const out = [];
    for (const m of text.matchAll(VWORD)) { const s = m.index || 0; out.push({ w: m[0].toLowerCase().replace(/’/g, "'"), s, e: s + m[0].length }); }
    return out;
  }
  function findWords(source, value) {
    const want = tokens(value).map((t) => t.w);
    if (!want.length) return null;
    const have = tokens(source);
    outer: for (let i = 0; i + want.length <= have.length; i++) {
      for (let j = 0; j < want.length; j++) if (have[i + j].w !== want[j]) continue outer;
      const s = have[i].s, e = have[i + want.length - 1].e;
      return { quote: source.slice(s, e), before: source.slice(Math.max(0, s - 60), s), after: source.slice(e, e + 60), at: s };
    }
    return null;
  }

  /* ---------------------------------------------------------------- provenance */
  function insertedText(prev, next) {
    let p = 0;
    while (p < prev.length && p < next.length && prev[p] === next[p]) p++;
    let q = 0;
    while (q < prev.length - p && q < next.length - p && prev[prev.length - 1 - q] === next[next.length - 1 - q]) q++;
    return next.slice(p, next.length - q);
  }

  /* ---------------------------------------------------------------- engines */
  const PROVIDER_LABELS = { anthropic: 'Anthropic', openrouter: 'OpenRouter', moonshot: 'Moonshot (Kimi)', openai: 'OpenAI', custom: 'Custom' };
  const MODELS = [
    { id: 'claude-opus-5', label: 'Claude Opus 5', provider: 'anthropic', inputPerM: 5, outputPerM: 25, note: 'Strongest judgement. The default for Daedalus.' },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', provider: 'anthropic', inputPerM: 3, outputPerM: 15, note: 'Most of the capability at roughly half the cost.' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', provider: 'anthropic', inputPerM: 1, outputPerM: 5, note: 'Fast and cheap. The default for Icarus.' },
    { id: 'moonshotai/kimi-k2.6', label: 'Kimi K2.6', provider: 'openrouter', inputPerM: 0.95, outputPerM: 4, note: 'Open weights. Competitive on validation work; weaker on craft judgement.' },
    { id: 'kimi-k2.6', label: 'Kimi K2.6 (direct)', provider: 'moonshot', inputPerM: 0.95, outputPerM: 4, note: 'Same model, billed by Moonshot rather than OpenRouter.' },
    { id: 'deepseek/deepseek-v3.2', label: 'DeepSeek V3.2', provider: 'openrouter', inputPerM: 0.3, outputPerM: 1.2, note: 'Open weights, very cheap. Best suited to Icarus.' },
    { id: 'qwen/qwen3-235b-a22b', label: 'Qwen3 235B', provider: 'openrouter', inputPerM: 0.2, outputPerM: 0.8, note: 'Open weights. Strong structured output for its price.' },
    { id: 'gpt-5', label: 'GPT-5', provider: 'openai', inputPerM: 1.25, outputPerM: 10, note: 'If you already hold an OpenAI key.' },
  ];
  const DEFAULT_MODELS = { icarus: 'claude-haiku-4-5', daedalus: 'claude-opus-5' };
  function estimateCost(m) {
    const dollars = (17000 / 1e6) * m.inputPerM + (800 / 1e6) * m.outputPerM;
    return dollars < 0.01 ? '<1c' : `~${Math.round(dollars * 100)}c`;
  }

  root.AssistantKit = { POLISH_LIMITS, checkPolish, CARD_LINE, findWords, insertedText, PROVIDER_LABELS, MODELS, DEFAULT_MODELS, estimateCost };
})(typeof window !== 'undefined' ? window : globalThis);
