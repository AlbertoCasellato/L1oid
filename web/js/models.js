// "Models": the characters and custom models you build on top of Ollama models,
// the templates they start from, and the editors for both.
import {
  h, clear, icon, iconBtn, api, toast, showError, confirmDialog, openMenu, downloadText, anyColour,
  pickFile, pickCropUpload, fileUrl, fmtCount, fmtBytes, copyText, promptDialog, openModal, uploadImage, tabify, debounce,
} from './dom.js';
import { renderMarkdown } from './md.js';
import {
  S, ui, personaById, avatar, portrait, go, viewHead, hubHead, modelInstalled, refreshOllama, appName,
  templateById, isDefault, setDefault, rawEntity, modelName, settings, saveSettings, defaultTarget, isCharacter, hasCharactersTool,
} from './state.js';
import { TEMPLATES, PRESETS, COLORS, fillTemplate, keyFromLabel, composeSystem } from './templates.js';
import { paramRows, traitsEditor, showPrompt } from './controls.js';
import { allThemes } from './themes.js';
import { openPull, pullLine } from './pull.js';
import { recheckMemory } from './memchip.js';

const clone = (v) => JSON.parse(JSON.stringify(v));
const randomColor = () => COLORS[Math.floor(Math.random() * COLORS.length)];
const isEmbed = (name) => /embed|bge|minilm|nomic|mxbai/i.test(name || '');

export function starBtn(target, onChange) {
  if (target.model && isEmbed(target.model)) return h('span.star-none'); // it only turns text into numbers: it cannot chat
  const on = isDefault(target);
  return iconBtn(on ? 'starFill' : 'star', on ? 'New chats open with this one' : 'Open new chats with this one',
    async () => { await setDefault(target); onChange(); }, on ? 'star on' : 'star');
}

// ---------------------------------------------------------------- list
let tagFilter = '';

/** Colour, emoji or picture for a plain Ollama model (or Auto), so it is not a grey letter in your chats. Kept with your account. */
export function lookDialog(model, after) {
  const all = () => ({ ...(settings().modelLooks || {}) });
  const look = { ...(all()[model] || {}) };
  const face = h('div.look-face');
  const displayDefault = model === 'auto' ? appName() : model;
  const label = h('input.field', { type: 'text', value: look.label || '', maxlength: '40', placeholder: displayDefault, autocomplete: 'off' });
  const emoji = h('input.field', { type: 'text', value: look.emoji || '', maxlength: '4', placeholder: 'An emoji or two letters', autocomplete: 'off' });
  const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
  const save = () => {
    const next = all();
    if (look.color || look.emoji || look.avatar || look.label) next[model] = look; else delete next[model];
    return saveSettings({ modelLooks: next });
  };
  const saveDebounced = debounce(save, 350);
  const paint = (immediate = true) => {
    if (immediate) save(); else saveDebounced();
    const base = rawEntity(model);
    const ent = {
      ...base,
      name: look.label || displayDefault,
      color: look.color || base.color,
      emoji: look.emoji || null,
      glyph: look.emoji || base.glyph,
      logo: (look.emoji || look.avatar) ? null : (base.logo ? { ...base.logo, ...(look.color ? { color: look.color } : {}) } : null),
      avatar: look.avatar || null,
    };
    const subHint = model === 'auto' ? 'Modes: Fast · Deep · Cloud' : (ent.name !== model ? model : '');
    clear(face, avatar(ent, 64), h('div', h('strong', ent.name), subHint ? h('div.hint', subHint) : null));
    clear(swatches, COLORS.map((c) => h('button.swatch', { type: 'button', role: 'radio', 'aria-checked': String(ent.color === c), 'aria-label': c, style: { '--c': c },
      onclick: () => { look.color = c; paint(true); } })), anyColour(look.color, COLORS, (c) => { look.color = c; paint(true); }));
  };
  label.addEventListener('input', () => { if (label.value.trim()) look.label = label.value.trim(); else delete look.label; paint(false); });
  emoji.addEventListener('input', () => { if (emoji.value.trim()) look.emoji = emoji.value.trim(); else delete look.emoji; paint(false); });
  openModal({
    title: 'Name and icon of this model',
    body: h('div', face,
      h('label.form-row', h('span.label', 'Name in the app'), label,
        h('span.hint', model === 'auto' ? 'Shown in chat headers, greetings, and the model picker.' : 'Shown instead of Ollama’s full name. Ollama itself keeps its own name.')),
      h('div.form-row', h('span.label', 'Colour'), swatches),
      h('label.form-row', h('span.label', 'Symbol'), emoji),
      h('div.inline.wrap',
        h('button.btn.small', { type: 'button', onclick: async () => {
          try { const fid = await pickCropUpload({ aspect: 1, width: 320 }); if (fid) { look.avatar = fid; paint(); } } catch (e) { showError(e); }
        } }, icon('image', 15), 'Use a picture'),
        h('button.btn.small.ghost', { type: 'button', onclick: () => { for (const k of Object.keys(look)) delete look[k]; emoji.value = ''; label.value = ''; paint(); } }, 'Back to automatic'))),
    actions: [{ label: 'Done', kind: 'primary', submit: true }],
    onClose: () => { ui.renderSidebar(); after(); },
  });
  paint();
}

/** Write a model with another AI (Claude, ChatGPT, Gemini…): one window, a switch for what it is, one box for what you
 * want. The request is the guide (guide/model-brief.md) plus your words; what the AI answers is a file to Import. */
export async function briefDialog(defaultKind = null) {
  let brief = '';
  try { brief = (await api('GET', '/api/guide/model-brief')).text; } catch (e) { showError(e); return; }
  const allowChar = hasCharactersTool();
  let kind = allowChar && defaultKind === 'character' ? 'character' : 'custom';
  const what = h('textarea.field.brief-what', { rows: '4', 'aria-label': 'What you want' });
  const lang = h('input.field.brief-lang', { type: 'text', placeholder: 'English', autocomplete: 'off', 'aria-label': 'Language of the replies' });
  const model = S.ollama.models.length ? (defaultTarget() && defaultTarget().model) || S.ollama.models[0].name : 'a small local model';
  const seg = h('div.seg.brief-seg', { role: 'radiogroup', 'aria-label': 'What it is' });
  const paint = () => {
    const ch = allowChar && kind === 'character';
    what.placeholder = ch
      ? 'Who they are, and what you want from the chats.\nFor example: Geralt of Rivia, from the books; we meet on the road to Novigrad.'
      : 'What it does, and how.\nFor example: a Python code reviewer that checks edge cases and suggests clean refactors.';
    if (allowChar) {
      clear(seg, [['custom', 'Assistant'], ['character', 'Character']].map(([v, label]) =>
        h('button.seg-opt', { type: 'button', role: 'radio', 'aria-checked': String(kind === v), onclick: () => { kind = v; paint(); what.focus(); } }, label)));
    }
  };
  const request = () => `## My request\n\n- ${allowChar && kind === 'character' ? 'A character' : 'An assistant (not a role-play character)'}: ${what.value.trim()}`
    + `\n- Language of the replies: ${lang.value.trim() || 'English'}\n- It will run on: ${model}\n- My name in the chats: ${S.me.name}\n`;
  const ready = () => { if (what.value.trim()) return true; toast(allowChar && kind === 'character' ? 'Say who the character is.' : 'Say what it should do.', 'error'); what.focus(); return false; };
  const m = openModal({
    title: allowChar ? 'Write it with another AI' : 'Write an assistant with another AI', cls: 'brief-modal',
    body: h('div.brief',
      h('p.brief-lead', 'Describe it here. Claude, ChatGPT or Gemini write the model file from your words, and you import it.'),
      allowChar ? seg : null,
      what,
      h('label.brief-lang-row', h('span', 'Replies in'), lang),
      h('p.brief-foot', 'Already have the file? ', h('button.link-btn', { type: 'button', onclick: () => { m.close(); importPersona(); } }, 'Import it'))),
    actions: [
      { label: 'Save as a file', onClick: () => {
        if (!ready()) return;
        downloadText('model-request.md', `${brief.trim()}\n\n---\n\n${request()}`, 'text/markdown');
        toast('Saved. Attach it to a chat with the AI.');
      } },
      { label: 'Copy the request', kind: 'primary', submit: true, onClick: async () => {
        if (!ready()) return;
        toast((await copyText(`${brief.trim()}\n\n---\n\n${request()}`)) ? 'Copied. Paste it into the AI of your choice.' : 'Copying failed: the text is in web/guide/model-brief.md in the app’s folder.');
      } }],
  });
  paint();
  setTimeout(() => what.focus(), 50);
}

