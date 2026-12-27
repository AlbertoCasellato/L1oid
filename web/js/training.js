// Training: in a training chat every reply comes in a few versions; you like the ones you would want and dislike the
// others (with a reason, if you like). When you ask, the model reads your judgements and sums them up in a few short
// lessons, which go into its system prompt. Nothing changes until you have read and kept them.
import { h, clear, icon, api, ndjson, toast, showError, openModal, confirmDialog } from './dom.js';
import { S, personaById, settings, saveSettings, modelName } from './state.js';

/** The training settings of a chat ({n}), or null when it is an ordinary chat. */
export const trainingOf = (chat) => (chat && chat.persona_id && chat.overrides && chat.overrides.training) || null;

/** 👍 👎 under a reply, and a line to say why. onDone gets the message as it is now. */
export function judgeEl(m, onDone) {
  const meta = m.meta || {};
  const why = h('input.field.judge-why', { type: 'text', maxlength: '300', value: meta.note || '', placeholder: meta.verdict > 0 ? 'What did you like? (optional)' : 'What was wrong? (optional)',
    'aria-label': 'Why (optional)', hidden: !meta.verdict });
  const send = async (verdict, note) => {
    try {
      const r = await api('POST', `/api/messages/${m.id}/judge`, { verdict, note });
      onDone(r.message, r.training);
    } catch (e) { showError(e); }
  };
  const btn = (v, ic, label) => h('button.msg-act.judge-btn', { type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(meta.verdict === v),
    class: meta.verdict === v ? (v > 0 ? 'liked' : 'disliked') : '', onclick: () => send(meta.verdict === v ? 0 : v, meta.verdict === v ? '' : why.value.trim()) }, icon(ic, 16));
  why.addEventListener('change', () => { if (meta.verdict) send(meta.verdict, why.value.trim()); });
  why.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); why.blur(); } });
  return h('div.judge', btn(1, 'thumbUp', 'I want replies like this'), btn(-1, 'thumbDown', 'Not like this'), why);
}

/** The settings of a training chat, for its side panel. */
export function trainingRows(chat, ov, changed, persona) {
  const box = h('div.training-rows');
  const paint = () => {
    const tr = ov.training;
    const on = h('input', { type: 'checkbox', checked: !!tr });
    on.addEventListener('change', () => {
      if (on.checked) ov.training = { n: 2 }; else delete ov.training;
      changed(); paint();
    });
    const count = h('select.field.mini-select', { 'aria-label': 'Versions of every reply' },
      [1, 2, 3, 4].map((n) => h('option', { value: n, selected: tr && tr.n === n }, n === 1 ? 'one version' : `${n} versions`)));
    count.addEventListener('change', () => { ov.training = { n: Number(count.value) }; changed(); });
    clear(box,
      h('label.toggle', on, h('span.toggle-text', h('span.label', 'Training'),
        h('span.hint', `Every reply comes in a few versions. Like the ones you would want, dislike the others; then ${persona.name} learns from it.`))),
      tr ? h('div.inline.training-line', h('span.hint', 'Each reply in'), count) : null,
      h('button.btn.small.ghost', { type: 'button', onclick: () => learnDialog(persona.id) }, icon('cap', 15), 'Learn from my judgements'));
  };
  paint();
  return box;
}

