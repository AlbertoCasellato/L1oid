// Doubt: the words a model was unsure of, drawn faint. Optional and self-contained.
// The server keeps, for each reply written with "Fade unsure words" on (Settings > Chat), the words the model picked
// with little confidence (meta.doubt). Here they are faded in proportion to that confidence; a click shows what else
// the model weighed, and on the latest reply lets you take the other word and continue from there. "Second opinion"
// asks a model (the same or a stronger one) to check only those words.
// To take it all out: delete this file, the lines marked [doubt] in chat.js and other.js, and the doubt section of
// server.py (with its lines marked [doubt]).
import { h, clear, icon, api, ndjson, openModal, showError } from './dom.js';
import { S, settings, saveSettings, modelName, personaById } from './state.js';

const FAINT = 0.6; // the same as DOUBT_FAINT in server.py
const verdicts = new Map(); // message id -> [{ s, e, ok, fix, why }] from the last second opinion (code points)

/** Offsets from the server count characters (code points); the DOM counts UTF-16 units. */
function unitsOf(text) {
  const at = [];
  let i = 0;
  for (const ch of text) { at.push(i); i += ch.length; }
  at.push(i);
  return at;
}

const pct = (p) => `${Math.max(1, Math.round(p * 100))}%`;
export const hasDoubt = (m) => !!(m && m.role === 'assistant' && m.meta && Array.isArray(m.meta.doubt) && m.meta.doubt.length);

/**
 * Fades the unsure words of a rendered reply. The rendered text is matched back to the raw text piece by piece, so
 * markdown, maths and code do not get in the way: what cannot be matched is simply left as it is.
 * ctx: { canRoad, road(cut, token), refresh() }
 */
