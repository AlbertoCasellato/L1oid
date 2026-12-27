// The Settings page.
import { ctx as extrasCtx } from './extras.js';
import {
  h, clear, icon, iconBtn, api, apiBlob, toast, showError, confirmDialog, openModal, openMenu, anyColour,
  pickCropUpload, pickFile, downloadText, downloadBlob, copyText, tabify, fold,
} from './dom.js';
import {
  S, ui, avatar, viewHead, refreshOllama, settings, saveSettings, applySettings, appName, personaById, go,
  SHORTCUTS, keyOf, shortcutKeys, modelName, rawEntity, toolHidden, activeSpace, hasCharactersTool, MANAGED_TOOL_EXCLUDE,
} from './state.js';
import { COLORS } from './templates.js';
import { cloudSettings } from './cloud.js';
import { openWelcomeTour } from './tutorials.js';
import {
  THEME_KEYS, COLOR_LABELS, FONT_CHOICES, allThemes, themeById, deriveColors, previewColors, validHex, lum,
} from './themes.js';

const EMBED_RE = /embed|bge|minilm|nomic|mxbai|snowflake-arctic|\be5\b|gte/i;

// ---------------------------------------------------------------- library


// ---------------------------------------------------------------- themes
function swatchEl(t) {
  const c = t.colors;
  return h('span.theme-swatch', { style: { background: c.bg } },
    h('i', { style: { background: c.surface } }), h('i', { style: { background: c.accent } }), h('i', { style: { background: c.text } }));
}

export function themePicker(onChange = () => {}) {
  const box = h('div');
  let filter = '';
  let tone = 'all'; // 'all' | 'dark' | 'light'
  const search = h('input.field', { type: 'search', placeholder: 'Filter themes', 'aria-label': 'Filter themes' });
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); paint(); });
  const toneBar = h('div.seg', { role: 'radiogroup', 'aria-label': 'Brightness filter' });
  const use = (id) => { saveSettings({ theme: id }); paint(); onChange(); };
  const refresh = (themes) => { S.themes = themes; applySettings(); paint(); onChange(); };

  const menuFor = (t) => (t.builtin
    ? [{ label: 'Make my own version', icon: 'copy', onClick: () => { m.close(); themeEditor(null, t, onChange); } }]
    : [
      { label: 'Edit', icon: 'edit', onClick: () => { m.close(); themeEditor(t, t, onChange); } },
      { label: 'Duplicate', icon: 'copy', onClick: () => { m.close(); themeEditor(null, t, onChange); } },
      { label: 'Save as a file', icon: 'download', onClick: () => downloadText(`${t.id}.json`, `${JSON.stringify({ name: t.name, dark: t.dark, font: t.font, corners: t.corners, colors: t.colors }, null, 2)}\n`, 'application/json') },
      'sep',
      { label: 'Delete', icon: 'trash', danger: true, onClick: async () => {
        if (!(await confirmDialog({ title: `Delete the theme “${t.name}”?`, message: 'Its file is removed from the themes folder.', confirm: 'Delete theme', danger: true }))) return;
        try {
          const r = await api('DELETE', `/api/themes/${t.id}`);
          if (settings().theme === t.id) await saveSettings({ theme: 'l1oid-dark' });
          refresh(r.themes);
        } catch (e) { showError(e); }
      } },
    ]);

  const paint = () => {
    const cur = settings().theme;
    const all = allThemes(S.themes);
    const isDark = (t) => (t.dark != null ? !!t.dark : lum((t.colors || {}).bg || '#000000') < 0.4);
    const nDark = all.filter(isDark).length;
    const nLight = all.length - nDark;
    clear(toneBar, [
      ['all', `All (${all.length})`],
      ['dark', `Dark (${nDark})`],
      ['light', `Light (${nLight})`],
    ].map(([id, lbl]) => h('button.seg-opt', {
      type: 'button', role: 'radio', 'aria-checked': String(tone === id),
      onclick: () => { tone = id; paint(); },
    }, lbl)));

    const list = all.filter((t) => {
      if (filter && !t.name.toLowerCase().includes(filter)) return false;
      if (tone === 'dark') return isDark(t);
      if (tone === 'light') return !isDark(t);
      return true;
    });
    const tile = (t) => h('div.theme-tile',
      h('button.theme', { type: 'button', role: 'radio', 'aria-checked': String(cur === t.id), onclick: () => use(t.id) },
        swatchEl(t), h('span.theme-name', t.name)),
      iconBtn('more', `Options for ${t.name}`, (e) => openMenu(e.currentTarget, menuFor(t)), 'tiny theme-more'));
    const broken = S.themes.filter((t) => t.error);
    let content;
    if (tone === 'all' && !filter) {
      const darks = list.filter(isDark);
      const lights = list.filter((t) => !isDark(t));
      content = [
        darks.length ? [h('div.theme-group-head', 'Dark'), h('div.theme-grid', { role: 'radiogroup', 'aria-label': 'Dark themes' }, darks.map(tile))] : null,
        lights.length ? [h('div.theme-group-head', 'Light'), h('div.theme-grid', { role: 'radiogroup', 'aria-label': 'Light themes' }, lights.map(tile))] : null,
      ];
    } else {
      content = h('div.theme-grid', { role: 'radiogroup', 'aria-label': 'Theme' }, list.map(tile));
    }
    clear(box, content,
      list.length ? null : h('p.dim', 'No theme matches that.'),
      broken.map((t) => h('div.notice.small.error', icon('warn', 16), h('span', h('code', t.file), ` could not be used. ${t.error}`))));
  };
  paint();

  const importTheme = async () => {
    for (const f of await pickFile('.json,application/json', true)) {
      try {
        const r = await api('POST', '/api/themes', JSON.parse(await f.text()));
        refresh(r.themes);
        use(r.id);
      } catch (e) { showError(e instanceof SyntaxError ? new Error(`${f.name} is not a theme file.`) : e); }
    }
  };
  const m = openModal({
    title: 'Themes', wide: true,
    body: h('div', h('div.inline.theme-tools', toneBar, search), box),
    actions: [
      { label: 'Import a file', onClick: importTheme },
      { label: 'New theme', onClick: (close) => { close(); themeEditor(null, themeById(settings().theme, S.themes), onChange); } },
      { label: 'Done', kind: 'primary', submit: true },
    ],
  });
}

/** Create a theme (existing = null, starting from the colours of `base`) or edit one. The whole app repaints as you pick. */
function themeEditor(existing, base, onChange) {
  const data = { name: existing ? existing.name : '', dark: base.dark, font: base.font || 'sans', corners: base.corners || 'round', colors: { ...base.colors } };
  let auto = false; // while true, the twelve secondary colours follow the three main ones
  let saved = false;
  const inputs = {};
  const live = () => { data.dark = lum(data.colors.bg) < 0.3; previewColors(data.colors, data.dark); };

  const colorRow = (k, main) => {
    const [label, hint] = COLOR_LABELS[k];
    const pick = h('input.color-pick', { type: 'color', value: data.colors[k], 'aria-label': label });
    const hex = h('input.field.hex', { type: 'text', value: data.colors[k], maxlength: '7', spellcheck: 'false', 'aria-label': `${label} as a hex code` });
    const set = (v, from) => {
      data.colors[k] = v.toLowerCase();
      if (from !== pick) pick.value = v;
      if (from !== hex) hex.value = v;
      if (main && auto) rederive(); else if (!main) { auto = false; paintAuto(); }
      live();
    };
    pick.addEventListener('input', () => set(pick.value, pick));
    hex.addEventListener('input', () => { const v = hex.value.trim(); if (validHex(v)) set(v, hex); });
    inputs[k] = { pick, hex };
    return h('div.color-row', pick, h('div.color-text', h('span.label', label), h('span.hint', hint)), hex);
  };
  const rederive = () => {
    const d = deriveColors(data.colors.bg, data.colors.text, data.colors.accent);
    Object.assign(data.colors, d.colors);
    for (const k of THEME_KEYS) { inputs[k].pick.value = data.colors[k]; inputs[k].hex.value = data.colors[k]; }
  };
  const autoBox = h('label.toggle.compact');
  const autoCheck = h('input', { type: 'checkbox' });
  autoCheck.addEventListener('change', () => { auto = autoCheck.checked; if (auto) { rederive(); live(); } });
  const paintAuto = () => { autoCheck.checked = auto; };
  autoBox.append(autoCheck, h('span.toggle-text', h('span.label', 'Work out the other colours for me'),
    h('span.hint', 'Sidebar, cards, borders and the rest follow the three colours above. Untick to set each one yourself.')));

  const name = h('input.field', { type: 'text', value: data.name, placeholder: 'Name your theme', maxlength: '40', autocomplete: 'off' });
  name.addEventListener('input', () => { data.name = name.value; });
  const font = h('select.field', [['sans', 'Sans (Bricolage Grotesque)'], ['serif', 'Serif (Newsreader)'], ['mono', 'Monospace']].map(([v, l]) => h('option', { value: v, selected: data.font === v }, l)));
  font.addEventListener('change', () => { data.font = font.value; });
  const corners = h('select.field', [['round', 'Rounded'], ['sharp', 'Square']].map(([v, l]) => h('option', { value: v, selected: data.corners === v }, l)));
  corners.addEventListener('change', () => { data.corners = corners.value; document.documentElement.dataset.corners = data.corners; });

  const main3 = ['bg', 'text', 'accent'];
  const body = h('div.theme-editor',
    h('div.theme-editor-form',
      h('label.form-row', h('span.label', 'Name'), name),
      main3.map((k) => colorRow(k, true)),
      autoBox,
      h('details.more', { open: !!existing }, h('summary', 'All fifteen colours'),
        THEME_KEYS.filter((k) => !main3.includes(k)).map((k) => colorRow(k, false))),
      h('div.two-cols',
        h('label.form-row', h('span.label', 'Interface font'), font),
        h('label.form-row', h('span.label', 'Corners'), corners))),
    h('div.theme-sample', { 'aria-hidden': 'true' },
      h('p.preview-title', 'The app behind this window is the preview. A sample:'),
      h('div.sample-chat',
        h('div.msg-text.md', h('p', h('em', 'She looks up from the map. '), 'You’re late. ', h('code', 'vault_code = 4471'))),
        h('div.sample-user', 'I had to shake off a tail.'),
        h('div.inline', h('span.btn.primary', 'Button'), h('span.btn', 'Button'), h('span.tag', 'tag'), h('span.hint', 'quiet text')))));

  auto = !existing; // a new theme follows the three main colours until you fine-tune one of the others
  paintAuto();
  openModal({
    title: existing ? `Edit “${existing.name}”` : 'New theme', wide: true, cls: 'theme-modal', body,
    actions: [
      { label: 'Cancel' },
      { label: existing ? 'Save theme' : 'Create theme', kind: 'primary', submit: true, onClick: async (close) => {
        if (!data.name.trim()) { toast('Give the theme a name.', 'error'); name.focus(); return; }
        try {
          const r = existing ? await api('PUT', `/api/themes/${existing.id}`, data) : await api('POST', '/api/themes', data);
          S.themes = r.themes;
          saved = true;
          close();
          await saveSettings({ theme: r.id });
          toast(existing ? 'Theme saved' : 'Theme created');
          onChange();
        } catch (e) { showError(e); }
      } },
    ],
    onClose: () => { if (!saved) applySettings(); },
  });
}

