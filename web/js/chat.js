// The conversation view and everything about sending messages.
// A new chat is a draft that lives only on screen: it is created for real when its first message is sent.
import {
  h, clear, icon, iconBtn, api, apiBlob, ndjson, toast, showError, confirmDialog, promptDialog,
  openMenu, menuAt, openModal, copyText, downloadBlob, fmtCount, fmtBytes, pickFile, fileUrl, debounce, uploadImage, fold,
} from './dom.js';
import { renderMarkdown, renderStreaming, splitThinking } from './md.js';
import { trainingOf, judgeEl, trainingRows, learnDialog } from './training.js';
import { paintDoubt, doubtItem } from './doubt.js'; // [doubt]
import { recheckMemory } from './memchip.js';
import { openPull, startPull, pullLine } from './pull.js';
import { voiceInfo, canSpeak, autoRead, micButton, speak, warmVoice } from './voice.js'; // [voice]

import {
  S, ui, folderById, chatById, personaById, chatEntity, avatar, go, settings, modelInstalled, refreshOllama,
  defaultTarget, isDefault, setDefault, appName, applySettings, saveSettings, shortcutKeys, rawEntity, modelName, isCharacter, hasCharactersTool,
  parseRemind, remindWhen, toolHidden,
} from './state.js';
import { paramRows, traitValue, showPrompt, showPromptData } from './controls.js';

export const gens = new Map(); // chatId -> reply being written
let view = null; // DOM handles for the open chat
let keepRaf = 0;

const coarse = () => window.matchMedia('(pointer: coarse)').matches;
const draft = (id) => (S.drafts[id] = S.drafts[id] || { text: '', files: [] });
const fill = (text, ent) => (text || '').replaceAll('{{user}}', S.me.name).replaceAll('{{char}}', ent.name);
const hookPictureUrl = (album, file) => {
  for (const hk of (S.chatHooks || [])) if (hk.pictureUrl) { const u = hk.pictureUrl(album, file); if (u) return u; }
  return `/api/pictures/file?album=${encodeURIComponent(album || '')}&file=${encodeURIComponent(file || '')}`;
};
const hookCtx = () => ({ h, clear, icon, iconBtn, api, apiBlob, ndjson, toast, showError, confirmDialog, promptDialog, openMenu, menuAt, openModal, copyText, downloadBlob, fmtCount, fmtBytes, pickFile, fileUrl, debounce, fold, renderMarkdown, S, ui, go, settings, chatEntity, chatModel, chatById, busy: () => busy(), mem: (c) => (c.memory = c.memory || {}), saveMemory: (c) => saveMemory(c), refreshPanel: () => refreshPanel(), send: (t) => send(t), generate: (id, b, o) => generate(id, b, o), updateComposer: () => updateComposer(), markPanelBtn: () => markPanelBtn(), mergeChat: (c) => mergeChat(c), replaceMessage: (c, m) => replaceMessage(c, m), renderMessages: () => renderMessages(), togglePanel: (f, t) => togglePanel(f, t), showReceives: (c) => showReceives(c), warmUp: (c) => warmUp(c), modelName, modelCaps, view: () => view, draft: (id) => draft(id) });
const hookPanelTabs = (chat) => (S.chatHooks || []).flatMap((hk) => (hk.panelTabs ? (hk.panelTabs(chat, hookCtx()) || []) : []));
const toolArgPreview = (args) => { try { const vals = Object.values(args || {}).map((v) => String(v)); return vals.length ? vals.join(', ').slice(0, 60) : ''; } catch { return ''; } };
const toolSummaryText = (list) => list.map((t) => `${t.name}(${toolArgPreview(t.args)})`).join(' · ');

function teardownView() {
  cancelAnimationFrame(keepRaf);
  keepRaf = 0;
  if (view) {
    clearTimeout(view.poll);
    if (view.mic && view.mic.cancel) view.mic.cancel();
  }
  clearInterval(reading.timer);
  view = null;
}

// ---------------------------------------------------------------- opening a chat
export async function renderChat(main, id) {
  teardownView();
  if (!(S.chat && S.chat.id === id && gens.has(id))) {
    if (!S.chat || S.chat.id !== id) clear(main, h('div.loading', 'Opening chat…'));
    try {
      const { chat } = await api('GET', `/api/chats/${id}`);
      if (S.route.name !== 'chat' || S.route.id !== id) return;
      chat.error = S.chat && S.chat.id === id ? S.chat.error : null;
      S.chat = chat;
      syncBusy(chat);
    } catch (e) {
      if (e.status === 404) {
        S.chats = S.chats.filter((c) => c.id !== id);
        ui.renderSidebar();
        toast('That chat no longer exists.', 'error');
        go('#/new');
      } else showError(e);
      return;
    }
  }
  build(main);
  const target = S.route.query && S.route.query.m;
  if (target) {
    ui.adoptHash(`#/c/${id}`);
    requestAnimationFrame(() => {
      const el = view && view.list.querySelector(`[data-id="${CSS.escape(target)}"]`);
      if (!el) return;
      view.stick = false;
      el.scrollIntoView({ block: 'center' });
      el.classList.add('found');
      setTimeout(() => el.classList.remove('found'), 2600);
    });
  }
  return teardownView;
}

/** "New chat": an empty conversation with your default model, ready to type in. Nothing is saved until you send. */
export function renderNew(main) {
  teardownView();
  const q = S.route.query || {};
  const folder = q.folder && folderById(q.folder) ? q.folder : null;
  const autoSend = q.send === '1' && String(q.text || '').trim();
  const wanted = q.p && personaById(q.p) ? { persona_id: q.p } : q.m ? { model: q.m } : null;
  const key = `${q.p || ''}|${q.m || ''}|${folder || ''}|${q.temp || ''}|${q.train || ''}`;
  let chat = S.chat && S.chat.draft && S.chat.key === key ? S.chat : null;
  if (S.freshDraft || autoSend) { // "New chat" pressed or sent from a project: start a fresh draft
    S.freshDraft = false;
    heroLine = { key: null, text: '' }; // a new greeting too
    if (chat) delete S.drafts[chat.id];
    chat = null;
  }
  if (chat && !chat.persona_id && !chat.model) chat = null; // nobody to talk to last time: look again
  if (chat && chat.persona_id && !personaById(chat.persona_id)) chat = null;
  if (!chat) {
    const t = wanted || defaultTarget();
    chat = {
      id: 'draft', draft: true, key, title: q.train && q.p ? 'Training' : 'New chat', folder_id: folder, overrides: q.train && q.p ? { training: { n: 2 } } : {},
      memory: {}, messages: [], generating: false, error: null,
      temp: !!q.temp,
      persona_id: (t && t.persona_id) || null,
      model: t ? (t.persona_id ? personaById(t.persona_id).base_model : t.model) : null,
    };
  }
  S.chat = chat;
  if (q.text && !draft(chat.id).text) draft(chat.id).text = String(q.text).slice(0, 4000); // "Ask about it" in a project
  if (!chat.persona_id && !chat.model) return renderNobody(main);
  build(main);
  if (autoSend) {
    if (view && view.ta) view.ta.value = draft(chat.id).text;
    history.replaceState(null, '', folder ? `#/new?folder=${folder}` : '#/new');
    requestAnimationFrame(() => send());
  }
  return teardownView;
}

function renderNobody(main) {
  const o = S.ollama;
  const ram = S.app?.ram_gb || 0;
  const rec = (ram > 0 && ram <= 8)
    ? { name: 'qwen3.5:2b', size: '~1.9 GB', note: 'Tiny & fast — ideal for 8 GB RAM' }
    : (ram >= 16)
      ? { name: 'gemma4:e2b', size: '~3.2 GB', note: 'Fast & sharp everyday model for 16 GB+ RAM' }
      : { name: 'qwen3.5:2b', size: '~1.9 GB', note: 'Light & fast everyday model (no GPU needed)' };

  let content;
  if (o.ok === null) {
    content = h('div.notice', h('span.dots', h('i'), h('i'), h('i')), h('span', 'Looking for Ollama…'));
  } else {
    const localCard = o.ok
      ? h('section.nb-card',
        h('span.nb-pill', ram ? `${ram} GB RAM · Recommended` : 'Recommended'),
        h('h2', `Download ${rec.name}`),
        h('p', `${rec.size} · ${rec.note}`),
        h('div.nb-actions',
          h('button.btn.primary', { type: 'button', onclick: () => startPull(rec.name) }, icon('download', 15), `Download ${rec.name}`),
          h('button.btn.ghost', { type: 'button', onclick: () => openPull() }, 'Choose another')))
      : h('section.nb-card',
        h('span.nb-pill.warn', 'Ollama not reachable'),
        h('h2', 'Start Ollama locally'),
        h('p', 'Run ollama serve (or install from ollama.com), then retry.'),
        h('div.nb-actions',
          h('button.btn.primary', { type: 'button', onclick: async () => { await refreshOllama(); ui.renderMain(); } }, icon('refresh', 15), 'Try again'),
          h('button.btn.ghost', { type: 'button', onclick: () => copyText('ollama serve').then((ok) => ok && toast('Copied “ollama serve”')) }, icon('copy', 15), 'Copy command')));

    const cloudCard = h('section.nb-card',
      h('span.nb-pill', 'Protected by Privacy Shield'),
      h('h2', 'Add a free Cloud key'),
      h('p', 'Connect Gemini, Groq, or OpenRouter — zero local RAM needed.'),
      h('div.nb-actions',
        h('button.btn', { type: 'button', onclick: () => go('#/settings?tab=Cloud%20%26%20Privacy') }, icon('cloud', 15), 'Add Cloud key')));

    content = [pullLine(), h('div.nb-cards', localCard, cloudCard)];
  }

  clear(main, h('section.page',
    h('header.view-head', iconBtn('sidebar', 'Show or hide the sidebar', () => ui.toggleSidebar(), 'side-toggle')),
    h('div.page-body.narrow',
      h('h1.display', 'Start with a model'),
      h('p.lede', 'Pick a local Ollama model to run privately on this computer, or connect a free cloud provider.'),
      content)));
}

/** A temporary chat is erased the moment you leave it. */
export function leaveTemp(next) {
  const c = S.chat;
  if (!c || c.draft || !c.temp) return;
  if (next && next.name === 'chat' && next.id === c.id) return;
  api('DELETE', `/api/chats/${c.id}?forever=1`).catch(() => {});
  delete S.drafts[c.id];
  S.chat = null;
}