export function paintDoubt(el, m, ctx) {
  if (!settings().doubt || !hasDoubt(m)) return;
  const text = m.content;
  const at = unitsOf(text);
  const judged = verdicts.get(m.id) || [];
  const marks = m.meta.doubt
    .filter((d) => d.s >= 0 && d.s + [...d.w].length < at.length && text.slice(at[d.s], at[d.s + [...d.w].length]) === d.w)
    .map((d) => {
      const n = [...d.w].length;
      const v = judged.find((x) => d.s >= x.s && d.s < x.e);
      return { a: at[d.s], b: at[d.s + n], d, v };
    })
    .sort((x, y) => x.a - y.a);
  if (!marks.length) return;

  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('.katex, .code-head, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let cursor = 0, k = 0;
  for (const node of nodes) {
    const data = node.data;
    if (!data.trim()) continue;
    const pos = text.indexOf(data, cursor);
    if (pos < 0) continue;
    cursor = pos + data.length;
    while (k < marks.length && marks[k].b <= pos) k++;
    const inside = [];
    for (let j = k; j < marks.length && marks[j].a < cursor; j++) if (marks[j].a >= pos && marks[j].b <= cursor) inside.push(marks[j]);
    if (!inside.length) continue;
    const frag = document.createDocumentFragment();
    let last = pos;
    for (const mk of inside) {
      if (mk.a > last) frag.append(text.slice(last, mk.a));
      const ink = mk.v && mk.v.ok ? 1 : 0.3 + 0.7 * Math.min(1, mk.d.p / FAINT);
      const span = h('span.doubt', {
        class: mk.v ? (mk.v.ok ? 'checked-ok' : 'checked-fix') : '',
        style: { '--ink': ink.toFixed(2) }, tabindex: '0', role: 'button',
        'aria-label': `${mk.d.w}: the model was ${pct(mk.d.p)} sure`,
      }, text.slice(mk.a, mk.b));
      const open = (e) => { e.stopPropagation(); popover(span, m, mk, at, ctx); };
      span.addEventListener('click', open);
      span.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
      frag.append(span);
      last = mk.b;
    }
    if (last < cursor) frag.append(text.slice(last, cursor));
    node.replaceWith(frag);
  }
}

let closePop = null;

/** What the model weighed at this word, and the other roads it could have taken. */
function popover(anchor, m, mk, at, ctx) {
  if (closePop) closePop();
  const { d, v } = mk;
  const cut = at[Math.max(0, Math.min(at.length - 1, d.s + (d.o || 0)))];
  const alts = (d.a || []).filter(([t]) => t.trim());
  const row = (label, p, chosen, onClick) => h(onClick ? 'button.doubt-alt' : 'div.doubt-alt', {
    type: onClick ? 'button' : null, class: chosen ? 'chosen' : '', onclick: onClick,
    title: onClick ? 'Rewrite the reply from here with this word' : null,
  }, h('span.doubt-word', label.trim()), h('span.doubt-bar', h('i', { style: { width: pct(p) } })), h('span.doubt-pct', pct(p)));
  const pop = h('div.doubt-pop', { role: 'dialog', 'aria-label': `About “${d.w}”` },
    h('div.doubt-head', `${pct(d.p)} sure of “${d.w}”`),
    v ? h('div.doubt-verdict', { class: v.ok ? 'ok' : 'fix' }, v.ok ? [icon('check', 14), 'The second opinion agrees.']
      : [icon('warn', 14), h('span', 'Second opinion: ', h('b', v.fix), v.why ? ` (${v.why})` : '')]) : null,
    h('div.doubt-alts', row(d.w, d.p, true),
      alts.map(([t, p]) => row(t, p, false, ctx.canRoad ? () => { done(); ctx.road(cut, t); } : null))),
    alts.length && ctx.canRoad ? h('p.doubt-note', 'Pick another word to rewrite the reply from there on.')
      : alts.length ? null : h('p.doubt-note', 'No other word came close: it was unsure among many.'));
  (document.getElementById('layer') || document.body).append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, ht = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
  pop.style.top = `${r.bottom + 6 + ht > window.innerHeight ? Math.max(8, r.top - ht - 6) : r.bottom + 6}px`;
  const outside = (e) => { if (!pop.contains(e.target)) done(); };
  const key = (e) => { if (e.key === 'Escape') done(); };
  let closed = false, armT = 0;
  function done() {
    if (closed) return;
    closed = true;
    clearTimeout(armT);
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('scroll', done, true);
    closePop = null;
  }
  armT = setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', done, true);
  }, 0);
  closePop = done;
}