// ---------------------------------------------------------------- settings
export function renderSettings(main) {
  const body = h('div.page-body.narrow');
  clear(main, h('section.page', viewHead('Settings', ui.helpBtn ? ui.helpBtn('settings') : null), body));
  const s = () => settings();
  const local = !S.app.remote;

  /** 14 to 26 pixels of text, shown as a percentage; the old Small/Medium/Large settings map onto it. */
  const sizeSlider = () => {
    const OLD = { s: 15, m: 16, l: 17.5, xl: 19.5 };
    const now = OLD[s().size] || Number(s().size) || 16;
    // in steps of 5%: 85, 90, … 160 (the size itself is kept in pixels, 16 being 100%)
    const pct = Math.round((now / 16) * 20) * 5;
    const out = h('span.size-val', `${pct}%`);
    const r = h('input', { type: 'range', min: '85', max: '160', step: '5', value: String(pct), 'aria-label': 'Interface size' });
    r.addEventListener('input', () => { out.textContent = `${r.value}%`; });
    r.addEventListener('change', () => saveSettings({ size: String((16 * +r.value) / 100) }));
    return h('div.size-row', r, out, h('button.btn.small.ghost', { type: 'button', onclick: () => { r.value = '100'; out.textContent = '100%'; saveSettings({ size: '16' }); } }, 'Reset'));
  };
  const toggle = (key, label, hint) => {
    const input = h('input', { type: 'checkbox', checked: !!s()[key] });
    input.addEventListener('change', () => saveSettings({ [key]: input.checked }));
    return h('label.toggle', input, h('span.toggle-text', h('span.label', label), hint ? h('span.hint', hint) : null));
  };

  // -- how long a model stays in memory
  const keep = h('select.field', [['', 'As Ollama decides (five minutes, usually)'], ['1m', 'One minute after the last reply'], ['5m', 'Five minutes'],
    ['15m', 'A quarter of an hour'], ['1h', 'One hour'], ['-1', 'Until I free it myself']].map(([v, l]) => h('option', { value: v, selected: (s().keepAlive || '') === v }, l)));
  keep.addEventListener('change', () => saveSettings({ keepAlive: keep.value }));

  // -- keyboard
  const keysBox = h('div.keys');
  let activeKeyHandler = null;
  const cancelKeyListen = () => {
    if (activeKeyHandler) { window.removeEventListener('keydown', activeKeyHandler, true); activeKeyHandler = null; }
  };
  const paintKeys = () => clear(keysBox, SHORTCUTS.filter((sc) => !sc.extra || (S.extras || []).some((x) => x.id === sc.extra)).map((sc) => {
    const mine = (s().keys || {})[sc.id];
    const btn = h('button.key-btn', { type: 'button', title: 'Click, then press the new keys' }, shortcutKeys(sc.id).replaceAll('+', ' + ') || 'none');
    btn.addEventListener('click', () => {
      cancelKeyListen();
      for (const b of keysBox.querySelectorAll('.key-listening')) b.classList.remove('key-listening');
      btn.classList.add('key-listening');
      btn.textContent = 'Press the keys…';
      const done = (keys) => {
        cancelKeyListen();
        if (keys != null) saveSettings({ keys: { ...(s().keys || {}), [sc.id]: keys } });
        paintKeys();
      };
      const onKey = (e) => {
        if (!btn.isConnected) { cancelKeyListen(); return; }
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') return done(null);
        const k = keyOf(e);
        if (!k) return undefined; // a modifier on its own: keep waiting
        if (!(e.ctrlKey || e.metaKey || e.altKey) && !/^F\d+$/.test(e.key)) { toast('Use Ctrl or Alt together with a key, so it cannot be typed by accident.'); return done(null); }
        const taken = SHORTCUTS.find((o) => o.id !== sc.id && shortcutKeys(o.id) === k);
        if (taken) { toast(`${k.replaceAll('+', ' + ')} already belongs to “${taken.label}”.`, 'error'); return done(null); }
        return done(k);
      };
      activeKeyHandler = onKey;
      window.addEventListener('keydown', onKey, true);
    });
    return h('div.key-row', h('span.label', sc.label), btn,
      mine != null && mine !== sc.keys ? h('button.link-btn', { type: 'button', onclick: () => { const all = { ...(s().keys || {}) }; delete all[sc.id]; saveSettings({ keys: all }); paintKeys(); } }, 'Reset') : null);
  }));
  paintKeys();

  // -- appearance
  const themeRow = h('div');
  const paintTheme = () => {
    const t = themeById(s().theme, S.themes);
    const mode = h('select.field', [['fixed', 'Always this theme'], ['system', 'Another theme when the system is in dark mode'], ['clock', 'Another theme at night, by the clock']]
      .map(([v, l]) => h('option', { value: v, selected: s().themeMode === v }, l)));
    mode.addEventListener('change', () => { saveSettings({ themeMode: mode.value, themeNight: s().themeNight || (allThemes(S.themes).find((x) => x.dark !== t.dark) || t).id }); paintTheme(); });
    const night = h('select.field', allThemes(S.themes).map((x) => h('option', { value: x.id, selected: s().themeNight === x.id }, x.name)));
    night.addEventListener('change', () => saveSettings({ themeNight: night.value }));
    const time = (key) => { const i = h('input.field.time', { type: 'time', value: s()[key] }); i.addEventListener('change', () => { if (i.value) saveSettings({ [key]: i.value }); }); return i; };
    clear(themeRow, h('button.theme-current', { type: 'button', onclick: () => themePicker(() => { paintTheme(); paintFonts(); }) },
      swatchEl(t), h('span.theme-current-text', h('strong', t.name), h('span.hint', `${allThemes(S.themes).length} themes. Pick another, or make your own.`)),
      h('span.btn.small', 'Change')),
    h('div.night-row', mode,
      s().themeMode === 'fixed' ? null : h('label.inline-field', h('span.hint', s().themeMode === 'clock' ? 'Night theme' : 'Dark-mode theme'), night),
      s().themeMode === 'clock' ? h('label.inline-field', h('span.hint', 'Day starts'), time('dayStart')) : null,
      s().themeMode === 'clock' ? h('label.inline-field', h('span.hint', 'Night starts'), time('nightStart')) : null));
  };

  const fontsBox = h('div');
  const paintFonts = () => {
    const families = [...new Set(S.fonts.map((f) => f.family))];
    const select = (key, first) => {
      const cur = s()[key];
      const options = [...first, ...FONT_CHOICES, ...families.map((f) => [`f:${f}`, f])];
      if (!options.some(([v]) => v === cur)) options.push([cur, `${cur.replace(/^f:/, '')} (file missing)`]);
      const el = h('select.field', options.map(([v, l]) => h('option', { value: v, selected: v === cur }, l)));
      el.addEventListener('change', () => saveSettings({ [key]: el.value }));
      return el;
    };
    const addFonts = async () => {
      let added = 0;
      for (const f of await pickFile('.woff2,.woff,.ttf,.otf', true)) {
        try {
          S.fonts = (await api('POST', `/api/fonts?name=${encodeURIComponent(f.name)}`, new Blob([await f.arrayBuffer()], { type: 'application/octet-stream' }))).fonts;
          added++;
        } catch (e) { showError(e); }
      }
      if (added) { toast(added === 1 ? 'Font added. Pick it from the lists.' : `${added} font files added. Pick them from the lists.`); paintFonts(); }
    };
    const removeFont = async (f) => {
      try {
        S.fonts = (await api('DELETE', `/api/fonts?name=${encodeURIComponent(f.file)}`)).fonts;
        applySettings();
        paintFonts();
      } catch (e) { showError(e); }
    };
    clear(fontsBox,
      h('div.two-cols',
        h('label.form-row', h('span.label', 'Interface font'), select('fontUi', [['theme', 'The theme’s own']])),
        h('label.form-row', h('span.label', 'Message font'), select('fontRead', [['theme', 'Same as the interface']]))),
      h('details.more', h('summary', S.fonts.length ? `Your fonts (${S.fonts.length})` : 'Your fonts'),
        h('div.inline',
          local ? h('button.btn.small', { type: 'button', onclick: addFonts }, icon('plus', 15), 'Add font files') : null,
          h('span.hint.grow', local
            ? 'Any .ttf, .otf, .woff or .woff2 file. They are copied into the “fonts” folder next to the app; files you drop there yourself show up after a reload.'
            : 'Fonts are added on the computer the app runs on.')),
        S.fonts.length ? h('div.font-files', S.fonts.map((f) => h('div.font-file', h('span', h('strong', f.family), ` ${f.file}`),
          local ? iconBtn('trash', `Remove ${f.file}`, () => removeFont(f), 'tiny') : null))) : null));
  };

  // -- your own colours: next to every row of colours (your icon, a folder, a model)
  const coloursBox = h('div.form-row');
  const paintColours = () => {
    const mine = s().myColours || [];
    const add = h('input', { type: 'color', value: '#7a8cff', 'aria-label': 'Add a colour' });
    add.addEventListener('change', async () => { await saveSettings({ myColours: [...mine.filter((x) => x !== add.value), add.value.toLowerCase()].slice(-16) }); paintColours(); });
    clear(coloursBox, h('span.label', 'Your colours'),
      h('div.swatches', mine.map((c) => h('button.swatch.mine', { type: 'button', 'aria-label': `Forget ${c}`, title: `${c}: click to forget it`, style: { '--c': c },
        onclick: async () => { await saveSettings({ myColours: mine.filter((x) => x !== c) }); paintColours(); } })),
      h('label.swatch.any', { title: 'Add a colour' }, add)),
      h('span.hint', 'Custom swatches appear wherever you pick a colour.'));
  };

  // -- who new chats open with
  const defaultBox = h('div');
  const paintDefault = () => {
    const d = s().defaultModel;
    const cur = d ? (d.persona_id && personaById(d.persona_id) ? `p:${d.persona_id}` : d.model ? `m:${d.model}` : '') : '';
    const plain = S.ollama.models.map((m) => m.name).filter((n) => !EMBED_RE.test(n) && n !== 'auto');
    if (d && d.model && d.model !== 'auto' && !plain.includes(d.model)) plain.unshift(d.model);
    const sel = h('select.field',
      h('option', { value: '', selected: !cur }, 'Whoever I talked to last'),
      h('option', { value: 'm:auto', selected: cur === 'm:auto' }, `${modelName('auto')} (Fast · Deep · Cloud)`),
      S.personas.length ? h('optgroup', { label: 'Your models' }, S.personas.map((p) => h('option', { value: `p:${p.id}`, selected: cur === `p:${p.id}` }, p.name))) : null,
      plain.length ? h('optgroup', { label: 'Plain Ollama models' }, plain.map((n) => h('option', { value: `m:${n}`, selected: cur === `m:${n}` }, modelName(n)))) : null);
    sel.addEventListener('change', () => {
      const v = sel.value;
      saveSettings({ defaultModel: !v ? null : v.startsWith('p:') ? { persona_id: v.slice(2) } : { model: v.slice(2) } });
    });
    clear(defaultBox, h('label.form-row', h('span.label', 'New chats open with'), sel,
      h('span.hint', 'You can still switch model inside any chat.')));
  };

  // -- who keeps the chats' memory up to date
  const recallBox = h('div');
  const paintRecall = () => {
    const cur = s().recallModel || '';
    const names = [...new Set([...S.ollama.models.map((m) => m.name).filter((n) => !EMBED_RE.test(n)), cur].filter(Boolean))];
    const sel = h('select.field', h('option', { value: '', selected: !cur }, 'The chat’s own model'),
      names.map((n) => h('option', { value: n, selected: cur === n }, modelName(n))));
    sel.addEventListener('change', () => saveSettings({ recallModel: sel.value || null }));
    clear(recallBox, h('label.form-row', h('span.label', 'Chat memory model'), sel,
      h('span.hint', 'Rewrites the chat summary in the background; a small 1B–4B model is fastest.')));
  };

  // -- slash commands of your own
  const commandsBox = h('div.form-row');
  let cmdList = (s().commands || []).map((c) => ({ ...c }));
  const paintCommands = () => {
    const save = () => saveSettings({ commands: cmdList.map((c) => ({ name: c.name.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24), text: c.text.slice(0, 4000) })).filter((c) => c.name) });
    clear(commandsBox, h('span.label', 'Slash commands'),
      h('span.hint', 'In a chat, type / to see them. Add your own: the name, and the message it sends. Put {{input}} where the words you type after the command should go.'),
      cmdList.map((c, i) => {
        const name = h('input.field.cmd-name', { type: 'text', value: c.name, placeholder: 'name', maxlength: '24', autocomplete: 'off', spellcheck: 'false' });
        const text = h('textarea.field', { rows: '2', placeholder: 'For example: Review this code for bugs, edge cases, and readability.' });
        text.value = c.text;
        name.addEventListener('change', () => { c.name = name.value; save(); });
        text.addEventListener('change', () => { c.text = text.value; save(); });
        return h('div.cmd-edit', h('span.cmd-slash', '/'), name, text, iconBtn('x', 'Remove this command', () => { cmdList.splice(i, 1); save(); paintCommands(); }, 'tiny'));
      }),
      h('div.inline', h('button.btn.small', { type: 'button', onclick: () => { cmdList.push({ name: '', text: '' }); paintCommands(); const all = commandsBox.querySelectorAll('.cmd-name'); all[all.length - 1].focus(); } }, icon('plus', 15), 'Add a command')));
  };
  paintCommands();

  // -- account
  const account = h('div');
  const paintAccount = () => {
    const me = S.me;
    const name = h('input.field', { type: 'text', value: me.name, maxlength: '40', autocomplete: 'off' });
    const patch = async (b, msg) => {
      try {
        const r = await api('PATCH', '/api/me', b);
        S.me = r.me;
        ui.renderSidebar();
        paintAccount();
        if (msg) toast(msg);
      } catch (e) { showError(e); }
    };
    clear(account,
      h('div.identity',
        h('div.avatar-edit', avatar(me, 76), h('div.stack',
          h('button.btn.small', { type: 'button', onclick: async () => {
            try {
              const fid = await pickCropUpload({ aspect: 3 / 4, width: 600 });
              if (fid) patch({ avatar: fid });
            } catch (e) { showError(e); }
          } }, icon('image', 15), me.avatar ? 'Change picture' : 'Upload picture'),
          me.avatar ? h('button.btn.small.ghost', { type: 'button', onclick: () => patch({ avatar: null }) }, 'Remove') : null)),
        h('div.grow',
          h('form.form-row', { onsubmit: (e) => { e.preventDefault(); if (name.value.trim() && name.value.trim() !== me.name) patch({ name: name.value }, 'Name changed'); } },
            h('span.label', 'Name'), h('div.inline', name, h('button.btn', { type: 'submit' }, 'Rename')),
            h('span.hint', 'Models see this name wherever their prompt says {{user}}.')),
          h('div.form-row', h('span.label', 'Colour'),
            h('div.swatches', COLORS.map((c) => h('button.swatch', { type: 'button', 'aria-label': c, 'aria-checked': String(me.color === c), role: 'radio', style: { '--c': c }, onclick: () => patch({ color: c }) })),
              anyColour(me.color, COLORS, (c) => patch({ color: c })))))),
      h('div.form-row', h('span.label', 'Password'),
        h('p.hint', me.has_password
          ? 'This account asks for a password when you log in.'
          : 'No password: anyone using this computer can open this account. Accounts without a password cannot be opened from other devices.'),
        h('div.inline',
          h('button.btn', { type: 'button', onclick: () => passwordDialog(patch) }, me.has_password ? 'Change password' : 'Set a password'),
          me.has_password && local ? h('button.btn.ghost', { type: 'button', onclick: () => removePassword(patch) }, 'Remove password') : null)),
      h('div.inline.account-end',
        h('button.btn.ghost', { type: 'button', onclick: () => openWelcomeTour() }, icon('spark', 15), 'Welcome tour'),
        h('button.btn', { type: 'button', onclick: signOut }, icon('logout', 16), 'Log out'),
        h('button.btn.danger.ghost', { type: 'button', onclick: deleteAccount }, 'Delete this account')));
  };

  // -- the app itself, connection, sharing: all need the server's configuration
  const appBox = h('div', h('p.dim', 'Loading…'));
  const storageBox = h('div');
  // -- Workspace Spaces (password-free tool & theme layouts inside this account)
  const spacesBox = h('div.tool-mgr-wrap');
  const managedExtras = () => (S.extras || []).filter((x) => (x.sidebar || x.settings) && !MANAGED_TOOL_EXCLUDE.has(x.id) && !x.top);
  const saveSpaces = async (spaces, nextActive = s().activeSpace || '') => {
    await saveSettings({ spaces, activeSpace: nextActive });
    paintSpaces();
    paintTools();
    ui.renderSidebar(); if (ui.renderTabbar) ui.renderTabbar(); if (ui.startGlobals) ui.startGlobals(false);
  };
  const EMOJIS = ['💼', '📚', '🎯', '💻', '🔬', '✍️', '🎧', '🌙'];
  const openSpaceModal = (existing = null) => {
    const allTools = managedExtras();
    const nameIn = h('input.field', { type: 'text', value: existing ? existing.name : '', placeholder: 'Work, Study, Focus…', maxlength: '24', autocomplete: 'off' });
    const iconIn = h('input.field', { type: 'text', value: existing ? (existing.icon || '✨') : '💼', maxlength: '4', style: { width: '4.5rem', textAlign: 'center' } });
    const emojiRow = h('div.emoji-picks');
    const paintEmojiRow = () => clear(emojiRow, EMOJIS.map((em) => h('button.emoji-pick', {
      type: 'button',
      class: iconIn.value.trim() === em ? 'on' : '',
      onclick: () => { iconIn.value = em; paintEmojiRow(); },
    }, em)));
    iconIn.addEventListener('input', paintEmojiRow);
    paintEmojiRow();
    const themeSel = h('select.field',
      h('option', { value: '', selected: !(existing && existing.theme) }, 'Account default theme'),
      allThemes(S.themes).map((t) => h('option', { value: t.id, selected: existing && existing.theme === t.id }, t.name)));
    const selected = new Set(existing ? (existing.tools || []) : allTools.filter((x) => !x.default_off).map((x) => x.id));
    const grid = h('div.space-tools-grid', allTools.map((x) => {
      const cb = h('input', { type: 'checkbox', checked: selected.has(x.id) });
      cb.addEventListener('change', () => { if (cb.checked) selected.add(x.id); else selected.delete(x.id); });
      return h('label.space-tool-chk', cb, icon(x.icon || 'spark', 15), h('span', x.label));
    }));
    openModal({
      title: existing ? `Edit “${existing.name}”` : 'New Space',
      body: h('div.tool-import-preview',
        h('div.inline',
          h('label.form-row', h('span.label', 'Emoji'), iconIn),
          h('label.form-row.grow', h('span.label', 'Name'), nameIn)),
        emojiRow,
        h('label.form-row', h('span.label', 'Theme (optional)'), themeSel),
        h('div.form-row', h('span.label', 'Visible tools'), grid)),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: existing ? 'Save' : 'Create', kind: 'primary', submit: true, onClick: async (close) => {
          const nm = nameIn.value.trim();
          if (!nm) { toast('Give the Space a name.', 'error'); nameIn.focus(); return; }
          const list = Array.isArray(s().spaces) ? s().spaces.map((x) => ({ ...x })) : [];
          const id = existing ? existing.id : `sp_${Date.now().toString(36)}`;
          const item = { id, name: nm, icon: iconIn.value.trim() || '✨', theme: themeSel.value || '', tools: [...selected] };
          const idx = list.findIndex((x) => x.id === id);
          if (idx >= 0) list[idx] = item; else list.push(item);
          close();
          await saveSpaces(list, existing ? (s().activeSpace || '') : id);
          toast(existing ? `Updated ${nm}` : `Switched to ${nm}`);
        } },
      ],
    });
  };
  const addStarterSpace = async (name, emoji, ids) => {
    const valid = ids === null ? managedExtras().map((x) => x.id) : ids.filter((id) => managedExtras().some((x) => x.id === id));
    const list = Array.isArray(s().spaces) ? [...s().spaces] : [];
    const id = `sp_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    if (list.some((x) => x.id === id)) return;
    list.push({ id, name, icon: emoji, theme: '', tools: valid });
    await saveSpaces(list, id);
    toast(`Created & switched to ${name}`);
  };
  const STARTERS = [
    ['All tools', '🗂️', null],
    ['Work', '💼', ['today', 'shield', 'transcribe', 'radar']],
    ['Study', '📚', ['today', 'folio', 'books', 'transcribe']],
    ['Focus', '🎯', ['today', 'folio']],
    ['Relax', '🎧', ['books', 'radar']],
  ];
  const paintSpaces = () => {
    const list = Array.isArray(s().spaces) ? s().spaces : [];
    const cur = activeSpace();
    const missingStarters = STARTERS.filter(([nm]) => !list.some((x) => (x.name || '').toLowerCase() === nm.toLowerCase()));
    clear(spacesBox,
      list.length ? h('div.tool-mgr-list', list.map((sp) => {
        const isOn = cur && cur.id === sp.id;
        return h('div.space-row',
          h('span.space-row-ic', sp.icon || '✨'),
          h('div.space-row-info',
            h('b', sp.name),
            h('small', `${(sp.tools || []).length} tools${sp.theme ? ` · ${themeById(sp.theme, S.themes).name}` : ''}`)),
          h('button.btn.small', { type: 'button', class: isOn ? 'primary' : '', disabled: isOn, onclick: () => saveSpaces(list, sp.id) }, isOn ? 'Active' : 'Use'),
          iconBtn('edit', `Edit ${sp.name}`, () => openSpaceModal(sp), 'tiny'),
          iconBtn('trash', `Delete ${sp.name}`, async () => {
            if (!await confirmDialog({ title: `Delete “${sp.name}”?`, message: 'Your chats and tools are not touched.', confirm: 'Delete', danger: true })) return;
            const next = list.filter((x) => x.id !== sp.id);
            await saveSpaces(next, isOn ? (next[0] ? next[0].id : '') : (s().activeSpace || ''));
          }, 'tiny'));
      })) : null,
      missingStarters.length ? h('div.space-starters-row',
        list.length ? h('span.hint', 'Presets:') : null,
        missingStarters.map(([nm, em, ids]) => h('button.btn.small', { type: 'button', onclick: () => addStarterSpace(nm, em, ids) }, `+ ${em} ${nm}`))) : null);
  };
  paintSpaces();

  // -- modular tools & extensions manager (built-in + user-installed .l1oid-tool bundles)
  const toolsBox = h('div.tool-mgr-wrap');
  const exportTool = async (x) => {
    try {
      const { blob, filename } = await apiBlob('GET', `/api/tools/${encodeURIComponent(x.id)}/export`);
      downloadBlob(filename || `${x.id}.l1oid-tool`, blob);
      toast(`Exported ${x.label} (.l1oid-tool)`);
    } catch (e) { showError(e); }
  };
  const previewInstallTool = (bundle, onInstalled = () => {}) => {
    if (!bundle || bundle.format !== 'l1oid-tool' || !bundle.id || !bundle.files) {
      toast('Invalid .l1oid-tool bundle.', 'error'); return;
    }
    const fileNames = [...Object.keys(bundle.files), ...Object.keys(bundle.binary_files || {})].sort();
    const hasPy = Object.keys(bundle.files).some((fn) => fn.toLowerCase().endsWith('.py'));
    const already = (S.extras || []).some((x) => x.id === bundle.id && x.source === 'user');
    openModal({
      title: hasPy
        ? `Install “${(bundle.meta && bundle.meta.label) || bundle.id}” from terminal`
        : `Install “${(bundle.meta && bundle.meta.label) || bundle.id}”?`,
      cls: 'tool-import-modal',
      body: h('div.tool-import-preview',
        h('p.hint', bundle.meta && bundle.meta.blurb ? bundle.meta.blurb : 'Modular tool bundle for L1øıd.'),
        hasPy ? h('div.notice.small', icon('warn', 16), h('span',
          `Includes Python code: for security, Python tools cannot be installed from the browser. Save the file below and run:`,
          h('br'),
          h('code', `python3 cli.py install ${bundle.id}.l1oid-tool`),
          ' (or copy it into data/tools/ and restart L1øıd).')) : null,
        h('span.label', `Files (${fileNames.length})`),
        h('ul.tool-import-files', fileNames.map((fn) => h('li', fn)))),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        hasPy
          ? { label: 'Download .l1oid-tool', kind: 'primary', submit: true, onClick: (close) => {
            const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json; charset=utf-8' });
            downloadBlob(`${bundle.id}.l1oid-tool`, blob);
            toast(`Saved ${bundle.id}.l1oid-tool. Run python3 cli.py install ${bundle.id}.l1oid-tool`);
            close();
          } }
          : { label: already ? 'Replace tool' : 'Install tool', kind: 'primary', submit: true, onClick: async (close) => {
            try {
              const r = await api('POST', '/api/tools/import', { bundle, overwrite: already });
              S.extras = r.extras;
              close();
              paintTools();
              ui.renderSidebar(); if (ui.renderTabbar) ui.renderTabbar(); if (ui.startGlobals) ui.startGlobals(false);
              toast(`Installed ${r.label}.`);
              onInstalled();
            } catch (e) { showError(e); }
          } },
      ],
    });
  };
  const importTool = async () => {
    const picked = await pickFile('.l1oid-tool,.json', false);
    if (!picked.length) return;
    let bundle;
    try {
      bundle = JSON.parse(await picked[0].text());
    } catch { toast('Not a valid .l1oid-tool JSON file.', 'error'); return; }
    previewInstallTool(bundle);
  };
  const buildToolWithAiDialog = async () => {
    let brief = '';
    try { brief = (await api('GET', '/api/guide/tool-brief')).text; } catch (e) { showError(e); return; }
    let kind = 'js';
    const what = h('textarea.field.brief-what', {
      rows: '4',
      placeholder: 'Describe the tool you want.\nFor example: a minimal Pomodoro + habit tracker that saves streaks in localStorage, or a local CSV/JSON quick viewer.',
      'aria-label': 'Describe the tool',
    });
    const seg = h('div.seg.brief-seg', { role: 'radiogroup', 'aria-label': 'Tool runtime' });
    const paintKind = () => clear(seg, [
      ['js', 'JS only (1-click install)'],
      ['py', 'JS + Python (terminal install)'],
    ].map(([v, label]) => h('button.seg-opt', {
      type: 'button', role: 'radio', 'aria-checked': String(kind === v),
      onclick: () => { kind = v; paintKind(); what.focus(); },
    }, label)));
    paintKind();
    const request = () => `## My tool request\n\n- Runtime: ${kind === 'js' ? 'JS only (no server.py, 1-click browser install)' : 'JS + Python backend (include server.py)'}\n- What it should do:\n${what.value.trim()}\n\nOutput a single valid .l1oid-tool JSON bundle.\n`;
    const ready = () => { if (what.value.trim()) return true; toast('Describe what the tool should do.', 'error'); what.focus(); return false; };
    const m = openModal({
      title: 'Build a tool with AI', cls: 'brief-modal',
      body: h('div.brief',
        h('p.brief-lead', 'Describe what you want. Paste the generated prompt into Claude, ChatGPT or Gemini, then import the resulting .l1oid-tool file.'),
        seg,
        what,
        h('p.brief-foot', 'Already have a .l1oid-tool file? ', h('button.link-btn', { type: 'button', onclick: () => { m.close(); importTool(); } }, 'Import it'))),
      actions: [
        { label: 'Save .md', onClick: () => {
          if (!ready()) return;
          downloadText('tool-request.md', `${brief.trim()}\n\n---\n\n${request()}`, 'text/markdown');
          toast('Saved tool-request.md.');
        } },
        { label: 'Copy prompt', kind: 'primary', submit: true, onClick: async () => {
          if (!ready()) return;
          toast((await copyText(`${brief.trim()}\n\n---\n\n${request()}`)) ? 'Copied prompt. Paste it into an AI.' : 'Copy failed — use Save .md instead.');
        } },
      ],
    });
    setTimeout(() => what.focus(), 40);
  };
  const openToolHub = () => {
    const box = h('div.hub-wrap', h('p.dim', 'Loading Community Tool Hub…'));
    let hub = null, query = '';
    const loadHub = async () => {
      try { hub = await api('GET', '/api/tools/hub'); paintHub(); } catch (e) { clear(box, h('p.warn-text', e.message)); }
    };
    const paintHub = () => {
      if (!hub) return;
      const installedIds = new Set((S.extras || []).map((x) => x.id));
      const searchIn = h('input.field', { type: 'search', value: query, placeholder: 'Search community tools…', oninput: (e) => { query = e.target.value; paintList(); } });
      const urlIn = h('input.field', { type: 'url', value: hub.url, placeholder: hub.default_url });
      const listEl = h('div.hub-list');
      const paintList = () => {
        const q = query.trim().toLowerCase();
        const items = (hub.tools || []).filter((t) => !q || `${t.name} ${t.description} ${(t.tags || []).join(' ')}`.toLowerCase().includes(q));
        clear(listEl, items.length ? items.map((t) => {
          const isInst = installedIds.has(t.id);
          return h('div.hub-item',
            h('span.tool-mgr-ic', icon(t.icon || 'spark', 16)),
            h('div.hub-item-info',
              h('div.tool-mgr-title',
                h('b', t.name),
                t.has_server ? h('span.tag.warn', 'Python') : h('span.tag.ok', 'JS only'),
                t.author ? h('small.dim', `by ${t.author}`) : null),
              h('p.hub-desc', t.description || ''),
              (t.tags || []).length ? h('div.hub-tags', t.tags.map((g) => h('span.tag', g))) : null),
            isInst ? h('span.tag.ok', 'Installed')
              : h('button.btn.small.primary', { type: 'button', onclick: async (e) => {
                const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Fetching…';
                try {
                  const res = await api('POST', '/api/tools/hub/fetch', { file: t.file || '', url: t.url || '' });
                  previewInstallTool(res.bundle, () => { installedIds.add(t.id); paintList(); });
                } catch (err) { showError(err); }
                btn.disabled = false; btn.textContent = t.has_server ? 'Terminal install' : 'Install';
              } }, t.has_server ? 'Terminal install' : 'Install'));
        }) : h('p.hint', 'No matching tools found.'));
      };
      clear(box,
        h('div.hub-top',
          searchIn,
          h('button.btn.small', { type: 'button', onclick: () => buildToolWithAiDialog() }, icon('feather', 14), 'Build with AI'),
          h('span.tag', hub.source === 'online' ? 'GitHub Hub' : 'Local catalog')),
        hub.note ? h('p.hint', hub.note) : null,
        listEl,
        h('details.fold',
          h('summary', h('span.fold-title', 'Registry URL'), h('span.fold-hint', 'Point to any GitHub raw registry.json')),
          h('div.fold-body',
            h('div.inline',
              urlIn,
              h('button.btn.small', { type: 'button', onclick: async () => {
                try { await api('PUT', '/api/tools/hub', { url: urlIn.value.trim() }); toast('Registry URL saved.'); loadHub(); } catch (e) { showError(e); }
              } }, 'Save'),
              h('button.btn.small.ghost', { type: 'button', onclick: async () => {
                try { await api('PUT', '/api/tools/hub', { url: '' }); toast('Reset to default Hub.'); loadHub(); } catch (e) { showError(e); }
              } }, 'Reset')))));
      paintList();
    };
    openModal({ title: 'Community Tool Hub', wide: true, cls: 'hub-modal', body: box, actions: [{ label: 'Close', kind: 'primary' }] });
    loadHub();
  };
  const removeTool = async (x) => {
    if (!await confirmDialog({ title: `Remove “${x.label}”?`, message: 'Deletes this installed tool from data/tools/.', confirm: 'Remove', danger: true })) return;
    try {
      const r = await api('DELETE', `/api/tools/${encodeURIComponent(x.id)}`);
      S.extras = r.extras;
      paintTools();
      ui.renderSidebar(); if (ui.renderTabbar) ui.renderTabbar(); if (ui.startGlobals) ui.startGlobals(false);
      toast(r.restart_needed ? `Removed ${x.label}. Restart L1øıd to unload its backend.` : `Removed ${x.label}.`);
    } catch (e) { showError(e); }
  };
  const makeToolRow = (x) => {
    const sw = h('input.tool-switch', { type: 'checkbox', checked: !toolHidden(x.id), 'aria-label': `Toggle ${x.label}` });
    sw.addEventListener('change', async () => {
      const sp = activeSpace();
      if (sp) {
        const list = (s().spaces || []).map((item) => ({ ...item }));
        const target = list.find((item) => item.id === sp.id);
        if (target) {
          const set = new Set(target.tools || []);
          if (sw.checked) set.add(x.id); else set.delete(x.id);
          target.tools = [...set];
          await saveSettings({ spaces: list });
          paintSpaces();
        }
      } else if (x.default_off) {
        const shown = new Set(s().shownTools || []);
        if (sw.checked) shown.add(x.id); else shown.delete(x.id);
        await saveSettings({ shownTools: [...shown] });
      } else {
        const hidden = new Set(s().hiddenTools || []);
        if (sw.checked) hidden.delete(x.id); else hidden.add(x.id);
        await saveSettings({ hiddenTools: [...hidden] });
      }
      ui.renderSidebar(); if (ui.renderTabbar) ui.renderTabbar(); if (ui.startGlobals) ui.startGlobals(false);
      if (x.settings) ui.renderMain();
    });
    return h('div.tool-mgr-row',
      h('span.tool-mgr-ic', icon(x.icon || 'spark', 16)),
      h('div.tool-mgr-text',
        h('div.tool-mgr-title', h('b', x.label),
          x.source === 'user' ? h('span.tag.ok', 'Installed') : x.default_off ? h('span.tag', 'Optional') : null),
        x.blurb ? h('span.tool-mgr-blurb', x.blurb) : null),
      h('div.tool-mgr-actions',
        local ? iconBtn('download', `Export ${x.label} (.l1oid-tool)`, () => exportTool(x), 'tiny') : null,
        local && x.source === 'user' ? iconBtn('trash', `Remove ${x.label}`, () => removeTool(x), 'tiny') : null,
        sw));
  };
  const paintTools = () => {
    const all = managedExtras();
    const std = all.filter((x) => !x.default_off && x.source !== 'user');
    const lab = all.filter((x) => x.default_off && x.source !== 'user');
    const usr = all.filter((x) => x.source === 'user');
    clear(toolsBox,
      usr.length ? [h('span.tool-mgr-group', 'Installed tools'), h('div.tool-mgr-list', usr.map(makeToolRow))] : null,
      h('span.tool-mgr-group', 'Core tools'),
      h('div.tool-mgr-list', std.map(makeToolRow)),
      lab.length ? [h('span.tool-mgr-group', 'Optional & desktop tools'), h('div.tool-mgr-list', lab.map(makeToolRow))] : null);
  };
  paintTools();
  const conn = h('div');
  const healthBox = h('div');
  const share = h('div');
  const threadsBox = h('div');
  /** How many CPU threads Ollama uses: fewer leave room for the rest of the computer and run cooler. */
  const paintThreads = (c) => {
    const n = c.cpu_count || 8, cores = c.cpu_cores || Math.max(1, Math.round(n / 2));
    const sel = h('select.field', { disabled: !c.can_edit, 'aria-label': 'CPU threads for the models' },
      h('option', { value: '0', selected: !c.num_thread }, `Auto (${cores} cores)`),
      Array.from({ length: n }, (_, i) => i + 1).map((k) => h('option', { value: String(k), selected: c.num_thread === k },
        `${k} thread${k === 1 ? '' : 's'}${k > cores ? ' (slower)' : ''}`)));
    sel.addEventListener('change', async () => {
      try { paintConfig(await api('PATCH', '/api/config', { num_thread: Number(sel.value) })); toast('Saved. Next reply loads with the new thread count.'); } catch (err) { showError(err); }
    });
    const one = h('input', { type: 'checkbox', checked: c.one_model, disabled: !c.can_edit });
    one.addEventListener('change', async () => {
      try { paintConfig(await api('PATCH', '/api/config', { one_model: one.checked })); } catch (err) { showError(err); }
    });
    clear(threadsBox,
      h('div.set-switches',
        h('label.toggle', one, h('span.toggle-text', h('span.label', 'Only one model in memory at a time'),
          h('span.hint', 'Unloads previous models before answering so low-RAM laptops stay fast.')))),
      h('label.form-row', h('span.label', 'CPU threads for models'), sel,
        h('span.hint', c.can_edit ? `${cores} cores available. Using fewer keeps the laptop cooler.` : 'Editable on the host computer only.')));
  };
  const paintConfig = (c) => {
    paintThreads(c);
    clear(appBox);

    clear(storageBox,
      ...(c.can_edit ? (S.chatHooks || []).flatMap((hk) => (hk.settingsStorageRows ? (hk.settingsStorageRows(c, { h, api, toast, showError }) || []) : [])) : []),
      h('div.form-row', h('span.label', 'Use it like an app'),
        window.matchMedia('(display-mode: standalone)').matches
          ? h('p.hint', 'Running as an installed app.')
          : S.installPrompt
            ? h('div.inline', h('button.btn', { type: 'button', onclick: async () => { const p = S.installPrompt; S.installPrompt = null; try { await p.prompt(); } catch { /* dismissed */ } paintConfig(c); } }, icon('download', 16), 'Install'),
              h('span.hint.grow', 'Opens in its own window with your theme colours.'))
            : h('p.hint', 'In Chrome/Edge: use “Install page as app”. On a phone: “Add to Home screen”.')),
      h('div.form-row', h('span.label', 'PDF attachments'),
        h('p.hint', c.pdf_tool ? `Using ${c.pdf_tool} locally.` : 'Install LiteParse or poppler-utils to read PDFs.')),
      c.data_dir ? h('div.form-row', h('span.label', 'Data folders'),
        h('p.hint', 'Data: ', h('code', c.data_dir)),
        h('p.hint', 'Themes: ', h('code', c.themes_dir)),
        h('p.hint', 'Files: ', h('code', c.files_dir))) : null);

    // connection
    const url = h('input.field', { type: 'text', value: c.ollama_url, spellcheck: 'false', autocomplete: 'off', disabled: !c.can_edit || c.ollama_locked });
    const lan = h('input', { type: 'checkbox', checked: c.lan, disabled: !c.can_edit || c.lan_locked });
    lan.addEventListener('change', async () => {
      lan.disabled = true;
      try {
        const r = await api('PATCH', '/api/config', { lan: lan.checked });
        S.app.lan = r.lan;
        await new Promise((res) => setTimeout(res, 900)); // the server reopens its port
        paintConfig(r);
        toast(r.lan ? 'Other devices on your network can connect now' : 'Only this computer can connect now');
      } catch (err) { showError(err); paintConfig(c); }
    });
    const lanHint = !c.can_edit ? 'Editable on the host computer only.'
      : c.lan_locked ? 'Enabled via --lan at startup.'
        : 'Requires an account password. Use on trusted private Wi-Fi only.';
    clear(conn,
      h('form.form-row', { onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('PATCH', '/api/config', { ollama_url: url.value });
          await refreshOllama();
          toast(S.ollama.ok ? 'Connected to Ollama' : 'Saved, but Ollama did not answer there', S.ollama.ok ? '' : 'error');
        } catch (err) { showError(err); }
      } },
      h('span.label', 'Ollama address'),
      h('div.inline', url, c.can_edit && !c.ollama_locked ? h('button.btn', { type: 'submit' }, 'Save') : null),
      h('span.hint', c.ollama_locked ? 'Set with --ollama at startup.' : 'Default is http://127.0.0.1:11434.')),
      h('div.set-switches',
        h('label.toggle', lan, h('span.toggle-text', h('span.label', 'Allow network & phone access'), h('span.hint', lanHint)))),
      c.lan ? h('div.notice.lan-note', c.lan_url ? h('img.qr', { src: `/api/qr.svg?text=${encodeURIComponent(c.lan_url)}`, alt: 'QR code of the address', width: '132', height: '132' }) : icon('phone', 18),
        h('span', c.lan_url ? 'Scan or open ' : 'Open ', h('code', c.lan_url || 'this computer’s address'), '.',
        c.https ? '' : ' Use on private Wi-Fi (university/public Wi-Fi often blocks device-to-device ports).',
        S.me.has_password ? '' : ' Set an account password first to sign in remotely.')) : null);

    // system health
    const health = Array.isArray(c.health) ? c.health : [];
    clear(healthBox, health.length
      ? h('div.health-list', health.map((item) => h('div.health-row',
        h('span.health-dot', { class: item.ok ? 'ok' : 'warn' }),
        h('div.health-info', h('b', item.label), h('small', item.detail)),
        !item.ok && item.cmd ? h('div.health-cmd',
          h('code', item.cmd),
          iconBtn('copy', `Copy command for ${item.label}`, () => copyText(item.cmd).then((ok) => ok && toast('Command copied.')), 'tiny')) : null)))
      : h('p.hint', 'System health is shown on the computer running L1øıd.'));

    // sharing, account backup and starting over
    const exportPw = h('input.field', { type: 'password', placeholder: 'Optional encryption passphrase (≥ 6 chars)', autocomplete: 'new-password' });
    const exportBackup = async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        const pw = exportPw.value.trim();
        const { blob, filename } = pw
          ? await apiBlob('POST', '/api/account/backup', { passphrase: pw })
          : await apiBlob('GET', '/api/account/backup');
        downloadBlob(filename || (pw ? 'l1oid-backup.enc.json' : 'l1oid-backup.json'), blob);
        toast(pw ? 'Encrypted account backup exported.' : 'Account backup exported.');
      } catch (err) { showError(err); }
      b.disabled = false;
    };
    const importBackup = async () => {
      const picked = await pickFile('.json,.l1oid-backup.json,.enc.json', false);
      if (!picked.length) return;
      let bundle;
      try { bundle = JSON.parse(await picked[0].text()); } catch { toast('Not a valid JSON backup file.', 'error'); return; }
      const isEnc = bundle && bundle.format === 'l1oid-backup-encrypted';
      if (!isEnc && (!bundle || bundle.format !== 'l1oid-backup' || (bundle.version !== 1 && bundle.version !== 2))) {
        toast('That does not look like a L1øıd backup file.', 'error');
        return;
      }
      const pwIn = isEnc ? h('input.field', { type: 'password', placeholder: 'Backup passphrase', autocomplete: 'current-password' }) : null;
      const pN = (bundle.personas || []).length;
      const tN = (bundle.templates || []).length;
      const fN = (bundle.folders || []).length;
      const prN = (bundle.folders || []).filter((f) => f && f.project).length;
      const cN = (bundle.chats || []).length;
      const restoreSettings = h('input', { type: 'checkbox', checked: true });
      openModal({
        title: isEnc ? 'Import encrypted backup?' : `Import backup${bundle.user?.name ? ` (${bundle.user.name})` : ''}?`,
        body: h('div.tool-import-preview',
          isEnc
            ? [h('p.hint', 'Enter the passphrase used to encrypt this backup. Everything will be added safely without overwriting existing chats.'), pwIn]
            : [
              h('p.hint', 'Adds everything safely into your current account without overwriting existing chats or models:'),
              h('ul.tool-import-files',
                h('li', `${cN} ${cN === 1 ? 'chat' : 'chats'}`),
                h('li', `${pN} custom ${pN === 1 ? 'assistant' : 'assistants'}`),
                h('li', `${fN} ${fN === 1 ? 'folder' : 'folders'} (${prN} ${prN === 1 ? 'project' : 'projects'})`),
                h('li', `${tN} prompt ${tN === 1 ? 'template' : 'templates'}`)),
            ],
          h('label.toggle.compact', restoreSettings, h('span.toggle-text', h('span.label', 'Restore appearance & chat settings')))),
        actions: [
          { label: 'Cancel', kind: 'ghost' },
          {
            label: 'Import backup',
            kind: 'primary',
            submit: true,
            onClick: async (close) => {
              try {
                const payload = { bundle, restore_settings: restoreSettings.checked };
                if (pwIn) payload.passphrase = pwIn.value;
                const r = await api('POST', '/api/account/restore', payload);
                close();
                const st = await api('GET', '/api/state');
                if (st && st.me) S.me = st.me;
                await ui.reloadData();
                applySettings();
                ui.renderSidebar();
                ui.renderMain();
                const cnt = r.counts || {};
                toast(`Imported ${cnt.chats || 0} chats, ${cnt.personas || 0} models, ${cnt.projects || 0} projects.`);
              } catch (err) { showError(err); }
            },
          },
        ],
      });
    };

    const vaultBox = h('div.form-row', h('p.dim', 'Checking Vault…'));
    const schedBox = h('div.form-row');
    const paintVault = async () => {
      try {
        const v = await api('GET', '/api/vault');
        if (!v.available) {
          clear(vaultBox, h('span.label', 'Vault encryption (opt-in)'),
            h('p.hint', 'Install `cryptography` (`pip install cryptography`) to enable AES-256-GCM encryption for cloud API keys and encrypted backups.'));
          return;
        }
        const pw = h('input.field', { type: 'password', placeholder: 'Passphrase (≥ 6 chars)', autocomplete: 'new-password' });
        if (!v.enabled) {
          clear(vaultBox, h('span.label', 'Vault encryption (opt-in)'),
            h('p.hint', 'Encrypts saved cloud API keys with AES-256-GCM using a passphrase kept only in memory.'),
            c.can_edit ? h('div.inline', pw, h('button.btn', { type: 'button', onclick: async () => {
              try { await api('POST', '/api/vault/setup', { passphrase: pw.value }); toast('Vault enabled & unlocked'); paintVault(); } catch (err) { showError(err); }
            } }, 'Enable Vault')) : h('p.hint', 'Vault setup is available on the host computer.'));
        } else if (!v.unlocked) {
          clear(vaultBox, h('span.label', 'Vault encryption · Locked'),
            h('p.hint', 'Cloud API keys are encrypted on disk. Enter your passphrase to unlock them for this session.'),
            h('div.inline', pw, h('button.btn.primary', { type: 'button', onclick: async () => {
              try { await api('POST', '/api/vault/unlock', { passphrase: pw.value }); toast('Vault unlocked'); paintVault(); } catch (err) { showError(err); }
            } }, 'Unlock')));
        } else {
          clear(vaultBox, h('span.label', 'Vault encryption · Unlocked'),
            h('p.hint', 'Cloud API keys are encrypted at rest and unlocked in memory.'),
            h('div.inline',
              h('button.btn', { type: 'button', onclick: async () => {
                try { await api('POST', '/api/vault/lock'); toast('Vault locked'); paintVault(); } catch (err) { showError(err); }
              } }, 'Lock now'),
              c.can_edit ? [pw, h('button.btn.danger', { type: 'button', onclick: async () => {
                try { await api('POST', '/api/vault/disable', { passphrase: pw.value }); toast('Vault disabled'); paintVault(); } catch (err) { showError(err); }
              } }, 'Disable')] : null));
        }
      } catch { clear(vaultBox); }
    };
    paintVault();

    if (c.can_edit) {
      api('GET', '/api/account/backup/schedule').then((r) => {
        const sc = (r && r.schedule) || {};
        const dirIn = h('input.field', { type: 'text', value: sc.dir || '', placeholder: '/path/to/backups' });
        const intSel = h('select.field',
          h('option', { value: '0', selected: !sc.interval_hours }, 'Off'),
          h('option', { value: '24', selected: sc.interval_hours === 24 }, 'Daily'),
          h('option', { value: '168', selected: sc.interval_hours === 168 }, 'Weekly'));
        clear(schedBox, h('span.label', 'Automatic backups (keeps last 5)'),
          h('div.inline', dirIn, intSel, h('button.btn', { type: 'button', onclick: async () => {
            try {
              await api('PUT', '/api/account/backup/schedule', { dir: dirIn.value.trim(), interval_hours: Number(intSel.value) });
              toast('Backup schedule saved');
            } catch (err) { showError(err); }
          } }, 'Save')));
      }).catch(() => {});
    }

    clear(share,
      h('div.form-row', h('span.label', 'Account backup (v2 · includes files & images)'),
        h('p.hint', 'Export your chats, attachments, projects, custom models, templates, and Today tasks, or import a previous backup.'),
        h('div.inline', exportPw),
        h('div.inline',
          h('button.btn', { type: 'button', onclick: exportBackup }, icon('download', 16), 'Export backup'),
          h('button.btn', { type: 'button', onclick: importBackup }, icon('upload', 16), 'Import backup'))),
      schedBox,
      vaultBox,
      !c.can_edit ? h('p.hint', 'App-level copies and resets are made on the computer the app runs on.') : [
        h('div.form-row', h('span.label', 'Give the app to someone'),
          h('p.hint', 'A zip of the app as it is now, with your themes and fonts but without any account, chat, model or picture. Your own data is not touched.'),
          h('div.inline', h('button.btn', { type: 'button', onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            try { const { blob, filename } = await apiBlob('GET', '/api/share.zip'); downloadBlob(filename, blob); } catch (err) { showError(err); }
            b.disabled = false;
          } }, icon('download', 16), 'Download a clean copy'))),
        h('div.form-row', h('span.label', 'Start over'),
          h('p.hint', 'Deletes every account on this computer with all chats, models and pictures. Themes and fonts stay.'),
          h('div.inline', h('button.btn.danger', { type: 'button', onclick: eraseEverything }, 'Erase all data'))),
      ]);
  };
  api('GET', '/api/config').then(paintConfig).catch(() => clear(appBox, h('p.dim', 'Could not load these settings.')));

  // -- about you: your birthday and your town (used for the weather in Today)
  const aboutBox = h('div.about-you');
  api('GET', '/api/about').then((a) => {
    const bday = h('input.field', { type: 'date', value: /^\d{4}-/.test(a.birthday) ? a.birthday : a.birthday ? `2000-${a.birthday}` : '', max: new Date().toISOString().slice(0, 10) });
    const town = h('input.field', { type: 'text', value: (a.town && a.town.name) || '', placeholder: 'London, Tokyo, New York…', maxlength: '80' });
    const set = async (patch, input) => {
      try {
        const r = await api('POST', '/api/about', patch);
        if (input === town) town.value = (r.town && r.town.name) || '';
        toast('Saved');
        window.dispatchEvent(new window.CustomEvent('about:changed'));
      } catch (e) { showError(e); }
    };
    bday.addEventListener('change', () => set({ birthday: bday.value }, bday));
    town.addEventListener('change', () => set({ town: town.value }, town));
    town.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); town.blur(); } });
    clear(aboutBox,
      h('label.form-row', h('span.label', 'Your birthday'), bday, h('span.hint', 'Used for Today’s greeting (year is optional).')),
      h('label.form-row', h('span.label', 'Your town'), town,
        h('span.hint', 'Used for local weather in Today (fetched from open-meteo.com at most once an hour; offline, the last weather stays).')));
  }).catch(() => {});

  const cloudBox = h('div.cloud-box', h('p.dim', 'Opening…'));
  const shieldCard = h('div.shield-banner');
  if ((S.extras || []).some((x) => x.id === 'shield') && !toolHidden('shield')) {
    api('GET', '/api/x/shield').then((r) => {
      if (!shieldCard.isConnected || !r || !r.cfg) return;
      const on = !!r.cfg.enabled;
      const modeLbl = r.cfg.mode === 'hybrid'
        ? (r.cfg.local_model ? `Hybrid · ${r.cfg.local_model}` : 'Hybrid · Auto')
        : 'Rules · 0 MB RAM';
      clear(shieldCard, h('div.notice.small', icon('shield', 16),
        h('span', h('b', on ? `Privacy Shield is active (${modeLbl})` : 'Privacy Shield is paused'), ' — redacts private data locally before calling cloud models.'),
        h('button.btn.small', { type: 'button', onclick: () => go('#/x/shield') }, 'Configure')));
    }).catch(() => {});
  }
  // -- extras with a page inside Settings (e.g. Voice when installed): each its own tab
  const extraTabs = (S.extras || []).filter((x) => x.settings && !toolHidden(x.id)).map((x) => {
    const box = h(`div.settings-${x.id}`, h('p.dim', 'Opening…'));
    import(x.page).then((m) => { if (box.isConnected) m.render(box, { ...extrasCtx, actions: h('div'), extra: x }); }).catch((e) => { if (box.isConnected) clear(box, h('p.warn-text', e.message)); });
    return [h('h2.section-title', x.label), box];
  });
  const autoBox = h('div.set-rows', h('p.dim', `Loading ${appName()} Modes…`));
  const renderAutoBox = (cfg) => {
    const locals = (S.ollama.models || []).filter((m) => !m.cloud && !EMBED_RE.test(m.name));
    const clouds = (S.ollama.models || []).filter((m) => m.cloud);
    const localPersonas = (S.personas || []).filter((p) => !clouds.some((m) => m.name === p.base_model));
    const cloudPersonas = (S.personas || []).filter((p) => clouds.some((m) => m.name === p.base_model));
    const makeSel = (key, modelsList, personasList, emptyLabel) => {
      const sel = h('select.field', { onchange: async () => {
        cfg[key] = sel.value;
        try { await api('PUT', '/api/auto', { [key]: sel.value }); toast('Modes saved'); } catch (e) { showError(e); }
      } },
      h('option', { value: '', selected: !cfg[key] }, emptyLabel),
      personasList.length ? h('optgroup', { label: 'Your assistants' },
        personasList.map((p) => h('option', { value: `persona:${p.id}`, selected: cfg[key] === `persona:${p.id}` }, `${p.name} (${modelName(p.base_model)})`))) : null,
      modelsList.length ? h('optgroup', { label: 'Models' },
        modelsList.map((m) => h('option', { value: m.name, selected: cfg[key] === m.name }, modelName(m.name)))) : null);
      return sel;
    };
    const normDef = cfg.default_mode === 'private' ? 'strong'
      : cfg.default_mode === 'deep' ? 'cloud'
      : ['fast', 'strong', 'cloud'].includes(cfg.default_mode) ? cfg.default_mode : 'fast';
    const defModeSel = h('select.field', { onchange: async () => {
      cfg.default_mode = defModeSel.value;
      try { localStorage.setItem('l1oid.autoMode', defModeSel.value); } catch { /* ignore */ }
      try { await api('PUT', '/api/auto', { default_mode: defModeSel.value }); toast('Modes saved'); } catch (e) { showError(e); }
    } },
    [['fast', 'Fast — quick local'], ['strong', 'Deep — strong local'], ['cloud', 'Cloud — Privacy Shield']].map(
      ([val, lbl]) => h('option', { value: val, selected: normDef === val }, lbl)));
    const escalateCb = h('input', { type: 'checkbox', checked: !!cfg.escalate_doubt, onchange: async () => {
      cfg.escalate_doubt = escalateCb.checked;
      try { await api('PUT', '/api/auto', { escalate_doubt: escalateCb.checked }); toast('Modes saved'); } catch (e) { showError(e); }
    } });
    const headRow = h('div.inline', { style: { gap: '.65rem', alignItems: 'center', marginBottom: '.35rem' } },
      avatar(rawEntity('auto'), 34),
      h('div.grow', h('strong', modelName('auto')), h('div.hint', 'Customize name, colour, symbol, or image')),
      h('button.btn.small', { type: 'button', onclick: () => import('./models.js').then((mod) => mod.lookDialog('auto', () => { renderAutoBox(cfg); paintDefault(); })) }, icon('palette', 14), 'Customize icon'));
    clear(autoBox,
      headRow,
      h('label.form-row', h('span.label', 'Default mode'), defModeSel),
      h('label.form-row', h('span.label', 'Fast (quick local model or assistant)'), makeSel('fast', locals, localPersonas, 'Automatic (smallest local)')),
      h('label.form-row', h('span.label', 'Deep (strong local model or assistant)'), makeSel('strong', locals, localPersonas, 'Automatic (largest fitting RAM)')),
      h('label.form-row', h('span.label', 'Cloud (via Privacy Shield)'), makeSel('cloud', clouds, cloudPersonas, 'Automatic (first cloud model)')),
      h('div.set-switches',
        h('label.toggle', escalateCb,
          h('span.toggle-text',
            h('span.label', 'Offer Cloud retry when local reply looks unsure'),
            h('span.hint', 'Shows a one-click button to re-ask your Cloud model (via Privacy Shield) if local confidence is low. Never sends automatically.')))));
  };
  api('GET', '/api/auto').then((r) => renderAutoBox((r && r.cfg) || {})).catch(() => clear(autoBox, h('p.hint', 'Modes configuration unavailable.')));
  clear(body,
    h('h2.section-title', 'Appearance'),
    h('div.set-card',
      h('div.form-row', h('span.label', 'Theme'), themeRow)),
    h('div.set-card',
      fontsBox,
      h('div.form-row', h('span.label', 'Interface size'), sizeSlider())),
    fold('set.colours', 'Your colours', 'Custom swatches across the app', coloursBox),

    h('h2.section-title', 'Chat'),
    h('div.set-card', defaultBox),
    h('div.set-card',
      h('div.set-switches',
        toggle('warmUp', 'Warm up model while typing', 'Pre-loads the model as you type so replies start faster.'),
        ...(S.chatHooks || []).flatMap((hk) => (hk.settingsChatToggles ? (hk.settingsChatToggles({ toggle, settings: s, saveSettings }) || []) : [])),
        toggle('showStats', 'Show speed and token counts', 'Tokens per second and context usage under each reply.'),
        toggle('doubt', 'Fade unsure words', 'Highlights low-confidence words so you can inspect or re-roll them.'), // [doubt]
        toggle('aiTitles', 'Auto-name new chats', 'Generates a short title in the background after the first reply.'))),
    fold('set.perf', 'Performance & memory', 'RAM keep-alive, CPU threads', [
      h('label.form-row', h('span.label', 'Keep model in memory'), keep),
      threadsBox,
      ...(S.chatHooks || []).flatMap((hk) => (hk.settingsPerfRows ? (hk.settingsPerfRows({ h, clear, settings: s, saveSettings, S, modelName }) || []) : [])),
    ]),
    fold('set.auto', `${appName()} Modes`, 'Fast (local) · Deep (strong local) · Cloud (Privacy Shield)', autoBox),
    fold('set.cmds', 'Custom slash commands', 'Add /shortcuts with {{input}}', commandsBox),

    h('h2.section-title', 'Cloud & Privacy'),
    shieldCard,
    cloudBox,

    extraTabs,

    h('h2.section-title', 'Workspace'),
    h('div.set-card',
      h('div.set-card-head',
        h('div', h('h3', 'Spaces'), h('p.hint', 'Switch tool layouts & themes inside this account — no extra password.')),
        h('button.btn.small', { type: 'button', onclick: () => openSpaceModal(null) }, icon('plus', 14), 'New space')),
      spacesBox),
    h('div.set-card',
      h('div.set-card-head',
        h('div', h('h3', 'Tools & extensions'), h('p.hint', 'Toggle tools or share them as single .l1oid-tool files.')),
        local ? h('div.inline',
          h('button.btn.small', { type: 'button', onclick: buildToolWithAiDialog }, icon('feather', 14), 'Build with AI'),
          h('button.btn.small', { type: 'button', onclick: openToolHub }, icon('globe', 14), 'Browse hub'),
          h('button.btn.small', { type: 'button', onclick: importTool }, icon('plus', 14), 'Import tool')) : null),
      toolsBox,
      h('span.hint', 'Drop .l1oid-tool files into data/tools/ or import them here.')),
    h('div.set-card',
      h('div.set-card-head', h('div', h('h3', 'Network'))),
      conn),
    fold('set.health', 'System health', 'Ollama, PDF reader, FFmpeg, Voice, Desktop tools', healthBox),
    fold('set.storage', 'Storage & install', 'Folders, PDF tool, desktop app', storageBox),
    fold('set.backup', 'Backup & reset', 'Clean export or erase all data', share),

    h('h2.section-title', 'Account'),
    h('div.set-card', account),
    h('div.set-card',
      h('div.set-card-head', h('div', h('h3', 'About you'))),
      aboutBox),
    fold('set.keys', 'Keyboard shortcuts', 'Customize global and chat hotkeys', [
      keysBox,
      h('p.hint', 'Built-in: Enter sends, Shift+Enter new line, / commands, Esc leaves zen mode.'),
    ]),

    h('p.about.tabs-end', `${appName()} ${S.app.version} · Local-first AI workspace. No telemetry.`));
  cloudSettings(cloudBox);
  const tabs = tabify(body, 'settings');
  const ALIAS = { Look: 'Appearance', App: 'Workspace', Connection: 'Workspace', 'Cloud models': 'Cloud & Privacy', Keyboard: 'Account' };
  const rawWanted = new URLSearchParams(location.hash.split('?')[1] || '').get('tab'); // #/settings?tab=Voice
  const wanted = ALIAS[rawWanted] || rawWanted;
  if (tabs && wanted) tabs.show(wanted);
  paintTheme();
  paintFonts();
  paintDefault();
  paintRecall();
  paintColours();
  paintAccount();
  if (S.ollama.ok === null || !S.ollama.models.length) refreshOllama().then(() => { if (S.route.name === 'settings') { paintDefault(); paintRecall(); } });
  return cancelKeyListen;
}