function build(main) {
  const chat = S.chat;
  const ent = chatEntity(chat);
  const d = draft(chat.id);
  const theme = (!ent.raw && ent.theme) || null; // a model can bring its own theme into its chats
  if (S.chatTheme !== theme) { S.chatTheme = theme; applySettings(); }

  const list = h('div.msg-col');
  const scroller = h('div.messages', list);
  // The view follows a reply being written only while you are at the bottom. Only you can make it let go: the wheel,
  // a finger, the keys or the scroll bar going up. (The page itself also moves up a little when a reply's text gets
  // shorter, as when *stars* become italics: that must not count.) Coming back down to the end follows again.
  let lastTop = 0;
  const letGo = () => { cancelAnimationFrame(keepRaf); keepRaf = 0; if (view) view.stick = false; };
  scroller.addEventListener('scroll', () => {
    if (!view) return;
    const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (gap < (scroller.scrollTop > lastTop + 1 ? 90 : 24)) view.stick = true;
    lastTop = scroller.scrollTop;
  }, { passive: true });
  // When the space for the conversation gets shorter from below (the box grows as you type, the bar "Reading the
  // conversation" appears), the end of the last message stays where it was instead of slipping under the box.
  let lastH = 0;
  const shrinkWatch = new ResizeObserver(() => {
    if (!scroller.isConnected) { shrinkWatch.disconnect(); return; }
    const ht = scroller.clientHeight;
    if (lastH && ht < lastH) { if (view && view.stick) toBottom(); else scroller.scrollTop += lastH - ht; }
    lastH = ht;
  });
  shrinkWatch.observe(scroller);
  const listWatch = new ResizeObserver(() => {
    if (!list.isConnected) { listWatch.disconnect(); return; }
    if (view && view.stick) toBottom();
  });
  listWatch.observe(list);
  scroller.addEventListener('wheel', (e) => { if (e.deltaY < 0) letGo(); }, { passive: true });
  scroller.addEventListener('touchmove', letGo, { passive: true });
  scroller.addEventListener('keydown', (e) => { if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) letGo(); });
  scroller.addEventListener('pointerdown', (e) => { if (e.target === scroller && e.offsetX >= scroller.clientWidth) letGo(); }); // only the scroll bar gutter, not clicks in the margins
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.code-copy');
    if (!b) return;
    copyText(b.closest('pre').querySelector('code').textContent).then((ok) => {
      b.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { b.textContent = 'Copy'; }, 1400);
    });
  });

  const ta = h('textarea.composer-input', { rows: '1', placeholder: chat.draft ? 'Ask anything…' : `Message ${shortName(ent)}`, 'aria-label': 'Message', enterkeyhint: 'send' });
  ta.value = d.text;
  // typing "/" lists the commands
  const cmdBox = h('div.cmd-pop', { hidden: true });
  let cmdItems = [], cmdActive = 0;
  const pickCmd = (c) => {
    if (c.file) { // "@no" becomes "@notes_summary " and the cursor goes on after it
      const at = ta.selectionStart, before = ta.value.slice(0, at).replace(/@[^\s@]*$/, `@${fileTag(c.file.name)} `);
      ta.value = before + ta.value.slice(at);
      ta.setSelectionRange(before.length, before.length);
    } else ta.value = `/${c.name}${c.args ? ' ' : ''}`;
    d.text = ta.value; cmdItems = []; cmdBox.hidden = true; ta.focus(); autosize();
  };
  const paintCmds = () => {
    const typed = /^\/([\w-]*)$/.exec(ta.value);
    const at = !typed && chat.folder_id ? /(^|\s)@([^\s@]*)$/.exec(ta.value.slice(0, ta.selectionStart)) : null; // [projects]
    if (at) {
      const want = at[2].toLowerCase().replace(/[^a-z0-9]/g, '');
      cmdItems = projectFiles(chat.folder_id, () => { if (view && view.ta === ta) paintCmds(); })
        .filter((f) => !want || f.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(want)).map((f) => ({ file: f }));
    } else cmdItems = typed ? commandList().filter((c) => c.name.startsWith(typed[1].toLowerCase())) : [];
    cmdBox.hidden = !cmdItems.length;
    cmdActive = Math.min(cmdActive, Math.max(0, cmdItems.length - 1));
    clear(cmdBox, at && cmdItems.length ? h('div.cmd-head', 'Ask about one file only') : null,
      cmdItems.map((c, i) => h('button.cmd-item', { type: 'button', class: `${i === cmdActive ? 'active' : ''} ${c.file ? 'file' : ''}`, onmousedown: (e) => { e.preventDefault(); pickCmd(c); } },
        c.file ? [icon('file', 15), h('span.cmd-file', c.file.name), h('span.cmd-hint', c.file.pages > 1 ? `${c.file.pages} pages` : fmtBytes(c.file.chars || 0))]
          : [h('code', `/${c.name}`), c.args ? h('span.cmd-args', c.args) : null, h('span.cmd-hint', c.hint)])));
    const on = cmdBox.querySelectorAll('.cmd-item')[cmdActive];
    if (on) on.scrollIntoView({ block: 'nearest' });
  };
  ta.addEventListener('input', () => { d.text = ta.value; autosize(); paintCmds(); if (view) view.hist = null; warmUp(chat); });
  ta.addEventListener('click', () => { if (/@[^\s@]*$/.test(ta.value.slice(0, ta.selectionStart)) || !cmdBox.hidden) paintCmds(); });
  // ↑ and ↓ go through what you typed before, as in a terminal (on the first and last line of the box)
  const browse = (dir) => {
    const list = typedHistory(chat);
    let st = view && view.hist;
    if (!st) {
      if (dir > 0 || !list.length || !view) return false;
      st = view.hist = { i: list.length, draft: ta.value };
    }
    const i = st.i + dir;
    if (i < 0) return true;
    if (i >= list.length) { ta.value = st.draft; view.hist = null; } else { st.i = i; ta.value = list[i]; }
    d.text = ta.value;
    autosize();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    return true;
  };
  ta.addEventListener('blur', () => { cmdBox.hidden = true; });
  ta.addEventListener('keydown', (e) => {
    if (!cmdBox.hidden && cmdItems.length) {
      const c = cmdItems[cmdActive];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cmdActive = (cmdActive + (e.key === 'ArrowDown' ? 1 : -1) + cmdItems.length) % cmdItems.length; paintCmds(); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && (c.file || c.args || ta.value !== `/${c.name}`))) { e.preventDefault(); pickCmd(c); return; }
      if (e.key === 'Escape') { e.stopPropagation(); cmdBox.hidden = true; return; }
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
      const up = e.key === 'ArrowUp';
      const edge = up ? !ta.value.slice(0, ta.selectionStart).includes('\n') : !ta.value.slice(ta.selectionEnd).includes('\n');
      if (edge && browse(up ? -1 : 1)) { e.preventDefault(); return; }
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    const quick = e.ctrlKey || e.metaKey;
    if (quick || (!e.shiftKey && !coarse())) { e.preventDefault(); send(); }
  });

  const chips = h('div.chips');
  const urlBar = h('div.url-suggest', { hidden: true });
  let dismissedUrl = '';
  const attachUrl = async (rawUrl) => {
    const u = (rawUrl || '').trim();
    if (!u) return;
    toast('Reading web page…');
    try {
      const r = await api('POST', '/api/url/read', { url: u });
      const dr = draft(chat.id);
      dr.files.push({ name: `${(r.title || 'webpage').slice(0, 60)}.txt`, content: `Source URL: ${r.url}\n\n${r.text}`, size: r.chars });
      renderChips();
      urlBar.hidden = true;
      toast(`Attached “${r.title}”`);
    } catch (e) { showError(e); }
  };
  const promptUrlDialog = () => {
    const uIn = h('input.field', { type: 'url', placeholder: 'https://example.com/article', autocomplete: 'off' });
    openModal({
      title: 'Read a web page (URL)',
      body: h('div.form-row',
        h('p.hint', 'Fetches the page text locally and attaches it to this message.'),
        uIn),
      actions: [
        { label: 'Cancel', kind: 'ghost' },
        { label: 'Read & attach', kind: 'primary', submit: true, onClick: async (close) => {
          if (!uIn.value.trim()) return;
          close();
          await attachUrl(uIn.value);
        } },
      ],
    });
    setTimeout(() => uIn.focus(), 40);
  };
  ta.addEventListener('input', () => {
    const m = /https?:\/\/[^\s<>"']+/i.exec(ta.value || '');
    const found = m ? m[0].replace(/[.,;!?)]+$/, '') : '';
    if (!found || found === dismissedUrl || draft(chat.id).files.some((f) => (f.content || '').includes(found))) {
      urlBar.hidden = true;
      return;
    }
    let host = found;
    try { host = new URL(found).hostname; } catch { /* ignore */ }
    urlBar.hidden = false;
    clear(urlBar,
      icon('globe', 14),
      h('span.grow', `Read ${host} locally?`),
      h('button.btn.small', { type: 'button', onclick: () => attachUrl(found) }, 'Read & attach'),
      iconBtn('x', 'Dismiss', () => { dismissedUrl = found; urlBar.hidden = true; }, 'tiny'));
  });
  const activeModelName = () => {
    const ov = (chat.overrides && chat.overrides.base_model) || '';
    if (ov) return ov;
    if (chat.persona_id) { const p = personaById(chat.persona_id); return (p && p.base_model) || ''; }
    return chat.model || '';
  };
  const isAutoChat = () => activeModelName() === 'auto';
  const AUTO_MODES = [
    ['fast', 'Fast', 'Quick local model or assistant'],
    ['strong', 'Deep', 'Stronger local model or assistant (100% offline)'],
    ['cloud', 'Cloud', 'Cloud model protected by Privacy Shield'],
  ];
  const normalizeAutoMode = (v) => (v === 'private' ? 'strong' : v === 'deep' ? 'cloud' : (['fast', 'strong', 'cloud'].includes(v) ? v : ''));
  const autoModeOf = (ch) => {
    const ov = normalizeAutoMode((ch && ch.overrides && ch.overrides.auto_mode) || '');
    if (ov) return ov;
    try {
      const saved = normalizeAutoMode(localStorage.getItem('l1oid.autoMode') || '');
      if (saved) return saved;
    } catch { /* ignore */ }
    return 'fast';
  };
  const looksCloudName = (name) => !!name && (
    (S.ollama.models || []).some((m) => m.name === name && m.cloud)
    || (S.ollama.ok === null && /@[a-z0-9][a-z0-9-]*$/i.test(name))
  );
  const isCloudChat = () => {
    if (isAutoChat()) return autoModeOf(chat) === 'cloud' && (S.ollama.models || []).some((m) => m.cloud);
    return looksCloudName(activeModelName());
  };
  const hasShield = (S.extras || []).some((x) => x.id === 'shield') && !toolHidden('shield');
  const shieldBtn = h('button.shield-btn', {
    type: 'button', hidden: true,
    title: 'Privacy Shield protects cloud requests locally — click to open',
    onclick: () => go('#/x/shield'),
  }, icon('shield', 13), h('span', 'Shield'));
  const refreshShield = () => {
    const show = hasShield && isCloudChat();
    shieldBtn.hidden = !show;
    if (!show) return;
    api('GET', '/api/x/shield').then((r) => {
      if (!shieldBtn.isConnected) return;
      const on = !!(r && r.cfg && r.cfg.enabled);
      if (view && r && r.cfg) view.shieldCfg = r.cfg;
      shieldBtn.classList.toggle('on', on);
      shieldBtn.title = on
        ? 'Privacy Shield is active — private data is redacted locally before calling cloud models'
        : 'Privacy Shield is paused — click to configure';
      shieldBtn.querySelector('span').textContent = 'Shield';
    }).catch(() => {});
  };
  refreshShield();
  const autoSeg = h('div.auto-mode-seg', { role: 'radiogroup', 'aria-label': 'Task mode', hidden: !isAutoChat() });
  const autoBtns = AUTO_MODES.map(([id, label, tip]) => {
    const btn = h('button.auto-mode-opt', {
      type: 'button',
      role: 'radio',
      title: tip,
      'data-mode': id,
      onclick: () => {
        const ov = (chat.overrides = chat.overrides || {});
        ov.auto_mode = id;
        try { localStorage.setItem('l1oid.autoMode', id); } catch { /* ignore */ }
        paintAutoSeg();
        refreshShield();
        if (!chat.draft) {
          api('PATCH', `/api/chats/${chat.id}`, { overrides: ov }).then((r) => {
            const row = chatById(chat.id);
            if (row) row.overrides = r.chat.overrides;
          }).catch(showError);
        }
      },
    }, label);
    return [id, btn];
  });
  autoSeg.append(...autoBtns.map(([, btn]) => btn));
  const paintAutoSeg = () => {
    const cur = autoModeOf(chat);
    autoSeg.hidden = !isAutoChat();
    for (const [id, btn] of autoBtns) {
      const on = id === cur;
      btn.setAttribute('aria-checked', String(on));
      btn.classList.toggle('on', on);
    }
  };
  paintAutoSeg();
  const thinkBtn = h('button.think-btn', { type: 'button', hidden: true, onclick: () => toggleThink() });
  const toolsBtn = h('button.think-btn.tools-btn', { type: 'button', onclick: () => toggleTools() });
  const pickLocal = async () => addFiles(await pickFile('.txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf,image/png,image/jpeg,image/webp', true));
  const mic = micButton((said) => { // [voice] what you said goes where the cursor is
    const at = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, at), after = ta.value.slice(ta.selectionEnd ?? at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    ta.value = `${before}${pad}${said}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
    draft(chat.id).text = ta.value;
    ta.dispatchEvent(new Event('input'));
    ta.focus();
    ta.selectionStart = ta.selectionEnd = (before + pad + said).length;
  });
  voiceInfo().then((v) => { if (!v) return; const had = mic.hidden; mic.refresh(); if (had && canSpeak() && view && view.id === chat.id && chat.messages.length) renderMessages(); });
  const sendBtn = h('button.send-btn', { type: 'button', onclick: () => (busy() ? stop(chat.id) : send()) });
  const note = h('div.composer-note');
  // how far the model has got with loading and reading: a thin line along the top of the message box, nothing to read
  const readLine = h('div.read-line', { hidden: true, role: 'progressbar', 'aria-label': 'Getting the model ready' }, h('i'));
  const folder = chat.folder_id ? folderById(chat.folder_id) : null; // the project the chat is in
  const setFolder = (id) => { chat.folder_id = id; if (view) build(view.main); };
  const openingBar = h('div.composer-opening', { hidden: true });
  const paintOpening = () => {
    const op = chat.opening;
    if (!chat.draft || ent.raw || !op || !op.writing) { openingBar.hidden = true; clear(openingBar); return; }
    openingBar.hidden = false;
    clear(openingBar, h('span.dots', { 'aria-label': 'Writing' }, h('i'), h('i'), h('i')),
      h('span.dim', `${shortName(ent)} is writing…`),
      h('button.link-btn', { type: 'button', onclick: () => { op.ctrl.abort(); chat.opening = op.before || null; paintOpening(); renderMessages(); } }, 'Stop'));
  };
  if (chat.draft && !ent.raw && chat.opening && chat.opening.writing) paintOpening();
  const composer = h('div.composer',
    readLine, cmdBox, urlBar, chips, ta,
    h('div.composer-row',
      iconBtn('clip', 'Attach text, PDF, URL or pictures', (e) => openMenu(e.currentTarget, [
        { label: 'Attach a file', icon: 'upload', hint: 'for this message', onClick: pickLocal },
        { label: 'Read a web page (URL)', icon: 'globe', hint: 'fetch clean text', onClick: promptUrlDialog },
        { label: 'Files folder', icon: 'folder', hint: 'keep, summarise once', onClick: () => libraryDialog() },
      ])),
      ...(S.chatHooks || []).flatMap((hk) => (hk.composerLeft ? (hk.composerLeft(chat, hookCtx()) || []) : [])),
      chat.draft ? h('button.composer-chip', { type: 'button', title: `Talk to another model (${ent.name})`, onclick: () => pickModel(chat) },
        h('span.composer-chip-name', shortName(ent)), icon('down', 11)) : null,
      chat.draft && S.folders.length ? h('button.composer-chip', { type: 'button', class: folder ? 'on' : '',
        title: 'Start it in a project: it knows the project’s instructions and files',
        onclick: (e) => openMenu(e.currentTarget, [
          ...S.folders.map((f) => ({ label: f.name, icon: 'book', onClick: () => setFolder(f.id) })),
          folder ? 'sep' : null,
          folder ? { label: 'No project', icon: 'x', onClick: () => setFolder(null) } : null]) },
        folder && folder.emoji ? h('span', folder.emoji) : icon('book', 14), h('span.composer-chip-name', folder ? folder.name : 'Project'), icon('down', 11)) : null,
      autoSeg,
      h('span.grow'), shieldBtn, toolsBtn, thinkBtn, mic, sendBtn),
    openingBar);

  // select a passage of a reply: a small button offers to rewrite just that
  const rewriteBtn = h('button.rewrite-btn', { type: 'button', hidden: true }, icon('feather', 14), 'Rewrite this');
  rewriteBtn.addEventListener('mousedown', (e) => e.preventDefault());
  const checkSelection = () => {
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    const node = text && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
    const el = node ? (node.nodeType === 1 ? node : node.parentElement).closest('.msg.assistant:not(.editing) .msg-text') : null;
    const id = el ? el.closest('.msg').dataset.id : null;
    if (!el || text.length < 12 || busy() || !S.chat || S.chat.draft || !id || id === 'greeting') { rewriteBtn.hidden = true; return; }
    const r = sel.getRangeAt(0).getBoundingClientRect(), box = scroller.getBoundingClientRect();
    rewriteBtn.style.left = `${Math.max(box.left + 8, Math.min(r.left, box.right - 150))}px`;
    rewriteBtn.style.top = `${Math.max(box.top + 6, Math.min(r.bottom + 6, box.bottom - 40))}px`;
    rewriteBtn.hidden = false;
    rewriteBtn.onclick = () => { rewriteBtn.hidden = true; rewritePassage(id, text); };
  };
  list.addEventListener('mouseup', () => setTimeout(checkSelection, 0));
  list.addEventListener('mousedown', () => { rewriteBtn.hidden = true; });
  scroller.addEventListener('scroll', () => { rewriteBtn.hidden = true; }, { passive: true });

  const hasProjects = (S.extras || []).some((x) => x.id === 'projects');
  // the name and the picture open the profile; in a new chat with a plain Ollama model they pick another model instead
  const picks = chat.draft && ent.raw;
  const who = () => (picks ? pickModel(chat) : togglePanel(null, 'profile'));
  const whoLabel = picks ? 'Talk to a different model' : `${ent.name}: profile`;
  const sub = h('button.chat-sub', { type: 'button', title: whoLabel, onclick: who },
    h('span', ent.raw ? 'Plain model' : ent.name),
    ent.raw ? null : h('span.tag', { class: (chat.overrides || {}).base_model ? 'own-model' : '', title: (chat.overrides || {}).base_model ? `In this chat only; ${ent.name} normally runs on ${ent.base_model}` : chatModel(chat) }, modelName(chatModel(chat))),
    modelInstalled(chatModel(chat)) ? null : h('span.tag.warn', 'not installed'),
    picks ? icon('down', 13) : null);
  const panelBtn = iconBtn('sliders', hookPanelTabs(chat).length ? 'Memory and settings of this chat' : 'Chat settings', () => toggleChatPanel(), 'panel-btn');
  const learnBtn = iconBtn('cap', `Training: let ${ent.name} learn from the replies you liked and disliked`, () => learnDialog(chat.persona_id), 'learn-btn');
  learnBtn.hidden = !trainingOf(chat);
  const sheetBox = h('div.sheet-box');
  const head = h('header.view-head.chat-head',
    iconBtn('sidebar', 'Show or hide the sidebar', () => ui.toggleSidebar(), 'side-toggle'),
    h('button.avatar-btn', { type: 'button', title: whoLabel, 'aria-label': whoLabel, onclick: who }, avatar(ent, 36)),
    h('div.chat-title',
      h('div.chat-title-row',
        folder ? h(hasProjects ? 'a.project-crumb' : 'span.project-crumb',
          { href: hasProjects ? `#/x/projects?f=${folder.id}` : null,
            title: hasProjects ? `Back to project “${folder.name}”` : null },
          hasProjects ? icon('left', 12) : null,
          folder.emoji ? h('span', folder.emoji) : icon('book', 12),
          h('span', folder.name)) : null,
        folder ? h('span.crumb-sep', '/') : null,
        chat.draft
          ? h('span.title-btn.plain', 'New chat')
          : h('button.title-btn', { type: 'button', title: 'Rename chat', onclick: () => renameChat(chat) }, chat.title)),
      h('div.chat-sub-row', sub, ...(S.chatHooks || []).flatMap((hk) => (hk.headerSub ? (hk.headerSub(chat, ent, () => { if (view) build(view.main); }, hookCtx()) || []) : [])))),
    h('div.view-actions',
      ui.helpBtn ? ui.helpBtn('chat') : null,
      iconBtn('zen', `Zen mode: only the conversation (${shortcutKeys('zen').replaceAll('+', ' ')}; Esc leaves it)`, () => ui.toggleZen(), 'zen-btn'),
      learnBtn,
      panelBtn,
      chat.draft || chat.temp ? null : iconBtn('more', 'Chat options', (e) => chatMenu(e.currentTarget, chat))));

  const panelOpen = view && view.id === chat.id && view.panel ? view.panelTab : null;
  const section = h('section.chat',
    h('div.chat-main', head, h('div.chat-body', sheetBox, scroller, h('footer.composer-wrap', composer, note))), rewriteBtn);
  section.addEventListener('dragover', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); section.classList.add('dropping'); }
  });
  section.addEventListener('dragleave', (e) => { if (!section.contains(e.relatedTarget)) section.classList.remove('dropping'); });
  section.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    section.classList.remove('dropping');
    addFiles([...e.dataTransfer.files]);
  });
  // a picture in the clipboard (a screenshot, an image copied from a page) is attached like a dropped one
  section.addEventListener('paste', (e) => {
    const cb = e.clipboardData;
    if (!cb || e.target.closest('.edit-area, .chat-panel')) return;
    const pics = [...cb.items].filter((it) => it.kind === 'file' && /^image\/(png|jpeg|webp)$/.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
    if (!pics.length) return;
    if (!cb.getData('text/plain')) e.preventDefault(); // only a picture: nothing else to paste
    const stamp = new Date().toTimeString().slice(0, 8).replaceAll(':', '');
    addFiles(pics.map((f, i) => new File([f], `pasted-${stamp}${pics.length > 1 ? `-${i + 1}` : ''}.${f.type.split('/')[1].replace('jpeg', 'jpg')}`, { type: f.type })));
  });

  view = { id: chat.id, main, section, list, scroller, ta, chips, cmdBox, sendBtn, note, readLine, panelBtn, learnBtn, sheetBox, toolsBtn, thinkBtn, mic, refreshShield, panel: null, panelTab: null, stick: true, streamEl: null, poll: null, creating: false, sending: false };
  clear(main, section);
  renderChips();
  renderMessages();
  markPanelBtn();
  renderSheet();
  paintTools();
  paintThink();
  if (panelOpen) togglePanel(true, panelOpen);
  else if (settings().profileOpen && !ent.raw && window.innerWidth > 1100) togglePanel(true, 'profile');
  autosize();
  paintReading();
  toBottom();
  requestAnimationFrame(toBottom);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (view && view.id === chat.id) keepBottom(); });
  if (!coarse()) ta.focus();

  function autosize() {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }
  view.autosize = autosize;
}

const busy = () => !!(S.chat && (gens.has(S.chat.id) || S.chat.generating));

/** You started typing: Ollama loads the model and reads the conversation now, so the reply starts sooner.
 * Once per reply; the server keeps only the latest of these and never reads the same thing twice. */
function warmUp(chat) {
  if (!view || view.warmed || busy() || settings().warmUp === false || !view.ta.value.trim() || view.ta.value.startsWith('/')) return;
  if (chat.draft && chat.opening && chat.opening.writing) return; // the opening being written has already loaded it
  view.warmed = true;
  const body = chat.draft
    ? { persona_id: chat.persona_id || undefined, model: chat.persona_id ? undefined : chat.model, overrides: chat.overrides,
      greeting: chat.opening && chat.opening.text.trim().length > 3 ? chat.opening.text.trim() : undefined }
    : { chat_id: chat.id };
  const id = chat.id;
  api('POST', '/api/warm', body).then(async (r) => {
    if (r && r.later) return; // the memory is being written: once it is, it is got ready again
    if (!r || !r.sig) return;
    const key = `warm:${r.sig}`;
    startReading(id, r.estimate, key);
    for (let i = 0; i < 40 && reading.key === key; i += 1) {
      const w = await api('GET', `/api/warm?sig=${r.sig}`);
      if (w.state !== 'reading') { endReading(key, w.state === 'done'); return; }
    }
  }).catch(() => {});
}

// ---------------------------------------------------------------- how far Ollama has got with reading
// Ollama does not tell how far it has read, so the server works it out from what the model read last and how fast
// this computer reads; here it becomes a short bar under the message box, in place of the context meter.
const reading = { key: null, chatId: null, t0: 0, load: 0, read: 0, tokens: 0, active: false, ready: false, timer: null };

function startReading(chatId, est, key) {
  clearInterval(reading.timer);
  const total = (est && (est.load || 0) + (est.read || 0)) || 0;
  Object.assign(reading, { key, chatId, t0: performance.now(), load: (est && est.load) || 0, read: (est && est.read) || 0,
    tokens: (est && est.tokens) || 0, active: total >= 1.5, ready: false, timer: null });
  if (reading.active) reading.timer = setInterval(paintReading, 250);
  paintReading();
}

function endReading(key, ready) {
  if (reading.key !== key) return;
  clearInterval(reading.timer);
  const was = reading.active;
  reading.active = false;
  reading.ready = !!(ready && was);
  paintReading();
  if (reading.ready) setTimeout(() => { if (reading.key === key) { reading.ready = false; paintReading(); } }, 2200);
}


