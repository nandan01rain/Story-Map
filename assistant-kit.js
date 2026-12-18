// The assistant's rules, for the web (2026-12-11, handoff §64): what studio.html's Assistant and
// Proposals tabs check before they apply anything an assistant proposed.
//
// Every function here is a COPY, kept identical in behaviour, of one the server and the phone run:
//   checkPolish / POLISH_LIMITS  supabase/functions/assistant/polish.ts, mobile/src/lib/polish.ts
//                                ("it may fix, never add", Stage 7, handoff §63)
//   findWords / CARD_LINE        supabase/functions/assistant/verbatim.ts, mobile/src/lib/verbatim.ts
//                                (a character's values are the bible's own words, handoff §64)
//   insertedText                 mobile/src/lib/provenanceRules.ts
//   PRESETS / HINTS / dataNotice mobile/src/lib/assistantModels.ts and the function's models.ts
//                                (bring your own model and key, Stage A, handoff §65)
//   manuscriptGate and friends   supabase/functions/assistant/privacy.ts, mobile/src/lib/privacyGate.ts
//                                (the privacy gate, impact build R1; tested by r1_privacy_gate.ts)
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

  /* ---------------------------------------------------------------- your model and key (§65) */
  const PRESETS = {
    gemini: { id: 'gemini', label: 'Google Gemini (AI Studio)', dialect: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    groq: { id: 'groq', label: 'Groq', dialect: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
    openrouter: { id: 'openrouter', label: 'OpenRouter', dialect: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
    mistral: { id: 'mistral', label: 'Mistral', dialect: 'openai', baseUrl: 'https://api.mistral.ai/v1' },
    anthropic: { id: 'anthropic', label: 'Anthropic', dialect: 'anthropic', baseUrl: 'https://api.anthropic.com' },
    custom: { id: 'custom', label: 'Custom (OpenAI-compatible)', dialect: 'openai', baseUrl: '' },
  };
  const KEY_SLOTS = ['gemini', 'groq', 'openrouter', 'mistral', 'anthropic', 'custom', 'voyage'];
  const SLOT_LABEL = { ...Object.fromEntries(Object.values(PRESETS).map((p) => [p.id, p.label])), voyage: 'Voyage (embeddings)' };
  const JOBS = ['reading', 'questions'];
  const JOB_LABEL = { reading: 'Reading scenes (bulk)', questions: 'Questions and checks' };
  const EMBEDDING_MODEL = 'voyage-4';
  const EMBEDDING_DIMENSION = 1024;
  const HINT_NOTE = "May change: copy exact names from the provider's console.";
  const HINTS = [
    { group: 'Free to try first', preset: 'gemini', model: '', text: 'Gemini Flash or Flash-Lite, through AI Studio' },
    { group: 'Free to try first', preset: 'groq', model: 'openai/gpt-oss-120b', text: 'gpt-oss-120b on Groq (low tokens-per-minute cap)' },
    { group: 'Cheap, paid', preset: 'anthropic', model: 'claude-haiku-5-5', text: 'Claude Haiku 5.5' },
    { group: 'Cheap, paid', preset: 'gemini', model: '', text: 'Gemini Flash on a paid tier' },
    { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-sonnet-5-5', text: 'Claude Sonnet 5.5' },
    { group: 'Best for questions and checks', preset: 'anthropic', model: 'claude-opus-5-5', text: 'Claude Opus 5.5, for the hardest checks' },
  ];
  const capabilityKey = (provider, model) => `${provider}:${model}`;
  function dataNotice(label) {
    return `What goes to ${label}: the question you ask, the passages found for it, and any chapter, scene or document ` +
      `the assistant reads to answer. That is your unpublished text. Whether ${label} keeps it, for how long, who can see it, ` +
      `and whether it may be used to train models are set by ${label}'s own terms for your account and tier. StoryMap has ` +
      `not confirmed any of them, and free tiers often differ from paid ones. Read ${label}'s terms before you confirm.`;
  }

  /* ---------------------------------------------------------------- the privacy gate (impact build R1) */
  // Copy of supabase/functions/assistant/privacy.ts and mobile/src/lib/privacyGate.ts. Terms not recorded,
  // training allowed, or training unknown on a free or unknown tier: manuscript text refused, unless the
  // writer overrides for that provider in overrideRisk()'s exact words. Synthetic generator text is exempt.
  const SYNTHETIC_MARKER = '⟦synthetic-saga⟧';
  const PLACEHOLDER = /\b(?:Character|Place|Faction|Object|Event|Arc|Symbol)-\d{3}\b/;
  function isSyntheticText(text) {
    return typeof text === 'string' && text.trimStart().startsWith(SYNTHETIC_MARKER) && PLACEHOLDER.test(text);
  }
  function isPlaceholderName(name) {
    return typeof name === 'string' && /^(?:Character|Place|Faction|Object|Event|Arc|Symbol)-\d{3}$/.test(name.trim());
  }
  function overrideRisk(label) {
    return `${label} may keep my unpublished manuscript and may use it to train its models. StoryMap has not ` +
      `confirmed ${label}'s terms. I accept that risk for ${label}.`;
  }
  function termsRisk(terms) {
    if (!terms || !terms.tier || !terms.training) return 'its tier and training terms are not recorded yet (unconfirmed)';
    if (terms.training === 'allowed') return `you recorded that its ${terms.tier === 'unknown' ? '' : `${terms.tier} `}terms allow training on what is sent`;
    if (terms.training === 'unknown' && terms.tier !== 'paid') {
      return `you recorded a ${terms.tier === 'free' ? 'free' : 'not-known'} tier and did not find whether it trains on what is sent`;
    }
    return null;
  }
  function manuscriptGate(cfg, provider, label, texts, exemptable = true) {
    if (exemptable && texts.length > 0 && texts.every(isSyntheticText)) return { ok: true, basis: 'synthetic' };
    const risk = termsRisk(cfg && cfg.provider_terms ? cfg.provider_terms[provider] : undefined);
    if (!risk) return { ok: true, basis: 'terms' };
    const o = cfg && cfg.manuscript_override ? cfg.manuscript_override[provider] : undefined;
    if (o && typeof o.at === 'string' && o.at && o.risk === overrideRisk(label)) return { ok: true, basis: 'override' };
    return {
      ok: false,
      reason: risk,
      error: `Your manuscript is not sent to ${label}: ${risk}. In Assistant settings, record ${label}'s terms ` +
        `as you read them, or override for ${label} there, which names the risk.`,
    };
  }

  root.AssistantKit = { POLISH_LIMITS, checkPolish, CARD_LINE, findWords, insertedText,
    PRESETS, KEY_SLOTS, SLOT_LABEL, JOBS, JOB_LABEL, EMBEDDING_MODEL, EMBEDDING_DIMENSION, HINT_NOTE, HINTS, capabilityKey, dataNotice,
    SYNTHETIC_MARKER, isSyntheticText, isPlaceholderName, overrideRisk, termsRisk, manuscriptGate };
})(typeof window !== 'undefined' ? window : globalThis);