/** The button at the top right of every page of Models. */
export function hubActions() {
  const allowChar = hasCharactersTool();
  return h('button.btn.primary.new-model', { type: 'button', onclick: (e) => openMenu(e.currentTarget, [
    allowChar ? { label: 'Character', icon: 'person', desc: 'Someone to talk to, with a face and a story', onClick: () => go('#/models/new?t=character') } : null,
    { label: allowChar ? 'Custom model' : 'New assistant', icon: 'spark', desc: 'A tutor, code reviewer, research analyst, translator…', onClick: () => go('#/models/new') },
    'sep',
    { label: 'Import from a file', icon: 'upload', desc: allowChar ? 'A model, a character card, or a WhatsApp/Telegram chat' : 'An assistant JSON file', onClick: importPersona },
    { label: 'Write it with another AI', icon: 'feather', desc: 'Use Claude, ChatGPT or Gemini to draft it', onClick: () => briefDialog() },
  ].filter(Boolean), { align: 'right' }) }, icon('plus', 16), 'New', icon('down', 13));
}
ui.hubActions = hubActions;

/** Assistants: custom instructions and parameters on top of your Ollama or cloud models. */
export function renderModels(main) {
  const redraw = () => renderModels(main);
  const allowChar = hasCharactersTool();
  const mine = allowChar ? S.personas.filter((p) => !isCharacter(p)) : [...S.personas];
  const visibleTags = (p) => (p.tags || []).filter((t) => allowChar || t.toLowerCase() !== 'character');
  const count = new Map();
  for (const p of mine) for (const t of visibleTags(p)) count.set(t, (count.get(t) || 0) + 1);
  const tags = [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || a.localeCompare(b));
  if (!tags.includes(tagFilter)) tagFilter = '';
  const lastUsed = new Map();
  for (const c of S.chats) if (c.persona_id && (!lastUsed.has(c.persona_id) || c.updated > lastUsed.get(c.persona_id))) lastUsed.set(c.persona_id, c.updated);
  let order = settings().modelsOrder === 'az' ? 'az' : 'recent';
  const sortSeg = mine.length > 1 ? h('div.segmented.small', { role: 'radiogroup', 'aria-label': 'Sort assistants' },
    [['recent', 'Recent'], ['az', 'A–Z']].map(([v, label]) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(order === v),
      onclick: () => {
        order = v;
        saveSettings({ modelsOrder: v });
        [...sortSeg.children].forEach((b, i) => b.setAttribute('aria-checked', String((i === 0 ? 'recent' : 'az') === v)));
        paint();
      },
    }, label))) : null;
  const search = h('input.lib-search', { type: 'search', placeholder: 'Search assistants…', 'aria-label': 'Search assistants', value: libQuery });
  const tagBtn = tags.length ? h('button.lib-filter', { type: 'button', class: tagFilter ? 'on' : '', onclick: (e) => openMenu(e.currentTarget, [
    { label: 'All', icon: tagFilter ? 'unchecked' : 'checked', onClick: () => { tagFilter = ''; redraw(); } },
    'sep', ...tags.map((t) => ({ label: t, hint: String(count.get(t)), icon: tagFilter === t ? 'checked' : 'tag', onClick: () => { tagFilter = t; redraw(); } }))]) },
  icon('tag', 14), tagFilter || 'All tags', icon('down', 12)) : null;
  const grid = h('div.custom-grid');
  const paint = () => {
    const q = libQuery.trim().toLowerCase();
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const shown = mine.filter((p) => {
      const vt = visibleTags(p);
      return (!tagFilter || vt.includes(tagFilter))
        && (!q || [p.name, p.tagline, p.base_model, ...vt].some((x) => (x || '').toLowerCase().includes(q)));
    }).sort(order === 'recent' ? (a, b) => (lastUsed.get(b.id) || 0) - (lastUsed.get(a.id) || 0) || byName(a, b) : byName);
    clear(grid, shown.length ? shown.map((p) => {
      const okBase = modelInstalled(p.base_model);
      const vt = visibleTags(p);
      return h('div.custom-card', { role: 'link', tabindex: '0',
        onclick: () => go(`#/new?p=${p.id}`),
        onkeydown: (e) => { if (e.key === 'Enter') go(`#/new?p=${p.id}`); } },
      h('div.custom-card-top',
        avatar(p, 42),
        h('div.custom-card-title',
          h('strong', p.name),
          h('div.custom-base',
            h('span', modelName(p.base_model)),
            okBase ? null : h('span.tag.warn', { title: `${p.base_model} is not installed in Ollama` }, 'base missing'))),
        h('div.custom-card-acts', { onclick: (e) => e.stopPropagation() },
          iconBtn('edit', `Edit ${p.name}`, () => go(`#/models/${p.id}`), 'tiny card-hover-act'),
          iconBtn('more', 'More', (e) => openMenu(e.currentTarget, [
            { label: 'Start a chat', icon: 'chat', onClick: () => go(`#/new?p=${p.id}`) },
            { label: 'Train it', icon: 'cap', onClick: () => go(`#/new?p=${p.id}&train=1`) },
            { label: 'Edit', icon: 'edit', onClick: () => go(`#/models/${p.id}`) },
            { label: 'Duplicate', icon: 'copy', onClick: () => duplicate(p) },
            { label: 'Export to a file', icon: 'download', onClick: () => exportPersona(p) },
            'sep',
            { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(p) },
          ], { align: 'right' }), 'tiny card-hover-act'),
          starBtn({ persona_id: p.id }, redraw))),
      p.tagline ? h('p.custom-card-sub', p.tagline) : null,
      vt.length ? h('div.custom-tags', vt.slice(0, 4).map((t) => h('span.tag', t))) : null);
    }) : h('p.dim.lib-none', 'Nothing matches.'));
  };
  search.addEventListener('input', () => { libQuery = search.value; paint(); });
  paint();
  clear(main, h('section.page',
    hubHead('models'),
    h('div.page-body',
      mine.length
        ? [
          h('header.lib-head',
            h('div.lib-head-copy', h('h1', 'Assistants'), h('p', 'Custom instructions and parameters on top of your Ollama or cloud models')),
            (mine.length > 1 || tags.length) ? h('div.lib-tools', search, sortSeg, tagBtn) : null),
          grid,
        ]
        : h('div.lib-empty',
          h('span.lib-empty-ic', icon('spark', 26)),
          h('h2', 'Assistants'),
          h('p', 'Save reusable system prompts, model parameters, and domain instructions on top of any local or cloud model.'),
          h('div.lib-empty-btns',
            h('button.btn.primary', { type: 'button', onclick: () => go('#/models/new') }, icon('plus', 16), 'New assistant'),
            h('button.btn', { type: 'button', onclick: () => briefDialog() }, icon('feather', 16), 'Write it with another AI'))))));
}
let libQuery = '';
let ollamaQuery = '';