function paintReading() {
  if (!view) return;
  const el = view.readLine;
  const mine = reading.chatId === view.id;
  const on = mine && (reading.active || reading.ready);
  el.hidden = !on;
  if (!on) return;
  el.classList.toggle('ready', !!reading.ready);
  if (reading.ready) { el.firstChild.style.width = '100%'; el.title = 'Ready'; return; }
  const t = (performance.now() - reading.t0) / 1000;
  const total = reading.load + reading.read;
  // it eases towards the end instead of stopping there: an estimate should never look stuck
  el.firstChild.style.width = `${(96 * (1 - Math.exp(-(2.2 * t) / total))).toFixed(1)}%`;
  el.title = t < reading.load ? 'Loading the model' : `Reading the conversation (about ${fmtCount(reading.tokens)} tokens)`;
}

function toBottom() {
  if (view) view.scroller.scrollTop = view.scroller.scrollHeight;
}
function keepBottom() {
  if (!view || !view.stick) return;
  toBottom();
  cancelAnimationFrame(keepRaf);
  keepRaf = requestAnimationFrame(() => { keepRaf = 0; if (view && view.stick) toBottom(); });
}

// ---------------------------------------------------------------- messages
function renderMessages() {
  if (!view || !S.chat || S.chat.id !== view.id) return;
  const chat = S.chat;
  const ent = chatEntity(chat);
  const gen = gens.get(chat.id);
  const locked = busy();
  const nodes = [];
  // the opening of a chat that has not started: the model's own, or one rewritten for this chat (chat.opening)
  const written = chat.draft && !ent.raw && !!chat.opening;
  const fixed = chat.draft && !ent.raw && (ent.greeting || '').trim() ? fill(ent.greeting, ent) : '';
  const greeting = written ? (chat.opening.text || (chat.opening.writing ? '…' : fixed)) : fixed;
  const chapter = !chat.draft && !chat.messages.length && (chat.memory || {}).chapter;
  const fresh = !!(chat.draft && !chat.messages.length && !gen && !greeting); // a boolean: toggle(x, undefined) would flip it
  view.section.classList.toggle('fresh', !!fresh);
  if (chat.folder_id && !chat.messages.length && !gen && !fresh) { const pb = projectBanner(chat.folder_id); if (pb) nodes.push(pb); } // [projects]
  if (chapter && !gen) {
    nodes.push(h('div.chat-empty.chapter', avatar(ent, 64), h('h2', `Chapter ${chapter}`),
      h('p.dim', 'What happened so far travels with this chat, in its memory:'),
      h('ul.before', (((chat.memory.recall || {}).points) || []).map((p) => h('li', p.t))),
      h('p.dim', 'Write the first message to go on with the story.')));
  } else if (fresh) {
    nodes.push(h('div.hero', h('span.hero-mark', avatar(ent, 44)), h('h1.hero-greet', hello(chat, ent)), h('p.hero-date', h('span', todayLine()), todoHint())));
  } else if (!chat.messages.length && !gen && !greeting) {
    nodes.push(h('div.chat-empty', avatar(ent, 84), h('h2', ent.name), ent.tagline ? h('p', ent.tagline) : null));
  }
  if (greeting) {
    const el = messageEl({ id: 'greeting', role: 'assistant', content: greeting, meta: {}, preview: true }, ent, true, 0);
    if (chat.draft && !ent.raw) el.querySelector('.msg-body').append(openingTools(chat, greeting));
    nodes.push(el);
  }
  const hidden = gen && (gen.cont || gen.regen); // the reply being continued or rewritten shows as the live one
  const shown = hidden ? chat.messages.filter((m) => m !== hidden) : chat.messages;
  shown.forEach((m) => nodes.push(messageEl(m, ent, locked, chat.messages.indexOf(m))));
  view.streamEl = null;
  if (gen) {
    view.streamEl = streamEl(ent, gen);
    nodes.push(view.streamEl);
  } else if (chat.generating) {
    nodes.push(h('div.notice', h('span.dots', h('i'), h('i'), h('i')), h('span', 'A reply is still being written.'),
      h('button.btn.small', { type: 'button', onclick: () => stop(chat.id) }, 'Stop')));
    clearTimeout(view.poll);
    const id = chat.id;
    view.poll = setTimeout(() => reload(id), 1500);
  }
  if (chat.error && !gen) {
    const last = chat.messages[chat.messages.length - 1];
    nodes.push(h('div.notice.error', icon('warn', 18), h('span', chat.error),
      last && last.role === 'user' ? h('button.btn.small', { type: 'button', onclick: async () => {
        if (!await maybeReviewShield(chat, last.content || '', last.attachments || [])) return;
        chat.error = null;
        generate(chat.id, {});
      } }, 'Try again') : null));
  }
  const wasStick = view.stick, savedTop = view.scroller.scrollTop;
  clear(view.list, nodes);
  if (gen) paintStream(gen);
  updateComposer();
  if (wasStick && view.stick) keepBottom();
  else view.scroller.scrollTop = savedTop;
}

function syncBusy(chat) {
  const was = S.busyElsewhere.has(chat.id);
  const now = !!chat.generating && !gens.has(chat.id);
  if (was === now) return;
  if (now) S.busyElsewhere.add(chat.id); else S.busyElsewhere.delete(chat.id);
  const { messages, generating, error, ...row } = chat;
  const listed = chatById(chat.id);
  if (listed) Object.assign(listed, row);
  ui.renderSidebar();
}

async function reload(id) {
  if (!view || view.id !== id || gens.has(id)) return;
  try {
    const { chat } = await api('GET', `/api/chats/${id}`);
    if (!view || view.id !== id || gens.has(id)) return;
    chat.error = S.chat ? S.chat.error : null;
    if (S.chat && S.chat.id === id) { chat.overrides = S.chat.overrides; chat.memory = S.chat.memory; } // the open panel edits these objects
    S.chat = chat;
    syncBusy(chat);
    renderMessages();
    keepBottom();
  } catch { /* try again on next interaction */ }
}

function thinkingEl(text, open) {
  return h('details.thinking', { open }, h('summary', 'Thinking'), h('div.thinking-text', text));
}

function fileChip(a, onRemove) {
  if (a.pending) {
    return h('span.chip', h('span.chip-main', icon(a.kind === 'image' ? 'image' : 'file', 15), h('span.chip-name', a.name),
      h('span.chip-meta', a.kind === 'image' ? 'preparing…' : 'reading the PDF…'), h('span.dots', h('i'), h('i'), h('i'))));
  }
  if (a.kind === 'image') {
    return h('span.chip.img',
      h('button.chip-main', { type: 'button', title: 'Show the picture', onclick: () => openModal({
        title: a.name, wide: true, body: h('img.picture', { src: fileUrl(a.file), alt: a.name }), actions: [{ label: 'Close' }] }) },
      h('img', { src: fileUrl(a.file), alt: '', loading: 'lazy' }), h('span.chip-name', a.name)),
      onRemove ? h('button.chip-x', { type: 'button', 'aria-label': `Remove ${a.name}`, onclick: onRemove }, icon('x', 14)) : null);
  }
  const tokens = Math.max(1, Math.round((a.content || '').length / 4));
  return h('span.chip',
    h('button.chip-main', { type: 'button', title: 'Show contents', onclick: () => openModal({
      title: a.name, wide: true, body: h('pre.file-preview', a.content), actions: [{ label: 'Close' }] }) },
    icon('file', 15), h('span.chip-name', a.name), h('span.chip-meta', `~${fmtCount(tokens)} tokens`)),
    onRemove ? h('button.chip-x', { type: 'button', 'aria-label': `Remove ${a.name}`, onclick: onRemove }, icon('x', 14)) : null);
}