/** "n: OK" / "n: FIX new words | why" lines, as asked in server.py. */
function parseVerdicts(out, spots) {
  const got = new Map();
  for (const line of out.split('\n')) {
    const m = /^\s*\[*\s*(\d+)\s*\]*\s*[:.)\-–]\s*(OK|FIX)\b[\s:]*(.*)$/i.exec(line);
    if (!m) continue;
    const spot = spots.find((s) => s.n === Number(m[1]));
    if (!spot || got.has(spot.n)) continue;
    let [fix, why = ''] = m[3].split('|').map((x) => x.trim());
    fix = (fix || '').replace(/^["“'«\[]+|["”'»\]]+$/g, '').trim();
    const ok = m[2].toUpperCase() === 'OK' || !fix || fix.toLowerCase() === spot.w.toLowerCase();
    got.set(spot.n, { ...spot, ok, fix: ok ? '' : fix, why: ok ? '' : why });
  }
  return spots.map((s) => got.get(s.n) || { ...s, ok: null });
}

/** The menu entry under a reply, when it has faint words. */
export function doubtItem(m, chat, ctx) {
  if (!settings().doubt || !hasDoubt(m) || !chat || chat.draft) return null;
  return { label: 'Second opinion on the faint words', icon: 'eye', onClick: () => secondOpinion(m, chat, ctx) };
}

async function secondOpinion(m, chat, ctx) {
  const models = (S.ollama && S.ollama.models ? S.ollama.models : []).map((x) => x.name);
  const own = (chat.overrides || {}).base_model || (personaById(chat.persona_id) || {}).base_model || chat.model;
  const pick = h('select.field', { 'aria-label': 'Model that checks' },
    [...new Set([settings().doubtModel, own, ...models].filter(Boolean))].map((n) => h('option', { value: n, selected: n === (settings().doubtModel || own) }, modelName(n))));
  const out = h('div.doubt-results');
  let ctrl = null, results = null;
  const run = async () => {
    if (ctrl) return;
    ctrl = new AbortController();
    saveSettings({ doubtModel: pick.value });
    clear(out, h('p.hint', 'Reading the reply and checking the faint words…'), h('span.dots', h('i'), h('i'), h('i')));
    let text = '', spots = [], error = null;
    try {
      for await (const ev of ndjson(`/api/messages/${m.id}/second-opinion`, { model: pick.value }, ctrl.signal)) {
        if (ev.type === 'delta') text += ev.content;
        else if (ev.type === 'done') { error = ev.error; spots = ev.spots || []; if (ev.text) text = ev.text; }
      }
    } catch (e) { if (e.name !== 'AbortError') error = e.message; }
    ctrl = null;
    if (error) { clear(out, h('div.notice.error', icon('warn', 18), h('span', error))); return; }
    results = parseVerdicts(text, spots);
    verdicts.set(m.id, results.filter((r) => r.ok !== null));
    paint();
    ctx.refresh();
  };
  const at = unitsOf(m.content);
  const apply = async (list) => {
    let content = m.content;
    for (const r of [...list].sort((a, b) => b.s - a.s)) content = content.slice(0, at[r.s]) + r.fix + content.slice(at[r.e]);
    try {
      const res = await api('PATCH', `/api/messages/${m.id}`, { content });
      Object.assign(m, res.message);
      verdicts.set(m.id, []);
      ctx.refresh();
      return true;
    } catch (e) { showError(e); return false; }
  };
  const paint = () => {
    const fixes = results.filter((r) => r.ok === false);
    const fine = results.filter((r) => r.ok === true).length;
    const silent = results.filter((r) => r.ok === null).length;
    clear(out,
      h('p.hint', [fixes.length ? `${fixes.length} to change` : 'Nothing to change', fine ? `, ${fine} fine` : '',
        silent ? `, ${silent} the model did not answer about` : '', '.'].join('')),
      h('ul.doubt-list', results.map((r) => h('li', { class: r.ok === false ? 'fix' : r.ok ? 'ok' : 'none' },
        h('span.doubt-was', r.w),
        r.ok === false ? [h('span.doubt-arrow', '→'), h('b', r.fix), r.why ? h('span.hint', r.why) : null,
          h('button.btn.small', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; if (await apply([r])) close(); } }, 'Use it')]
          : h('span.hint', r.ok ? 'fine as it is' : 'no answer')))));
    if (fixAll) fixAll.hidden = fixes.length < 2;
  };
  let close = () => {}, fixAll = null;
  const modal = openModal({
    title: 'Second opinion', wide: true,
    body: h('div',
      h('p.hint', 'A model reads the reply and checks only the words drawn faint: are they right where they stand? A stronger model than the one that wrote it gives the most useful opinion; it reads the whole reply once, so it takes about as long as a short answer.'),
      h('label.form-row', h('span.label', 'Checked by'), pick),
      out),
    actions: [
      { label: 'Close', value: null },
      { label: 'Use all changes', onClick: async (c) => { if (results && await apply(results.filter((r) => r.ok === false))) c(); } },
      { label: 'Check', kind: 'primary', onClick: (c) => { close = c; run(); } },
    ],
    onClose: () => { if (ctrl) ctrl.abort(); },
  });
  fixAll = [...modal.el.querySelectorAll('.modal-foot .btn')].find((b) => b.textContent === 'Use all changes') || null;
  if (fixAll) fixAll.hidden = true;
}