/** The models installed in Ollama (and connected Cloud models): local, cloud, and embedding models. */
export function renderOllama(main) {
  const redraw = () => renderOllama(main);
  const o = S.ollama;
  const listWrap = h('div.ollama-wrap');
  let loadedMap = new Map();
  const isLoaded = (name) => {
    if (loadedMap.has(name)) return loadedMap.get(name);
    if (loadedMap.has(`${name}:latest`)) return loadedMap.get(`${name}:latest`);
    const base = name.replace(/:latest$/, '');
    return loadedMap.get(base) || null;
  };

  const paintList = () => {
    if (o.ok === null) {
      clear(listWrap, h('p.dim', 'Looking for Ollama…'));
      return;
    }
    if (!o.ok) {
      clear(listWrap, h('div.notice.error', icon('warn', 18), h('span', o.error || 'Ollama is not reachable.'),
        h('button.btn.small', { type: 'button', onclick: async () => { await refreshOllama(); redraw(); } }, 'Try again')));
      return;
    }
    if (!o.models.length) {
      clear(listWrap, h('div.notice', h('span', 'Ollama is running but has no models yet.'),
        h('button.btn.small', { type: 'button', onclick: () => openPull() }, 'Download one')));
      return;
    }
    const q = ollamaQuery.trim().toLowerCase();
    const used = (name) => S.personas.filter((p) => p.base_model === name).length;
    const filtered = [...o.models]
      .filter((m) => !q || m.name.toLowerCase().includes(q) || modelName(m.name).toLowerCase().includes(q) || (m.cloud && m.cloud.toLowerCase().includes(q)))
      .sort((a, b) => modelName(a.name).localeCompare(modelName(b.name)));
    if (!filtered.length) {
      clear(listWrap, h('p.dim.lib-none', 'No models match that search.'));
      return;
    }
    const local = filtered.filter((m) => !m.cloud && !isEmbed(m.name));
    const cloud = filtered.filter((m) => m.cloud);
    const embeds = filtered.filter((m) => !m.cloud && isEmbed(m.name));
    const groups = [
      local.length ? ['Local', local] : null,
      cloud.length ? ['Cloud', cloud] : null,
      embeds.length ? ['Embeddings', embeds] : null,
    ].filter(Boolean);
    const showHeaders = groups.length > 1 || cloud.length > 0 || embeds.length > 0;

    const rowEl = (m) => {
      const emb = !m.cloud && isEmbed(m.name);
      const ram = isLoaded(m.name);
      const mainCell = emb
        ? h('div.ollama-main.is-embed', { title: 'Embedding model (used by Projects and Flows, not for direct chat)' },
          avatar(rawEntity(m.name), 34),
          h('span.ollama-name', h('strong', modelName(m.name)), h('small', { title: m.name }, m.name)))
        : h('button.ollama-main', { type: 'button', onclick: () => go(`#/new?m=${encodeURIComponent(m.name)}`), title: `Chat with ${m.name}` },
          avatar(rawEntity(m.name), 34),
          h('span.ollama-name', h('strong', modelName(m.name)), h('small', { title: m.name }, m.name)));
      const menu = emb
        ? [
          { label: 'Name and icon', icon: 'edit', onClick: () => lookDialog(m.name, redraw) },
          'sep',
          { label: 'Delete from Ollama', icon: 'trash', danger: true, onClick: () => deleteRaw(m, redraw) },
        ]
        : [
          { label: 'Chat with it', icon: 'chat', onClick: () => go(`#/new?m=${encodeURIComponent(m.name)}`) },
          !m.cloud ? { label: 'Benchmark (5s)', icon: 'spark', onClick: async () => {
            toast(`Benchmarking ${modelName(m.name)}…`);
            try {
              const r = await api('POST', '/api/ollama/benchmark', { model: m.name });
              toast(`${modelName(m.name)}: ${r.tps} tok/s (load ${r.load_s}s)`);
              await refreshOllama();
              redraw();
            } catch (e) { showError(e); }
          } } : null,
          { label: 'Name and icon', icon: 'edit', onClick: () => lookDialog(m.name, redraw) },
          { label: 'A custom model on it', icon: 'plus', onClick: () => go(`#/models/new?base=${encodeURIComponent(m.name)}`) },
          'sep',
          m.cloud ? { label: 'Cloud models settings', icon: 'cloud', onClick: () => go('#/settings?tab=Cloud%20%26%20Privacy') } : null,
          m.cloud ? { label: 'Remove from my list', icon: 'trash', danger: true, onClick: async () => {
            try { await api('DELETE', '/api/ollama/models', { name: m.name }); toast('Removed from your list'); } catch (e) { showError(e); }
            await refreshOllama();
            redraw();
          } } : { label: 'Delete from Ollama', icon: 'trash', danger: true, onClick: () => deleteRaw(m, redraw) },
        ];
      return h('div.ollama-row',
        mainCell,
        h('span.ollama-facts',
          ram ? h('span.tag.ollama-ram', { title: `Loaded in memory (${fmtBytes(ram)})` }, 'In RAM') : null,
          ram ? h('button.btn.small.ghost.ollama-unload', { type: 'button', title: `Unload ${m.name} from memory`, onclick: async () => {
            try {
              await api('POST', '/api/ollama/unload', { name: m.name });
              toast(`${modelName(m.name)} unloaded`);
              recheckMemory();
              loadPs();
            } catch (e) { showError(e); }
          } }, 'Unload') : null,
          emb ? h('span.tag', 'Embedding') : null,
          !emb && !m.cloud && m.fit ? h('span.tag', {
            class: m.fit === 'instant' || m.fit === 'smooth' ? 'ok' : m.fit === 'tight' ? 'warn' : '',
            title: `Hardware fit on ${S.app.ram_gb || '?'} GB RAM`,
          }, m.fit === 'instant' ? '⚡ Instant' : m.fit === 'smooth' ? '✓ Smooth' : m.fit === 'tight' ? '⚠ Tight' : 'Heavy') : null,
          !emb && !m.cloud && m.tps ? h('span.tag', `${m.tps} tok/s`) : null,
          m.cloud ? h('span.tag', icon('cloud', 12), ` ${m.cloud}`) : null,
          m.params && !m.cloud ? h('span', m.params) : null,
          m.cloud ? null : h('span', fmtBytes(m.size)),
          used(m.name) ? h('span.ollama-used', { title: `Your models built on it: ${S.personas.filter((p) => p.base_model === m.name).map((p) => p.name).join(', ')}` }, `base of ${used(m.name)}`) : null),
        emb ? h('span.star-none') : starBtn({ model: m.name }, redraw),
        iconBtn('more', `More for ${m.name}`, (e) => openMenu(e.currentTarget, menu), 'tiny'));
    };

    clear(listWrap, groups.map(([label, items]) => [
      showHeaders ? h('div.ollama-group', label, h('small', String(items.length))) : null,
      h('div.ollama-list', items.map(rowEl)),
    ]));
  };

  const loadPs = async () => {
    if (!o.ok) return;
    try {
      const r = await api('GET', '/api/ollama/ps');
      if (!listWrap.isConnected) return;
      loadedMap = new Map((r.models || []).map((x) => [x.name || x.model, x.size || 0]));
      paintList();
    } catch { /* optional status */ }
  };

  if (o.ok === null) refreshOllama().then(() => { if (S.route.name === 'ollama') redraw(); });
  const search = h('input.lib-search', { type: 'search', placeholder: 'Search models…', 'aria-label': 'Search Ollama and cloud models', value: ollamaQuery });
  search.addEventListener('input', () => { ollamaQuery = search.value; paintList(); });
  paintList();
  loadPs();

  clear(main, h('section.page',
    hubHead('ollama'),
    h('div.page-body',
      h('div.lib-tools',
        o.models && o.models.length > 4 ? search : h('p.dim.lib-note', 'As Ollama has them: no instructions, default settings. ', icon('starFill', 12), ' marks the one new chats open with.'),
        h('span.grow'),
        h('button.btn.small.ghost', { type: 'button', onclick: () => go('#/settings?tab=Cloud%20%26%20Privacy'), title: 'Gemini, Groq, OpenRouter… next to your own models' }, icon('cloud', 15), 'Cloud models'),
        h('button.btn.small', { type: 'button', onclick: () => openPull() }, icon('download', 15), 'Download a model')),
      pullLine(),
      listWrap)));
}

async function deleteRaw(m, redraw) {
  const used = S.personas.filter((p) => p.base_model === m.name).map((p) => p.name);
  const ok = await confirmDialog({
    title: `Delete ${m.name}?`,
    message: `This removes it from Ollama and frees ${fmtBytes(m.size)}.${used.length ? ` ${used.join(', ')} ${used.length === 1 ? 'uses' : 'use'} it and will stop working until you pick another base model.` : ''}`,
    confirm: 'Delete from Ollama', danger: true,
  });
  if (!ok) return;
  try { await api('DELETE', '/api/ollama/models', { name: m.name }); toast('Deleted'); } catch (e) { showError(e); }
  await refreshOllama();
  redraw();
}

export async function duplicate(p) {
  try {
    const { id, created, updated, ...data } = p;
    const r = await api('POST', '/api/personas', { ...data, name: `${p.name} copy`.slice(0, 80) });
    S.personas.push(r.persona);
    ui.renderMain();
    toast('Duplicated');
  } catch (e) { showError(e); }
}

export async function remove(p) {
  const n = S.chats.filter((c) => c.persona_id === p.id).length;
  const ok = await confirmDialog({
    title: `Delete ${p.name}?`,
    message: n ? `Its ${n} chat${n === 1 ? ' is' : 's are'} kept and will continue with the plain ${p.base_model} model.` : 'This cannot be undone.',
    confirm: 'Delete model', danger: true,
  });
  if (!ok) return false;
  try {
    await api('DELETE', `/api/personas/${p.id}`);
    S.personas = S.personas.filter((x) => x.id !== p.id);
    S.chats.forEach((c) => { if (c.persona_id === p.id) { c.persona_id = null; c.model = p.base_model; } });
    if (S.chat && S.chat.persona_id === p.id) { S.chat.persona_id = null; S.chat.model = p.base_model; }
    ui.renderSidebar();
    ui.renderMain();
    return true;
  } catch (e) { showError(e); return false; }
}

const blobToDataUrl = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = rej;
  r.readAsDataURL(blob);
});

function dataUrlToBlob(url) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(url || '');
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

const fileName = (name, fallback) => name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || fallback;

export async function exportPersona(p) {
  try {
    const { id, created, updated, avatar: av, background: bg, ...data } = p;
    const out = { l1oid_model: 1, ...data };
    for (const [key, fid] of [['avatar_data', av], ['background_data', bg]]) {
      if (fid) out[key] = await blobToDataUrl(await (await fetch(fileUrl(fid))).blob());
    }
    downloadText(`${fileName(p.name, 'model')}.model.json`, JSON.stringify(out, null, 2), 'application/json');
  } catch (e) { showError(e); }
}

async function importCard(f) {
  for (const hk of (S.chatHooks || [])) if (hk.importCard) return hk.importCard(f, { api, S, uploadImage, randomColor, fmtCount });
  throw new Error(`${f.name} is not a L1øıd assistant file. Install the Characters tool to import character cards.`);
}