// [bubbles] With a character, a reply arrives as the messages a person would send: one bubble per paragraph, an
// action on a line of its own (*waves*) as a bubble of its own, a very long paragraph cut at a sentence near its
// middle. Asterisks inside a line (*italic*, an action in the middle of a sentence) never cut anything.
const bubbly = (ent) => !ent.raw && (S.chatHooks || []).some((hk) => hk.bubbles && hk.bubbles(ent));
export function bubbleParts(src) {
  const parts = [];
  let cur = [], fence = false;
  const action = (l) => /^\s*\*[^*\s][^*]*\*\s*$/.test(l);
  const push = () => { const t = cur.join('\n').trim(); if (t) parts.push(t); cur = []; };
  for (const l of String(src || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (!fence && !l.trim()) { push(); continue; }
    if (!fence && action(l)) { push(); cur.push(l); push(); continue; }
    cur.push(l);
  }
  push();
  // inside a paragraph, a new action after a finished sentence ("…today. *She steps closer.* They…") starts a new message
  const cut = [];
  for (const p of parts) {
    if (p.length < 140 || /```|~~~/.test(p)) { cut.push(p); continue; }
    let from = 0;
    for (const mt of p.matchAll(/[.!?…]["”»)]?\s+(?=\*[^*\s])/g)) {
      const at = mt.index + mt[0].length;
      if ((p.slice(0, at).match(/\*/g) || []).length % 2) continue; // inside *…*
      if (at - from >= 40 && p.length - at >= 40) { cut.push(p.slice(from, at).trim()); from = at; }
    }
    cut.push(p.slice(from).trim());
  }
  const out = [];
  for (const p of cut) {
    if (p.length > 360 && !/```|~~~/.test(p) && !/^\s*([-*+] |\d+\.\s|\|)/m.test(p)) {
      let best = -1;
      for (const mt of p.matchAll(/[.!?…]["”»)]?\s+(?=\S)/g)) {
        const at = mt.index + mt[0].length;
        if ((p.slice(0, at).match(/\*/g) || []).length % 2) continue; // inside *…*
        if (best < 0 || Math.abs(at - p.length / 2) < Math.abs(best - p.length / 2)) best = at;
      }
      if (best > 80 && best < p.length - 80) { out.push(p.slice(0, best).trim(), p.slice(best).trim()); continue; }
    }
    out.push(p);
  }
  const merged = []; // a scrap of a few letters goes with the one before; six bubbles at most
  for (const p of out) {
    if (merged.length && ((p.length < 12 && !action(p)) || merged.length >= 6)) merged[merged.length - 1] += `\n\n${p}`;
    else merged.push(p);
  }
  return merged;
}
const partsHtml = (parts) => parts.map((p) => `<div class="bpart">${renderMarkdown(p)}</div>`).join('');

// [projects] at the top of a new chat in a project: what it already knows
const projectInfo = {};
const fileTag = (name) => name.replace(/\.[^.]+$/, '').replace(/[^\w.\-()]+/g, '_').slice(0, 60);

/** The files of a project, for "@": asked once in a while; when they arrive, then() repaints the list. */
function projectFiles(fid, then) {
  const info = projectInfo[fid];
  if (!info || (!info.loading && Date.now() - info.at > 15000)) {
    projectInfo[fid] = { ...(info || {}), loading: true, at: Date.now() };
    api('GET', `/api/x/projects/${fid}`).then((r) => { projectInfo[fid] = { ...r.project, at: Date.now() }; if (then) then(); })
      .catch(() => { projectInfo[fid] = { at: Date.now() }; });
  }
  return ((info && info.files) || []).filter((f) => !f.off);
}

/** Good evening, Alex: what a new chat says, a little different by the hour. */
// The greeting of a new chat: picked from many, by the hour, the day, the season, how long since the last chat and
// whom you are about to talk to. The same one stays while the chat is new (choosing a project does not change it), and
// the last few are not used again soon.
let heroLine = { key: null, text: '' };
function hello(chat, ent) {
  const key = `${chat.id}|${ent && !ent.raw ? ent.id : ''}`;
  if (heroLine.key === key && heroLine.text) return heroLine.text;
  const n = S.me.name, now = new Date(), hr = now.getHours(), wd = now.getDay(), mo = now.getMonth(), dd = now.getDate();
  const last = Math.max(0, ...S.chats.filter((c) => !c.draft).map((c) => c.updated || 0)) * 1000;
  const away = last ? (now - last) / 864e5 : 0;
  const today = S.chats.filter((c) => !c.draft && c.updated && new Date(c.updated * 1000).toDateString() === now.toDateString()).length;
  const P = []; // [weight, text]
  const add = (w, ...xs) => { for (const x of xs) P.push([w, x]); };
  // the hour (each line has the same chance as any other of its kind; the weights say how often a kind comes up)
  if (hr < 5) add(2, `The quiet hours, ${n}`, `Still up, ${n}?`, 'The world is asleep. We are not.', 'Night shift, then', `Just us and the moon, ${n}`,
    'Nothing like 2 a.m. clarity', `Can’t sleep, ${n}?`, 'Late enough to be early', 'The owls are proud of you', 'Somewhere it’s a sensible hour',
    'Midnight thoughts welcome', 'The stars are out, and so are you', 'Night mode: engaged', 'Whispering, so we don’t wake anyone', `Burning the midnight oil, ${n}?`,
    'Best ideas come after midnight. Some of them.', 'Insomnia club, one member', 'The city sleeps, the cursor blinks');
  else if (hr < 8) add(2, `Up with the sun, ${n}`, 'Early bird mode', `First light, ${n}`, 'Before the world wakes up', `An early start, ${n}`,
    'The day is still quiet', 'Sunrise and a blank page', `Rise and think, ${n}`, 'Earlier than the emails', 'Dawn patrol', 'The kettle’s on, presumably',
    'A head start on the day', 'Fresh air, fresh mind');
  else if (hr < 12) add(2, `Good morning, ${n}`, `Morning, ${n}. Coffee first?`, 'A fresh morning, a fresh page', `What’s on today, ${n}?`,
    'Mornings are for big ideas', `Morning, ${n}`, 'Let’s make the morning count', 'Second coffee territory', 'The day is wide open', `Ready when you are, ${n}`,
    'Bright and early-ish', 'What’s first on the list?', 'Plenty of morning left', 'Clear head, clear morning', `Good to see you, ${n}`);
  else if (hr < 14) add(2, `Lunchtime thoughts, ${n}?`, 'Midday, mid-idea', `Good afternoon, ${n}`, 'Half the day done', 'A quick one before lunch?',
    'Lunch break brainstorm', 'Sun at its highest', 'Noon, and counting', 'Fuel for the afternoon');
  else if (hr < 18) add(2, `Good afternoon, ${n}`, `What are we on, ${n}?`, 'The long stretch of the afternoon', `Afternoon, ${n}`, 'Tea and a good question?',
    'Post-lunch focus, let’s go', 'The afternoon is young', 'Time for a second wind', 'Deep work hours', 'Let’s untangle something',
    'A good hour to finish things', 'Golden afternoon light', 'Still plenty of day');
  else if (hr < 22) add(2, `Good evening, ${n}`, `Evening, ${n}`, 'The day winds down', `How did today go, ${n}?`, 'Golden hour thoughts',
    'Something to think over tonight?', 'Dinner, then ideas', 'Evening shift, quieter now', 'The lamps are on', 'Unwinding, or one last push?',
    'A calm evening question?', 'Sunset mode', `Buonasera, ${n}`, 'Time to think slowly');
  else add(2, `Late again, ${n}?`, 'The night is young', `One more thing before bed, ${n}?`, 'Lights low, mind awake', `Good night-ish, ${n}`,
    'Last thoughts of the day', 'Before the day closes', 'Tomorrow can wait a minute', 'The quiet end of the day', 'Night owl hours begin');
  // the day of the week
  if (wd === 1) add(1.5, `New week, ${n}`, 'Monday, fresh start', 'Monday: let’s be gentle with it', 'A whole week ahead');
  if (wd === 2) add(1, 'Tuesday, finding the rhythm');
  if (wd === 3) add(1, 'Halfway through the week', 'Wednesday, hump day');
  if (wd === 4) add(1, 'Thursday: almost there', 'One more push before Friday');
  if (wd === 5) add(1.5, `Friday at last, ${n}`, 'Nearly the weekend', 'Friday energy', 'Wrap up the week?');
  if (wd === 0 || wd === 6) add(1.5, `A slow ${wd === 0 ? 'Sunday' : 'Saturday'}, ${n}?`, 'Weekend mode', 'No rush today', 'A lazy-day question?',
    'Weekend projects are the best projects', `Happy ${wd === 0 ? 'Sunday' : 'Saturday'}, ${n}`);
  // the season, the month, the days that are something
  const season = [11, 0, 1].includes(mo) ? 'winter' : mo < 5 ? 'spring' : mo < 8 ? 'summer' : 'autumn';
  add(1, ...{ winter: ['Cold outside, warm in here', 'A blanket and a good question', 'Winter light, short days, long thoughts'],
    spring: ['Spring is in the air', 'Everything’s growing, ideas included', 'Windows open, mind open'],
    summer: ['Long summer days', 'Too hot to think? Let’s try anyway', 'Summer evenings last forever'],
    autumn: ['Autumn, the thinking season', 'Leaves falling, ideas landing', 'Tea weather'] }[season]);
  if (mo === 11 && dd >= 20 && dd <= 26) add(6, `Merry Christmas, ${n}`, 'Happy holidays', 'Festive thoughts?');
  if ((mo === 11 && dd === 31) || (mo === 0 && dd === 1)) add(8, `Happy new year, ${n}`, 'A brand new year');
  if (mo === 0 && dd > 1 && dd <= 7) add(3, 'A new year, still shiny');
  if (mo === 9 && dd === 31) add(6, 'Spooky hours', 'Trick or treat?');
  if (mo === 2 && dd === 14) add(6, 'Happy π day');
  if (mo === 4 && dd === 4) add(6, 'May the fourth be with you');
  if (mo === 1 && dd === 14) add(4, 'Love is in the air (and in the tokens)');
  if (wd === 5 && dd === 13) add(5, 'Friday the 13th. Nothing to fear here.');
  if ((mo === 5 && dd === 21) || (mo === 11 && dd === 21)) add(5, mo === 5 ? 'The longest day of the year' : 'The longest night of the year');
  if (mo === 7 && dd >= 10 && dd <= 13) add(4, 'Perseids tonight: look up');
  // you, lately
  if (away > 3) add(6, `Welcome back, ${n}`, `Long time no see, ${n}`, `It’s been a while, ${n}`, 'Missed you around here');
  if (today >= 4) add(3, `Busy day, ${n}`, 'On a roll today', `Chat number ${today + 1}, ${n}`, 'Another one? Let’s go');
  if (!today && hr >= 5 && hr < 13) add(2, `First chat of the day, ${n}`, 'The first question of the day');
  // whom you are about to talk to
  if (ent && !ent.raw) add(4, `${ent.name} is here`, `${ent.name} is listening`, `Say hi to ${ent.name}`, `${ent.name} has been waiting`, `${ent.name}, ready when you are`);
  else {
    add(1.2, 'Ask me anything', 'Where shall we start?', 'A blank page', 'What’s on your mind?', 'Think out loud', 'Curious about something?',
      'Let’s figure it out', 'Start anywhere', 'Every big thing starts small', 'Questions welcome, half-formed ones too', 'What are we making today?',
      'Ideas in, clarity out', 'Got a puzzle?', 'Let’s think it through', 'Ready, set, ask', 'Explain it to me like I’m five',
      'Run it by me', 'What’s the problem worth solving?', 'Tell me everything', 'Small steps, big ideas', 'Make something today',
      'Let’s write something good', 'Rubber duck at your service', 'Plot twist: you already know the answer', 'Thinking is better together',
      'Private, local, all yours', 'No cloud, just us', 'Your machine, your thoughts', 'Ask the strange question', 'Nothing is too small to ask',
      'Let’s get unstuck', 'Draft, then polish', 'First thoughts welcome', 'Bring the messy version', 'Somewhere to start',
      'Untangle a thought', 'One question at a time', 'Shall we begin?', 'The page is yours', 'Here, whenever you need');
    add(0.8, 'Signal, meet noise', 'Compiling thoughts…', 'Loading curiosity', 'The cursor is patient', 'Zero clouds, many ideas',
      'Running on your own silicon', 'Fully offline, fully yours', 'Somewhere between a question and an answer', 'What would future you ask?',
      'Look up: the universe is mostly questions', 'Stardust with a keyboard', 'Light from old stars, questions from new minds',
      'Entropy rises, so does curiosity', 'Small model, big ideas', 'A few billion parameters, at your service', 'Llamas don’t judge');
  }
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem('hello.recent') || '[]'); } catch { recent = []; }
  const pool = P.filter(([, t]) => !recent.includes(t));
  const use = pool.length ? pool : P;
  let r = Math.random() * use.reduce((x, [w]) => x + w, 0), text = use[0][1];
  for (const [w, t] of use) { r -= w; if (r <= 0) { text = t; break; } }
  try { localStorage.setItem('hello.recent', JSON.stringify([text, ...recent].slice(0, 40))); } catch { /* fine */ }
  heroLine = { key, text };
  return text;
}
const hasToday = () => (S.extras || []).some((x) => x.id === 'today') && !toolHidden('today');
let todoCache = null; // { at, n }: the open tasks of Today, asked at most every 20 s
/** Next to the date of a new chat: how many tasks are left today, a link to Today. */
function todoHint() {
  if (!hasToday()) return null;
  const link = h('a.hero-todo', { href: '#/x/today', title: 'Open Today' });
  const el = h('span.hero-todo-wrap', { hidden: true }, h('span.hero-sep', '·'), link); // the dot stays out of the link
  const show = (n) => { if (n) { link.textContent = `${n} to do`; el.hidden = false; } };
  if (typeof S.todayOpen === 'number') show(S.todayOpen);
  else if (todoCache && Date.now() - todoCache.at < 20000) show(todoCache.n);
  else {
    api('GET', '/api/x/today').then((d) => {
      const n = (d.tasks || []).filter((t) => t.list === 'today' && !t.done).length;
      todoCache = { at: Date.now(), n };
      S.todayOpen = n;
      show(n);
    }).catch(() => {});
  }
  return el;
}
const todayLine = () => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

/** A plain model's name without the account it comes from: huihui_ai/gemma-4-abliterated:E2B-qat -> gemma-4-abliterated:E2B-qat. */
const shortName = (ent) => (ent.raw ? ent.name.replace(/^.*\//, '') : ent.name);

function projectBanner(fid) {
  const f = folderById(fid);
  if (!f) return null;
  const on = (S.extras || []).some((x) => x.id === 'projects');
  const info = projectInfo[fid];
  if (on && (!info || (!info.loading && Date.now() - info.at > 15000))) { // asked again after a while: you may have added a file
    projectInfo[fid] = { ...(info || {}), loading: !info, at: Date.now() };
    api('GET', `/api/x/projects/${fid}`).then((r) => { projectInfo[fid] = { ...r.project, at: Date.now() }; renderMessages(); }).catch(() => { projectInfo[fid] = { at: Date.now() }; });
  }
  const p = info && !info.loading ? info : null;
  const knows = p ? [p.instructions && p.instructions.trim() ? 'its instructions' : null, p.files && p.files.length ? `${p.files.length} ${p.files.length === 1 ? 'file' : 'files'}` : null].filter(Boolean) : [];
  const files = p && p.files ? p.files.filter((x) => !x.off) : [];
  const only = (name) => { // "@notes …": this message looks in that file only
    if (!view) return;
    const tag = `@${name.replace(/\.[^.]+$/, '').replace(/[^\w.\-()]+/g, '_').slice(0, 40)} `;
    view.ta.value = view.ta.value.startsWith('@') ? view.ta.value.replace(/^@\S+\s*/, tag) : tag + view.ta.value;
    view.ta.dispatchEvent(new Event('input'));
    view.ta.focus();
  };
  return h('div.project-banner',
    h('span.project-banner-ic', f.emoji ? h('span', f.emoji) : icon('book', 20)),
    h('div', h('b', f.name),
      h('span', knows.length ? `This chat knows the project: ${knows.join(' and ')}.` : p && p.about ? p.about : 'A chat in this project.'),
      files.length > 1 ? h('div.project-files', h('small', 'Ask about one file only:'),
        files.map((x) => h('button.project-file', { type: 'button', title: `Your message looks only in ${x.name}`, onclick: () => only(x.name) }, icon('file', 12), x.name))) : null),
    on ? h('a.btn.small.ghost', { href: `#/x/projects?f=${fid}` }, 'Open') : null);
}

function messageEl(m, ent, locked, index) {
  const user = m.role === 'user';
  const sp = user ? { thinking: '', content: m.content } : splitThinking(m.content);
  const thinking = m.thinking || sp.thinking;
  const body = h('div.msg-body');
  const face = user ? null : m.preview || S.chat.draft ? avatar(ent, 32)
    : h('button.avatar-btn.msg-avatar', { type: 'button', title: `${ent.name}: profile`, 'aria-label': `${ent.name}: profile`, onclick: () => togglePanel(true, 'profile') }, avatar(ent, 32));
  const el = h('article.msg', { class: user ? 'user' : 'assistant', 'data-id': m.id }, face, body);
  if (!user) body.append(h('div.msg-name', ent.name));
  const photos = (m.attachments || []).filter((a) => a.picture);
  const files = (m.attachments || []).filter((a) => !a.picture);
  if (files.length) body.append(h('div.chips', files.map((a) => fileChip(a))));
  for (const a of photos) {
    const src = hookPictureUrl(a.picture.album, a.picture.file);
    body.append(h('button.photo', { type: 'button', title: 'Show it larger', onclick: () => openModal({ title: 'Photo', wide: true, body: h('img.picture', { src, alt: '' }), actions: [{ label: 'Close' }] }) },
      h('img', { src, alt: 'A photo', loading: 'lazy', onload: () => keepBottom() })));
  }
  if (thinking) body.append(thinkingEl(thinking, false));
  // the "*sends a photo: …*" line is for the model only: under a photo you see just the words
  const words = photos.length ? sp.content.replace(/^\s*\*sends a photo[^*\n]*\*\s*/i, '') : sp.content;
  const parts = !user && bubbly(ent); // [bubbles]
  const textEl = words.trim() ? h('div.msg-text.md', { class: parts ? 'parts' : '', html: parts ? partsHtml(bubbleParts(words)) : renderMarkdown(words) }) : null;
  if (textEl) body.append(textEl);
  if (m.preview) return el; // the opening line of a chat that has not started yet

  const act = (name, label, fn) => h('button.msg-act', { type: 'button', title: label, 'aria-label': label, disabled: locked || m.pending, onclick: fn }, icon(name, 16));
  const all = S.chat.messages;
  const canRegen = !user && index > 0 && all.slice(0, index).some((x) => x.role === 'user');
  const isLast = index === all.length - 1;
  const srcs = (!user && m.meta && m.meta.sources && m.meta.sources.length) ? m.meta.sources : null;
  const chipEls = [];
  if (textEl && srcs) linkCitations(textEl, srcs, S.chat.folder_id, chipEls);
  const doubtCtx = { canRoad: isLast && !locked && !m.pending && !user, road: (cut, tok) => takeRoad(m, cut, tok), refresh: () => renderMessages() }; // [doubt]
  if (textEl && !user) paintDoubt(textEl, m, doubtCtx); // [doubt]
  const canContinue = !user && isLast && sp.content.trim();
  const foot = h('div.msg-foot',
    h('div.msg-actions',
      h('button.msg-act', { type: 'button', title: 'Copy', 'aria-label': 'Copy', onclick: async (e) => {
        const b = e.currentTarget;
        if (await copyText(sp.content)) { clear(b, icon('check', 16)); setTimeout(() => clear(b, icon('copy', 16)), 1200); }
      } }, icon('copy', 16)),
      act('edit', 'Edit', () => startEdit(m, el, body)),
      canRegen ? act('refresh', 'Regenerate', () => regenerate(m)) : null,
      canContinue ? act('forward', 'Continue', () => continueReply(m)) : null,
      !user && canSpeak() && sp.content.trim() ? h('button.msg-act.speak-act', { type: 'button', title: 'Read aloud', 'aria-label': 'Read aloud', onpointerenter: warmVoice, onclick: (e) => speak(sp.content, e.currentTarget) }, icon('volume', 16)) : null, // [voice]
      act('more', 'More', (e) => openMenu(e.currentTarget, [
        { label: 'Fork: new chat from here', icon: 'fork', onClick: () => forkFrom(m) },
        user ? null : doubtItem(m, S.chat, doubtCtx), // [doubt]
        'sep',
        { label: 'Delete message', icon: 'trash', danger: true, onClick: () => deleteMessage(m) },
      ]))),
    !user && m.versions > 1 && isLast ? versionsEl(m, locked) : null,
    !user && trainingOf(S.chat) && !S.chat.draft && !m.pending && !locked ? judgeEl(m, (msg) => { replaceMessage(S.chat, msg); renderMessages(); }) : null,
    user ? null : statsEl(m.meta, m));
  if (srcs) { // [projects] the passages of the project's files it was given
    const cited = textEl ? new Set([...textEl.querySelectorAll('.cite-ref')].map((b) => Number(b.dataset.idx))) : new Set();
    const setCiteHl = (idx, on) => {
      if (!textEl) return;
      for (const b of textEl.querySelectorAll(`.cite-ref[data-idx="${idx}"]`)) b.classList.toggle('hl', on);
    };
    const srcRow = h('div.msg-sources', h('span.msg-sources-label', icon('book', 13), 'Sources'));
    const hiddenChips = [];
    srcs.forEach((x, i) => {
      const uncited = cited.size > 0 && !cited.has(i);
      const hide = srcs.length > 3 && i >= 3;
      const chip = h('button.src-chip', { type: 'button', class: uncited ? 'uncited' : '', hidden: hide,
        title: [x.file, x.section, x.page ? `p. ${x.page}` : ''].filter(Boolean).join(' · '),
        onclick: () => openSourceModal(x, i + 1, S.chat.folder_id),
        onpointerenter: () => setCiteHl(i, true), onpointerleave: () => setCiteHl(i, false) },
      h('span.src-num', String(i + 1)),
      h('b', x.file), x.page ? h('span', `p.${x.page}`) : (x.section ? h('span', x.section.split(' › ').pop()) : null));
      chipEls.push(chip);
      if (hide) hiddenChips.push(chip);
      srcRow.append(chip);
    });
    if (hiddenChips.length) {
      const moreBtn = h('button.src-chip.src-more', {
        type: 'button',
        title: `Show ${hiddenChips.length} more sources`,
        onclick: () => {
          for (const c of hiddenChips) c.hidden = false;
          moreBtn.remove();
        },
      }, `+${hiddenChips.length}`);
      srcRow.append(moreBtn);
    }
    body.append(srcRow);
  }
  if (m.meta && m.meta.sheet && m.meta.sheet.length) {
    body.append(h('div.sheet-changes', m.meta.sheet.map((c) => h('span', h('b', c.name), ` ${c.from || '–'} → ${c.to}`))));
  }
  if (!user && m.meta && m.meta.tools && m.meta.tools.length) {
    body.append(h('details.msg-tools',
      h('summary', icon('bolt', 13), h('span', `Used ${m.meta.tools.length} tool${m.meta.tools.length === 1 ? '' : 's'}: ${toolSummaryText(m.meta.tools)}`)),
      h('div.msg-tools-list', m.meta.tools.map((t) => h('div.msg-tool-row',
        h('b', `${t.name}(${toolArgPreview(t.args)})`),
        h('span', '→'),
        h('span.msg-tool-res', String(t.result || '')),
        t.ms != null ? h('span.msg-tool-ms', `${t.ms} ms`) : null)))));
  }
  if (!user && m.meta && m.meta.auto) {
    const au = m.meta.auto;
    const modeLbl = { auto: 'Auto', fast: 'Fast', strong: 'Deep', private: 'Deep', cloud: 'Cloud', deep: 'Cloud' }[au.mode] || 'Fast';
    body.append(h('div.msg-auto',
      h('span.msg-auto-pill', { title: au.reason || 'Mode' }, icon('spark', 12), `${modeLbl} · ${au.label || modelName(au.model)}`),
      au.low_confidence && au.suggested_cloud && isLast && !locked ? h('button.btn.small.ghost', {
        type: 'button',
        onclick: () => regenerate(m, { model: au.suggested_cloud }),
      }, `Ask ${modelName(au.suggested_cloud)} (Shielded)`) : null));
  }
  if (!user && m.meta && m.meta.shield && m.meta.shield.count > 0) {
    const sh = m.meta.shield;
    body.append(h('div.msg-shield',
      h('button.msg-shield-pill', { type: 'button', title: 'Inspect what Privacy Shield redacted before sending to the cloud', onclick: async () => {
        try {
          const ev = await api('GET', `/api/x/shield/events/${encodeURIComponent(sh.event_id)}`);
          openModal({ title: 'Privacy Shield · What left your PC', wide: true,
            body: h('div.sh-modal',
              h('p.hint', `${ev.count} sensitive item${ev.count === 1 ? '' : 's'} replaced locally before calling ${ev.provider} (${ev.model}), then restored in real time.`),
              h('div.sh-split',
                h('div.sh-pane', h('h4', 'Stayed on this PC'), h('pre.sh-pre', ev.local_preview || '')),
                h('div.sh-pane', h('h4', 'Sent to cloud'), h('pre.sh-pre', ev.outbound_preview || ''))),
              ev.mappings && ev.mappings.length ? h('div.sh-maps', ev.mappings.map((x) => h('span.tag', `${x.tag} ← ${x.kind}`))) : null),
            actions: [{ label: 'Close', kind: 'primary', submit: true }] });
        } catch {
          const kinds = Object.entries(sh.kinds || {}).map(([k, n]) => `${n} ${k}`).join(', ');
          openModal({ title: 'Privacy Shield',
            body: h('p.modal-text', `${sh.count} sensitive item${sh.count === 1 ? '' : 's'} redacted locally (${kinds || 'protected'}) before sending to the cloud. Detailed in-memory preview is cleared when the server restarts.`),
            actions: [{ label: 'Close', kind: 'primary', submit: true }] });
        }
      } }, icon('shield', 12), `Shielded · ${sh.count} redacted`)));
  }
  body.append(foot);
  el.addEventListener('contextmenu', (e) => { // a right click on a message: what its buttons do, and a little more
    if (e.shiftKey || locked || m.pending || el.classList.contains('editing') || e.target.closest('a[href], img, input, textarea')) return;
    if (String(window.getSelection() || '').trim()) return; // some text selected: the browser's menu, to copy it
    const code = e.target.closest('pre');
    const speakBtn = el.querySelector('.speak-act');
    menuAt(e, [
      code ? { label: 'Copy the code', icon: 'code', onClick: () => copyText((code.querySelector('code') || code).innerText).then((ok) => ok && toast('Code copied.')) } : null,
      { label: 'Copy', icon: 'copy', onClick: () => copyText(sp.content).then((ok) => ok && toast('Copied.')) },
      { label: 'Quote in my reply', icon: 'reply', onClick: () => quoteIn(sp.content) },
      { label: 'Edit', icon: 'edit', onClick: () => startEdit(m, el, body) },
      canRegen ? { label: 'Regenerate', icon: 'refresh', onClick: () => regenerate(m) } : null,
      canContinue ? { label: 'Continue', icon: 'forward', onClick: () => continueReply(m) } : null,
      speakBtn ? { label: 'Read aloud', icon: 'volume', onClick: () => speakBtn.click() } : null,
      'sep',
      { label: 'Fork: new chat from here', icon: 'fork', onClick: () => forkFrom(m) },
      user ? null : doubtItem(m, S.chat, doubtCtx), // [doubt]
      'sep',
      { label: 'Delete message', icon: 'trash', danger: true, onClick: () => deleteMessage(m) },
    ]);
  });
  return el;
}

/** [projects] Open a cited passage in a readable modal with matched terms highlighted. */
function openSourceModal(x, num, folderId) {
  const markTerms = (text, terms) => {
    const ws = (terms || []).filter((w) => w && w.length >= 3);
    if (!ws.length) return text;
    const re = new RegExp(`(${ws.map((w) => w.slice(0, Math.max(4, Math.min(w.length, 7))).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[\\p{L}\\p{N}]*`, 'giu');
    const out = [];
    let last = 0;
    for (const mt of text.matchAll(re)) {
      out.push(text.slice(last, mt.index), h('mark', mt[0]));
      last = mt.index + mt[0].length;
    }
    out.push(text.slice(last));
    return out;
  };
  const hasProjects = (S.extras || []).some((e) => e.id === 'projects');
  openModal({
    title: [x.file, x.section, x.page ? `p. ${x.page}` : ''].filter(Boolean).join(' · '),
    wide: true,
    body: h('div.src-modal',
      h('div.src-modal-meta',
        num ? h('span.src-num', String(num)) : null,
        x.score != null ? h('span.tag', `${Math.round(x.score * 100)}% match`) : null,
        x.also && x.also.length ? h('span.hint', `Also in ${x.also.join(', ')}`) : null),
      h('div.src-passage', markTerms(x.text || '', x.terms))),
    actions: [
      folderId && hasProjects ? { label: 'Open project', onClick: (close) => { close(); go(`#/x/projects?f=${folderId}`); } } : null,
      { label: 'Close', kind: 'primary', submit: true },
    ].filter(Boolean),
  });
}

/** [projects] Turn inline [1], [2], [1, 3] markers in a reply into clickable citation buttons linked to sources. */
function linkCitations(textEl, sources, folderId, chipEls) {
  const walk = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.includes('[')) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p || p.closest('pre, code, a, button, .math, script, style')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
  const re = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
  for (const node of nodes) {
    const s = node.nodeValue;
    let last = 0, changed = false;
    const frag = document.createDocumentFragment();
    for (const mt of s.matchAll(re)) {
      const nums = mt[1].split(',').map((k) => Number(k.trim())).filter((n) => Number.isInteger(n));
      if (!nums.length || nums.some((n) => n < 1 || n > sources.length)) continue;
      changed = true;
      if (mt.index > last) frag.append(s.slice(last, mt.index));
      nums.forEach((n, k) => {
        if (k > 0) frag.append(' ');
        const idx = n - 1;
        const btn = h('button.cite-ref', { type: 'button', 'data-idx': String(idx),
          title: [sources[idx].file, sources[idx].section, sources[idx].page ? `p. ${sources[idx].page}` : ''].filter(Boolean).join(' · '),
          onclick: (e) => { e.stopPropagation(); openSourceModal(sources[idx], n, folderId); },
          onpointerenter: () => { if (chipEls[idx]) chipEls[idx].classList.add('hl'); },
          onpointerleave: () => { if (chipEls[idx]) chipEls[idx].classList.remove('hl'); } }, String(n));
        frag.append(btn);
      });
      last = mt.index + mt[0].length;
    }
    if (!changed) continue;
    if (last < s.length) frag.append(s.slice(last));
    node.replaceWith(frag);
  }
}

/** The words of a message, as a quote at the start of the box you write in. */
function quoteIn(text) {
  if (!view || !view.ta) return;
  const q = text.trim().split('\n').slice(0, 12).map((l) => `> ${l}`).join('\n');
  view.ta.value = `${q}\n\n${view.ta.value}`.replace(/\n{3,}$/, '\n\n');
  view.autosize();
  view.ta.focus();
  view.ta.setSelectionRange(view.ta.value.length, view.ta.value.length);
}

/** ‹ 2/3 › under a reply that was written more than once. */
function versionsEl(m, locked) {
  // the arrows stay under the pointer: a longer or shorter version moves the page, not them
  const show = async (n, btn) => {
    const was = btn.getBoundingClientRect().top;
    try {
      const r = await api('PATCH', `/api/messages/${m.id}`, { version: n });
      replaceMessage(S.chat, r.message);
      renderMessages();
      const now = view && view.list.querySelector(`.msg[data-id="${m.id}"] .versions`);
      if (now) view.scroller.scrollTop += now.getBoundingClientRect().top - was;
    } catch (e) { showError(e); }
  };
  const arrow = (ic, label, n) => h('button.msg-act', { type: 'button', title: label, 'aria-label': label,
    disabled: locked || n < 0 || n >= m.versions, onclick: (e) => show(n, e.currentTarget) }, icon(ic, 15));
  return h('div.versions', arrow('left', 'Previous version', m.version - 1),
    h('span', { title: 'Versions of this reply' }, `${m.version + 1}/${m.versions}`), arrow('right', 'Next version', m.version + 1));
}

function statsEl(meta, m) {
  if (!meta) return null;
  const cut = meta.done_reason === 'length'
    ? h('span.warn', m && !splitThinking(m.content).content.trim() && m.thinking
      ? 'Ran out of room while thinking: raise the reply length limit, or switch thinking off'
      : 'Cut off at the reply length limit')
    : null;
  if (!settings().showStats) return cut ? h('div.msg-stats', cut) : null; // a cut reply is always said
  const bits = [];
  if (meta.once && meta.once.temperature != null) bits.push(h('span', `temperature ${meta.once.temperature}`));
  if (meta.stopped) bits.push(h('span', 'Stopped'));
  if (cut) bits.push(cut);
  if (meta.eval_count && meta.eval_duration) {
    const tps = meta.eval_count / (meta.eval_duration / 1e9);
    bits.push(h('span', `${tps >= 10 ? Math.round(tps) : tps.toFixed(1)} tokens/s`));
  }
  if (meta.eval_count) bits.push(h('span', `${fmtCount(meta.eval_count)} tokens`));
  if (meta.prompt_eval_duration && meta.prompt_eval_count) {
    // how long the model spent reading before the first word: short when Ollama could reuse what it had read
    bits.push(h('span', { title: 'Tokens the model had to read before answering, and how long that took' },
      `read ${fmtCount(meta.prompt_eval_count)} in ${(meta.prompt_eval_duration / 1e9).toFixed(1)} s`));
  }
  if (meta.load_duration > 5e8) bits.push(h('span', { title: 'Ollama had to load the model into memory first' }, `loaded in ${(meta.load_duration / 1e9).toFixed(1)} s`));
  return bits.length ? h('div.msg-stats', bits) : null;
}

function streamEl(ent, gen) {
  const body = h('div.msg-body',
    h('div.msg-name', ent.name),
    gen && gen.photo ? h('div.photo', h('img', { src: hookPictureUrl(gen.photo.album, gen.photo.file), alt: 'A photo', onload: () => keepBottom() })) : null,
    h('div.msg-tool-live', { hidden: true }),
    h('details.thinking', { hidden: true }, h('summary', 'Thinking'), h('div.thinking-text')),
    h('div.msg-text.md'),
    h('span.dots', { 'aria-label': 'Writing' }, h('i'), h('i'), h('i')));
  return h('article.msg.assistant.streaming', avatar(ent, 32), body);
}

function paintStream(gen) {
  gen.timer = null;
  if (!view || view.id !== gen.chatId || !view.streamEl) return;
  const sp = splitThinking(gen.base + gen.text);
  const thinking = gen.thinking || sp.thinking;
  const el = view.streamEl;
  const tbox = el.querySelector('.msg-tool-live');
  if (tbox) {
    const tl = gen.tools || [];
    tbox.hidden = !tl.length;
    if (tl.length) clear(tbox, tl.map((t) => h(`span.msg-tool-pill${t.status === 'done' ? '.ok' : ''}`, icon('bolt', 11), t.status === 'done' ? `${t.name} (${t.ms} ms)` : `${t.name}…`)));
  }
  const det = el.querySelector('.thinking');
  if (thinking) {
    if (det.hidden) { det.hidden = false; det.open = !gen.cont; }
    det.querySelector('.thinking-text').textContent = thinking;
    if (sp.content && !gen.closedThinking) { det.open = false; gen.closedThinking = true; }
  }
  const shown = gen.photo ? sp.content.replace(/^\s*\*sends a photo[^*\n]*\*\s*/i, '') : sp.content;
  if (view.section.classList.contains('bubbles')) { // [bubbles] like a person: a bubble shows once it is written, the dots meanwhile
    const done = bubbleParts(shown).slice(0, -1);
    if (done.length !== gen.partsShown) {
      gen.partsShown = done.length;
      const box = el.querySelector('.msg-text');
      box.classList.add('parts');
      box.innerHTML = partsHtml(done);
    }
  } else if (shown.trim()) renderStreaming(el.querySelector('.msg-text'), shown);
  keepBottom();
}

/** Ollama reports only the tokens it had to read anew; the server's rough estimate covers the rest. */
const ctxUsed = (meta) => Math.max(meta.prompt_eval_count || 0, meta.prompt_est || 0) + (meta.eval_count || 0);

function updateComposer() {
  if (!view) return;
  const b = busy();
  clear(view.sendBtn, icon(b ? 'stop' : 'send', 18));
  view.sendBtn.title = b ? 'Stop writing' : 'Send';
  view.sendBtn.setAttribute('aria-label', b ? 'Stop writing' : 'Send');
  view.sendBtn.classList.toggle('stop', !!b);
  // context meter, from the most recent reply
  let text = '', warn = false, full = false, curCtx = 0;
  if (settings().showStats && S.chat) {
    const last = [...S.chat.messages].reverse().find((m) => m.role === 'assistant' && m.meta && m.meta.prompt_eval_count);
    if (last) {
      const used = ctxUsed(last.meta);
      curCtx = ((S.chat.overrides || {}).params || {}).num_ctx || last.meta.num_ctx || 0;
      if (curCtx) {
        warn = full = used / curCtx > 0.85;
        text = `${fmtCount(used)} of ${fmtCount(curCtx)} context tokens used`
          + (warn ? '. The oldest messages will soon fall out of the model’s view.' : '');
      } else text = `${fmtCount(used)} context tokens used`;
    }
  }
  const d = S.drafts[view.id];
  if (d && d.files.length && S.chat) {
    const ent = chatEntity(S.chat);
    const ctx = ((S.chat.overrides || {}).params || {}).num_ctx || (ent.params || {}).num_ctx || null;
    const pending = Math.round(d.files.reduce((n, f) => n + (f.content || '').length, 0) / 4);
    const inUse = [...S.chat.messages].reverse().find((m) => m.role === 'assistant' && m.meta && m.meta.prompt_eval_count);
    const used = inUse ? ctxUsed(inUse.meta) : 0;
    if (ctx && pending + used > ctx * 0.9) {
      warn = true; full = false;
      text = `These attachments are about ${fmtCount(pending)} tokens${used ? ` and the chat already uses ${fmtCount(used)}` : ''}, but the context holds ${fmtCount(ctx)}. The model will miss part of it: raise Context size in this chat’s settings, or attach less.`;
    } else if (!ctx && pending > 3500) {
      warn = true;
      text = `These attachments are about ${fmtCount(pending)} tokens. Ollama’s usual context is about 4,000 unless one is set: choose a Context size in this chat’s settings so the model can read all of it.`;
    }
  }
  const nextCtx = full && S.chat && !S.chat.draft && curCtx && curCtx < 8192 ? (curCtx < 4096 ? 4096 : 8192) : 0;
  const raiseBtn = nextCtx ? [' ', h('button.link-btn', {
    type: 'button',
    onclick: async () => {
      const ov = (S.chat.overrides = S.chat.overrides || {});
      ov.params = { ...(ov.params || {}), num_ctx: nextCtx };
      try {
        const r = await api('PATCH', `/api/chats/${S.chat.id}`, { overrides: ov });
        const row = chatById(S.chat.id);
        if (row) row.overrides = r.chat.overrides;
        updateComposer();
        toast(`Context size raised to ${nextCtx / 1024}k for this chat`);
      } catch (e) { showError(e); }
    },
  }, `Raise to ${nextCtx / 1024}k`)] : null;
  clear(view.note, text, raiseBtn);
  view.note.classList.toggle('warn', !!warn);
}

// ---------------------------------------------------------------- attachments
async function addFiles(files) {
  if (!view || !files.length) return;
  const id = view.id;
  const d = draft(id);
  const redraw = () => { if (view && (view.id === id || S.drafts[view.id] === d)) renderChips(); };
  for (const f of files) {
    if (d.files.length >= 8) { toast('Up to 8 files per message.', 'error'); break; }
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
      if (f.size > 60 * 1024 * 1024) { toast(`${f.name} is larger than 60 MB.`, 'error'); continue; }
      const chip = { name: f.name, content: '', size: 0, pending: true };
      d.files.push(chip);
      redraw();
      try {
        const r = await api('POST', '/api/convert/pdf', f);
        Object.assign(chip, { content: r.content, size: r.content.length, pending: false });
      } catch (e) {
        d.files.splice(d.files.indexOf(chip), 1);
        toast(`${f.name}: ${e.message}`, 'error');
      }
      redraw();
      continue;
    }
    if (/^image\/(png|jpeg|webp)$/.test(f.type)) {
      const chip = { name: f.name, kind: 'image', pending: true };
      d.files.push(chip);
      redraw();
      try {
        chip.file = await uploadImage(f, { max: 1344, square: false, jpeg: true }); // small enough for a vision model, and quick to read
        chip.pending = false;
        checkVision();
      } catch (e) {
        d.files.splice(d.files.indexOf(chip), 1);
        toast(`${f.name}: ${e.message}`, 'error');
      }
      redraw();
      continue;
    }
    const okType = /\.(txt|md|markdown)$/i.test(f.name) || f.type.startsWith('text/');
    if (!okType) { toast(`${f.name}: only text files, PDFs and pictures can be attached.`, 'error'); continue; }
    if (f.size > 1024 * 1024) { toast(`${f.name} is larger than 1 MB (${fmtBytes(f.size)}).`, 'error'); continue; }
    d.files.push({ name: f.name, content: await f.text(), size: f.size });
  }
  redraw();
}

const visionKnown = {};

/** A gentle warning when a picture is attached to a model that cannot see. */
async function checkVision() {
  const model = S.chat ? chatModel(S.chat) : null;
  if (!model || model in visionKnown) return;
  visionKnown[model] = true;
  const c = await modelCaps(model);
  if (c.length && !c.includes('vision')) toast(`${model} cannot see pictures: Ollama lists no “vision” ability for it. It will answer as if nothing was attached.`, 'error');
}

function renderChips() {
  if (!view) return;
  const d = draft(view.id);
  clear(view.chips, d.files.map((a) => fileChip(a, () => { d.files.splice(d.files.indexOf(a), 1); renderChips(); })));
  view.chips.hidden = !d.files.length;
  updateComposer();
}

// ---------------------------------------------------------------- sending
/** The first message turns the draft into a real chat: only now does it get a place in the sidebar. */
/** The first message of a new chat, written now by the model (when its model asks for that). Kept only if the chat starts. */
/** Under the opening of a new chat: ask the model to rewrite it (or to write one), with a few words on what to change. */
function openingTools(chat, current) {
  const op = chat.opening;
  if (op && op.writing) {
    return h('div.opening-tools', h('span.dots', { 'aria-label': 'Writing' }, h('i'), h('i'), h('i')),
      h('button.link-btn', { type: 'button', onclick: () => { op.ctrl.abort(); chat.opening = op.before || null; renderMessages(); } }, 'Stop'));
  }
  const box = h('div.opening-tools');
  const closed = () => clear(box,
    op && op.error ? h('span.warn-text', op.error) : null,
    h('button.btn.small.ghost', { type: 'button', title: current ? 'Have the model rewrite this opening for this chat' : 'Have the model write the first message', onclick: openAsk },
      icon('feather', 14), current ? 'Rewrite' : 'Let it start'),
    op && op.text ? h('button.link-btn', { type: 'button', title: 'Go back to the usual opening', onclick: () => { chat.opening = null; renderMessages(); } }, 'Undo') : null);
  function openAsk() {
    const input = h('input.field.opening-ask', { type: 'text', maxlength: '300', autocomplete: 'off',
      placeholder: current ? 'What should change? Empty for a different one' : 'What kind of opening? Empty to let it choose' });
    const go = () => writeOpening(chat, input.value.trim(), current);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closed(); }
    });
    clear(box, input, h('button.btn.small', { type: 'button', onclick: go }, 'Write'), h('button.link-btn', { type: 'button', onclick: closed }, 'Cancel'));
    setTimeout(() => input.focus(), 0);
  }
  closed();
  return box;
}