function eraseEverything() {
  const word = h('input.field', { type: 'text', autocomplete: 'off', placeholder: 'ERASE', spellcheck: 'false' });
  const pw = h('input.field', { type: 'password', autocomplete: 'current-password' });
  openModal({
    title: 'Erase all data?',
    body: h('div',
      h('p.modal-text', `Every account in ${appName()} is deleted from this computer, with all chats, models, templates and pictures. This cannot be undone.`),
      h('p.modal-text.dim', 'If you only want to pass the app on, “Download a clean copy” does that without deleting anything.'),
      h('label.form-row', h('span.label', 'Type ERASE to confirm'), word),
      S.me.has_password ? h('label.form-row', h('span.label', 'Your password'), pw) : null),
    actions: [{ label: 'Cancel' }, { label: 'Erase everything', kind: 'danger', submit: true, onClick: async (close) => {
      try {
        await api('POST', '/api/erase-everything', { confirm: word.value.trim(), password: pw.value });
        close();
        try { localStorage.clear(); } catch { /* ignore */ }
        location.href = location.pathname;
      } catch (e) { showError(e); }
    } }],
  });
}

function passwordDialog(patch) {
  const has = S.me.has_password;
  const cur = h('input.field', { type: 'password', autocomplete: 'current-password' });
  const a = h('input.field', { type: 'password', autocomplete: 'new-password' });
  const b = h('input.field', { type: 'password', autocomplete: 'new-password' });
  openModal({
    title: has ? 'Change password' : 'Set a password',
    body: h('div',
      has ? h('label.form-row', h('span.label', 'Current password'), cur) : null,
      h('label.form-row', h('span.label', 'New password'), a),
      h('label.form-row', h('span.label', 'Repeat it'), b),
      h('p.hint', 'There is no recovery e-mail. If you forget it, run the app once with --reset-password and your account name.')),
    actions: [{ label: 'Cancel' }, { label: 'Save password', kind: 'primary', submit: true, onClick: (close) => {
      if (!a.value) return toast('Enter a new password.', 'error');
      if (a.value !== b.value) return toast('The two passwords do not match.', 'error');
      close();
      patch({ new_password: a.value, current_password: cur.value }, 'Password saved');
    } }],
  });
}

