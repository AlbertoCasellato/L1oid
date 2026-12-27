// Controls shared by the model editor, the template editor and the per-chat settings panel.
import { h, clear, icon, iconBtn, openMenu, openModal, fmtCount } from './dom.js';
import { PARAMS, TRAIT_PRESETS, composeSystem } from './templates.js';

// ---------------------------------------------------------------- generation settings
/**
 * One row for an Ollama option.
 * get() returns the value set here (or undefined), set(v) stores it (undefined removes it),
 * inherited is what applies when nothing is set here (shown as the placeholder).
 */
export function paramRow(p, { get, set, inherited, compact = false }) {
  const cur = get();
  const fallback = inherited != null ? inherited : p.def;
  let controls;
  if (p.choices) {
    const all = [...new Set([...p.choices, cur, inherited].filter((v) => v != null))].sort((a, b) => a - b);
    const sel = h('select.field', { 'aria-label': p.label },
      h('option', { value: '' }, inherited != null ? `${inherited.toLocaleString('en-US')} (the model’s setting)` : 'Model default'),
      all.map((c) => h('option', { value: String(c), selected: cur === c }, `${c.toLocaleString('en-US')} tokens`)));
    sel.addEventListener('change', () => set(sel.value === '' ? undefined : parseInt(sel.value, 10)));
    controls = [sel];
  } else {
    const num = h('input.field.num', { type: 'number', min: String(p.min), max: String(p.max), step: String(p.step),
      placeholder: inherited != null ? String(inherited) : 'default', value: cur != null ? String(cur) : '', 'aria-label': p.label });
    let range = null;
    const clearBtn = iconBtn('x', `Back to ${inherited != null ? 'the model’s setting' : 'the default'} for ${p.label}`, () => {
      num.value = '';
      if (range) { range.value = String(fallback != null ? fallback : p.min); range.classList.add('unset'); }
      set(undefined);
      clearBtn.hidden = true;
    }, 'tiny');
    clearBtn.hidden = cur == null;
    if (!p.numberOnly) {
      range = h('input', { type: 'range', min: String(p.min), max: String(p.max), step: String(p.step),
        value: String(cur != null ? cur : fallback), class: cur == null ? 'unset' : '', 'aria-label': p.label });
      range.addEventListener('input', () => { num.value = range.value; range.classList.remove('unset'); set(parseFloat(range.value)); clearBtn.hidden = false; });
    }
    num.addEventListener('input', () => {
      const v = num.value === '' ? undefined : parseFloat(num.value);
      const ok = v !== undefined && !Number.isNaN(v);
      set(ok ? v : undefined);
      clearBtn.hidden = !ok;
      if (range) { range.classList.toggle('unset', !ok); if (ok) range.value = String(v); }
    });
    controls = [range, num, clearBtn];
  }
  return h('div.param', { class: compact ? 'compact' : '' },
    h('div.param-text', h('span.label', p.label), h('span.hint', p.hint)),
    h('div.param-controls', controls));
}

/** All the option rows, with the less common ones folded away. */
export function paramRows({ get, set, inherited = {}, compact = false }) {
  const row = (p) => paramRow(p, { get: () => get(p.key), set: (v) => set(p.key, v), inherited: inherited[p.key], compact });
  const stopInput = h('input.field', { type: 'text', placeholder: inherited.stop ? inherited.stop.join(', ') : 'Optional, separated by commas', value: (get('stop') || []).join(', ') });
  stopInput.addEventListener('input', () => {
    const list = stopInput.value.split(',').map((s) => s.trim()).filter(Boolean);
    set('stop', list.length ? list : undefined);
  });
  return [
    PARAMS.filter((p) => !p.advanced).map(row),
    h('details.more', h('summary', 'More settings'),
      PARAMS.filter((p) => p.advanced).map(row),
      h('div.param', { class: compact ? 'compact' : '' },
        h('div.param-text', h('span.label', 'Stop words'), h('span.hint', 'The reply ends as soon as one of these appears.')),
        h('div.param-controls', stopInput))),
  ];
}