async function writeOpening(chat, hint = '', current = '') {
  const before = chat.opening && !chat.opening.writing ? chat.opening : null;
  if (chat.opening && chat.opening.ctrl) chat.opening.ctrl.abort();
  const op = (chat.opening = { text: '', writing: true, error: null, ctrl: new AbortController(), before });
  const paint = () => { if (S.chat === chat && view && view.id === chat.id) renderMessages(); };
  let timer = null;
  setTimeout(paint, 0);
  try {
    for await (const ev of ndjson(`/api/personas/${chat.persona_id}/opening`, { overrides: chat.overrides, hint, current }, op.ctrl.signal)) {
      if (S.chat !== chat) { op.ctrl.abort(); break; } // you went elsewhere
      if (ev.type === 'delta') { op.text += ev.content || ''; if (!timer) timer = setTimeout(() => { timer = null; paint(); }, 120); }
      else if (ev.type === 'done') { if (ev.text) op.text = ev.text; if (ev.error) op.error = ev.error; }
    }
  } catch (e) { if (e.name !== 'AbortError') op.error = e.message; }
  clearTimeout(timer);
  if (chat.opening !== op) return;
  op.writing = false;
  op.ctrl = null;
  paint();
}

async function materialize(d) {
  const op = d.opening;
  if (op && op.ctrl) op.ctrl.abort(); // you started before it finished: what is written so far stays
  const { chat } = await api('POST', '/api/chats', {
    persona_id: d.persona_id, model: d.persona_id ? undefined : d.model, folder_id: d.temp ? null : d.folder_id, overrides: d.overrides,
    memory: d.memory, temp: !!d.temp, greeting: op && op.text.trim().length > 3 ? op.text.trim() : undefined,
  });
  const { messages, generating, ...row } = chat;
  if (!chat.temp) S.chats.unshift(row);
  S.drafts[chat.id] = S.drafts.draft || { text: '', files: [] };
  delete S.drafts.draft;
  chat.error = null;
  chat.overrides = d.overrides;
  const stillHere = S.chat === d && S.route.name === 'new';
  if (stillHere) {
    const panel = view && view.panel ? view.panelTab || true : false;
    S.chat = chat;
    ui.adoptHash(`#/c/${chat.id}`);
    teardownView();
    build(document.getElementById('main'));
    if (panel) togglePanel(true, panel === true ? undefined : panel);
  }
  return chat;
}

