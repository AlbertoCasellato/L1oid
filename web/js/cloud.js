// Settings > Cloud models: Gemini, Groq, OpenRouter, Mistral, GitHub Models or any OpenAI-compatible service, next to
// Ollama. The server keeps the keys (never sent back here) and makes the cloud models look like Ollama's: they show
// up in every list of models as "model@service". Here: adding a service, choosing its models, and what you used today.
import { h, clear, icon, api, toast, showError, confirmDialog, openModal, fold } from './dom.js';
import { refreshOllama } from './state.js';

const SHORT_NOTE = {
  gemini: 'Free with Google account · Flash & Flash-Lite.',
  groq: 'Free, no card, ultra-fast open models (GPT-OSS, Qwen, Llama).',
  openrouter: 'One key for hundreds of models · :free tier available.',
  mistral: 'European provider · free tier with no card.',
  github: 'Free with a GitHub token (Models read permission).',
  custom: 'Any OpenAI-compatible /v1 endpoint (OpenAI, DeepSeek, LM Studio…).',
};

const fmt = (n) => Number(n || 0).toLocaleString();
const ctxLabel = (n) => (!n ? '' : n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : `${Math.round(n / 1000)}k`);
const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const when = (t) => {
  const d = new Date(t * 1000);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? `today at ${clock(t)}` : `${d.toLocaleDateString([], { weekday: 'long' })} at ${clock(t)}`;
};
const ext = (href, text) => h('a.cloud-link', { href, target: '_blank', rel: 'noopener noreferrer' }, text, ' ↗');

/** The section, drawn into box (and again after every change). */
export async function cloudSettings(box) {
  let data;
  try { data = await api('GET', '/api/cloud'); } catch (e) { clear(box, h('p.warn-text', e.message)); return; }
  const redraw = async () => { await refreshOllama(); cloudSettings(box); };
  const edit = data.can_edit;
  const taken = new Set(data.providers.map((p) => p.preset));
  clear(box,
    h('p.hint.section-note', 'Connect remote providers alongside local Ollama models (shown as ', h('code', 'model@provider'), ').'),
    data.providers.map((p) => providerCard(p, edit, redraw)),
    edit ? h('div.form-row', h('span.label', data.providers.length ? 'Add another service' : 'Add a service'),
      h('div.cloud-presets', data.presets.filter((x) => x.id === 'custom' || !taken.has(x.id)).map((x) => h('button.cloud-preset', { type: 'button', onclick: () => addDialog(x, redraw) },
        h('b', x.label), h('small', SHORT_NOTE[x.id] || x.note || ''))))) : h('p.hint', 'Cloud models are set up on the computer the app runs on.'),
    edit && data.providers.length ? h('label.toggle', h('input', { type: 'checkbox', checked: data.titles, onchange: async (e) => {
      try { await api('PATCH', '/api/cloud', { titles: e.currentTarget.checked }); toast('Saved'); } catch (err) { showError(err); }
    } }), h('span.toggle-text', h('span.label', 'Let cloud models name new chats'),
      h('span.hint', 'One more request for each new chat. Off, a chat with a cloud model is named after your first words, and your free requests go to the conversation.'))) : null,
    fold('cloud.privacy', 'Privacy & free-tier notes', 'What leaves your PC and how keys are stored',
      h('div.notice.cloud-risks', icon('lock', 18), h('div',
        h('b', 'Before you write to a cloud model'),
        h('ul',
          h('li', 'What you send (messages, the character’s instructions, attached text and pictures) leaves this computer and is read by the service. Ollama’s models never send anything anywhere.'),
          h('li', 'On free plans some services may keep what you send to improve their models, and people may read it: Mistral (unless you turn it off), OpenRouter’s free models. Google says it does not do it for people in the EU, Switzerland and the UK, even on the free plan. Write there nothing you would not post in public.'),
          h('li', 'The key is like a password: it stays in this app’s data folder on this computer and is never shown again here. If it leaks, delete it on the service’s site and make a new one.'),
          h('li', 'Free plans can change or end without notice, and a limit reached stops the replies until it starts again. As long as you add no card or credit, nothing can cost you money.'))))));
}