export async function importPersona() {
  const files = await pickFile('.json,.png,.txt,application/json,image/png,text/plain', true);
  let done = 0;
  const notes = [];
  const chats = []; // Telegram and WhatsApp exports: a model that writes like someone in them
  for (const f of files) {
    try {
      let data = null;
      if (!/\.png$/i.test(f.name)) { try { data = JSON.parse(await f.text()); } catch { /* handled below */ } }
      const isExport = (S.chatHooks || []).some((hk) => hk.isChatExport && hk.isChatExport(f, data));
      if (isExport) { chats.push(f); continue; }
      if (!data || (!data.l1oid_model && !data.l1oid_chats)) { notes.push(await importCard(f)); done++; continue; }
      if (data && data.l1oid_chats) throw new Error(`${f.name} holds chats, not a model. Import it from the menu above the chat list.`);
      if (!data || !data.l1oid_model || !data.name) throw new Error(`${f.name} is not a model file.`);
      for (const [key, target] of [['avatar_data', 'avatar'], ['background_data', 'background']]) {
        const blob = dataUrlToBlob(data[key]);
        delete data[key];
        if (blob) data[target] = (await api('POST', '/api/files', blob)).id;
      }
      // a file written elsewhere (by an AI, by a friend) cannot know which models are installed here
      if (!data.base_model || !modelInstalled(data.base_model)) {
        const d = defaultTarget();
        const dp = d && d.persona_id ? personaById(d.persona_id) : null;
        data.base_model = (dp && dp.base_model) || (d && d.model) || (S.ollama.models[0] && S.ollama.models[0].name) || data.base_model || 'gemma4:e2b';
      }
      const r = await api('POST', '/api/personas', data);
      S.personas.push(r.persona);
      done++;
    } catch (e) { showError(e instanceof SyntaxError ? new Error(`${f.name} is not a valid file.`) : e); }
  }
  if (chats.length) { for (const hk of (S.chatHooks || [])) if (hk.chatCloneDialog) { hk.chatCloneDialog(chats); break; } }
  if (done) { ui.renderMain(); toast(done === 1 ? 'Model imported' : `${done} models imported`); }
  if (notes.length) {
    openModal({ title: notes.length === 1 ? 'Character imported' : 'Characters imported',
      body: h('div', notes.map((n) => h('p.modal-text', n)), h('p.modal-text.dim', 'Open the editor to choose the base model and to trim the instructions if your model is small.')),
      actions: [{ label: 'OK', kind: 'primary', submit: true }] });
  }
}

// ---------------------------------------------------------------- template gallery
function tplCard(t, base) {
  const use = () => go(`#/models/new?t=${encodeURIComponent(t.id)}${base ? `&base=${encodeURIComponent(base)}` : ''}`);
  const n = t.fields.length;
  const menu = t.own
    ? [
      { label: 'Edit template', icon: 'edit', onClick: () => go(`#/templates/${t.id}`) },
      { label: 'Duplicate', icon: 'copy', onClick: () => go(`#/templates/new?from=${t.id}`) },
      'sep',
      { label: 'Delete template', icon: 'trash', danger: true, onClick: () => removeTemplate(t) },
    ]
    : [
      { label: 'Make my own version', icon: 'copy', onClick: () => go(`#/templates/new?from=${t.id}`) },
    ];
  return h('div.tpl-card', { style: { '--c': t.color || '#8d99ae' } },
    h('button.tpl-face', { type: 'button', onclick: use },
      h('span.tpl-icon', icon(t.icon || 'feather', 26)),
      h('strong', t.name),
      h('span.tpl-blurb', t.blurb || (n ? '' : 'No questions: you write the prompt yourself.')),
      h('span.tpl-meta', n ? `${n} question${n === 1 ? '' : 's'}` : 'Empty prompt')),
    iconBtn('more', `Options for ${t.name}`, (e) => openMenu(e.currentTarget, menu), 'tiny tpl-more'));
}