async function reviewShieldBeforeSend(text, files, cfg) {
  const parts = [];
  if (text) parts.push(text);
  for (const f of files || []) {
    const txt = f && (f.content || f.text);
    if (txt) parts.push(`[File: ${f.name || 'attachment'}]\n${String(txt).slice(0, 6000)}`);
  }
  const previewInput = parts.join('\n\n') || '(No text)';
  const outPre = h('pre.sh-pre');
  const countTag = h('span.tag', 'Scanning…');
  const paintRedacted = (txt) => {
    clear(outPre);
    const re = /\[[A-Za-z][A-Za-z0-9_]{1,36}\]/g;
    let last = 0;
    for (const m of (txt || '').matchAll(re)) {
      if (m.index > last) outPre.append(txt.slice(last, m.index));
      outPre.append(h('mark.sh-tag', m[0]));
      last = m.index + m[0].length;
    }
    outPre.append((txt || '').slice(last));
  };
  const refresh = async () => {
    const r = await api('POST', '/api/x/shield/test', { text: previewInput });
    paintRedacted(r.redacted || '');
    countTag.textContent = r.count ? `${r.count} redacted locally` : 'Nothing redacted';
  };
  try {
    await refresh();
  } catch (e) {
    showError(e);
    return false;
  }

  const wordIn = h('input.field', { type: 'text', placeholder: 'Redact another word or name…', maxlength: 120 });
  const addCustom = async () => {
    const term = wordIn.value.trim();
    if (term.length < 2) return;
    const next = [...(cfg.custom || []).filter((x) => x.term.toLowerCase() !== term.toLowerCase()), { term, label: 'CUSTOM' }];
    try {
      const r = await api('PUT', '/api/x/shield', { custom: next });
      cfg.custom = r.cfg.custom;
      wordIn.value = '';
      await refresh();
    } catch (e) { showError(e); }
  };
  wordIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); addCustom(); } });

  return new Promise((resolve) => {
    openModal({
      title: 'Review before sending to cloud',
      wide: true,
      body: h('div.sh-modal',
        h('div.inline', countTag, h('span.hint', 'Preview of this message — earlier chat history and system instructions are also redacted automatically before sending.')),
        outPre,
        h('div.inline', h('div.grow', wordIn), h('button.btn.small', { type: 'button', onclick: addCustom }, icon('plus', 13), 'Redact'))),
      actions: [
        { label: 'Cancel', value: false },
        { label: 'Approve & send', kind: 'primary', value: true, submit: true },
      ],
      onClose: (ok) => resolve(!!ok),
    });
  });
}

async function maybeReviewShield(chat, previewText, files = []) {
  const activeMod = chatModel(chat);
  const rawMode = (chat.overrides && chat.overrides.auto_mode) || localStorage.getItem('l1oid.autoMode') || 'fast';
  const autoCloud = activeMod === 'auto' && (rawMode === 'cloud' || rawMode === 'deep');
  const isCloudNow = autoCloud
    ? (S.ollama.models || []).some((m) => m.cloud)
    : ((S.ollama.models || []).some((m) => m.name === activeMod && m.cloud) || (S.ollama.ok === null && /@[a-z0-9][a-z0-9-]*$/i.test(activeMod || '')));
  const hasShieldNow = (S.extras || []).some((x) => x.id === 'shield') && !toolHidden('shield');
  if (!isCloudNow || !hasShieldNow) return true;
  const provId = activeMod.includes('@') ? activeMod.split('@').pop() : '';
  let shCfg = view && view.shieldCfg;
  if (!shCfg) {
    try {
      const sr = await api('GET', '/api/x/shield');
      if (!view || S.chat !== chat) return false;
      if (sr && sr.cfg) { shCfg = sr.cfg; if (view) view.shieldCfg = sr.cfg; }
    } catch { /* ignore */ }
  }
  if (shCfg && shCfg.enabled && shCfg.review_before_send && !(shCfg.providers_skip || []).includes(provId)) {
    const ok = await reviewShieldBeforeSend(previewText, files, shCfg);
    if (!ok || !view || S.chat !== chat) return false;
  }
  return true;
}

async function send(override) {
  let chat = S.chat;
  if (!chat || !view || busy() || view.creating || view.sending) return;
  let dr = draft(chat.id);
  let text = (override != null ? override : view.ta.value).trim();
  if (override == null && dr.files.some((f) => f.pending)) { toast('A PDF is still being read. One moment.'); return; }
  if (!text && !(override == null && dr.files.length)) return;
  if (text) remember(chat, text);
  view.hist = null;
  window.dispatchEvent(new CustomEvent('chat:sent'));
  if (text.startsWith('/')) {
    const cmd = runCommand(text);
    if (cmd && cmd.error) { toast(cmd.error, 'error'); return; }
    if (cmd && cmd.done) {
      if (override == null) { dr.text = ''; view.ta.value = ''; view.autosize(); if (view.cmdBox) view.cmdBox.hidden = true; }
      return;
    }
    if (cmd && cmd.send) text = cmd.send;
  }
  view.sending = true;
  try {
    if (!await maybeReviewShield(chat, text, override == null ? dr.files : [])) return;
    if (chat.draft) {
      view.creating = true;
      try {
        chat = await materialize(chat);
      } catch (e) {
        if (view) view.creating = false;
        showError(e);
        return;
      }
      if (!view || S.chat !== chat) return;
      dr = draft(chat.id);
    }
  const original = { text: view.ta.value, files: dr.files };
  const files = override != null ? [] : dr.files;
  if (override == null) {
    dr.text = '';
    dr.files = [];
    view.ta.value = '';
    view.autosize();
    renderChips();
  }
  view.warmed = false; // the next message gets the model ready again
  const tmp = { id: `tmp-${Date.now()}`, role: 'user', content: text, thinking: '', attachments: files, meta: {}, pending: true };
  chat.messages.push(tmp);
  chat.error = null;
  view.stick = true;
  const extraPayload = {};
  for (const hk of (S.chatHooks || [])) if (hk.onBeforeSend) Object.assign(extraPayload, hk.onBeforeSend(text, chat, hookCtx()) || {});
  const rawAuto = chatModel(chat) === 'auto' ? ((chat.overrides && chat.overrides.auto_mode) || localStorage.getItem('l1oid.autoMode') || 'fast') : undefined;
  const autoMode = rawAuto ? (rawAuto === 'private' ? 'strong' : rawAuto === 'deep' ? 'cloud' : ['fast', 'strong', 'cloud'].includes(rawAuto) ? rawAuto : 'fast') : undefined;
  generate(chat.id, { content: text, attachments: files, tools: toolsOn(chat), ...(autoMode ? { auto_mode: autoMode } : {}), ...extraPayload }, { tmp, original: override == null ? original : null });
  } finally {
    if (view) view.sending = false;
  }
}

/** What you typed in a chat, oldest first: your messages, plus the commands sent since it was opened. */
function typedHistory(chat) {
  if (!chat.typed) chat.typed = chat.messages.filter((m) => m.role === 'user' && (m.content || '').trim()).map((m) => m.content.trim());
  return chat.typed;
}

function remember(chat, text) {
  const list = typedHistory(chat);
  if (list[list.length - 1] !== text) list.push(text);
  if (list.length > 500) list.shift();
}

function mergeChat(c) {
  const { overrides, memory, ...rest } = c; // the panel owns the settings and memory of the open chat
  const row = chatById(c.id);
  if (row) Object.assign(row, rest, row.overrides ? {} : { overrides }, row.memory ? {} : { memory });
  if (S.chat && S.chat.id === c.id) {
    const titleChanged = S.chat.title !== c.title;
    Object.assign(S.chat, rest);
    if (titleChanged && view && view.id === c.id && !S.chat.temp) {
      const t = view.main.querySelector('.title-btn');
      if (t) t.textContent = c.title;
    }
  }
  S.chats.sort((a, b) => b.updated - a.updated);
}

function replaceMessage(chat, m) {
  const i = chat.messages.findIndex((x) => x.id === m.id);
  if (i >= 0) chat.messages[i] = m; else chat.messages.push(m);
}

async function generate(chatId, body, opt = {}) {
  const gen = { chatId, text: '', thinking: '', base: opt.cont ? opt.cont.content : '', cont: opt.cont || null, regen: opt.regen || null,
    ctrl: new AbortController(), started: false, timer: null };
  gens.set(chatId, gen);
  ui.renderSidebar();
  if (view && view.id === chatId) { renderMessages(); toBottom(); }
  let result = null, error = null, failure = null;
  try {
    for await (const ev of ndjson(`/api/chats/${chatId}/generate`, body, gen.ctrl.signal)) {
      if (ev.type === 'start') {
        gen.started = true;
        if (ev.chat) mergeChat(ev.chat);
        if (opt.tmp && ev.user_message && S.chat && S.chat.id === chatId) {
          const i = S.chat.messages.indexOf(opt.tmp);
          if (i >= 0) S.chat.messages[i] = ev.user_message;
          else if (!S.chat.messages.some((x) => x.id === ev.user_message.id)) S.chat.messages.push(ev.user_message);
          if (view && view.id === chatId) { renderMessages(); keepBottom(); }
        }
        ui.renderSidebar();
      } else if (ev.type === 'route') {
        gen.routedModel = ev.model;
        if (view && view.id === chatId) {
          const t = view.main.querySelector('.chat-head .tag');
          const modeLbl = { auto: 'Auto', fast: 'Fast', strong: 'Deep', private: 'Deep', cloud: 'Cloud', deep: 'Cloud' }[ev.mode] || 'Fast';
          if (t) t.textContent = `${modeLbl} · ${ev.label || modelName(ev.model)}`;
        }
      } else if (ev.type === 'tool') {
        gen.tools = gen.tools || [];
        if (ev.status === 'running') gen.tools.push({ name: ev.name, args: ev.args, status: 'running' });
        else {
          const idx = gen.tools.findIndex((t) => t.name === ev.name && t.status === 'running');
          const done = { name: ev.name, args: ev.args, result: ev.result, ms: ev.ms, ok: ev.ok, status: 'done' };
          if (idx >= 0) gen.tools[idx] = done; else gen.tools.push(done);
        }
        if (view && view.id === chatId) paintStream(gen);
      } else if (ev.type === 'photo') {
        gen.photo = ev.picture;
        gen.base = `${ev.prefix}\n\n`;
        if (view && view.id === chatId) { renderMessages(); paintStream(gen); }
      } else if (ev.type === 'reading') {
        startReading(chatId, ev, `gen:${chatId}`);
      } else if (ev.type === 'delta') {
        if (reading.key === `gen:${chatId}`) endReading(`gen:${chatId}`, false);
        gen.text += ev.content || '';
        gen.thinking += ev.thinking || '';
        if (!gen.timer) gen.timer = setTimeout(() => paintStream(gen), 80);
      } else if (ev.type === 'done') result = ev;
      else if (ev.type === 'error') { error = ev.error; if (ev.message) result = { message: ev.message, continued: true }; }
    }
  } catch (e) {
    failure = e;
  }
  clearTimeout(gen.timer);
  endReading(`gen:${chatId}`, false);
  gens.delete(chatId);
  recheckMemory(); // the model is in memory now: the chip at the foot of the sidebar says so
  const open = S.chat && S.chat.id === chatId;

  if (!gen.started && failure) {
    // the request never reached the model: put things back as they were
    if (open && opt.tmp) {
      S.chat.messages = S.chat.messages.filter((m) => m !== opt.tmp);
      if (opt.original && view && view.id === chatId) {
        const dr = draft(chatId);
        dr.text = opt.original.text;
        dr.files = opt.original.files;
        view.ta.value = dr.text;
        view.autosize();
        renderChips();
      }
    }
    if (failure.status === 409 && open) reload(chatId);
    else showError(failure);
  } else if (result || error) {
    if (result && result.chat) mergeChat(result.chat);
    if (open) {
      if (result && result.message) {
        if (result.continued || result.replaced) replaceMessage(S.chat, result.message); else S.chat.messages.push(result.message);
      }
      if (result && result.chat && result.chat.memory && result.message && result.message.meta && result.message.meta.sheet) {
        mem(S.chat).sheet = result.chat.memory.sheet; // the reply changed the status sheet
        renderSheet();
        refreshPanel();
      }
      S.chat.error = error || (result && result.error) || null;
      S.chat.generating = false;
      if (result && result.continued && result.added === 0 && !error) toast('The model had nothing to add.');
    }
  } else if (open) {
    // connection dropped mid-reply (or stop timed out): the server keeps what was written
    S.chat.generating = false;
    setTimeout(() => reload(chatId), 400);
  }
  ui.renderSidebar();
  if (view && view.id === chatId) { renderMessages(); keepBottom(); }
  if (result && result.chat && result.chat.auto_title && !result.continued && !result.replaced && settings().aiTitles !== false) watchTitle(chatId, result.chat.title);
  if (open && result && result.message && !error && !result.error && !result.continued) moreVersions(result.message);
  if (open && result && result.message && !error && !result.error && autoRead() && !document.hidden) speak(result.message.content); // [voice]
  for (const hk of (S.chatHooks || [])) if (hk.onDone) hk.onDone(result, chatId, hookCtx());
  if (document.hidden && (result || error)) {
    document.title = `● ${appName()}`;
    window.addEventListener('focus', () => { document.title = appName(); }, { once: true });
  }
}

/** In a training chat a reply is written again until there are as many versions as the chat asks for. */
function moreVersions(m) {
  const tr = trainingOf(S.chat);
  if (!tr || m.role !== 'assistant' || (m.meta || {}).stopped || m.versions >= tr.n) return;
  const all = S.chat.messages, i = all.findIndex((x) => x.id === m.id);
  if (i !== all.length - 1 || !all.slice(0, i).some((x) => x.role === 'user')) return;
  const chat = S.chat;
  setTimeout(() => {
    const cur = S.chat === chat ? chat.messages[chat.messages.length - 1] : null;
    if (cur && cur.id === m.id && !busy()) regenerate(cur);
  }, 300);
}

/** After the first reply the model is asked for a short title in the background; pick it up when it lands. */
function watchTitle(chatId, before) {
  const row = chatById(chatId);
  if (!row || row.titleWatch) return;
  row.titleWatch = true;
  const look = async (wait) => {
    await new Promise((r) => setTimeout(r, wait));
    try {
      const { chat } = await api('GET', `/api/chats/${chatId}/meta`);
      if (chat.title !== before) { mergeChat(chat); ui.renderSidebar(); return true; }
    } catch { return true; }
    return false;
  };
  (async () => { for (const wait of [3000, 6000, 12000, 25000, 45000, 90000]) if (await look(wait)) break; row.titleWatch = false; })(); // a slow processor: up to three minutes
}

async function stop(chatId) {
  const g = gens.get(chatId);
  try { await api('POST', `/api/chats/${chatId}/stop`); } catch { /* fall back to abort below */ }
  if (g) setTimeout(() => { if (gens.get(chatId) === g) g.ctrl.abort(); }, 4000);
  else setTimeout(() => reload(chatId), 600);
}

/** Writes a reply again. The old text is not lost: it stays as an earlier version of the same message. */
async function regenerate(m, once) {
  const chat = S.chat;
  const i = chat.messages.indexOf(m);
  if (busy() || i < 0) return;
  const prevUser = chat.messages.slice(0, i + 1).reverse().find((x) => x.role === 'user');
  if (!await maybeReviewShield(chat, prevUser ? (prevUser.content || '') : (m.content || ''), prevUser ? (prevUser.attachments || []) : [])) return;
  chat.messages = chat.messages.slice(0, i + 1);
  chat.error = null;
  view.stick = true;
  return generate(chat.id, { regenerate_from: m.id, once }, { regen: m });
}

/** Same reply three more times, cold, normal and hot, so you can see what the temperature does and keep the best. */
async function forkFrom(m) {
  try {
    const { chat } = await api('POST', `/api/chats/${S.chat.id}/fork`, { message_id: m.id });
    const { messages, generating, ...row } = chat;
    S.chats.unshift(row);
    ui.renderSidebar();
    go(`#/c/${chat.id}`);
    toast('This is a copy up to that message. The original is untouched.');
  } catch (e) { showError(e); }
}

/** The model picks up its own last reply where it stopped and keeps writing in the same message. */
async function continueReply(m) {
  const chat = S.chat;
  if (busy()) return;
  const prevUser = chat.messages.slice(0, chat.messages.indexOf(m) + 1).reverse().find((x) => x.role === 'user');
  if (!await maybeReviewShield(chat, m.content || (prevUser ? prevUser.content : '') || '', [])) return;
  chat.error = null;
  view.stick = true;
  generate(chat.id, { continue_from: m.id }, { cont: m });
}

/** [doubt] Take the other word the model weighed, and let it write on from there. */
async function takeRoad(m, cut, token) {
  if (busy()) return;
  try {
    const r = await api('PATCH', `/api/messages/${m.id}`, { content: m.content.slice(0, cut) + token });
    replaceMessage(S.chat, r.message);
    renderMessages();
    continueReply(S.chat.messages.find((x) => x.id === m.id) || r.message);
  } catch (e) { showError(e); }
}