function providerCard(p, edit, redraw) {
  const u = p.usage || {};
  const used = Object.entries(u.models || {});
  const total = used.reduce((s, [, m]) => s + m.req, 0);
  const lim = u.limits || {};
  const left = lim['x-ratelimit-remaining-requests'];
  const status = h('div.cloud-status');
  const card = h('section.cloud-card',
    h('header.cloud-head', h('span.cloud-mark', icon('cloud', 18)),
      h('div.cloud-title', h('b', p.label), h('small', [p.key ? `key ${p.key}` : 'no key', p.base].filter(Boolean).join(' · '))),
      h('span.grow'),
      edit ? h('button.btn.small', { type: 'button', onclick: () => modelsDialog(p, redraw) }, 'Models') : null,
      edit ? h('button.btn.small.ghost', { type: 'button', onclick: () => keyDialog(p, redraw) }, 'Key') : null,
      edit ? h('button.btn.small.ghost.danger', { type: 'button', onclick: async () => {
        if (!await confirmDialog({ title: `Remove ${p.label}?`, message: 'Its models leave your lists and the key is deleted from this computer. Chats with them stay, but cannot go on until you choose another model.', confirm: 'Remove', danger: true })) return;
        try { await api('DELETE', `/api/cloud/providers/${p.id}`); toast(`${p.label} removed`); redraw(); } catch (e) { showError(e); }
      } }, 'Remove') : null),
    u.error && u.error.t > Date.now() / 1000 - 86400 ? h('div.cloud-error', icon('warn', 15), h('span', `${when(u.error.t)}, ${u.error.model}: ${u.error.msg}`)) : null,
    p.models.length ? h('table.cloud-table',
      h('thead', h('tr', h('th', 'Your models'), h('th', 'Requests today'), h('th', 'Tokens in / out'), h('th', ''))),
      h('tbody', p.models.map((m) => {
        const x = (u.models || {})[m.id] || { req: 0, in: 0, out: 0, refused: 0 };
        return h('tr', h('td', h('span.cloud-model', m.id), m.free ? h('span.tag', 'free') : null, m.vision ? h('span.tag', 'sees pictures') : null),
          h('td', fmt(x.req), x.refused ? h('span.cloud-refused', ` (${x.refused} refused)`) : null),
          h('td', `${fmt(x.in)} / ${fmt(x.out)}`),
          h('td', h('button.btn.small.ghost', { type: 'button', title: 'One short question, to see that it answers (it counts as one request)', onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try { const r = await api('POST', `/api/cloud/providers/${p.id}/try`, { model: m.id }); toast(`${m.id} (${r.seconds}s): ${r.text}`, '', 7000); } catch (err) { showError(err); }
            b.disabled = false;
            redraw();
          } }, 'Try')));
      })))
      : h('p.hint', edit ? 'No model chosen yet: Models, above.' : 'No model chosen yet.'),
    h('p.hint.cloud-today', total ? `Today, for ${p.label}: ${fmt(total)} request${total === 1 ? '' : 's'} from this app.` : `No request to ${p.label} today from this app.`,
      p.reset_at ? ` Its daily limits start again ${when(p.reset_at)}.` : ' Its limits count the last minute and the last 24 hours.',
      left != null ? ` ${p.label} said ${when(lim.at)}: ${fmt(left)} requests left${lim['x-ratelimit-limit-requests'] ? ` of ${fmt(lim['x-ratelimit-limit-requests'])}` : ''} for ${lim.model}${lim['x-ratelimit-reset-requests'] ? `, all back in ${lim['x-ratelimit-reset-requests']}` : ''}.` : ''),
    p.note ? h('p.hint', p.note) : null,
    h('div.cloud-links',
      p.limits_url ? ext(p.limits_url, `Your exact limits on ${p.label}`) : null,
      p.keys_url ? ext(p.keys_url, 'Your keys') : null,
      p.preset === 'openrouter' ? h('button.btn.small.ghost', { type: 'button', onclick: async () => {
        try {
          const r = await api('GET', `/api/cloud/providers/${p.id}/status`);
          const i = r.info || {};
          clear(status, h('p.hint', i.free_tier ? 'Free account (you have not bought credit). ' : 'You have bought credit. ',
            i.free_day ? `Free requests today: ${fmt(i.free_day.used)} used of ${fmt(i.free_day.limit)}. ` : '',
            i.spent != null ? `Spent so far: $${Number(i.spent).toFixed(4)}. ` : '', i.left != null ? `Left on this key: $${Number(i.left).toFixed(2)}.` : ''));
        } catch (e) { showError(e); }
      } }, 'Ask OpenRouter') : null),
    status);
  return card;
}