// ---------------------------------------------------------------- custom parameters
const KIND_NAMES = { choice: 'List of choices', scale: 'Scale', toggle: 'On/off switch', text: 'Free text' };

/** The control that picks a value for one custom parameter (in a chat, or as the default in the editor). */
export function traitValue(t, value, onChange, fmt = (s) => s) {
  if (t.kind === 'choice') {
    const opts = (t.options || []).filter((o) => o.label && o.label.trim());
    const box = h('div.choice-chips', { role: 'radiogroup', 'aria-label': t.name });
    const paint = (v) => clear(box, opts.map((o) => h('button.choice-chip', { type: 'button', role: 'radio', title: o.meaning ? fmt(o.meaning) : null,
      'aria-checked': String(o.label === v), onclick: () => { paint(o.label); onChange(o.label); } }, fmt(o.label))));
    paint(opts.some((o) => o.label === value) ? value : (opts[0] && opts[0].label));
    return box;
  }
  if (t.kind === 'scale') {
    const out = h('span.scale-num', String(value));
    const r = h('input', { type: 'range', min: '1', max: String(t.max), step: '1', value: String(value), 'aria-label': t.name });
    r.addEventListener('input', () => { out.textContent = r.value; onChange(parseInt(r.value, 10)); });
    // the slider gets a row of its own: what the two ends mean goes underneath, however long it is
    return h('div.scale', h('div.scale-row', r, out),
      t.low || t.high ? h('div.scale-ends', h('span.hint', fmt(t.low || '')), h('span.hint', fmt(t.high || ''))) : null);
  }
  if (t.kind === 'toggle') {
    const c = h('input', { type: 'checkbox', checked: value === true, 'aria-label': t.name });
    const state = h('span.hint', value === true ? 'On' : 'Off');
    c.addEventListener('change', () => { state.textContent = c.checked ? 'On' : 'Off'; onChange(c.checked); });
    return h('label.switch-row', c, state);
  }
  const i = h('input.field', { type: 'text', value: value || '', placeholder: 'Empty: the model is told nothing about this', 'aria-label': t.name });
  i.addEventListener('input', () => onChange(i.value));
  return i;
}