function removePassword(patch) {
  const cur = h('input.field', { type: 'password', autocomplete: 'current-password' });
  openModal({
    title: 'Remove password',
    body: h('div', h('p.modal-text', 'Anyone using this computer will be able to open this account, and it will no longer be reachable from other devices.'),
      h('label.form-row', h('span.label', 'Current password'), cur)),
    actions: [{ label: 'Cancel' }, { label: 'Remove password', kind: 'danger', submit: true, onClick: (close) => { close(); patch({ new_password: '', current_password: cur.value }, 'Password removed'); } }],
  });
}

export async function signOut() {
  try { await api('POST', '/api/logout'); } catch { /* logged out locally anyway */ }
  ui.signedOut();
}

function deleteAccount() {
  const me = S.me;
  const pw = h('input.field', { type: 'password', autocomplete: 'current-password' });
  openModal({
    title: `Delete the account “${me.name}”?`,
    body: h('div', h('p.modal-text', 'All of its chats, models and pictures are erased from this computer. This cannot be undone.'),
      me.has_password ? h('label.form-row', h('span.label', 'Password'), pw) : null),
    actions: [{ label: 'Cancel' }, { label: 'Delete everything', kind: 'danger', submit: true, onClick: async (close) => {
      try {
        await api('DELETE', '/api/me', { password: pw.value });
        close();
        ui.signedOut();
      } catch (e) { showError(e); }
    } }],
  });
}
