// Projects: chats that share what to know and local files. A project is one of your folders with knowledge added:
// every chat in it reads the instructions, and with each of your messages gets the passages of the files that fit it.
// Remove this whole folder (extras/projects) to remove Projects from the app.

const TEXT = '.txt,.md,.tex,.bib,.py,.csv,.json,.html,.log,.rst,.yaml,.yml,.ipynb,.r,.jl,.c,.cpp,.js,.pdf,text/*,application/pdf';
const PJ_COLORS = ['#f2b84b', '#e5735c', '#d6336c', '#a66bf2', '#5b7cfa', '#3ab7c9', '#3fae7c', '#9aa35b', '#8d99ae'];

export async function render(body, c) {
  const { h, clear, icon, iconBtn, api, toast, showError, confirmDialog, promptDialog, openModal, S, ui, go, pickFile, fmtBytes, debounce, refreshOllama } = c;
  if (!document.getElementById('projects-css')) document.head.append(h('link', { id: 'projects-css', rel: 'stylesheet', href: '/extras/projects/page.css' }));
  const fid = (S.route.query || {}).f;
  const page = h('div.pj');
  clear(body, page);
  const when = (t) => {
    const d = Date.now() / 1000 - (t || 0);
    if (d < 3600) return 'just now';
    if (d < 86400) return `${Math.round(d / 3600)} h ago`;
    if (d < 172800) return 'yesterday';
    return new Date(t * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' });
  };

  async function newProject() {
    const name = await promptDialog({ title: 'New project', label: 'Its name', placeholder: 'Work notes, Study guide, Side project…', confirm: 'Create', maxlength: '60' });
    if (!name || !name.trim()) return;
    try {
      const f = (await api('POST', '/api/folders', { name: name.trim() })).folder;
      S.folders.push(f);
      ui.renderSidebar();
      go(`#/x/projects?f=${f.id}`);
    } catch (e) { showError(e); }
  }

  async function removeProject(proj, onDone) {
    const projChats = S.chats.filter((x) => x.folder_id === proj.id);
    const n = projChats.length;
    const keep = await new Promise((done) => openModal({
      title: `Delete the project “${proj.name}”?`,
      body: h('p.modal-text', `${n ? `It holds ${n} ${n === 1 ? 'chat' : 'chats'}: keep them (outside any project) or delete them with it. ` : ''}Its instructions and files go.`),
      onClose: (r) => done(r),
      actions: [
        { label: 'Cancel', value: null },
        n ? { label: 'Delete the chats too', kind: 'danger', value: 'delete' } : null,
        { label: n ? 'Keep the chats' : 'Delete', kind: n ? 'primary' : 'danger', value: 'keep', submit: true },
      ].filter(Boolean),
    }));
    if (!keep) return;
    try {
      await api('DELETE', `/api/folders/${proj.id}${keep === 'delete' ? '?chats=delete' : ''}`);
      S.folders = S.folders.filter((f) => f.id !== proj.id);
      for (const x of S.chats) if (x.folder_id === proj.id) x.folder_id = null;
      if (keep === 'delete') S.chats = S.chats.filter((x) => !projChats.includes(x));
      ui.renderSidebar();
      onDone();
    } catch (e) { showError(e); }
  }

  const mark = (p, extraClass = '') => {
    const st = p.color ? { '--pj-c': p.color } : null;
    return h(`span.pj-ic.on${extraClass ? ` ${extraClass}` : ''}`, { style: st },
      p.emoji ? h('span.pj-emoji', p.emoji) : icon('book', 18));
  };

  // ------------------------------------------------------------ all projects
  if (!fid) {
    clear(c.actions, h('button.btn.primary', { type: 'button', onclick: () => newProject() }, icon('plus', 16), 'New project'));
    let list = [];
    try { list = (await api('GET', '/api/x/projects')).projects; } catch (e) { showError(e); }
    const pins = () => (c.settings().pins || {}).folders || [];
    const order = () => [...list].sort((a, b) => (pins().includes(b.id) ? 1 : 0) - (pins().includes(a.id) ? 1 : 0) || (b.updated || 0) - (a.updated || 0));
    const q = h('input.pj-list-search', { type: 'search', placeholder: 'Search projects…', 'aria-label': 'Search projects' });
    const grid = h('div.pj-grid');
    const paint = () => {
      const t = q.value.trim().toLowerCase();
      const shown = order().filter((p) => !t || [p.name, p.about, p.instructions].some((x) => (x || '').toLowerCase().includes(t)));
      clear(grid,
        shown.map((p) => {
          const summary = p.about || (p.instructions || '').split('\n')[0].trim();
          return h('div.pj-card', { role: 'link', tabindex: '0', onclick: () => go(`#/x/projects?f=${p.id}`), onkeydown: (e) => { if (e.key === 'Enter') go(`#/x/projects?f=${p.id}`); } },
            h('div.pj-card-top', mark(p), h('span.grow'),
              iconBtn('pin', pins().includes(p.id) ? 'Unpin' : 'Pin to the top', (e) => { e.stopPropagation(); c.ui.pinItem('folders', p.id).onClick(); paint(); }, `tiny pj-pin ${pins().includes(p.id) ? 'on' : ''}`),
              iconBtn('trash', 'Delete project', (e) => {
                e.stopPropagation();
                removeProject(p, () => {
                  list = list.filter((x) => x.id !== p.id);
                  if (!list.length) go('#/x/projects'); else paint();
                });
              }, 'tiny pj-card-del')),
            h('b', p.name),
            summary ? h('span.pj-card-about', summary) : null,
            h('small', [`${p.chats} ${p.chats === 1 ? 'chat' : 'chats'}`, p.files.length ? `${p.files.length} ${p.files.length === 1 ? 'file' : 'files'}` : '', `updated ${when(p.updated)}`].filter(Boolean).join(' · ')));
        }),
        !shown.length && t ? h('p.hint', 'No project matches that search.') : null);
    };
    q.addEventListener('input', paint);
    if (!list.length) {
      clear(page, h('div.pj-empty', h('span.pj-ic.on.big', icon('book', 26)), h('h2', 'Projects'),
        h('p', 'A project keeps chats together with shared instructions and local files (PDFs, notes, code). Every chat in a project starts with that context and pulls in relevant passages automatically.'),
        h('button.btn.primary', { type: 'button', onclick: () => newProject() }, icon('plus', 16), 'New project')));
      return;
    }
    paint();
    clear(page,
      h('header.pj-head',
        h('div.pj-head-copy', h('h1', 'Projects'), h('p', 'Workspaces with shared instructions and local files')),
        list.length > 3 ? q : null),
      grid);
    return;
  }

  // ------------------------------------------------------------ one project
  let p;
  try { p = (await api('GET', `/api/x/projects/${fid}`)).project; } catch (e) { clear(page, h('p.warn-text', e.message)); return; }
  if (!S.ollama || !S.ollama.models) refreshOllama().catch(() => {});
  const embedders = () => (S.ollama.models || []).filter((m) => /embed|bge|minilm|e5-|nomic/i.test(m.name)).map((m) => m.name);
  let poll = 0, pendingPatch = {};
  const flushSave = debounce(async () => {
    const patch = pendingPatch; pendingPatch = {};
    try {
      const r = (await api('PUT', `/api/x/projects/${fid}`, patch)).project;
      p = { ...r, instructions: p.instructions, about: p.about };
      status();
    } catch (e) { showError(e); }
  }, 500);
  const save = (patch) => { Object.assign(pendingPatch, patch); flushSave(); };
  const statusEl = h('span.pj-status');
  const status = () => {
    statusEl.textContent = p.working || '';
    statusEl.classList.toggle('on', !!p.working);
    clearTimeout(poll);
    if (p.working) poll = setTimeout(async () => {
      if (!page.isConnected) return;
      try {
        const r = (await api('GET', `/api/x/projects/${fid}`)).project;
        p = { ...r, instructions: p.instructions, about: p.about };
      } catch { /* next time */ }
      paintKnowledge();
    }, 1200);
  };
  clear(c.actions);

  const crumbCur = h('span.pj-crumb-cur', p.name);
  if (c.title) {
    clear(c.title,
      h('button.pj-crumb-link', { type: 'button', onclick: () => go('#/x/projects') }, 'Projects'),
      h('span.pj-crumb-sep', '/'),
      crumbCur);
  }

  async function addFiles(list) {
    for (const f of list) {
      try {
        statusEl.textContent = `Reading ${f.name}…`; statusEl.classList.add('on');
        let text;
        if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') text = (await api('POST', '/api/convert/pdf', f)).content;
        else {
          if (f.size > 8e6) { toast(`${f.name} is larger than 8 MB.`, 'error'); continue; }
          text = await f.text();
        }
        p = (await api('POST', `/api/x/projects/${fid}/files`, { name: f.name, text })).project;
      } catch (e) { showError(e); }
    }
    paintKnowledge();
  }

  async function addUrl() {
    const url = await promptDialog({ title: 'Add web page', label: 'Public URL', placeholder: 'https://…', confirm: 'Add page', maxlength: '2000' });
    if (!url || !url.trim()) return;
    try {
      statusEl.textContent = 'Reading URL…'; statusEl.classList.add('on');
      const res = await api('POST', `/api/x/projects/${fid}/url`, { url: url.trim() });
      p = res.project;
      toast(`Added ${res.file}`);
    } catch (e) { showError(e); }
    paintKnowledge();
  }

  // icon + title + about
  const iconBtnEl = h('button.pj-ic.on.pj-ic-btn', { type: 'button', title: 'Change icon & colour', onclick: editAppearance });
  const paintIcon = () => {
    if (p.color) iconBtnEl.style.setProperty('--pj-c', p.color);
    else iconBtnEl.style.removeProperty('--pj-c');
    clear(iconBtnEl, p.emoji ? h('span.pj-emoji', p.emoji) : icon('book', 18));
  };
  paintIcon();

  function editAppearance() {
    let color = p.color || null;
    const emoji = h('input.field.pj-emoji-in', { type: 'text', value: p.emoji || '', maxlength: '8', placeholder: '📁', 'aria-label': 'Emoji', autocomplete: 'off' });
    const sw = h('div.pj-swatches', { role: 'radiogroup', 'aria-label': 'Colour' });
    const paintSw = () => clear(sw,
      h('button.swatch.none', { type: 'button', role: 'radio', 'aria-checked': String(!color), 'aria-label': 'Default colour', onclick: () => { color = null; paintSw(); } }),
      PJ_COLORS.map((col) => h('button.swatch', { type: 'button', role: 'radio', 'aria-checked': String(col === color), 'aria-label': col, style: { '--c': col }, onclick: () => { color = col; paintSw(); } })));
    paintSw();
    openModal({
      title: 'Project appearance',
      body: h('div.pj-modal',
        h('label.pj-field', h('span', 'Icon (optional emoji)'), emoji),
        h('div.pj-field', h('span', 'Colour'), sw)),
      actions: [{ label: 'Cancel' }, {
        label: 'Save', kind: 'primary', submit: true, onClick: async (close) => {
          try {
            const r = await api('PATCH', `/api/folders/${fid}`, { color, emoji: emoji.value.trim() });
            p.color = r.folder.color || '';
            p.emoji = r.folder.emoji || '';
            const mine = S.folders.find((x) => x.id === fid);
            if (mine) Object.assign(mine, r.folder);
            paintIcon();
            ui.renderSidebar();
            close();
          } catch (e) { showError(e); }
        },
      }],
    });
  }

  const name = h('input.pj-title', { type: 'text', value: p.name, maxlength: '60', 'aria-label': 'Name of the project', spellcheck: 'false' });
  name.addEventListener('change', async () => {
    const v = name.value.trim();
    if (!v) { name.value = p.name; return; }
    try {
      const f = (await api('PATCH', `/api/folders/${fid}`, { name: v })).folder;
      p.name = v;
      crumbCur.textContent = v;
      const mine = S.folders.find((x) => x.id === fid);
      if (mine) mine.name = f.name;
      ui.renderSidebar();
    } catch (e) { showError(e); }
  });
  const about = h('input.pj-about', { type: 'text', value: p.about || '', maxlength: '300', placeholder: 'Add a short description…', 'aria-label': 'What the project is about' });
  about.addEventListener('input', () => { p.about = about.value; save({ about: about.value }); });

  // mini-composer
  const compIn = h('textarea.pj-composer-in', { rows: '2', placeholder: 'Start a new chat in this project…', 'aria-label': 'Start a new chat in this project', maxlength: '4000' });
  const compSend = h('button.pj-composer-send', { type: 'button', title: 'Send and open chat', 'aria-label': 'Send and open chat', disabled: true }, icon('send', 16));
  const growComp = () => {
    compIn.style.height = 'auto';
    compIn.style.height = `${Math.min(180, Math.max(46, compIn.scrollHeight))}px`;
    compSend.disabled = !compIn.value.trim();
  };
  const launchChat = () => {
    const text = compIn.value.trim();
    if (!text) return;
    S.freshDraft = true;
    go(`#/new?folder=${fid}&text=${encodeURIComponent(text)}&send=1`);
  };
  compIn.addEventListener('input', growComp);
  compIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); launchChat(); }
  });
  compSend.addEventListener('click', launchChat);
  const composer = h('div.pj-composer',
    compIn,
    h('div.pj-composer-foot',
      h('button.link-btn.pj-composer-blank', { type: 'button', onclick: () => { S.freshDraft = true; go(`#/new?folder=${fid}`); } }, 'Blank chat'),
      compSend));

  // chats list
  const chats = S.chats.filter((x) => x.folder_id === fid).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const chatFilter = h('input.pj-chats-filter', { type: 'search', placeholder: 'Filter chats…', 'aria-label': 'Filter chats' });
  const chatListEl = h('div.pj-chats');
  const paintChats = () => {
    const t = chatFilter.value.trim().toLowerCase();
    const shown = t ? chats.filter((x) => (x.title || 'Chat').toLowerCase().includes(t)) : chats;
    clear(chatListEl, shown.length
      ? shown.map((x) => h('button.pj-chat', { type: 'button', onclick: () => go(`#/c/${x.id}`) },
        h('span.pj-chat-title', x.title || 'Chat'), h('small', when(x.updated))))
      : h('p.hint', t ? 'No chats match that filter.' : 'No chats yet. Write above to start one, or move an existing chat here from its ⋯ menu.'));
  };
  chatFilter.addEventListener('input', paintChats);
  paintChats();

  const briefingsHost = h('div.pj-briefings');
  const hasFolio = (S.extras || []).some((x) => x.id === 'folio') && !(c.toolHidden && c.toolHidden('folio'));
  const askPreset = (promptText) => {
    S.freshDraft = true;
    go(`#/new?folder=${fid}&text=${encodeURIComponent(promptText)}&send=1`);
  };
  const paintBriefings = () => {
    const activeFiles = (p.files || []).filter((f) => !f.off);
    if (!activeFiles.length) { clear(briefingsHost); return; }
    clear(briefingsHost,
      h('button.pj-brief', { type: 'button', onclick: () => askPreset('Summarize all active project files concisely, highlighting the main takeaways and citing [1], [2].') }, 'Summary'),
      h('button.pj-brief', { type: 'button', onclick: () => askPreset('List the key concepts, definitions, and 5 important FAQ questions with grounded answers from the files.') }, 'Key concepts & FAQ'),
      h('button.pj-brief', { type: 'button', onclick: () => askPreset('Create a structured study guide covering all sections of the project files.') }, 'Study guide'),
      activeFiles.length >= 2 ? h('button.pj-brief', { type: 'button', onclick: () => askPreset('Compare the active project files: what do they agree on, where do they differ, and how do they complement each other?') }, 'Compare sources') : null,
      hasFolio ? h('button.pj-brief.accent', {
        type: 'button',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const r = await api('POST', `/api/x/projects/${fid}/to-folio`, {});
            if (r.book_id) go(`#/x/folio?b=${encodeURIComponent(r.book_id)}`);
          } catch (err) { showError(err); btn.disabled = false; }
        },
      }, icon('book', 13), 'Open in Notebooks') : null);
  };

  const finderHost = h('div.pj-find-host');
  const left = h('div.pj-main',
    h('div.pj-title-row', iconBtnEl, name,
      iconBtn('trash', 'Delete project', () => removeProject(p, () => go('#/x/projects')), 'tiny pj-del-btn')),
    about,
    composer,
    briefingsHost,
    chats.length ? h('div.pj-chats-head', h('h3', 'Chats'), h('small.pj-chats-count', String(chats.length)), h('span.grow'), chats.length > 6 ? chatFilter : null) : null,
    chatListEl);

  // the right: Instructions + Files + Search files
  const right = h('aside.pj-side');
  function paintKnowledge() {
    const inst = (p.instructions || '').trim();
    const instCard = h('section.pj-box',
      h('div.pj-box-head', h('h3', 'Instructions'), h('button.link-btn', { type: 'button', onclick: editInstructions }, inst ? 'Edit' : 'Set')),
      inst ? h('p.pj-inst', inst) : h('p.hint', 'Who you are, what you are working on, how you want answers. Every chat here reads it first.'));

    const previewFile = async (fname) => {
      try {
        const r = await api('GET', `/api/x/projects/${fid}/files/${encodeURIComponent(fname)}`);
        openModal({ title: r.name, wide: true,
          body: h('div', r.truncated ? h('p.hint', 'Showing the first 200,000 characters of the extracted text.') : null,
            h('pre.src-text', r.text)),
          actions: [{ label: 'Close', kind: 'primary', submit: true }] });
      } catch (e) { showError(e); }
    };

    const totalChars = p.files.reduce((a, f) => a + (f.chars || 0), 0);
    const files = p.files.length ? h('div.pj-files', p.files.map((f) => h('div.pj-file', { class: f.off ? 'off' : '' },
      icon('file', 15),
      h('button.pj-file-name', { type: 'button', title: `Preview ${f.name}`, onclick: () => previewFile(f.name) }, f.name),
      h('small', f.pages > 1 ? `${f.pages} pages` : fmtBytes(f.chars)),
      p.files.length > 1 ? iconBtn('eye', f.off ? `Chats do not look in ${f.name}: switch it on` : `Chats look in ${f.name}: switch it off`, async () => {
        try { p = (await api('PATCH', `/api/x/projects/${fid}/files/${encodeURIComponent(f.name)}`, { off: !f.off })).project; paintKnowledge(); } catch (e) { showError(e); }
      }, 'tiny') : null,
      iconBtn('x', `Take ${f.name} out of the project`, async () => {
        if (!(await confirmDialog({ title: `Take out ${f.name}?`, message: 'Chats stop finding its passages. Your own copy of the file is not touched.', confirm: 'Take it out', danger: true }))) return;
        try { p = (await api('DELETE', `/api/x/projects/${fid}/files/${encodeURIComponent(f.name)}`)).project; paintKnowledge(); } catch (e) { showError(e); }
      }, 'tiny'))))
      : h('button.pj-empty-drop', { type: 'button', onclick: async () => addFiles(await pickFile(TEXT, true)) },
        'Drop PDF, Markdown, or code files here');

    const emb = embedders();
    const summaryText = `${p.search === 'meaning' ? 'Words + meaning' : 'By words'} · ${p.amount} ${p.amount === 1 ? 'passage' : 'passages'} · ${p.sources !== false ? 'Sources on' : 'Sources off'}`;
    const filesCard = h('section.pj-box.pj-drop',
      h('div.pj-box-head',
        h('h3', 'Files'),
        p.files.length ? h('small.pj-files-count', `${p.files.length} · ${fmtBytes(totalChars)}`) : null,
        statusEl,
        iconBtn('sliders', 'Retrieval settings', () => settingsDialog(emb), 'tiny'),
        h('button.link-btn', { type: 'button', onclick: addUrl }, '+ URL'),
        h('button.link-btn', { type: 'button', onclick: async () => addFiles(await pickFile(TEXT, true)) }, '+ Add')),
      files,
      p.files.length ? h('button.pj-files-foot', { type: 'button', title: 'Change how chats use files', onclick: () => settingsDialog(emb) }, summaryText) : null);
    filesCard.addEventListener('dragover', (e) => { e.preventDefault(); filesCard.classList.add('over'); });
    filesCard.addEventListener('dragleave', () => filesCard.classList.remove('over'));
    filesCard.addEventListener('drop', (e) => { e.preventDefault(); filesCard.classList.remove('over'); addFiles([...e.dataTransfer.files]); });

    if (p.files.length) {
      if (!finderHost.firstChild) clear(finderHost, finder());
    } else {
      clear(finderHost);
    }
    paintBriefings();
    clear(right, instCard, filesCard, finderHost);
    status();
  }

  function editInstructions() {
    const ta = h('textarea.field.pj-know', { rows: '12', placeholder: 'For example:\nI am working on a web app in Python and JavaScript.\nKeep answers concise, prefer plain code examples, and point out edge cases.' });
    ta.value = p.instructions || '';
    openModal({ title: 'Project instructions', wide: true, body: h('div.pj-modal', h('p.hint', 'Read at the start of every chat in this project.'), ta),
      actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async (close) => {
        try { p = (await api('PUT', `/api/x/projects/${fid}`, { instructions: ta.value })).project; close(); paintKnowledge(); } catch (e) { showError(e); }
      } }] });
  }

  function settingsDialog(emb) {
    const how = h('div.pj-seg', { role: 'radiogroup' }, [['words', 'By words', 'instant, nothing more to load'], ['meaning', 'Also by meaning', emb.length ? 'finds it with other words, or in another language' : 'install embeddinggemma first']].map(([v, l, s]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(p.search === v), disabled: v === 'meaning' && !emb.length, onclick: (e) => {
        p.search = v;
        for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-checked', String(b === e.currentTarget));
        save(v === 'meaning' && !p.embed ? { search: v, embed: (p.embed = emb[0]) } : { search: v });
      } }, h('b', l), h('small', s))));
    const amount = h('select.field', [1, 2, 3, 4, 5, 6, 8].map((n) => h('option', { value: String(n), selected: n === p.amount }, `${n} ${n === 1 ? 'passage' : 'passages'} with each message`)));
    amount.addEventListener('change', () => { p.amount = Number(amount.value); save({ amount: p.amount }); });
    const model = emb.length ? h('select.field', emb.map((m) => h('option', { value: m, selected: m === p.embed }, m))) : null;
    if (model) model.addEventListener('change', () => { p.embed = model.value; save({ embed: model.value }); });
    const sources = h('input', { type: 'checkbox', checked: p.sources !== false });
    sources.addEventListener('change', () => { p.sources = sources.checked; save({ sources: sources.checked }); });
    openModal({ title: 'Finding passages', body: h('div.pj-modal', how, amount, model ? h('label.pj-field', h('span', 'Embedding model'), model) : null,
      h('label.pj-switch', sources, h('span.pj-sw'), h('span', 'Show the sources under each reply')),
      h('p.hint', 'The most it sends: only the passages that really fit go, often fewer. More passages give more context, but take longer to read on a CPU. Write @filename in chat to search one file only.')),
    actions: [{ label: 'Done', kind: 'primary', submit: true, onClick: (close) => { close(); paintKnowledge(); } }] });
  }

  // ------------------------------------------------------------ search the files: instant while typing, semantic on Enter/click
  function finder() {
    const q = h('input.pj-find-input', { type: 'search', placeholder: 'Search files: keyword, "phrase", @file…', 'aria-label': 'Search the files of the project', spellcheck: 'false' });
    const meta = h('small.pj-find-meta');
    const semBtn = h('button.link-btn.pj-sem-btn', { type: 'button', hidden: true, title: 'Re-rank using meaning (slower)', onclick: () => find(true) }, 'By meaning');
    const list = h('div.pj-results');
    const mark = (text, ws, phrases) => {
      const parts = [
        ...(phrases || []).map((ph) => ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')),
        ...(ws || []).map((w) => `${w.slice(0, Math.max(4, Math.min(w.length, 7))).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\p{L}\\p{N}]*`),
      ];
      if (!parts.length) return text;
      const re = new RegExp(`(${parts.join('|')})`, 'giu');
      const out = [];
      let last = 0;
      for (const m of text.matchAll(re)) { out.push(text.slice(last, m.index), h('mark', m[0])); last = m.index + m[0].length; }
      out.push(text.slice(last));
      return out;
    };
    let seq = 0;
    const find = async (semantic = false) => {
      const t = q.value.trim();
      const mine = ++seq;
      if (!t) { clear(list); meta.textContent = ''; semBtn.hidden = true; return; }
      if (!p.files.length) { clear(list, h('p.hint', 'Add files first.')); semBtn.hidden = true; return; }
      if (semantic) meta.textContent = 'Searching by meaning…';
      try {
        const r = await api('POST', `/api/x/projects/${fid}/try`, { text: t, most: 12, semantic });
        if (mine !== seq) return;
        meta.textContent = r.hits.length ? `${r.hits.length} · ${r.ms} ms` : '';
        semBtn.hidden = !(p.search === 'meaning' && !semantic);
        clear(list, r.hits.length ? r.hits.map((x, k) => {
          const text = h('p.pj-res-text', mark(x.text, r.words, r.phrases));
          const box = h('article.pj-res', { class: k < 3 ? 'sent' : '' },
            h('header.pj-res-head',
              h('span.pj-res-where', h('b', x.file), x.section ? h('span', x.section) : null, x.page ? h('span.pj-res-page', `p. ${x.page}`) : null),
              h('span.pj-fit', { title: `${Math.round(x.score * 100)}% fit` }, h('i', { style: { width: `${Math.round(x.score * 100)}%` } }))),
            text,
            x.also.length ? h('small.pj-res-also', `Same text also in ${x.also.join(', ')}`) : null,
            h('footer.pj-res-foot',
              h('button.link-btn', { type: 'button', onclick: () => box.classList.toggle('open') }, 'Whole passage'),
              h('button.link-btn', { type: 'button', onclick: () => go(`#/new?folder=${fid}&text=${encodeURIComponent(`@${x.file.replace(/\.[^.]+$/, '').replace(/[^\w.\-()]+/g, '_')} ${x.section ? `In “${x.section.split(' › ').pop()}”: ` : ''}`)}`) }, 'Ask about it'),
              h('button.link-btn', { type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(x.text); toast('Copied'); } catch { /* not allowed */ } } }, 'Copy')));
          return box;
        }) : h('p.hint.pj-none', 'Nothing in the files fits. Try other words, or the same in the language of the file.'));
      } catch (e) { showError(e); }
    };
    const later = debounce(() => find(false), 180);
    q.addEventListener('input', later);
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); find(p.search === 'meaning'); }
      if (e.key === 'Escape') { q.value = ''; find(false); }
    });
    return h('section.pj-find', h('label.pj-find-bar', icon('search', 15), q, meta, semBtn), list);
  }

  clear(page, h('div.pj-layout', left, right));
  page.classList.add('one');
  paintKnowledge();
}