/** Editor for the definitions of custom parameters. Changes `traits` in place and calls onChange after each edit. */
export function traitsEditor(traits, onChange) {
  const box = h('div.traits');
  const input = (obj, key, placeholder, cls = '') => {
    const i = h(`input.field${cls}`, { type: 'text', value: obj[key] || '', placeholder, autocomplete: 'off' });
    i.addEventListener('input', () => { obj[key] = i.value; onChange(); });
    return i;
  };
  const card = (t, index) => {
    const valueBox = h('div.trait-value');
    const paintValue = () => clear(valueBox, h('span.hint', 'Starts as'), traitValue(t, t.value, (v) => { t.value = v; onChange(); }));
    let detail;
    if (t.kind === 'choice') {
      const list = h('div.trait-options');
      const paintOpts = () => {
        clear(list, t.options.map((o, i) => {
          const label = input(o, 'label', 'Choice', '.opt-label');
          label.addEventListener('input', () => { if (!t.options.some((x) => x.label === t.value)) t.value = (t.options.find((x) => x.label.trim()) || { label: '' }).label; paintValue(); });
          return h('div.trait-option', label, input(o, 'meaning', 'What it means for the model (optional)'),
            iconBtn('x', 'Remove this choice', () => { t.options.splice(i, 1); if (!t.options.some((x) => x.label === t.value)) t.value = t.options[0] ? t.options[0].label : ''; onChange(); paintOpts(); paintValue(); }, 'tiny'));
        }), h('button.btn.small.ghost', { type: 'button', onclick: () => { t.options.push({ label: '', meaning: '' }); paintOpts(); const all = list.querySelectorAll('.opt-label'); all[all.length - 1].focus(); } }, icon('plus', 14), 'Add a choice'));
      };
      paintOpts();
      detail = list;
    } else if (t.kind === 'scale') {
      const max = h('select.field.narrow', [3, 5, 7, 10].map((n) => h('option', { value: String(n), selected: t.max === n }, `1 to ${n}`)));
      max.addEventListener('change', () => { t.max = parseInt(max.value, 10); t.value = Math.min(t.value, t.max); onChange(); paintValue(); });
      const low = input(t, 'low', 'What 1 means, e.g. distant'), high = input(t, 'high', `What the top means, e.g. devoted`);
      [low, high].forEach((x) => x.addEventListener('input', paintValue));
      detail = h('div.trait-scale', max, low, high);
    } else if (t.kind === 'toggle') {
      detail = h('div.trait-toggle',
        input(t, 'on', 'When on, tell the model… e.g. {{char}} swears freely.'),
        input(t, 'off', 'When off, tell the model… (optional)'));
    } else detail = null;
    const name = input(t, 'name', 'Name, e.g. Personality', '.trait-name');
    return h('div.trait',
      h('div.trait-head', name, h('span.tag', KIND_NAMES[t.kind]),
        index > 0 ? iconBtn('up', 'Move up', () => { traits.splice(index - 1, 0, traits.splice(index, 1)[0]); onChange(); paint(); }, 'tiny') : null,
        iconBtn('trash', 'Remove this parameter', () => { traits.splice(index, 1); onChange(); paint(); }, 'tiny')),
      t.kind === 'toggle' ? null : input(t, 'note', 'A few words on what it is about (optional), e.g. how {{char}} treats {{user}}'),
      detail, valueBox, (paintValue(), null));
  };
  const add = h('button.btn.small', { type: 'button', onclick: (e) => openMenu(e.currentTarget, TRAIT_PRESETS.map((p) => (p === 'sep' ? 'sep' : {
    label: p.label, onClick: () => { traits.push(p.make()); onChange(); paint(); const names = box.querySelectorAll('.trait-name'); const last = names[names.length - 1]; if (last && !last.value) last.focus(); },
  }))) }, icon('plus', 15), 'Add a parameter');
  const paint = () => clear(box, traits.map(card), add);
  paint();
  return box;
}

// ---------------------------------------------------------------- transparency
/** Shows, word for word, the instructions and settings that go to Ollama for this model (and this chat). */
export function showPrompt(persona, overrides, userName, { model, note } = {}) {
  const system = composeSystem(persona, overrides, userName);
  const options = { ...((persona && persona.params) || {}), ...((overrides && overrides.params) || {}) };
  const think = (overrides && overrides.think) || (persona && persona.think) || 'auto';
  showPromptData({ system, options, think, model: model || (persona && persona.base_model) || '' }, note);
}

/** The same window, for a chat that exists: the server reports exactly what the next reply would be given. */
export function showPromptData({ system, options, think, model, sent, total, reminder }, note) {
  const rows = Object.entries(options || {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
  if (think && think !== 'auto') rows.push(`think: ${think}`);
  const count = total == null ? '' : sent < total
    ? ` After it come the latest ${sent} of this chat’s ${total} messages; the summary stands in for the earlier ones.`
    : ` After it come the ${total} message${total === 1 ? '' : 's'} of this chat.`;
  openModal({
    title: 'What the model receives', wide: true,
    body: h('div',
      h('p.modal-text.dim', note || `This system prompt, word for word.${count} Nothing else: no other chats, no account details.`),
      h('div.label', 'System prompt', system ? h('span.count', ` about ${fmtCount(Math.round(system.length / 4))} tokens`) : null),
      h('pre.file-preview', system || '(empty: the model gets no instructions)'),
      reminder ? h('div.label.spaced', 'A system line placed just before your latest message, every time') : null,
      reminder ? h('pre.file-preview', reminder) : null,
      h('div.label.spaced', 'Settings sent to Ollama'),
      h('pre.file-preview', [`model: ${model || ''}`, ...rows].join('\n')
        + (rows.length ? '' : '\n(everything else is left to the model’s own defaults)'))),
    actions: [{ label: 'Close', kind: 'primary', submit: true }],
  });
}