function addDialog(preset, redraw) {
  const key = h('input.field', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: preset.id === 'custom' ? 'If the service asks for one' : 'Paste the key here' });
  const name = h('input.field', { type: 'text', placeholder: 'DeepSeek, LM Studio…', maxlength: '40' });
  const base = h('input.field', { type: 'url', placeholder: 'https://api.example.com/v1', spellcheck: 'false' });
  const err = h('p.warn-text');
  const steps = preset.id === 'custom'
    ? [h('label.form-row', h('span.label', 'Name'), name), h('label.form-row', h('span.label', 'Address'), base,
      h('span.hint', 'The “base URL” of its OpenAI-compatible API, as its documentation writes it. LM Studio: http://localhost:1234/v1.')),
    h('label.form-row', h('span.label', 'Key'), key)]
    : [h('ol.cloud-steps',
      h('li', 'Open ', ext(preset.keys_url, preset.keys_url.replace(/^https:\/\//, '').split('/')[0]), ', sign in, and make a new key (“Create API key”). ',
        preset.id === 'github' ? 'Choose a fine-grained token with the permission “Models: read” and nothing else.' : 'Copy it.'),
      h('li', 'Paste it here: it is tried at once (no message is sent, only the list of models is asked).')),
    h('label.form-row', h('span.label', 'Key'), key)];
  openModal({
    title: `Add ${preset.label}`, wide: true,
    body: h('div.cloud-add', preset.note ? h('p.modal-text.dim', preset.note) : null, steps, err),
    actions: [{ label: 'Cancel' }, { label: 'Connect', kind: 'primary', submit: true, onClick: async (close) => {
      err.textContent = '';
      try {
        const r = await api('POST', '/api/cloud/providers', { preset: preset.id, key: key.value.trim(), label: name.value.trim(), base: base.value.trim() });
        close();
        toast(`${r.provider.label} is connected: ${r.available.length} models`);
        await refreshOllama();
        modelsDialog(r.provider, redraw, r.available);
      } catch (e) { err.textContent = e.message; }
    } }],
  });
}

function keyDialog(p, redraw) {
  const key = h('input.field', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'The new key' });
  openModal({
    title: `A new key for ${p.label}`,
    body: h('div', h('p.modal-text.dim', `The key now is ${p.key || 'empty'}. The new one is tried before it replaces it.`), h('label.form-row', h('span.label', 'Key'), key),
      p.keys_url ? h('p.hint', ext(p.keys_url, 'Your keys')) : null),
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async (close) => {
      try { await api('PATCH', `/api/cloud/providers/${p.id}`, { key: key.value }); close(); toast('Key saved'); redraw(); } catch (e) { showError(e); }
    } }],
  });
}

async function modelsDialog(p, redraw, given) {
  let list = given;
  const box = h('div.cloud-pick', h('p.dim', 'Asking for the list of models…'));
  const search = h('input.field', { type: 'search', placeholder: 'Filter', 'aria-label': 'Filter the models' });
  const freeOnly = h('input', { type: 'checkbox', checked: !!p.free_filter });
  const chosen = new Set(p.models.map((m) => m.id));
  const count = h('span.dim');
  const paint = () => {
    if (!list) return;
    const q = search.value.trim().toLowerCase();
    const rows = list.filter((m) => (!q || m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q)) && (!freeOnly.checked || !p.free_filter || m.free || chosen.has(m.id)));
    count.textContent = `${chosen.size} chosen`;
    clear(box, rows.length ? rows.slice(0, 300).map((m) => h('label.cloud-pick-row', { class: chosen.has(m.id) ? 'on' : '' },
      h('input', { type: 'checkbox', checked: chosen.has(m.id), onchange: (e) => { if (e.currentTarget.checked) chosen.add(m.id); else chosen.delete(m.id); e.currentTarget.closest('label').classList.toggle('on', e.currentTarget.checked); count.textContent = `${chosen.size} chosen`; } }),
      h('span.cloud-pick-t', h('b', m.id), m.name && m.name !== m.id ? h('small', m.name) : null),
      (p.suggest || []).includes(m.id) ? h('span.tag.ok', 'a good start') : null,
      m.free ? h('span.tag', 'free') : null,
      m.vision ? h('span.tag', 'sees pictures') : null,
      m.ctx ? h('span.tag', ctxLabel(m.ctx)) : null)) : h('p.dim', 'Nothing matches.'));
  };
  search.addEventListener('input', paint);
  freeOnly.addEventListener('change', paint);
  openModal({
    title: `${p.label}: which models?`, wide: true,
    body: h('div', h('p.modal-text.dim', 'The ones you tick appear in your lists of models. ', p.limits_url ? ext(p.limits_url, 'How many requests each one allows you') : null),
      h('div.cloud-pick-tools', search, p.free_filter ? h('label.inline-check', freeOnly, ' Only the free ones') : null, h('span.grow'), count), box),
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: async (close) => {
      try {
        const keep = (list || []).filter((m) => chosen.has(m.id)).concat(p.models.filter((m) => chosen.has(m.id) && !(list || []).some((x) => x.id === m.id)));
        await api('PATCH', `/api/cloud/providers/${p.id}`, { models: keep.map((m) => ({ id: m.id, ctx: m.ctx, vision: m.vision, free: m.free })) });
        close();
        toast(`${keep.length} model${keep.length === 1 ? '' : 's'} of ${p.label} in your lists`);
        redraw();
      } catch (e) { showError(e); }
    } }],
  });
  if (!list) {
    try { list = (await api('GET', `/api/cloud/providers/${p.id}/models`)).available; } catch (e) { clear(box, h('p.warn-text', e.message)); return; }
  }
  paint();
}