async function removeTemplate(t) {
  const used = S.personas.filter((p) => p.template && p.template.id === t.id).length;
  const ok = await confirmDialog({
    title: `Delete the template “${t.name}”?`,
    message: used ? `${used} model${used === 1 ? ' was' : 's were'} made from it. They keep their prompt, but lose the question boxes.` : 'Models already made from it are not affected.',
    confirm: 'Delete template', danger: true,
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/templates/${t.id}`);
    S.templates = S.templates.filter((x) => x.id !== t.id);
    if (S.route.name === 'template') { S.dirty = false; go('#/models/new'); } else ui.renderMain();
  } catch (e) { showError(e); }
}

function renderGallery(main) {
  const base = S.route.query.base;
  clear(main, h('section.page',
    viewHead('New model'),
    h('div.page-body',
      h('div.gallery',
        h('h1.display', 'Start from a template'),
        h('p.lede', 'A template asks a few questions and writes the system prompt from your answers. Every word can be changed afterwards.'),
        h('div.tpl-grid', TEMPLATES.filter((t) => hasCharactersTool() || !t.rp).map((t) => tplCard(t, base)),
          S.templates.map((t) => tplCard({ icon: 'feather', ...t, own: true }, base)),
          h('button.tpl-new', { type: 'button', onclick: () => go('#/templates/new') }, icon('plus', 24),
            h('span', 'Custom template'),
            h('small', 'Your questions, your prompt.')))))));
}

// ---------------------------------------------------------------- model editor
export function renderEditor(main, id) {
  const isNew = id === 'new';
  if (isNew && !S.route.query.t) return renderGallery(main);
  const existing = isNew ? null : personaById(id);
  if (!isNew && !existing) { toast('That model no longer exists.', 'error'); go('#/models'); return; }
  const allowChar = hasCharactersTool();
  const home = (p) => (allowChar && (p ? isCharacter(p) : S.route.query.t === 'character') ? '#/x/characters' : '#/models');

  let tpl, data;
  if (isNew) {
    tpl = templateById(S.route.query.t) || TEMPLATES[0];
    const base = S.route.query.base || (S.ollama.models[0] && S.ollama.models[0].name) || '';
    data = {
      name: '', tagline: '', base_model: base, system: fillTemplate(tpl.body, {}), greeting: tpl.greeting || '',
      params: { ...(tpl.params || {}) }, think: 'auto', color: tpl.own ? (tpl.color || randomColor()) : randomColor(),
      avatar: null, background: null, bg_dim: 0.55, bg_blur: 0, traits: clone(tpl.traits || []),
      sheet: clone(tpl.sheet || []), lore: [], tables: clone(tpl.tables || []), theme: '',
      examples: [], tags: tpl.id === 'character' ? ['character'] : [], rolls: [], counters: [],
      template: tpl.fields.length ? { id: tpl.id, fields: {}, detached: false } : null,
    };
  } else {
    data = clone(existing);
    data.traits = data.traits || [];
    for (const k of ['sheet', 'lore', 'tables', 'examples', 'tags', 'rolls', 'counters']) data[k] = data[k] || [];
    if (data.traits_remind == null) data.traits_remind = true;
    tpl = data.template ? templateById(data.template.id) : null;
    if (!tpl) data.template = null;
  }
  S.dirty = false;
  const touch = () => { S.dirty = true; };
  const el = {}; // handles used by the preview

  // -- small builders
  const row = (label, control, hint) => h('label.form-row', h('span.label', label), control, hint ? h('span.hint', hint) : null);
  const text = (key, props = {}) => {
    const i = h('input.field', { type: 'text', value: data[key] || '', autocomplete: 'off', ...props });
    i.addEventListener('input', () => { data[key] = i.value; touch(); preview(); });
    return i;
  };

  // -- identity
  const aboutBox = h('textarea.field', { rows: '3', maxlength: '3000', placeholder: 'Who they are, in your words: for you, not for the model' });
  aboutBox.value = data.about || '';
  aboutBox.addEventListener('input', () => { data.about = aboutBox.value; touch(); });
  const avatarBox = h('div.avatar-edit');
  const paintAvatar = () => clear(avatarBox,
    data.avatar ? h('img.portrait-thumb', { src: fileUrl(data.avatar), alt: '' }) : avatar({ ...data, name: data.name || '?' }, 76),
    h('div.stack',
      h('button.btn.small', { type: 'button', onclick: async () => {
        try {
          const fid = await pickCropUpload({ aspect: 3 / 4, width: 720, title: 'Choose the part to show' });
          if (fid) { data.avatar = fid; touch(); paintAvatar(); preview(); }
        } catch (e) { showError(e); }
      } }, icon('image', 15), data.avatar ? 'Change picture' : 'Upload picture'),
      data.avatar ? h('button.btn.small.ghost', { type: 'button', onclick: () => { data.avatar = null; touch(); paintAvatar(); preview(); } }, 'Remove') : null));

  const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
  const paintSwatches = () => clear(swatches, COLORS.map((c) => h('button.swatch', { type: 'button', role: 'radio',
    'aria-checked': String(data.color === c), 'aria-label': c, style: { '--c': c },
    onclick: () => { data.color = c; touch(); paintSwatches(); paintAvatar(); preview(); } })),
    anyColour(data.color, COLORS, (c) => { data.color = c; touch(); paintSwatches(); paintAvatar(); preview(); }));

  const names = S.ollama.models.map((m) => m.name);
  let baseControl;
  if (S.ollama.ok && names.length) {
    const opts = names.includes(data.base_model) || !data.base_model ? names : [data.base_model, ...names];
    baseControl = h('select.field', opts.map((n) => h('option', { value: n, selected: n === data.base_model },
      names.includes(n) ? modelName(n) : `${modelName(n)} (not installed)`)));
    baseControl.addEventListener('change', () => { data.base_model = baseControl.value; touch(); preview(); });
    if (!data.base_model) data.base_model = baseControl.value;
  } else {
    baseControl = text('base_model', { placeholder: 'for example llama3.2' });
  }

  const hookEdCtx = { data, names, touch, h, clear, icon, api, toast, showError, promptDialog, S, settings, modelName, row: (l, c, hnt) => row(l, c, hnt) };

  // -- instructions
  const sys = h('textarea.field.prompt-area', { rows: '14', spellcheck: 'false', 'aria-label': 'System prompt' });
  sys.value = data.system;
  const sysCount = h('span.count');
  const detachNote = h('div.notice.small', { hidden: true });
  const paintSys = () => {
    sysCount.textContent = data.system.trim() ? `about ${fmtCount(Math.round(data.system.length / 4))} tokens` : 'empty: the model gets no instructions';
    const detached = !!(data.template && data.template.detached);
    detachNote.hidden = !detached;
    if (detached && !detachNote.childNodes.length) {
      detachNote.append(h('span', 'You edited the prompt by hand, so the questions above no longer change it.'),
        h('button.btn.small', { type: 'button', onclick: () => {
          data.template.detached = false;
          data.system = fillTemplate(tpl.body, data.template.fields);
          sys.value = data.system;
          touch();
          paintSys();
        } }, 'Rebuild from answers'));
    }
  };
  sys.addEventListener('input', () => {
    data.system = sys.value;
    if (data.template) data.template.detached = true;
    touch();
    paintSys();
  });

  let tplBox = null;
  if (tpl && data.template && tpl.fields.length) {
    const idea = h('input.field', { type: 'text', placeholder: 'A few words to steer it, or nothing at all: “pirates, funny”', autocomplete: 'off' });
    // who writes it: the base model, or a stronger (or faster) one picked here; the choice is remembered
    const writers = S.ollama.models.map((m) => m.name);
    const writer = h('select.mini-select', { 'aria-label': 'Model that fills in the questions' },
      h('option', { value: '' }, 'the base model chosen above'),
      writers.map((n) => h('option', { value: n, selected: settings().inventModel === n }, modelName(n))));
    writer.addEventListener('change', () => saveSettings({ inventModel: writer.value }));
    const invent = h('button.btn', { type: 'button', onclick: async () => {
      const asks = tpl.fields.filter((f) => f.key !== 'language' && f.key !== 'native');
      const prompt = `Invent an original setup for a "${tpl.name}" (${tpl.blurb}) and fill in the form below.`
        + `${idea.value.trim() ? ` It must fit this idea: ${idea.value.trim()}.` : ' Surprise me, and avoid the most obvious clichés.'}`
        + '\n\nAnswer with one JSON object and nothing else. Every value is a string. Keys:\n- "name": a short name for it, two to four words\n- "tagline": one short sentence\n'
        + asks.map((f) => `- "${f.key}": ${f.label}${f.long ? ' (two to four sentences)' : ' (a few words)'}`).join('\n');
      invent.disabled = true;
      clear(invent, h('span.dots', h('i'), h('i'), h('i')), 'Writing, this can take a minute');
      try {
        const { text } = await api('POST', '/api/ollama/ask', { model: writer.value || data.base_model, prompt, json: true });
        const found = /\{[\s\S]*\}/.exec(text);
        const obj = JSON.parse(found ? found[0] : text);
        const str = (v) => (Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v ? Object.values(v).join(' ') : String(v ?? '')).trim();
        for (const f of asks) if (obj[f.key] != null && str(obj[f.key])) { data.template.fields[f.key] = str(obj[f.key]); fieldInputs[f.key].value = data.template.fields[f.key]; }
        const nameInput = form.querySelector('input');
        if (obj.name && !data.name.trim()) { data.name = str(obj.name).slice(0, 80); nameInput.value = data.name; }
        if (obj.tagline && !data.tagline.trim()) { data.tagline = str(obj.tagline).slice(0, 200); form.querySelectorAll('.identity input')[1].value = data.tagline; }
        data.template.detached = false;
        data.system = fillTemplate(tpl.body, data.template.fields);
        sys.value = data.system;
        touch(); paintSys(); paintAvatar(); preview();
        toast('Done. Read it through and change whatever you like.');
      } catch (e) { showError(e instanceof SyntaxError ? new Error('The model did not answer in the expected form. Try again, or pick a bigger base model.') : e); }
      invent.disabled = false;
      clear(invent, icon('spark', 16), 'Invent it for me');
    } }, icon('spark', 16), 'Invent it for me');
    const fieldInputs = {};
    tplBox = h('div.tpl-box',
      h('p.tpl-box-title', `${tpl.name} template`),
      h('p.hint.tpl-box-hint', 'Your answers are written into the system prompt below, where you can read and change the result. An answer left empty leaves its paragraph out.'),
      h('div.invent', idea, invent),
      h('p.hint.tpl-box-hint', 'No ideas? ', writers.length ? writer : 'The base model chosen above', ' fills in the questions (and the name) for you.'),
      tpl.fields.map((f) => {
        const input = f.long
          ? h('textarea.field', { rows: String(f.rows || 3), placeholder: f.placeholder || '' })
          : h('input.field', { type: 'text', placeholder: f.placeholder || '', autocomplete: 'off' });
        input.value = data.template.fields[f.key] || '';
        fieldInputs[f.key] = input;
        input.addEventListener('input', () => {
          data.template.fields[f.key] = input.value;
          touch();
          if (!data.template.detached) { data.system = fillTemplate(tpl.body, data.template.fields); sys.value = data.system; paintSys(); }
        });
        return row(f.label, input);
      }),
      detachNote);
  }

  const greet = h('textarea.field', { rows: '3', placeholder: 'Optional. For example: *looks up from the map* You’re late.' });
  greet.value = data.greeting;
  greet.addEventListener('input', () => { data.greeting = greet.value; touch(); preview(); });

  // -- how it talks: a few exchanges written by you
  const exBox = h('div.mem-list');
  const paintEx = () => clear(exBox,
    data.examples.map((x, i) => {
      const u = h('textarea.field', { rows: '1', placeholder: `What ${S.me.name} says (optional)` });
      u.value = x.user || '';
      u.addEventListener('input', () => { x.user = u.value; touch(); });
      const c = h('textarea.field', { rows: '2', placeholder: 'The answer, written exactly the way you want it to write' });
      c.value = x.char || '';
      c.addEventListener('input', () => { x.char = c.value; touch(); });
      return h('div.mem-row.lore-row', h('div.lore-main', u, c), iconBtn('x', 'Remove', () => { data.examples.splice(i, 1); touch(); paintEx(); }, 'tiny'));
    }),
    h('button.btn.small.ghost', { type: 'button', onclick: () => { data.examples.push({ user: '', char: '' }); paintEx(); } }, icon('plus', 14), 'Add an exchange'));
  paintEx();
  // -- what it learned in training chats: a few lines in its system prompt, yours to change
  const lessonsBox = () => {
    const ta = h('textarea.field', { rows: '5', maxlength: '1500', placeholder: '- Keep replies short.\n- Never end with a question.', 'aria-label': 'Lessons' });
    ta.value = data.lessons || '';
    ta.addEventListener('input', () => { data.lessons = ta.value; touch(); });
    return h('details.more', { open: !!(data.lessons || '').trim() }, h('summary', `Lessons from training${(data.lessons || '').trim() ? ` (${data.lessons.trim().split('\n').length})` : ''}`),
      h('p.hint', 'Written by the model from the replies you liked and disliked in training chats (Train it, in its menu on the Models page), and added at the end of its system prompt. Change or delete them freely.'),
      ta);
  };
  let asChar = (data.tags || []).some((t) => t.toLowerCase() === 'character');
  const tagsInput = h('input.field', { type: 'text', value: data.tags.filter((t) => t.toLowerCase() !== 'character').join(', '), placeholder: 'coding, study, work', autocomplete: 'off' });
  const syncTags = () => {
    const clean = tagsInput.value.split(',').map((t) => t.trim()).filter((t) => t && t.toLowerCase() !== 'character');
    data.tags = asChar ? ['character', ...clean] : clean;
    touch();
  };
  tagsInput.addEventListener('input', syncTags);
  const typeSeg = h('div.seg', { role: 'radiogroup', 'aria-label': 'Model type' });
  const paintType = () => clear(typeSeg, [['custom', 'Custom model'], ['character', 'Character']].map(([v, label]) =>
    h('button.seg-opt', { type: 'button', role: 'radio', 'aria-checked': String((v === 'character') === asChar),
      onclick: () => {
        asChar = v === 'character';
        syncTags();
        paintType();
        if (typeof form !== 'undefined') {
          const rw = form.querySelector('.rpg-wrap');
          const aw = form.querySelector('.album-wrap');
          if (rw) rw.open = asChar || rw.dataset.has === '1';
          if (aw) aw.open = asChar || !!data.album;
        }
      } }, label)));
  paintType();
  const countersBox = null;
  const named = () => ({ ...data, name: data.name.trim() || 'Unnamed' });
  const tryIt = () => {
    const q = h('textarea.field', { rows: '2', placeholder: 'Say something to it' });
    const out = h('div.summary-text.md', h('p.dim', 'The answer appears here, with the instructions and settings as they are right now, saved or not. Nothing is kept.'));
    let asking = false;
    openModal({
      title: `Try ${named().name}`, wide: true, body: h('div', q, out),
      actions: [{ label: 'Close', value: null }, { label: 'Ask', kind: 'primary', submit: true, onClick: async () => {
        if (asking || !q.value.trim()) return;
        asking = true;
        clear(out, h('span.dots', h('i'), h('i'), h('i')));
        try {
          const r = await api('POST', '/api/ollama/ask', { model: data.base_model, prompt: q.value, system: composeSystem(named(), null, S.me.name) || ' ', options: data.params });
          out.innerHTML = renderMarkdown(r.text || '*The model answered with nothing.*');
        } catch (e) { clear(out, h('div.notice.error', icon('warn', 18), h('span', e.message))); }
        asking = false;
      } }],
    });
  };

  // -- appearance
  const bgBox = h('div.bg-edit');
  const slider = (key, min, max, step) => {
    const r = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(data[key]) });
    r.addEventListener('input', () => { data[key] = parseFloat(r.value); touch(); preview(); });
    return r;
  };
  const bgSliders = h('div.bg-sliders',
    row('Darken', slider('bg_dim', 0, 0.9, 0.05), 'Raise it until text is easy to read.'),
    row('Blur', slider('bg_blur', 0, 12, 1)));
  const paintBg = () => {
    clear(bgBox,
      h('div.bg-thumb', { style: { backgroundImage: data.background ? `url(${fileUrl(data.background)})` : null } }, data.background ? null : icon('image', 22)),
      h('div.stack',
        h('button.btn.small', { type: 'button', onclick: async () => {
          try {
            // cut to the shape of the chat on this screen, under its title bar; you choose which part
            const m = document.getElementById('main');
            const r = m ? m.getBoundingClientRect() : { width: innerWidth, height: innerHeight };
            const aspect = Math.min(2.6, Math.max(1, r.width / Math.max(1, r.height - 57)));
            const fid = await pickCropUpload({ aspect, width: 1920, title: 'Choose the part behind the chat' });
            if (fid) { data.background = fid; touch(); paintBg(); preview(); }
          } catch (e) { showError(e); }
        } }, icon('image', 15), data.background ? 'Change background' : 'Upload background'),
        data.background ? h('button.btn.small.ghost', { type: 'button', onclick: () => { data.background = null; touch(); paintBg(); preview(); } }, 'Remove') : null));
    bgSliders.hidden = !data.background;
  };

  const remind = h('input', { type: 'checkbox', checked: data.traits_remind !== false });
  remind.addEventListener('change', () => { data.traits_remind = remind.checked; touch(); });
  const remindBox = h('label.toggle.compact.spaced', remind, h('span.toggle-text', h('span.label', 'Repeat them with every message'),
    h('span.hint', 'A short system line with the current values is placed just before your latest message each time (it is not saved in the chat). Small models follow it far better than the system prompt alone. If a model starts talking about “a reminder”, switch this off for it.')));

  const hookModelSections = (S.chatHooks || []).flatMap((hk) => (hk.modelEditor ? (hk.modelEditor(data, { asChar, touch }, hookEdCtx) || []) : []));

  const themeSel = h('select.field', h('option', { value: '' }, 'My own theme'),
    allThemes(S.themes).map((t) => h('option', { value: t.id, selected: data.theme === t.id }, t.name)));
  themeSel.addEventListener('change', () => { data.theme = themeSel.value; touch(); });

  // -- generation settings
  const paramsBox = h('div.params');
  const paintParams = () => clear(paramsBox, paramRows({
    get: (k) => data.params[k],
    set: (k, v) => { if (v === undefined) delete data.params[k]; else data.params[k] = v; touch(); },
  }));
  const presets = h('div.presets', PRESETS.map((ps) => h('button.btn.small', { type: 'button', onclick: () => {
    for (const k of ['temperature', 'top_p', 'top_k', 'repeat_penalty', 'min_p']) delete data.params[k];
    Object.assign(data.params, ps.params);
    touch();
    paintParams();
  } }, ps.name)));
  // -- its own knobs: a model built on name@knobs (extras/knobs) sets each knob for itself, like the settings above
  const knobsBox = h('div.knobs-own');
  let knobsSeq = 0;
  async function paintKnobs() {
    const my = ++knobsSeq;
    const base = data.base_model || '';
    if (!base.endsWith('@knobs') || !(S.extras || []).some((x) => x.id === 'knobs')) { clear(knobsBox); return; }
    let d;
    try { d = await api('GET', '/api/x/knobs'); } catch { if (my === knobsSeq) clear(knobsBox); return; }
    if (my !== knobsSeq) return;
    const rig = d.rigs.find((r) => r.name === base);
    if (!rig) { clear(knobsBox, h('p.hint', 'This model has no knobs any more (Tools > Knobs).')); return; }
    const own = data.params.knobs || {};
    const rows = rig.axes.map((a) => {
      const ready = a.state === 'ready';
      const set = own[a.id] != null;
      const val = h('b.knob-val', set ? Number(own[a.id]).toFixed(2) : 'as in Knobs');
      const r = h('input.knob-range', { type: 'range', min: '-1', max: '1', step: '0.05', value: String(set ? own[a.id] : a.value || 0), disabled: !ready, 'aria-label': `${a.left} – ${a.right}` });
      r.addEventListener('input', () => { data.params.knobs = { ...(data.params.knobs || {}), [a.id]: Number(r.value) }; val.textContent = Number(r.value).toFixed(2); touch(); });
      r.addEventListener('change', () => paintKnobs());
      const reset = iconBtn('undo', 'As on the Knobs page again', () => {
        const k = { ...(data.params.knobs || {}) };
        delete k[a.id];
        if (Object.keys(k).length) data.params.knobs = k; else delete data.params.knobs;
        touch(); paintKnobs();
      }, 'tiny');
      return h('div.knob-row', h('span.knob-end.l', a.left), r, h('span.knob-end', a.right),
        ready ? val : h('small.hint', 'not made yet'), ready && set ? reset : h('span.knob-gap'));
    });
    clear(knobsBox, h('div.knobs-own-head', icon('sliders', 15), h('b', 'Its knobs'),
      h('span.hint', 'Where this model keeps each knob of its base, whatever the sliders on the Knobs page say. A knob left “as in Knobs” follows that page (and the story, if it follows a counter).')), rows);
  }
  for (const ev of ['change', 'input']) baseControl.addEventListener(ev, () => paintKnobs());

  const think = h('select.field', [['auto', 'Model default'], ['on', 'On'], ['off', 'Off']].map(([v, l]) => h('option', { value: v, selected: data.think === v }, l)));
  think.addEventListener('change', () => { data.think = think.value; touch(); });

  // -- preview
  el.card = h('div.preview-card');
  el.chat = h('div.preview-chat');
  function preview() {
    const ent = { ...data, name: data.name.trim() || 'Unnamed' };
    clear(el.card, portrait(ent, { sub: data.tagline || data.base_model, label: 'Preview' }));
    const fill = (t) => t.replaceAll('{{user}}', S.me.name).replaceAll('{{char}}', ent.name);
    clear(el.chat,
      data.background ? h('div.chat-bg', h('div.chat-bg-img', { style: {
        backgroundImage: `url(${fileUrl(data.background)})`, filter: data.bg_blur ? `blur(${data.bg_blur / 2}px)` : null } }),
      h('div.chat-bg-dim', { style: { opacity: String(data.bg_dim) } })) : null,
      h('div.preview-msgs', { class: data.background ? 'has-bg' : '' },
        h('article.msg.assistant', avatar(ent, 28), h('div.msg-body', h('div.msg-name', ent.name),
          h('div.msg-text.md', { html: renderMarkdown(fill(data.greeting.trim() || '*The first reply will appear here.*')) }))),
        h('article.msg.user', h('div.msg-body', h('div.msg-text.md', h('p', 'And this is how your messages look.'))))));
  }

  // -- a model made from a chat: how it finds the right memories, how it writes, and what it is like
  function cloneBox() {
    const note = h('p.hint.clone-note', icon('chat', 14), `Made from a chat: it starts from ${data.dialogue.length} real exchanges, as if they had just happened${data.corpus ? `, and with each message it looks up the most similar of ${data.corpus} more` : ''}.`);
    if (isNew || !data.corpus) return note;
    const meaning = h('div.clone-line');
    const shapeLine = h('div.clone-line');
    const studyBtn = h('button.btn.small', { type: 'button', onclick: study }, icon('spark', 14), 'Study them');
    let watch = 0;
    async function paint() {
      let st;
      try { st = await api('GET', `/api/personas/${id}/meaning`); } catch { return; }
      clearTimeout(watch);
      clear(meaning, h('span.clone-k', 'Memories'),
        st.ready ? h('span', `found by meaning too (${st.model})`)
          : st.working ? [h('span', `reading them for meaning… ${st.total ? Math.round(100 * st.done / st.total) : 0}%`),
            h('button.link-btn', { type: 'button', onclick: () => api('POST', `/api/personas/${id}/meaning`, { stop: true }).then(paint) }, 'Stop')]
            : st.model ? [h('span', 'found by their words only'), h('button.btn.small', { type: 'button', title: `${st.model} reads the ${st.count} exchanges once (a few minutes): then a message finds the moments that mean the same, not only those with the same words`,
              onclick: () => api('POST', `/api/personas/${id}/meaning`, {}).then(paint).catch(showError) }, 'Read them for meaning')]
              : h('span', 'found by their words only: get embeddinggemma in Models to find them by meaning'),
        st.error ? h('span.warn-text', st.error) : null);
      if (st.working) watch = setTimeout(() => { if (form.isConnected) paint(); }, 2000);
      const on = !!(data.shape && data.shape.on !== false);
      const g = (on ? data.shape : null) || st.shape_guess;
      const bits = g ? [g.lower ? 'lowercase' : null, g.stop ? null : 'no full stops', g.emoji ? null : 'no emoji', g.laugh ? `laughs “${g.laugh}”` : null, g.lines ? `at most ${g.lines} lines` : null].filter(Boolean) : [];
      clear(shapeLine, h('span.clone-k', 'Writing'),
        h('label.clone-toggle', h('input', { type: 'checkbox', checked: on, disabled: !g, onchange: (e) => { data.shape = e.target.checked ? { ...g, on: true } : { on: false }; S.dirty = true; paint(); } }),
          h('span', on || g ? `fixed by rule after the model: ${bits.join(', ') || 'as it comes'}` : 'not enough messages to tell how they write')));
    }
    async function study() {
      studyBtn.disabled = true; clear(studyBtn, 'Reading a hundred exchanges…');
      try {
        const r = await api('POST', `/api/personas/${id}/study`, { model: data.base_model });
        const area = h('textarea.field', { rows: '12' });
        area.value = r.portrait;
        openModal({ title: `What ${data.name} is like`, wide: true,
          body: h('div', h('p.modal-text', 'Written by the model from their messages. Change what is wrong: it goes at the end of the system prompt, where it costs almost nothing after the first reply.'), area),
          actions: [{ label: 'Cancel' }, { label: 'Add to the prompt', kind: 'primary', onClick: (close) => {
            const block = `What {{char}} is like (from their messages):\n${area.value.trim()}`;
            data.system = data.system.replace(/\n*What \{\{char\}\} is like \(from their messages\):[\s\S]*$/, '').trimEnd() + `\n\n${block}`;
            sys.value = data.system; paintSys(); S.dirty = true; close();
            toast('Added. Save to keep it.');
          } }] });
      } catch (e) { showError(e); }
      studyBtn.disabled = false; clear(studyBtn, icon('spark', 14), 'Study them');
    }
    const refreshStyle = async () => {
      try {
        const r = await api('POST', `/api/personas/${id}/refresh-style`, {});
        if (r && r.persona) {
          Object.assign(data, r.persona);
          sys.value = data.system || '';
          paintSys();
          S.dirty = false;
          Object.assign(existing, r.persona);
          paint();
          toast('Style & curated examples refreshed.');
        }
      } catch (e) { showError(e); }
    };
    paint();
    return h('div.clone-box', note, meaning, shapeLine,
      h('div.clone-line', h('span.clone-k', 'Style DNA'), h('span', 're-build prompt & 10 curated examples from chat'),
        h('button.btn.small', { type: 'button', onclick: refreshStyle }, icon('refresh', 14), 'Refresh style')),
      h('div.clone-line', h('span.clone-k', 'Character'), h('span', 'a model reads a hundred exchanges and writes what they are like (a minute or two)'), studyBtn),
      h('div.clone-line', h('span.clone-k', 'Training'), h('span', 'all the exchanges as a dataset, to fine-tune a small model elsewhere'),
        h('a.btn.small', { href: `/api/personas/${id}/dataset.jsonl`, download: '' }, icon('download', 14), 'JSONL')));
  }

  // -- save
  const saveBtn = h('button.btn.primary', { type: 'submit' }, isNew ? 'Create model' : 'Save changes');
  async function save(e) {
    e.preventDefault();
    if (!data.name.trim()) { toast('Give the model a name.', 'error'); form.querySelector('input').focus(); return; }
    saveBtn.disabled = true;
    try {
      if (isNew) {
        const r = await api('POST', '/api/personas', data);
        S.personas.push(r.persona);
      } else {
        const r = await api('PATCH', `/api/personas/${id}`, data);
        Object.assign(existing, r.persona);
      }
      S.dirty = false;
      ui.renderSidebar();
      toast(isNew ? 'Model created' : 'Saved');
      go(home(isNew ? S.personas[S.personas.length - 1] : existing));
    } catch (err) {
      showError(err);
      saveBtn.disabled = false;
    }
  }

  const form = h('form.editor-form', { onsubmit: save, novalidate: true },
    h('h2.section-title', 'Identity'),
    h('div.identity', avatarBox, h('div.grow',
      row('Name', text('name', { placeholder: 'What is this model called?', maxlength: '80' })),
      row('Short description', text('tagline', { placeholder: 'Shown on its card', maxlength: '200' })))),
    row('About', aboutBox, 'Optional. A few lines shown on its profile, the panel that opens when you click its name in a chat. Never sent to the model.'),
    h('div.form-row', h('span.label', 'Colour'), swatches, h('span.hint', 'Used when there is no picture.')),
    allowChar ? h('div.form-row', h('span.label', 'Type'), typeSeg, h('span.hint', 'Choose how this assistant is labeled.')) : null,
    row('Base model', baseControl, S.ollama.ok ? 'The Ollama model that does the talking.' : 'Ollama is not reachable right now, so type the model name by hand.'),
    row('Tags', tagsInput, 'Optional. A few words to filter the Models page by, separated by commas.'),

    h('h2.section-title', 'Instructions'),
    tplBox,
    h('div.form-row', h('span.label', 'System prompt'), sys,
      h('span.hint', sysCount, '. This is the instruction the model receives; nothing is added to it except the parameters below. ',
        h('code', '{{char}}'), ' becomes the model’s name and ', h('code', '{{user}}'), ' becomes yours.')),
    (allowChar || (data.greeting || '').trim()) ? h('div.form-row', h('span.label', 'Opening message'), greet,
      h('span.hint', 'The first message of every chat.')) : null,
    h('details.more', { open: data.examples.length > 0 }, h('summary', `Examples of how it talks${data.examples.length ? ` (${data.examples.length})` : ''}`),
      h('p.hint', 'A few lines of yours teach a small model more than a paragraph of description: it copies the length, the rhythm and the tone. Two or three short exchanges are enough, and every one costs context in every reply.'),
      exBox),
    lessonsBox(),

    h('h2.section-title', 'Look'),
    row('Theme in its chats', themeSel, 'The whole app takes this theme while a chat with this model is open, and goes back to yours when you leave.'),

    h('h2.section-title', 'Generation'),
    h('p.hint', 'These are Ollama’s own settings. Leave one empty to keep the base model’s default. A chat can override them without touching the model.'),
    presets, paramsBox, knobsBox,
    row('Thinking', think, 'For reasoning models such as qwen3 or deepseek-r1. Switching it on for a model that cannot reason makes Ollama return an error.'),


    h('div.editor-foot.tabs-end',
      isNew ? null : h('button.btn.danger.ghost', { type: 'button', onclick: async () => { if (await remove(existing)) { S.dirty = false; go(home(existing)); } } }, 'Delete'),
      h('span.grow'),
      h('button.btn', { type: 'button', onclick: () => { S.dirty = false; go(home(existing)); } }, 'Cancel'),
      saveBtn));

  clear(main, h('section.page',
    viewHead(isNew ? 'New model' : `Edit ${existing.name}`),
    h('div.page-body.editor', form, h('aside.preview', h('p.preview-title', 'Preview'), el.card, el.chat,
      h('div.preview-tools',
        h('button.btn.small', { type: 'button', onclick: tryIt }, icon('chat', 15), 'Try it'),
        h('button.btn.small.ghost', { type: 'button', onclick: () => showPrompt(named(), null, S.me.name,
          { note: 'The system prompt exactly as a new chat with this model sends it, with your name and the parameters filled in.' }) }, icon('eye', 15), 'What it receives'))))));
  tabify(form, isNew ? 'editor.new' : 'editor');
  paintAvatar();
  paintSwatches();
  paintSys();
  paintBg();
  paintParams();
  paintKnobs();
  preview();
  if (S.ollama.ok === null) refreshOllama().then(() => { if (!S.dirty && S.route.name === 'editor') ui.renderMain(); });
}

// ---------------------------------------------------------------- template editor
export function renderTemplateEditor(main, id) {
  const isNew = id === 'new';
  const existing = isNew ? null : S.templates.find((t) => t.id === id);
  if (!isNew && !existing) { toast('That template no longer exists.', 'error'); go('#/models/new'); return; }
  const from = isNew && S.route.query.from ? templateById(S.route.query.from) : null;
  const src = existing || from;
  const data = src
    ? { name: from ? `My ${src.name.toLowerCase()}` : src.name, blurb: src.blurb || '', color: src.color || randomColor(),
      fields: src.fields.map((f) => ({ key: f.key, label: f.label, placeholder: f.placeholder || '', long: !!f.long })),
      body: src.body || '', greeting: src.greeting || '', params: { ...(src.params || {}) }, traits: clone(src.traits || []) }
    : { name: '', blurb: '', color: randomColor(), fields: [], greeting: '', params: {}, traits: [],
      body: 'You are {{char}}. You are talking with {{user}}.\n\n## About you\n{{about}}\n\n## How to answer\n- Write in {{language|the language {{user}} writes in}}.\n' };
  if (!src) data.fields = [{ key: 'about', label: 'Who or what is it?', placeholder: '', long: true }, { key: 'language', label: 'Reply language', placeholder: 'Leave empty to follow the language you write in', long: false }];
  S.dirty = false;
  const touch = () => { S.dirty = true; paintPreview(); };

  const field = (obj, key, props = {}) => {
    const i = h('input.field', { type: 'text', value: obj[key] || '', autocomplete: 'off', ...props });
    i.addEventListener('input', () => { obj[key] = i.value; touch(); });
    return i;
  };
  const swatches = h('div.swatches', { role: 'radiogroup', 'aria-label': 'Card colour' });
  const paintSwatches = () => clear(swatches, COLORS.map((c) => h('button.swatch', { type: 'button', role: 'radio', 'aria-checked': String(data.color === c), 'aria-label': c, style: { '--c': c },
    onclick: () => { data.color = c; touch(); paintSwatches(); } })), anyColour(data.color, COLORS, (c) => { data.color = c; touch(); paintSwatches(); }));

  const body = h('textarea.field.prompt-area', { rows: '16', spellcheck: 'false', 'aria-label': 'Prompt' });
  body.value = data.body;
  body.addEventListener('input', () => { data.body = body.value; touch(); });
  const insert = (text) => {
    const a = body.selectionStart ?? body.value.length, b = body.selectionEnd ?? a;
    body.value = body.value.slice(0, a) + text + body.value.slice(b);
    data.body = body.value;
    body.focus();
    body.setSelectionRange(a + text.length, a + text.length);
    touch();
  };
  const chips = h('div.insert-chips');
  const paintChips = () => clear(chips, h('span.hint', 'Insert:'),
    [...data.fields.filter((f) => f.key).map((f) => `{{${f.key}}}`), '{{char}}', '{{user}}'].map((c) => h('button.code-chip', { type: 'button', onclick: () => insert(c) }, c)));

  const questions = h('div.questions');
  const paintQuestions = () => {
    clear(questions, data.fields.map((f, i) => {
      const label = field(f, 'label', { placeholder: 'The question, e.g. Where does the story take place?' });
      label.addEventListener('blur', () => {
        if (!f.key && f.label.trim()) { f.key = keyFromLabel(f.label, data.fields.map((x) => x.key)); paintQuestions(); paintChips(); touch(); }
      });
      const long = h('input', { type: 'checkbox', checked: f.long });
      long.addEventListener('change', () => { f.long = long.checked; touch(); });
      return h('div.question',
        h('div.question-main', label, field(f, 'placeholder', { placeholder: 'Example shown inside the empty box (optional)' })),
        h('div.question-side',
          f.key ? h('button.code-chip', { type: 'button', title: 'Insert into the prompt', onclick: () => insert(`{{${f.key}}}`) }, `{{${f.key}}}`) : h('span.hint', 'type the question first'),
          h('label.check', long, 'Long answer'),
          i > 0 ? iconBtn('up', 'Move up', () => { data.fields.splice(i - 1, 0, data.fields.splice(i, 1)[0]); touch(); paintQuestions(); }, 'tiny') : null,
          iconBtn('trash', 'Remove this question', () => { data.fields.splice(i, 1); touch(); paintQuestions(); paintChips(); }, 'tiny')));
    }), h('button.btn.small', { type: 'button', onclick: () => {
      data.fields.push({ key: '', label: '', placeholder: '', long: false });
      paintQuestions();
      const all = questions.querySelectorAll('.question-main input:first-child');
      all[all.length - 1].focus();
    } }, icon('plus', 15), 'Add a question'));
  };

  const greet = h('textarea.field', { rows: '3', placeholder: 'Optional: the line every model made from this template opens with.' });
  greet.value = data.greeting;
  greet.addEventListener('input', () => { data.greeting = greet.value; touch(); });

  const presetOf = () => PRESETS.findIndex((p) => JSON.stringify(p.params) === JSON.stringify(data.params));
  const preset = h('select.field', presetOf() < 0 ? h('option', { value: '-1', selected: true }, 'Keep the current settings') : null,
    PRESETS.map((p, i) => h('option', { value: String(i), selected: presetOf() === i }, p.name)));
  preset.addEventListener('change', () => { if (preset.value !== '-1') { data.params = { ...PRESETS[+preset.value].params }; touch(); } });

  const out = h('pre.file-preview.tpl-preview');
  function paintPreview() {
    const sample = Object.fromEntries(data.fields.filter((f) => f.key).map((f) => [f.key, `[${f.label.trim() || f.key}]`]));
    const unknown = [...data.body.matchAll(/\{\{\s*([a-z][a-z0-9_]*)/g)].map((m) => m[1])
      .filter((k) => !['user', 'char', 'traits'].includes(k) && !data.fields.some((f) => f.key === k));
    clear(out, fillTemplate(data.body, sample) || '(empty prompt)');
    warn.hidden = !unknown.length;
    warn.textContent = unknown.length ? `The prompt mentions ${[...new Set(unknown)].map((k) => `{{${k}}}`).join(', ')}, but no question has that name: those paragraphs will always be left out.` : '';
  }
  const warn = h('p.hint.warn', { hidden: true });

  const saveBtn = h('button.btn.primary', { type: 'submit' }, isNew ? 'Create template' : 'Save changes');
  async function save(e) {
    e.preventDefault();
    if (!data.name.trim()) { toast('Give the template a name.', 'error'); form.querySelector('input').focus(); return; }
    for (const f of data.fields) if (!f.key && f.label.trim()) f.key = keyFromLabel(f.label, data.fields.map((x) => x.key));
    saveBtn.disabled = true;
    try {
      const payload = { ...data, fields: data.fields.filter((f) => f.key && f.label.trim()) };
      if (isNew) S.templates.push((await api('POST', '/api/templates', payload)).template);
      else Object.assign(existing, (await api('PATCH', `/api/templates/${id}`, payload)).template);
      S.dirty = false;
      toast(isNew ? 'Template created' : 'Saved');
      go('#/models/new');
    } catch (err) {
      showError(err);
      saveBtn.disabled = false;
    }
  }

  const form = h('form.editor-form', { onsubmit: save, novalidate: true },
    h('h2.section-title', 'Card'),
    h('label.form-row', h('span.label', 'Name'), field(data, 'name', { placeholder: 'For example: Rival, Mentor, Dungeon crawl', maxlength: '60' })),
    h('label.form-row', h('span.label', 'Short description'), field(data, 'blurb', { placeholder: 'Shown on the template’s card', maxlength: '200' })),
    h('div.form-row', h('span.label', 'Card colour'), swatches),

    h('h2.section-title', 'Questions'),
    h('p.hint.section-note', 'What you will be asked each time you make a model from this template. Each question gets a short name in curly brackets; put that name in the prompt where the answer belongs.'),
    questions,

    h('h2.section-title', 'Prompt'),
    chips, body,
    h('p.hint', 'A paragraph that mentions a question you later leave empty is left out entirely, heading included. To use a fallback text instead, write it after a bar: ',
      h('code', '{{language|English}}'), '. ', h('code', '{{char}}'), ' and ', h('code', '{{user}}'), ' become the model’s name and yours.'),
    warn,
    h('label.form-row.spaced', h('span.label', 'Opening message'), greet),
    h('label.form-row', h('span.label', 'Generation settings to start from'), preset),

    h('h2.section-title', 'Parameters'),
    h('p.hint.section-note', 'Optional. Every model made from this template starts with these, for example a Personality with the choices you like.'),

    h('div.editor-foot.tabs-end',
      isNew ? null : h('button.btn.danger.ghost', { type: 'button', onclick: () => removeTemplate(existing) }, 'Delete'),
      h('span.grow'),
      h('button.btn', { type: 'button', onclick: () => { S.dirty = false; go('#/models/new'); } }, 'Cancel'),
      saveBtn));

  clear(main, h('section.page',
    viewHead(isNew ? 'New template' : `Edit template: ${existing.name}`),
    h('div.page-body.editor', form,
      h('aside.preview', h('p.preview-title', 'The prompt, with every question answered'), out))));
  tabify(form, 'template');
  paintSwatches();
  paintQuestions();
  paintChips();
  paintPreview();
}