function startEdit(m, el, body) {
  const user = m.role === 'user';
  const ta = h('textarea.edit-area', { 'aria-label': 'Edit message' });
  ta.value = m.content;
  // the box is as tall as its text, and growing it must not move the page under your eyes
  const fit = () => {
    const sc = view.scroller, keep = sc.scrollTop;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight + 2}px`;
    sc.scrollTop = keep;
  };
  const was = el.getBoundingClientRect().top;
  ta.addEventListener('input', fit);
  const save = async (resend) => {
    const content = ta.value;
    if (resend) {
      const chat = S.chat;
      if (!await maybeReviewShield(chat, content, m.attachments || [])) return;
      const i = chat.messages.indexOf(m);
      m.content = content;
      chat.messages = chat.messages.slice(0, i + 1);
      chat.error = null;
      view.stick = true;
      generate(chat.id, { edit: m.id, content });
      return;
    }
    try {
      const r = await api('PATCH', `/api/messages/${m.id}`, { content });
      Object.assign(m, r.message);
      renderMessages();
    } catch (e) { showError(e); }
  };
  const enter = !coarse();
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); renderMessages(); return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || (!e.shiftKey && enter)) { e.preventDefault(); save(user); }
  });
  el.classList.add('editing');
  clear(body, ta, h('div.edit-row',
    h('span.hint.grow', `${enter ? 'Enter' : 'Ctrl+Enter'} ${user ? 'saves and resends' : 'saves'}, ${enter ? 'Shift+Enter starts a new line, ' : ''}Esc cancels.`),
    h('button.btn.small', { type: 'button', onclick: () => renderMessages() }, 'Cancel'),
    user ? h('button.btn.small', { type: 'button', onclick: () => save(false) }, 'Save only') : null,
    h('button.btn.small.primary', { type: 'button', onclick: () => save(user) }, user ? 'Save and resend' : 'Save')));
  view.stick = false;
  fit();
  view.scroller.scrollTop += el.getBoundingClientRect().top - was; // the message stays where you were reading it
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function deleteMessage(m) {
  if (!(await confirmDialog({ title: 'Delete this message?', message: 'The model will no longer see it in this chat.', confirm: 'Delete', danger: true }))) return;
  try {
    await api('DELETE', `/api/messages/${m.id}`);
    S.chat.messages = S.chat.messages.filter((x) => x !== m);
    renderMessages();
  } catch (e) { showError(e); }
}

// ---------------------------------------------------------------- slash commands
/** Built-in commands plus the ones you define in Settings. */
function commandList() {
  const own = (settings().commands || []).filter((c) => c.name && c.text);
  return [
    { name: 'new', hint: 'A new chat' },
    { name: 'model', hint: 'Talk to another model in this chat' },
    { name: 'continue', hint: 'Let the last reply go on' },
    { name: 'export', hint: 'Save this chat as a file' },
    hasToday() ? { name: 'todo', args: 'text', hint: 'Add a task to Today (! makes it important)' } : null,
    hasToday() ? { name: 'remind', args: '18:00 review notes', hint: 'A reminder at a time: 18:00, in 20 min, tomorrow 9:00' } : null,
    (S.extras || []).some((x) => x.id === 'flows') ? { name: 'flow', args: 'what it should do', hint: 'Describe a job: a model writes it as a Flow' } : null,
    ...(S.chatHooks || []).flatMap((hk) => (hk.slashCommands ? (hk.slashCommands(S.chat) || []) : [])),
    ...own.map((c) => ({ name: c.name.toLowerCase(), args: c.text.includes('{{input}}') ? 'text' : '', hint: c.text.replace(/\s+/g, ' ').slice(0, 64), own: c })),
  ].filter(Boolean);
}

/** Returns { send: text } to send something else, { done } when handled here, { error }, or null when it is not a command. */
function runCommand(text) {
  const m = /^\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!m) return null;
  const name = m[1].toLowerCase(), arg = (m[2] || '').trim();
  const chat = S.chat, memo = mem(chat);
  const lastReply = () => [...chat.messages].reverse().find((x) => x.role === 'assistant');
  const needReply = (fn) => { const r = lastReply(); if (!r) return { error: 'There is no reply yet.' }; if (busy()) return { error: 'Wait for the reply to finish first.' }; fn(r); return { done: true }; };
  if (name === 'new') { ui.newChat(); return { done: true }; }
  if (name === 'model') { pickModel(chat); return { done: true }; }
  if (name === 'continue') return needReply((r) => continueReply(r));
  if (name === 'export') { if (chat.draft) return { error: 'Send a first message, then there is something to save.' }; exportDialog({ ids: [chat.id] }, 'this chat', 1); return { done: true }; }
  for (const hk of (S.chatHooks || [])) {
    if (hk.runSlash) {
      const r = hk.runSlash(name, arg, text, chat, hookCtx());
      if (r) return r;
    }
  }
  if (name === 'todo' && hasToday()) {
    if (!arg) return { error: 'Write the task after /todo' };
    api('POST', '/api/x/today/add', { t: arg }).then((r) => {
      todoCache = { at: Date.now(), n: r.open };
      if (ui.setTodayCount) ui.setTodayCount(r.open); // the number next to the date, and in the sidebar, at once
      toast(`Added to Today · ${r.open} to do`);
    }).catch(showError);
    return { done: true };
  }

  if (name === 'remind' && hasToday()) {
    const r = parseRemind(arg);
    if (!r) return { error: 'Try /remind 18:00 call mum, /remind in 20 min tea, /remind tomorrow 9:00 exam' };
    api('POST', '/api/x/today/add', { t: r.text, at: r.at / 1000 }).then((x) => {
      if (ui.setTodayCount) ui.setTodayCount(x.open);
      if (ui.armReminders) ui.armReminders(x.tasks);
      toast(`I’ll remind you ${remindWhen(r.at).startsWith('tomorrow') ? '' : 'at '}${remindWhen(r.at)}: ${r.text}`);
    }).catch(showError);
    return { done: true };
  }
  if (name === 'flow' && (S.extras || []).some((x) => x.id === 'flows')) { go(`#/x/flows?describe=${encodeURIComponent(arg)}`); return { done: true }; }
  const own = (settings().commands || []).find((c) => c.name && c.name.toLowerCase() === name && c.text);
  if (own) return { send: own.text.includes('{{input}}') ? own.text.replaceAll('{{input}}', arg) : (arg ? `${own.text}\n\n${arg}` : own.text) };
  return null; // an ordinary message that happens to start with a slash
}

// ---------------------------------------------------------------- thinking: one switch next to Send
const caps = {};
/** What Ollama says this model can do ("thinking", "vision"…), asked once. */
function modelCaps(model) {
  if (!caps[model]) {
    caps[model] = api('GET', `/api/ollama/show?name=${encodeURIComponent(model)}`).then((i) => i.capabilities || []).catch(() => { delete caps[model]; return []; });
  }
  return caps[model];
}

/** The Ollama model this chat runs on: its model's own, unless the chat picked another one. */
function chatModel(chat) {
  const ent = chatEntity(chat);
  return (!ent.raw && (chat.overrides || {}).base_model) || ent.base_model;
}

function toolsOn(chat) {
  return !!((chat && chat.overrides) || {}).tools;
}

function paintTools() {
  if (!view || !S.chat || !view.toolsBtn) return;
  const on = toolsOn(S.chat);
  view.toolsBtn.classList.toggle('on', on);
  view.toolsBtn.setAttribute('aria-pressed', String(on));
  view.toolsBtn.title = on
    ? 'Local tools are on (calculate, current time, read URL). Click to turn off.'
    : 'Local tools are off (0 overhead). Click to enable calculate, time & read URL.';
  clear(view.toolsBtn, icon('bolt', 15), h('span', 'Tools'));
}

function toggleTools() {
  if (!view || !S.chat) return;
  const chat = S.chat;
  const ov = (chat.overrides = chat.overrides || {});
  ov.tools = !toolsOn(chat);
  paintTools();
  if (!coarse()) view.ta.focus();
  if (!chat.draft) {
    api('PATCH', `/api/chats/${chat.id}`, { overrides: ov }).then((r) => { const row = chatById(chat.id); if (row) row.overrides = r.chat.overrides; }).catch(showError);
  }
}

function thinkOn(chat) {
  const ent = chatEntity(chat);
  const t = (chat.overrides || {}).think || (!ent.raw && ent.think) || 'auto';
  return t === 'on'; // thinking stays off unless the model or this chat switches it on: replies start sooner
}

async function paintThink() {
  if (!view || !S.chat) return;
  const v = view, chat = S.chat;
  const can = (await modelCaps(chatModel(chat))).includes('thinking');
  if (view !== v || S.chat !== chat) return;
  const on = thinkOn(chat);
  v.thinkBtn.hidden = !can;
  v.thinkBtn.classList.toggle('on', !!on);
  v.thinkBtn.setAttribute('aria-pressed', String(on));
  v.thinkBtn.title = on ? 'Thinking is on: the model reasons before it answers. Click to switch it off.'
    : 'Thinking is off: the model answers straight away. Click to let it reason first.';
  clear(v.thinkBtn, icon('bulb', 16), h('span', 'Think'));
}

function toggleThink() {
  if (!view || !S.chat || view.thinkBtn.hidden) return;
  const chat = S.chat;
  const ov = (chat.overrides = chat.overrides || {});
  ov.think = thinkOn(chat) ? 'off' : 'on';
  paintThink();
  if (!coarse()) view.ta.focus();
  if (!chat.draft) {
    api('PATCH', `/api/chats/${chat.id}`, { overrides: ov }).then((r) => { const row = chatById(chat.id); if (row) row.overrides = r.chat.overrides; }).catch(showError);
  }
}
ui.chatThink = toggleThink;
ui.chatPanel = () => toggleChatPanel();
ui.refreshChatShield = () => { if (view && view.refreshShield) view.refreshShield(); };

// ---------------------------------------------------------------- the files folder
/** Documents you keep in the app's "files" folder. Each one can be attached whole, or as a summary that is written once and then kept. */
function libraryDialog() {
  const list = h('div.lib-files', h('p.dim', 'Looking in the folder…'));
  const names = [...new Set([...S.ollama.models.map((m) => m.name), settings().digestModel].filter(Boolean))];
  const who = h('select.field', names.map((n) => h('option', { value: n, selected: n === (settings().digestModel || chatEntity(S.chat).base_model) }, n)));
  who.addEventListener('change', () => saveSettings({ digestModel: who.value }));
  let timer = null, closed = false;
  const attach = async (f, digest) => {
    const d = draft(view.id);
    if (d.files.length >= 8) { toast('Up to 8 files per message.', 'error'); return; }
    try {
      const r = await api('POST', '/api/library/read', { path: f.path, digest });
      d.files.push({ name: r.name, content: r.content, size: r.content.length });
      renderChips();
      toast(`${r.name} is attached to your next message`);
    } catch (e) { showError(e); }
  };
  const load = async () => {
    clearTimeout(timer);
    let r;
    try { r = await api('GET', '/api/library'); } catch (e) { clear(list, h('p.dim', e.message)); return; }
    if (closed) return;
    S.libraryCount = r.files.length;
    clear(list, r.files.length ? r.files.map((f) => h('div.lib-file',
      h('div.lib-name', icon('file', 16), h('span', f.path), h('small', fmtBytes(f.size)), h('span.grow'),
        iconBtn('trash', `Remove ${f.path} from the folder`, async () => {
          if (!(await confirmDialog({ title: `Remove ${f.path}?`, message: 'The file is deleted from the files folder, together with its summary.', confirm: 'Remove', danger: true }))) return;
          try { await api('POST', '/api/library/remove', { path: f.path }); } catch (e) { showError(e); }
          load();
        }, 'tiny')),
      f.error ? h('p.hint.warn-text', f.error) : null,
      h('div.inline.wrap',
        h('button.btn.small', { type: 'button', onclick: () => attach(f, false) }, 'Attach the text'),
        f.digest === 'ready' ? h('button.btn.small', { type: 'button', title: `Written by ${f.by}`, onclick: () => attach(f, true) }, 'Attach the summary') : null,
        f.digest === 'working' ? h('span.hint', h('span.dots', h('i'), h('i'), h('i')), ` Being read${f.progress ? `: part ${f.progress}` : ''}`)
          : h('button.btn.small.ghost', { type: 'button', disabled: !who.value, onclick: async () => {
            try { await api('POST', '/api/library/digest', { path: f.path, model: who.value }); } catch (e) { showError(e); }
            load();
          } }, icon('feather', 14), f.digest === 'ready' ? 'Summarise again' : 'Write a summary'))))
      : h('p.dim', 'Nothing here yet. Add a PDF, your notes or some code: it stays in the folder, and a model can read it or summarise it whenever you want.'));
    if (r.files.some((f) => f.digest === 'working')) timer = setTimeout(load, 2500);
  };
  const add = h('button.btn.small', { type: 'button', onclick: async () => {
    const files = await pickFile('.pdf,.txt,.md,.markdown,.tex,.csv,.json,.py,.ipynb,.js,.html,.css,.c,.cpp,.h,.sh,.yaml,.yml,.toml,.rst,.log,application/pdf,text/*', true);
    add.disabled = true;
    for (const f of files) {
      try { await api('POST', `/api/library/upload?name=${encodeURIComponent(f.name)}`, f); } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    add.disabled = false;
    load();
  } }, icon('plus', 15), 'Add files to the folder');
  openModal({
    title: 'Files folder', wide: true,
    body: h('div.form-row',
      h('div.inline.wrap.lib-top', add, h('span.hint.grow', 'Reusable files for any chat.')),
      list,
      h('label.form-row.spaced', h('span.label', 'Summary model'), who,
        h('span.hint', 'Summarizes files once in the background.'))),
    actions: [{ label: 'Done', kind: 'primary', submit: true }],
    onClose: () => { closed = true; clearTimeout(timer); },
  });
  load();
}

// ---------------------------------------------------------------- rewrite only a passage of a reply
/** Where the text you selected on screen sits in the message as it was written (which may hold Markdown marks). */
function findPassage(content, selected) {
  const words = selected.split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return null;
  try {
    const m = new RegExp(words.join('[\\s*_~`>#|-]*')).exec(content);
    return m ? [m.index, m.index + m[0].length] : null;
  } catch { return null; }
}

async function rewritePassage(id, selected) {
  const chat = S.chat;
  const m = chat && chat.messages.find((x) => x.id === id);
  if (!m || busy()) return;
  const span = findPassage(m.content, selected);
  if (!span) { toast('That selection could not be matched to the text of the message. Select inside one paragraph and try again.', 'error'); return; }
  const how = await promptDialog({ title: 'Rewrite this passage', confirm: 'Rewrite', maxlength: '300',
    placeholder: 'How? Shorter, more tense, more dialogue… Leave empty for “differently”.' });
  if (how == null) return;
  const original = m.content.slice(span[0], span[1]);
  const out = h('div.summary-text.md');
  let text = '', running = false, error = null, ctrl = null, paintT = 0;
  const paint = () => { paintT = 0; renderStreaming(out, text); };
  const run = async () => {
    if (running) return;
    running = true; text = ''; error = null;
    ctrl = new AbortController();
    clear(out, h('span.dots', h('i'), h('i'), h('i')));
    chat.generating = true;
    updateComposer();
    try {
      for await (const ev of ndjson(`/api/chats/${chat.id}/ask`, { prompt:
        `Rewrite the passage below${how.trim() ? ` like this: ${how.trim()}` : ' in a different way'}. Keep its language and point of view. `
        + `Answer with the new passage only: no quotes around it, no comment.\n\n${original}` }, ctrl.signal)) {
        if (ev.type === 'delta') { text += ev.content; if (!paintT) paintT = setTimeout(paint, 80); }
        else if (ev.type === 'done') { error = ev.error; if (ev.text) { text = ev.text; clearTimeout(paintT); paintT = 0; out.innerHTML = renderMarkdown(text); } }
      }
    } catch (e) { if (e.name !== 'AbortError') error = e.message; }
    clearTimeout(paintT);
    running = false;
    chat.generating = false;
    updateComposer();
    if (error) clear(out, h('div.notice.error', icon('warn', 18), h('span', error)));
  };
  openModal({
    title: 'Rewrite this passage', wide: true,
    body: h('div', h('p.hint', 'Now'), h('blockquote.before', original), h('p.hint', 'Rewritten'), out),
    actions: [{ label: 'Cancel', value: null }, { label: 'Try again', onClick: () => run() },
      { label: 'Use it', kind: 'primary', onClick: async (close) => {
        if (running || error || !text.trim()) return;
        try {
          const r = await api('PATCH', `/api/messages/${m.id}`, { content: m.content.slice(0, span[0]) + text.trim() + m.content.slice(span[1]) });
          Object.assign(m, r.message);
          renderMessages();
          close();
        } catch (e) { showError(e); }
      } }],
    onClose: () => { clearTimeout(paintT); if (ctrl) ctrl.abort(); if (running) api('POST', `/api/chats/${chat.id}/stop`).catch(() => {}); },
  });
  run();
}

// ---------------------------------------------------------------- the chat's memory
const mem = (chat) => (chat.memory = chat.memory || {});

const memTimers = new Map();
function pushMemory(chat) {
  const id = chat.id;
  clearTimeout(memTimers.get(id));
  memTimers.set(id, setTimeout(async () => {
    memTimers.delete(id);
    try {
      const payload = JSON.parse(JSON.stringify(chat.memory || {}));
      if (payload.recall && Array.isArray(payload.recall.points)) {
        payload.recall.points = payload.recall.points.filter((p) => p.t && p.t.trim());
      }
      const r = await api('PATCH', `/api/chats/${id}`, { memory: payload });
      const row = chatById(id);
      if (row) row.memory = r.chat.memory;
    } catch (e) { showError(e); }
  }, 450));
}

function saveMemory(chat) {
  markPanelBtn();
  renderSheet();
  if (!chat.draft) pushMemory(chat);
}

function renderSheet() {
  if (!view || !S.chat) return;
  const m = S.chat.memory || {};
  clear(view.sheetBox, ...(S.chatHooks || []).flatMap((hk) => (hk.sheetBar ? (hk.sheetBar(S.chat, hookCtx()) || []) : [])));
}

// ---------------------------------------------------------------- settings for this chat only
function hasOverrides(chat) {
  const o = chat.overrides || {};
  return !!((o.params && Object.keys(o.params).length) || (o.traits && Object.keys(o.traits).length) || o.base_model);
}

function markPanelBtn() {
  if (!view || !S.chat) return;
  view.panelBtn.classList.toggle('changed', hasOverrides(S.chat) || hookPanelTabs(S.chat).some((t) => t.dot));
}

function paintSettings(body, chat) {
  const ent = chatEntity(chat);
  const persona = ent.raw ? null : ent;
  const ov = (chat.overrides = chat.overrides || {});
  const push = debounce(async () => {
    if (chat.draft) return;
    try {
      const r = await api('PATCH', `/api/chats/${chat.id}`, { overrides: ov });
      const row = chatById(chat.id);
      if (row) row.overrides = r.chat.overrides;
    } catch (e) { showError(e); }
  }, 350);
  const changed = () => {
    for (const k of ['params', 'traits']) if (ov[k] && !Object.keys(ov[k]).length) delete ov[k];
    markPanelBtn();
    push();
  };
  /** The Ollama model behind the character, for this chat only. */
  const runsOn = () => {
    const names = [...new Set([...S.ollama.models.map((x) => x.name), ov.base_model].filter(Boolean))].filter((n) => n !== persona.base_model);
    const sel = h('select.field', { 'aria-label': 'Ollama model for this chat' },
      h('option', { value: '' }, `${modelName(persona.base_model)} (its own)`), names.map((n) => h('option', { value: n, selected: ov.base_model === n }, modelName(n))));
    sel.addEventListener('change', () => {
      if (sel.value) ov.base_model = sel.value; else delete ov.base_model;
      changed();
      const tag = view && view.main.querySelector('.chat-sub .tag');
      if (tag) { tag.textContent = modelName(chatModel(chat)); tag.classList.toggle('own-model', !!ov.base_model); }
      paintThink();
      if (view && view.refreshShield) view.refreshShield();
    });
    return h('div.form-row.runs-on', h('span.label', 'Runs on'), sel,
      h('span.hint', `The Ollama model that writes ${persona.name}’s replies in this chat. Everything else stays the same.`));
  };
  const paint = () => {
    clear(body,
      h('p.hint', 'For this chat only, from the next reply. ',
        persona ? h('a.link', { href: `#/models/${persona.id}` }, `Edit ${persona.name} for every chat`) : null),
      persona ? runsOn() : null,
      persona && !chat.temp ? trainingRows(chat, ov, () => { changed(); if (view) { view.learnBtn.hidden = !ov.training; renderMessages(); } }, persona) : null,
      fold('set.gen', 'Generation', ov.params && Object.keys(ov.params).length ? `${Object.keys(ov.params).length} changed` : '', paramRows({
        compact: true, inherited: (persona && persona.params) || {},
        get: (k) => (ov.params ? ov.params[k] : undefined),
        set: (k, v) => { ov.params = ov.params || {}; if (v === undefined) delete ov.params[k]; else ov.params[k] = v; changed(); },
      }), true),
      h('div.panel-foot',
        h('button.btn.small.ghost', { type: 'button', onclick: () => showReceives(chat) }, icon('eye', 15), 'What the model receives'),
        h('button.btn.small.ghost', { type: 'button', disabled: !hasOverrides(chat) && !ov.think, onclick: () => {
          for (const k of Object.keys(ov)) delete ov[k];
          changed(); paint(); paintThink();
          const tag = view && view.main.querySelector('.chat-sub .tag');
          if (tag && persona) { tag.textContent = modelName(chatModel(chat)); tag.classList.remove('own-model'); }
        } }, 'Reset all')));
  };
  paint();
}

/** The side panel of a chat, with three tabs: memory, game, settings. force: true opens, false closes, null toggles. */
/** Who you are talking to, as on a phone: the photo (click it to see it whole), a few words about them,
 * the chats you have with them, and what you can do. */
function profileEl(chat) {
  const ent = chatEntity(chat);
  const persona = ent.raw ? null : ent;
  const big = (src) => openModal({ title: ent.name, wide: true, body: h('img.picture', { src, alt: ent.name }), actions: [{ label: 'Close' }] });
  const photo = ent.avatar
    ? h('button.profile-photo', { type: 'button', class: persona ? '' : 'square', title: 'Show it larger', onclick: () => big(fileUrl(ent.avatar)) }, h('img', { src: fileUrl(ent.avatar), alt: ent.name }))
    : h('div.profile-photo.empty', avatar(ent, 112));
  const theirs = S.chats.filter((c) => (persona ? c.persona_id === persona.id : !c.persona_id && c.model === ent.base_model)).slice(0, 6);
  return h('div.profile',
    photo,
    h('h2.profile-name', ent.name),
    ent.tagline ? h('p.profile-line', ent.tagline) : null,
    persona && persona.about ? h('div.profile-about.md', { html: renderMarkdown(fill(persona.about, ent)) }) : null,
    h('p.profile-meta', icon('cpu', 13), h('span', { title: chatModel(chat) }, modelName(chatModel(chat))),
      (chat.overrides || {}).base_model ? h('span.dim', ' in this chat') : null),
    h('div.profile-actions',
      chat.draft ? null : h('button.btn.small', { type: 'button', onclick: () => go(persona ? `#/new?p=${persona.id}` : `#/new?m=${encodeURIComponent(ent.base_model)}`) }, icon('compose', 15), 'New chat'),
      persona ? h('button.btn.small.ghost', { type: 'button', onclick: () => go(`#/models/${persona.id}`) }, icon('edit', 15), 'Edit') : null,
      h('button.btn.small.ghost', { type: 'button', title: 'The next replies in this chat come from someone else', onclick: () => pickModel(chat) }, icon('swap', 15), 'Switch')),
    theirs.length > (chat.draft ? 0 : 1) ? h('div.profile-chats', h('h3', 'Chats'),
      theirs.map((c) => h('button.profile-chat', { type: 'button', class: c.id === chat.id ? 'current' : '', onclick: () => go(`#/c/${c.id}`) },
        h('span', c.title), h('small', when(c.updated))))) : null);
}

const when = (t) => {
  const d = new Date(t * 1000), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

/** The memory and settings panel (the sliders button): opens on its last tab, or closes. */
function toggleChatPanel() {
  if (!view || !S.chat) return;
  if (view.panel && view.panelTab !== 'profile') togglePanel(false);
  else togglePanel(true, 'settings');
}

function togglePanel(force, tab) {
  if (!view || !S.chat) return;
  tab = tab || view.panelTab || 'settings';
  if (tab !== 'profile') view.lastTab = tab;
  const open = force != null ? force : !(view.panel && view.panelTab === tab);
  if (view.panel) { view.panel.remove(); view.panel = null; }
  view.section.classList.toggle('panel-open', !!open);
  view.panelBtn.classList.toggle('on', !!open && tab !== 'profile');
  if (tab === 'profile' && !chatEntity(S.chat).raw && !!settings().profileOpen !== open) saveSettings({ profileOpen: open }); // it stays open from chat to chat
  if (!open) return;
  view.panelTab = tab;
  if (tab === 'profile') {
    view.panel = h('aside.chat-panel.profile-panel', { 'aria-label': 'Profile' },
      h('div.panel-head', h('strong.panel-name', 'Profile'), h('span.grow'), iconBtn('x', 'Close', () => togglePanel(false, 'profile'))),
      h('div.panel-body', profileEl(S.chat)));
    view.section.append(view.panel);
    return;
  }
  const body = h('div.panel-body');
  const extraTabs = hookPanelTabs(S.chat);
  const activeExtra = extraTabs.find((t) => t.id === tab);
  if (activeExtra && activeExtra.render) activeExtra.render(body, S.chat, hookCtx());
  else { tab = 'settings'; view.panelTab = 'settings'; paintSettings(body, S.chat); }
  if (!extraTabs.length) {
    view.panel = h('aside.chat-panel', { 'aria-label': 'Chat settings' },
      h('div.panel-head', h('strong.panel-name', 'Chat settings'), h('span.grow'), iconBtn('x', 'Close', () => togglePanel(false))), body);
  } else {
    const tabBtn = (id, label, dot) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === id), 'aria-checked': String(tab === id), onclick: () => togglePanel(true, id) },
      label, dot ? h('i.tab-dot', { title: 'Something is set here' }) : null);
    view.panel = h('aside.chat-panel', { 'aria-label': 'Chat panel' },
      h('div.panel-head', h('div.segmented.small', { role: 'tablist' }, ...extraTabs.map((t) => tabBtn(t.id, t.label, !!t.dot)), tabBtn('settings', 'Settings', hasOverrides(S.chat))), h('span.grow'), iconBtn('x', 'Close', () => togglePanel(false))), body);
  }
  view.section.append(view.panel);
}