/** Read the judgements, write new lessons, show them, keep them if you agree. */
export async function learnDialog(pid) {
  const persona = personaById(pid);
  if (!persona) return;
  let stats = { total: 0, fresh: 0, good: 0, bad: 0 };
  try { stats = (await api('GET', `/api/personas/${pid}/training`)).training; } catch (e) { showError(e); return; }
  const models = [...new Set([persona.base_model, ...(S.ollama.models || []).map((x) => x.name)])];
  const pick = settings().learnModel && models.includes(settings().learnModel) ? settings().learnModel : persona.base_model;
  const sel = h('select.field', { 'aria-label': 'Model that learns' }, models.map((n) => h('option', { value: n, selected: n === pick },
    n === persona.base_model ? `${modelName(n)} (its own)` : modelName(n))));
  sel.addEventListener('change', () => saveSettings({ learnModel: sel.value }));
  const count = h('p.hint');
  const paintCount = () => {
    count.textContent = stats.total
      ? `${stats.good} liked and ${stats.bad} disliked replies, ${stats.fresh} of them new since the last lessons.`
      : 'No judgements yet. In a training chat, like and dislike a few replies first.';
  };
  paintCount();
  const writing = h('pre.learn-writing', { hidden: true });
  const out = h('textarea.field.learn-out', { rows: 8, maxlength: '1500', hidden: true, 'aria-label': 'Lessons' });
  const now = h('details.more', { hidden: !persona.lessons }, h('summary', 'What it follows now'), h('pre.learn-now', persona.lessons || ''));
  const status = h('p.hint', { 'aria-live': 'polite' });
  let keys = [];
  let ctrl = null;
  const learnBtn = h('button.btn.primary', { type: 'button', disabled: !stats.total, onclick: () => learn() }, icon('cap', 16), 'Learn');
  const keepBtn = h('button.btn.primary', { type: 'button', hidden: true, onclick: () => keep() }, 'Keep these lessons');
  const exportLink = h('a.btn.small.ghost', { href: `/api/personas/${pid}/training/export`, download: '', hidden: !stats.total,
    title: 'Liked and disliked replies to the same message, one JSON line each: what preference training (DPO) on a stronger computer expects' }, icon('download', 14), 'Dataset');
  const forgetBtn = h('button.btn.small.ghost', { type: 'button', hidden: !stats.total, onclick: async () => {
    if (!(await confirmDialog({ title: 'Forget the judgements?', message: 'Every like and dislike for this model is deleted. Its lessons stay as they are.', confirm: 'Forget', danger: true }))) return;
    try { stats = (await api('DELETE', `/api/personas/${pid}/training`)).training; paintCount(); learnBtn.disabled = true; forgetBtn.hidden = true; exportLink.hidden = true; } catch (e) { showError(e); }
  } }, 'Forget them');

  async function learn() {
    learnBtn.disabled = true;
    out.hidden = true; keepBtn.hidden = true;
    writing.hidden = false; writing.textContent = '';
    status.textContent = `${modelName(sel.value)} is reading your judgements. On a slow computer this takes a minute or two.`;
    ctrl = new AbortController();
    let done = null;
    try {
      for await (const ev of ndjson(`/api/personas/${pid}/learn`, { model: sel.value }, ctrl.signal)) {
        if (ev.type === 'delta') { writing.textContent += ev.content || ''; writing.scrollTop = writing.scrollHeight; }
        else if (ev.type === 'done') done = ev;
      }
    } catch (e) { if (e.name !== 'AbortError') showError(e); }
    ctrl = null;
    writing.hidden = true;
    learnBtn.disabled = false;
    clear(learnBtn, icon('cap', 16), 'Learn again');
    if (!done) { status.textContent = ''; return; }
    if (done.error) { status.textContent = done.error; return; }
    keys = done.keys || [];
    out.value = done.lessons;
    out.hidden = false; keepBtn.hidden = false;
    status.textContent = 'Change anything you like, then keep them. They replace what it follows now.';
    out.focus();
  }

  async function keep() {
    try {
      const r = await api('POST', `/api/personas/${pid}/lessons`, { lessons: out.value, keys });
      Object.assign(persona, r.persona);
      toast(`${persona.name} will follow these lessons from the next reply.`);
      modal.close();
    } catch (e) { showError(e); }
  }

  const modal = openModal({
    title: `Teach ${persona.name}`,
    body: h('div.learn',
      count,
      h('div.form-row', h('span.label', 'Who learns'), sel,
        h('span.hint', 'It reads your judgements and writes a few short lessons. A bigger model here learns better; the lessons are then followed by its own.')),
      h('div.inline.learn-actions', learnBtn, h('span.grow'), exportLink, forgetBtn),
      status, writing, out, keepBtn, now),
    actions: [],
    onClose: () => { if (ctrl) ctrl.abort(); },
  });
}
