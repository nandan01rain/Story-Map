/* Provenance for the web apps (Stage 7, handoff §63): where the text came from.
 *
 * The web copy of mobile/src/lib/provenance.ts + fingerprint.ts, shared by index.html and
 * studio.html. A record to help the writer keep his own rule -- it may fix, never add -- not a lock:
 * nothing here blocks typing or pasting, and retyping an assistant's words cannot be told from typing.
 *
 * In a browser a paste is a paste (the paste event), so: typed characters from beforeinput, pastes
 * from paste and drop. A paste of PASTE_THRESHOLD characters or more is MARKED -- as assistant text
 * when any run of eight of its words was in a recent assistant reply (assistant_output_hashes),
 * otherwise as "pasted, source unknown" -- and a note says so at once.
 *
 * The fingerprint functions must hash exactly as the server's and the phone's do;
 * supabase/tests/stage7_authorship.ts checks this file against both.
 *
 *   Provenance.init(supabaseClient)
 *   Provenance.attach(textareaOrContentEditable, () => ({ projectId, type: 'chapter'|'scene', id }))
 *   Provenance.mount(container, { type, id, getContent })   // the line + marks under the text
 *   Provenance.loadProject(projectId)                        // one request for every row
 */
(function (root) {
  'use strict';
  const PASTE_THRESHOLD = 80;
  const RECENT_DAYS = 30;
  const SHINGLE = 8;
  const MARK_TEXT_MAX = 4000;
  const NOT_KEPT = 'Not kept: paste supabase/migrations/20261212_provenance.sql once to keep this record.';

  // ---- pure: identical in behaviour to fingerprint.ts and provenance.ts ----------------------
  function hash53(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }
  function fingerprintWords(text) {
    return text.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9à-ɏα-ωа-яऀ-ॿ]+/g) || [];
  }
  function fingerprint(text) {
    const w = fingerprintWords(text);
    if (w.length === 0) return [];
    if (w.length < SHINGLE) return [hash53(w.join(' '))];
    const out = new Set();
    for (let i = 0; i + SHINGLE <= w.length; i++) out.add(hash53(w.slice(i, i + SHINGLE).join(' ')));
    return [...out];
  }
  function matchPaste(text, outputs) {
    const fp = fingerprint(text);
    if (!fp.length || !outputs.length) return { share: 0, matched_at: null };
    const when = new Map();
    for (const o of outputs) for (const h of o.hashes || []) {
      const n = Number(h);
      if (!when.has(n) || when.get(n) < o.created_at) when.set(n, o.created_at);
    }
    let hits = 0, latest = null;
    for (const h of fp) { const at = when.get(h); if (at) { hits++; if (!latest || at > latest) latest = at; } }
    return { share: hits / fp.length, matched_at: latest };
  }
  function markFor(text, outputs, at) {
    const m = matchPaste(text, outputs);
    const mark = { kind: m.share > 0 ? 'ai_text' : 'pasted_unknown', chars: text.length, text: text.slice(0, MARK_TEXT_MAX), at: at || new Date().toISOString() };
    if (m.share > 0) { mark.matched_at = m.matched_at; mark.share = Math.round(m.share * 100) / 100; }
    return mark;
  }
  function typedShare(p) {
    const all = p.typed + p.pasted + p.ai_pasted + p.polished;
    return all > 0 ? p.typed / all : null;
  }

  // ---- the record ----------------------------------------------------------------------------
  let client = null, supported = true, outputs = null, timer = null, lastMark = null;
  const rows = new Map(), pending = new Map(), views = new Set();
  const key = (type, id) => type + ':' + id;
  const EMPTY = () => ({ typed: 0, pasted: 0, ai_pasted: 0, polished: 0, marks: [] });
  const missing = (e) => !!e && (['42P01', 'PGRST205', 'PGRST202', '42883'].includes(e.code) || /text_provenance|add_provenance|assistant_output_hashes/.test(e.message || ''));

  function view(type, id) {
    const r = rows.get(key(type, id)) || EMPTY(), p = pending.get(key(type, id));
    if (!p) return r;
    return { typed: r.typed + p.typed, pasted: r.pasted + p.pasted, ai_pasted: r.ai_pasted + p.ai_pasted, polished: r.polished + p.polished, marks: [...(r.marks || []), ...p.marks], created_at: r.created_at };
  }
  function add(t, d) {
    if (!t || !t.id || !t.projectId) return;
    const k = key(t.type, t.id);
    const p = pending.get(k) || Object.assign(EMPTY(), { projectId: t.projectId, type: t.type, id: t.id });
    p.typed += d.typed || 0; p.pasted += d.pasted || 0; p.ai_pasted += d.ai_pasted || 0; p.polished += d.polished || 0;
    if (d.marks) p.marks.push(...d.marks);
    pending.set(k, p);
    redraw(k);
    clearTimeout(timer); timer = setTimeout(flush, d.marks ? 0 : 10000);
  }
  async function flush() {
    if (!client || !supported) return;
    for (const [k, p] of [...pending]) {
      pending.delete(k); // taken now; anything typed while the request is out starts a fresh entry
      const { data, error } = await client.rpc('add_provenance', { p_project: p.projectId, p_type: p.type, p_target: p.id, p_typed: p.typed, p_pasted: p.pasted, p_ai: p.ai_pasted, p_polished: p.polished, p_marks: p.marks });
      if (error) {
        if (missing(error)) supported = false;
        // put it back, merged with whatever arrived meanwhile, for the next try
        const now = pending.get(k);
        if (now) { p.typed += now.typed; p.pasted += now.pasted; p.ai_pasted += now.ai_pasted; p.polished += now.polished; p.marks.push(...now.marks); }
        pending.set(k, p);
        if (!supported) { redraw(k); return; }
        continue;
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (row) rows.set(k, row);
      redraw(k);
    }
  }
  async function recentOutputs(projectId) {
    if (outputs && outputs.projectId === projectId && Date.now() - outputs.at < 60000) return outputs.list;
    if (!client) return [];
    const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
    const { data, error } = await client.from('assistant_output_hashes').select('hashes, created_at').eq('project_id', projectId).gte('created_at', since);
    if (missing(error)) supported = false;
    const list = error ? [] : (data || []);
    if (!error) outputs = { projectId, at: Date.now(), list };
    return list;
  }
  async function onPaste(t, text) {
    if (!t || !t.id) return;
    if (text.length < PASTE_THRESHOLD) { add(t, { pasted: text.length }); return; }
    const mark = markFor(text, await recentOutputs(t.projectId));
    lastMark = { key: key(t.type, t.id), mark };
    add(t, mark.kind === 'ai_text' ? { ai_pasted: text.length, marks: [mark] } : { pasted: text.length, marks: [mark] });
    toast(mark);
  }

  // ---- what the writer sees ------------------------------------------------------------------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
  function style() {
    if (document.getElementById('pv-style')) return;
    const s = document.createElement('style'); s.id = 'pv-style';
    s.textContent = `.pv-line{font-size:12.5px;color:var(--faint,#9a8f7c);margin:6px 0;cursor:pointer;user-select:none}
.pv-list{font-size:12.5px;color:var(--faint,#9a8f7c);margin:4px 0 10px}
.pv-mark{border-left:2px solid var(--border,#6b5a3e);padding-left:8px;margin:6px 0}
.pv-mark b{color:var(--dim,#c8bba2);font-weight:600}.pv-mark.ai b{color:var(--gold,#c9a45c)}
.pv-mark i{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60ch}
.pv-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:min(560px,92vw);z-index:99999;background:#2a2016;color:#efe4cf;border:1px solid #6b5a3e;border-radius:10px;padding:12px 16px;font-size:14px;line-height:1.45;box-shadow:0 6px 24px rgba(0,0,0,.35)}
.pv-toast.ai{border-color:#c9a45c}`;
    document.head.appendChild(s);
  }
  function toast(mark) {
    style();
    const el = document.createElement('div');
    el.className = 'pv-toast' + (mark.kind === 'ai_text' ? ' ai' : '');
    el.innerHTML = esc(mark.kind === 'ai_text'
      ? `Pasted ${mark.chars} characters — this matches an assistant reply${mark.matched_at ? ' from ' + day(mark.matched_at) : ''}. Marked as assistant text.`
      : `Pasted ${mark.chars} characters — pasted, source unknown. Marked.`) + (supported ? '' : '<br><span style="opacity:.8">' + esc(NOT_KEPT) + '</span>');
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 9000);
  }
  function draw(v) {
    const p = view(v.type, v.id), share = typedShare(p), added = p.typed + p.pasted + p.ai_pasted + p.polished;
    if (share === null && !p.marks.length) { v.el.innerHTML = ''; return; }
    const content = v.getContent ? v.getContent() : '';
    v.el.innerHTML = `<div class="pv-line" data-pv-toggle>${share !== null ? `Typed by you: ${Math.round(share * 100)}% of ${added.toLocaleString()} characters added` : 'Nothing typed here yet'}${p.created_at ? ' since ' + day(p.created_at) : ''}${p.marks.length ? ` · ${p.marks.length} marked ${p.marks.length === 1 ? 'paste' : 'pastes'}` : ''} ${v.open ? '▾' : '▸'}</div>` +
      (v.open ? `<div class="pv-list">Typed ${p.typed.toLocaleString()} · pasted, source unknown ${p.pasted.toLocaleString()} · pasted from an assistant ${p.ai_pasted.toLocaleString()} · changed by an accepted edit ${p.polished.toLocaleString()} (characters). Retyping cannot be told from typing.${supported ? '' : '<br>' + esc(NOT_KEPT)}
        ${p.marks.map((m) => `<div class="pv-mark${m.kind === 'ai_text' ? ' ai' : ''}"><b>${m.kind === 'ai_text' ? 'Assistant text' : 'Pasted, source unknown'} · ${day(m.at)} · ${m.chars} characters${content && !content.includes(m.text) ? ' · no longer in the text as pasted' : ''}</b><i>${esc(m.text)}</i></div>`).join('')}</div>` : '');
  }
  function redraw(k) { for (const v of [...views]) { if (!v.el.isConnected) { views.delete(v); continue; } if (!k || key(v.type, v.id) === k) draw(v); } }

  root.Provenance = {
    PASTE_THRESHOLD, RECENT_DAYS, SHINGLE,
    hash53, fingerprintWords, fingerprint, matchPaste, markFor, typedShare,
    init(sb) { client = sb; },
    get supported() { return supported; },
    get lastMark() { return lastMark; },
    attach(el, target) {
      if (!el || el.dataset.pvAttached) return;
      el.dataset.pvAttached = '1';
      const t = () => (typeof target === 'function' ? target() : target);
      el.addEventListener('paste', (e) => { const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || ''; if (text) onPaste(t(), text); });
      el.addEventListener('drop', (e) => { const text = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || ''; if (text) onPaste(t(), text); });
      el.addEventListener('beforeinput', (e) => {
        const it = e.inputType || '';
        if (it === 'insertText' || it === 'insertReplacementText') add(t(), { typed: (e.data || '').length });
        else if (it === 'insertLineBreak' || it === 'insertParagraph') add(t(), { typed: 1 });
      });
      el.addEventListener('compositionend', (e) => { if (e.data) add(t(), { typed: e.data.length }); });
    },
    mount(el, opts) {
      if (!el) return;
      style();
      for (const v of views) if (v.el === el) views.delete(v);
      const v = { el, type: opts.type, id: opts.id, getContent: opts.getContent, open: false };
      views.add(v);
      el.onclick = (e) => { if (e.target.closest('[data-pv-toggle]')) { v.open = !v.open; draw(v); } };
      draw(v);
      if (!rows.has(key(v.type, v.id)) && client && supported) {
        client.from('text_provenance').select('*').eq('target_type', v.type).eq('target_id', v.id).maybeSingle().then(({ data, error }) => {
          if (missing(error)) supported = false;
          else if (data) { rows.set(key(v.type, v.id), data); draw(v); }
        });
      }
    },
    async loadProject(projectId) {
      if (!client || !supported) return;
      const { data, error } = await client.from('text_provenance').select('*').eq('project_id', projectId);
      if (missing(error)) { supported = false; return; }
      for (const r of data || []) rows.set(key(r.target_type, r.target_id), r);
      redraw();
    },
    /** An accepted assistant fix of n characters: counted as polished, not typed (handoff §64). */
    polish(projectId, type, id, n) { add({ projectId, type, id }, { polished: Math.max(1, n | 0) }); return flush(); },
    flush,
  };
})(typeof window !== 'undefined' ? window : globalThis);