// ---------------------------------------------------------------- chat actions (also used by the sidebar)
export function chatMenu(anchor, chat) {
  const ent = chatEntity(chat);
  openMenu(anchor, [
    { label: 'Rename', icon: 'edit', onClick: () => renameChat(chat) },
    ui.pinItem ? ui.pinItem('chats', chat.id) : null,
    { label: 'Move to a project', icon: 'book', onClick: () => moveDialog([chat.id]) },
    { label: 'Export', icon: 'download', onClick: () => exportDialog({ ids: [chat.id] }, 'this chat', 1) },
    ...(S.chatHooks || []).flatMap((hk) => (hk.chatMenuItems ? (hk.chatMenuItems(chat, ent, hookCtx()) || []) : [])),
    ent.raw ? null : (trainingOf(chat) ? { label: 'Teach it what you judged', icon: 'cap', onClick: () => learnDialog(chat.persona_id) }
      : (S.chat && S.chat.id === chat.id ? { label: 'Training…', icon: 'cap', onClick: () => togglePanel(true, 'settings') } : null)),
    ent.raw ? null : { label: `Edit ${ent.name}`, icon: 'sliders', onClick: () => go(`#/models/${ent.id}`) },
    'sep',
    { label: 'Delete chat', icon: 'trash', danger: true, onClick: () => deleteChats([chat.id]) },
  ]);
}

export async function renameChat(chat) {
  const title = await promptDialog({ title: 'Rename chat', value: chat.title, confirm: 'Rename', maxlength: '120' });
  if (title == null || !title.trim()) return;
  try {
    const r = await api('PATCH', `/api/chats/${chat.id}`, { title });
    mergeChat(r.chat);
    ui.renderSidebar();
  } catch (e) { showError(e); }
}

export async function moveChats(ids, folderId) {
  try {
    await api('POST', '/api/chats/batch', { ids, action: 'move', folder_id: folderId });
    for (const c of S.chats) if (ids.includes(c.id)) c.folder_id = folderId;
    if (S.chat && ids.includes(S.chat.id)) S.chat.folder_id = folderId;
    ui.renderSidebar();
    return true;
  } catch (e) { showError(e); return false; }
}

export function moveDialog(ids, after) {
  const current = ids.length === 1 ? (chatById(ids[0]) || {}).folder_id || null : undefined;
  const done = async (fid) => { if (await moveChats(ids, fid) && after) after(); };
  const row = (label, ic, fn, isCurrent) => h('button.pick-row', { type: 'button', class: isCurrent ? 'current' : '', onclick: () => { m.close(); fn(); } },
    icon(ic, 18), h('span', label), isCurrent ? icon('check', 16) : null);
  const m = openModal({
    title: ids.length === 1 ? 'Move to a project' : `Move ${ids.length} chats to a project`,
    body: h('div.pick-list',
      row('No project', 'chat', () => done(null), current === null),
      S.folders.map((f) => row(f.name, 'book', () => done(f.id), current === f.id)),
      row('New project…', 'plus', async () => {
        const name = await promptDialog({ title: 'New project', placeholder: 'Its name: Research, Product launch…', confirm: 'Create', maxlength: '60' });
        if (!name || !name.trim()) return;
        try {
          const r = await api('POST', '/api/folders', { name });
          S.folders.push(r.folder);
          await done(r.folder.id);
        } catch (e) { showError(e); }
      })),
  });
}

/** spec is { ids }, { folder_id } or { all: true }. */
export function exportDialog(spec, what, count) {
  const run = async (format) => {
    m.close();
    try {
      const { blob, filename } = await apiBlob('POST', '/api/export', { ...spec, format });
      downloadBlob(filename, blob);
    } catch (e) { showError(e); }
  };
  const choice = (ic, title, text, format) => h('button.pick-row.tall', { type: 'button', onclick: () => run(format) },
    icon(ic, 20), h('span', h('strong', title), h('small', text)));
  const m = openModal({
    title: `Export ${what}`,
    body: h('div.pick-list',
      choice('box', 'A file you can import again', 'Keeps everything: messages, attachments, folders, the models and their settings (without pictures). Import it here later, or in another account.', 'json'),
      choice('file', 'Markdown, for reading', count === 1 ? 'A .md file that opens in any editor.' : 'One .md file per chat, together in a .zip.', 'md'),
      ...(S.chatHooks || []).flatMap((hk) => (hk.exportChoices ? (hk.exportChoices(spec, what, count, (fmt) => run(fmt), choice) || []) : []))),
  });
}

export async function importChats(folderId = null) {
  const files = await pickFile('.json,application/json', true);
  const sum = { chats: 0, personas: 0, folders: 0 };
  for (const f of files) {
    try {
      const r = await api('POST', '/api/import', { bundle: JSON.parse(await f.text()), folder_id: folderId });
      for (const k of Object.keys(sum)) sum[k] += r[k] || 0;
    } catch (e) { showError(e instanceof SyntaxError ? new Error(`${f.name} is not a chat export file.`) : e); }
  }
  if (!sum.chats) return;
  await ui.reloadData();
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  toast(`Imported ${n(sum.chats, 'chat')}${sum.personas ? ` and ${n(sum.personas, 'model')}` : ''}`);
}

export async function deleteChats(ids, after) {
  // one chat goes straight to the trash (it can be brought back); several ask first
  if (ids.length > 1 && !(await confirmDialog({ title: `Delete ${ids.length} chats?`, message: 'They move to the trash, where they stay for 3 days before being removed for good.', confirm: `Delete ${ids.length} chats`, danger: true }))) return;
  try {
    await api('POST', '/api/chats/batch', { ids, action: 'delete' });
    S.chats = S.chats.filter((c) => !ids.includes(c.id));
    S.trash = (S.trash || 0) + ids.length;
    for (const id of ids) delete S.drafts[id];
    toast(ids.length === 1 ? 'Moved to the trash. It stays there for 3 days.' : `${ids.length} chats moved to the trash for 3 days.`);
    if (after) after();
    if (S.chat && ids.includes(S.chat.id)) { S.chat = null; go('#/new'); }
    ui.renderSidebar();
  } catch (e) { showError(e); }
}

// ---------------------------------------------------------------- choosing who to talk to
function pickModel(chat) {
  const choose = async (target) => {
    m.close();
    if (chat.draft) {
      if (chat.opening && chat.opening.ctrl) chat.opening.ctrl.abort();
      chat.opening = null; // another model: another opening
      chat.persona_id = target.persona_id || null;
      chat.model = target.persona_id ? personaById(target.persona_id).base_model : target.model;
      if (chat.overrides.traits) delete chat.overrides.traits;
      if (view) build(view.main);
      return;
    }
    try {
      const r = await api('PATCH', `/api/chats/${chat.id}`, target.persona_id ? { persona_id: target.persona_id } : { persona_id: null, model: target.model });
      for (const o of [chat.overrides, (chatById(chat.id) || {}).overrides]) if (o) delete o.base_model; // the new model runs on its own Ollama model
      mergeChat(r.chat);
      ui.renderSidebar();
      if (view && view.id === chat.id) build(view.main);
    } catch (e) { showError(e); }
  };
  const box = h('div');
  let filter = '';
  const many = S.personas.length + S.ollama.models.length > 8;
  const search = h('input.field', { type: 'search', placeholder: 'Filter', 'aria-label': 'Filter models' });
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); paint(); });
  const row = (target, lead, name, tag, current, warn) => h('div.model-row', { class: current ? 'current' : '' },
    h('button.model-main', { type: 'button', onclick: () => choose(target) }, lead,
      h('span.model-text', h('span.model-name', name), tag ? h('small', tag) : null), warn ? h('span.tag.warn', 'not installed') : null),
    iconBtn(isDefault(target) ? 'starFill' : 'star', isDefault(target) ? 'New chats open with this one' : 'Open new chats with this one',
      async () => { await setDefault(target); paint(); }, isDefault(target) ? 'tiny star on' : 'tiny star'));
  const paint = () => {
    const ps = S.personas.filter((p) => !filter || p.name.toLowerCase().includes(filter) || p.base_model.toLowerCase().includes(filter));
    const all = S.ollama.models.filter((om) => !filter || om.name.toLowerCase().includes(filter));
    const ms = all.filter((om) => !om.cloud);
    const cs = all.filter((om) => om.cloud); // Settings > Cloud models
    clear(box,
      h('div.pick-title', 'Smart modes'),
      h('div.model-grid', h('div.model-row', { class: !chat.persona_id && chat.model === 'auto' ? 'current' : '' },
        h('button.model-main', { type: 'button', onclick: () => choose({ model: 'auto' }) },
          avatar(rawEntity('auto'), 26),
          h('span.model-text',
            h('span.model-name', modelName('auto')),
            h('small', 'Fast (local) · Deep (strong local) · Cloud (Privacy Shield)'))),
        iconBtn('palette', 'Customize name and icon', () => import('./models.js').then((mod) => mod.lookDialog('auto', () => { paint(); if (view) build(view.main); })), 'tiny'),
        iconBtn(isDefault({ model: 'auto' }) ? 'starFill' : 'star', isDefault({ model: 'auto' }) ? 'New chats open with this one' : 'Open new chats with this one',
          async () => { await setDefault({ model: 'auto' }); paint(); }, isDefault({ model: 'auto' }) ? 'tiny star on' : 'tiny star'))),
      ps.length ? h('div.pick-title', 'Your models') : null,
      h('div.model-grid', ps.map((p) => row({ persona_id: p.id }, avatar(p, 30), p.name, modelName(p.base_model), chat.persona_id === p.id, !modelInstalled(p.base_model)))),
      ms.length ? h('div.pick-title', 'Plain Ollama models') : null,
      h('div.model-grid', ms.map((om) => row({ model: om.name }, avatar(rawEntity(om.name), 26), modelName(om.name), om.params, !chat.persona_id && chat.model === om.name, false))),
      cs.length ? h('div.pick-title', 'Cloud models: what you write leaves this computer') : null,
      h('div.model-grid', cs.map((om) => row({ model: om.name }, avatar(rawEntity(om.name), 26), modelName(om.name), om.cloud, !chat.persona_id && chat.model === om.name, false))),
      !ps.length && !ms.length && !cs.length ? h('p.dim', filter ? 'Nothing matches that.' : (S.ollama.ok ? 'No models yet.' : (S.ollama.error || 'Ollama is not reachable.'))) : null);
  };
  paint();
  const m = openModal({
    title: chat.draft ? 'Who do you want to talk to?' : 'Who continues this chat?', wide: true,
    body: h('div',
      chat.draft ? null : h('p.modal-text.dim', 'The conversation so far stays; the next reply comes from the model you pick.'),
      many ? search : null, box,
      h('p.hint.pick-foot', icon('starFill', 13), ' marks the model that new chats open with.')),
    actions: [{ label: 'Manage models', onClick: (close) => { close(); go('#/models'); } }, { label: 'Close', kind: 'primary', submit: true }],
  });
}
