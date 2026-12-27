// Today: the list for the day, a list for later, and a page of notes. Nothing to do with the models: a place to plan
// the day next to them. Unfinished tasks stay until they are done; what you finish today shows under the list.
// Remove this whole folder (extras/today) to remove Today from the app.

const DAY = 864e5;
const dayKey = (t) => new Date(t).toDateString();
const newId = () => Math.random().toString(36).slice(2, 10);

// the weather, drawn in a few strokes: sun, moon, clouds, rain, snow, storm, fog
const SKY = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1"/>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
  part: '<path d="M8 8.5V7M3.8 10.3l1 .7M12.2 10.3l-1 .7"/><path d="M5.5 13.5a3 3 0 0 1 5.6-1.6"/><path d="M8 19h9a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6 1.4A2.8 2.8 0 0 0 8 19z"/>',
  cloud: '<path d="M7 18.5h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 18.5z"/>',
  rain: '<path d="M7 14.5h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14.5z"/><path d="M8.5 17.5l-1 2.5M12.5 17.5l-1 2.5M16.5 17.5l-1 2.5"/>',
  snow: '<path d="M7 14.5h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14.5z"/><path d="M8.5 18v.01M12 19.5v.01M15.5 18v.01M10 21v.01M14 21v.01"/>',
  storm: '<path d="M7 14.5h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14.5z"/><path d="M12.5 15.5l-2 3h3l-2 3"/>',
  fog: '<path d="M4 10h16M6 14h12M4 18h16"/>',
};
const skyOf = (code, day = true) => code >= 95 ? 'storm' : (code >= 71 && code <= 77) || code === 85 || code === 86 ? 'snow' : code >= 51 ? 'rain'
  : code === 45 || code === 48 ? 'fog' : code === 3 ? 'cloud' : code === 2 ? 'part' : day ? 'sun' : 'moon';

export async function render(body, c) {
  const { h, clear, icon, iconBtn, api, toast, showError, openMenu, debounce, promptDialog, parseRemind, remindWhen, renderMarkdown } = c;
  if (!document.getElementById('today-css')) document.head.append(h('link', { id: 'today-css', rel: 'stylesheet', href: '/extras/today/page.css' }));

  let d;
  try { d = await api('GET', '/api/x/today'); } catch (e) { clear(body, h('p.warn-text', e.message)); return; }
  let showDone = localStorage.getItem('today.done') !== 'hidden';
  let editing = null; // id of the task being edited
  let dragId = null;

  const head = h('header.td-head');
  const sky = h('div.td-sky', { hidden: true });
  const radarCard = h('section.td-radar', { hidden: true });
  let about = {};
  api('GET', '/api/about').then((a) => { about = a; paintHead(); }).catch(() => {});
  const list = h('div.td-list', { role: 'list', 'aria-label': 'Today' });
  const done = h('section.td-done');
  const later = h('div.td-list.small', { role: 'list', 'aria-label': 'Later' });
  const savedEl = h('span.td-saved');
  const notes = h('textarea.td-notes', { placeholder: 'Notes, ideas, a phone number, anything…', 'aria-label': 'Notes', spellcheck: 'true' });
  notes.value = d.notes;
  const grow = () => {
    if (window.innerWidth > 960) { notes.style.height = ''; return; }
    notes.style.height = 'auto';
    notes.style.height = `${Math.max(notes.scrollHeight, 150)}px`;
  };
  notes.addEventListener('input', () => { d.notes = notes.value; grow(); save(); });

  const addBox = (where, placeholder) => {
    const input = h('input.td-add-input', { type: 'text', placeholder, maxlength: '300', 'aria-label': placeholder });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      let t = input.value.trim();
      const star = /^!|!$/.test(t);
      t = t.replace(/^!+\s*|\s*!+$/g, '') || t;
      d.tasks.push({ id: newId(), t, done: null, star, list: where, added: Date.now() / 1000 });
      input.value = '';
      paint(); save();
    });
    return h('label.td-add', { class: where }, h('span.td-add-icon', icon('plus', 15)), input,
      where === 'today' ? h('span.td-add-hint', h('kbd', '!'), ' important') : null);
  };
  const addToday = addBox('today', 'Add a task');
  const addLater = addBox('later', 'Add something for later');

  clear(body, h('div.td',
    h('div.td-top', head, sky),
    h('div.td-grid',
      h('div.td-main',
        h('div.td-tasks-box',
          addToday,
          h('div.td-tasks-scroll', list, done)),
        radarCard),
      h('aside.td-side',
        h('section.td-sec.td-later-sec', h('h2.td-sec-h', 'Later'), addLater, later),
        h('section.td-sec.td-notes-sec', h('h2.td-sec-h', 'Notes', savedEl), notes)))));
  requestAnimationFrame(grow);

  // ------------------------------------------------------------ saving: the whole page, a moment after a change
  const flash = (t) => { clear(savedEl, t); setTimeout(() => { if (savedEl.textContent === t) clear(savedEl); }, 1200); };
  const save = debounce(async () => {
    try {
      const r = await api('POST', '/api/x/today', { rev: d.rev, tasks: d.tasks, notes: d.notes });
      d.rev = r.rev;
      if (c.ui && c.ui.armReminders) c.ui.armReminders(r.tasks);
      flash('Saved');
    } catch (e) {
      if (e.status === 409) { toast(e.message); d = await api('GET', '/api/x/today'); notes.value = d.notes; grow(); paint(); } else showError(e);
    }
  }, 400);

  // ------------------------------------------------------------ the page
  function since(t) {
    const days = Math.round((new Date(dayKey(Date.now())) - new Date(dayKey(t * 1000))) / DAY);
    if (days < 1) return null;
    return days === 1 ? 'from yesterday' : days < 7 ? `since ${new Date(t * 1000).toLocaleDateString('en-GB', { weekday: 'short' })}` : `${days} days`;
  }

  function row(task) {
    const small = task.list === 'later';
    const check = h('button.td-check', { type: 'button', role: 'checkbox', 'aria-checked': String(!!task.done), 'aria-label': task.done ? 'Not done' : 'Done',
      onclick: () => toggle(task, el) }, icon('check', 13));
    const text = editing === task.id
      ? h('input.td-edit', { type: 'text', value: task.t, maxlength: '300', 'aria-label': 'Task' })
      : h('span.td-text', { onclick: () => { if (!task.done) { editing = task.id; paint(); } } }, task.t);
    if (editing === task.id) {
      const finish = (keep) => {
        if (editing !== task.id) return;
        editing = null;
        const v = text.value.trim();
        if (keep && v) task.t = v; else if (keep && !v) d.tasks = d.tasks.filter((x) => x !== task);
        paint(); save();
      };
      text.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
      text.addEventListener('blur', () => finish(true));
      requestAnimationFrame(() => { text.focus(); text.setSelectionRange(text.value.length, text.value.length); });
    }
    const age = !task.done && !small ? since(task.added) : null;
    const el = h('div.td-task', { role: 'listitem', class: [task.done ? 'is-done' : '', task.star ? 'star' : ''].join(' '), draggable: editing !== task.id && !task.done, 'data-id': task.id },
      check, text,
      task.at && !task.done ? h('button.td-at', { type: 'button', class: task.rung ? 'rung' : '', title: task.rung ? 'Reminded' : 'Reminder: click to change', onclick: () => remindAt(task) },
        icon('bell', 12), remindWhen(task.at * 1000)) : null,
      age ? h('span.td-age', age) : null,
      h('span.td-actions',
        task.done ? null : h('button.td-star', { type: 'button', title: task.star ? 'Not important' : 'Important', 'aria-pressed': String(task.star), onclick: () => { task.star = !task.star; paint(); save(); } }, icon(task.star ? 'starFill' : 'star', 14)),
        small ? [iconBtn('up', 'Move to today', () => { task.list = 'today'; task.added = Date.now() / 1000; paint(); save(); }, 'tiny'),
            iconBtn('more', 'More', (e) => openMenu(e.currentTarget, [
              task.done ? null : { label: task.at ? 'Change the reminder' : 'Remind me…', icon: 'bell', onClick: () => remindAt(task) },
              task.done ? null : { label: 'Move to today', icon: 'up', onClick: () => { task.list = 'today'; task.added = Date.now() / 1000; paint(); save(); } },
              { label: 'Edit', icon: 'edit', onClick: () => { editing = task.id; paint(); } },
              'sep',
              { label: 'Delete', icon: 'trash', danger: true, onClick: () => { d.tasks = d.tasks.filter((x) => x !== task); paint(); save(); } }], { align: 'right' }), 'tiny')]
          : iconBtn('more', 'More', (e) => openMenu(e.currentTarget, [
            task.done ? null : { label: task.at ? 'Change the reminder' : 'Remind me…', icon: 'bell', onClick: () => remindAt(task) },
            task.done ? null : { label: 'Move to later', icon: 'clock', onClick: () => { task.list = 'later'; paint(); save(); } },
            { label: 'Edit', icon: 'edit', onClick: () => { editing = task.id; paint(); } },
            'sep',
            { label: 'Delete', icon: 'trash', danger: true, onClick: () => { d.tasks = d.tasks.filter((x) => x !== task); paint(); save(); } }], { align: 'right' }), 'tiny')));
    // dragging to put in order (and from one list to the other)
    el.addEventListener('dragstart', (e) => { dragId = task.id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', task.t); });
    el.addEventListener('dragend', () => { dragId = null; el.classList.remove('dragging'); for (const x of body.querySelectorAll('.drop-before, .drop-after, .drop-target')) x.classList.remove('drop-before', 'drop-after', 'drop-target'); });
    el.addEventListener('dragover', (e) => {
      if (!dragId || dragId === task.id || task.done) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      el.classList.toggle('drop-after', after); el.classList.toggle('drop-before', !after);
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const after = el.classList.contains('drop-after');
      el.classList.remove('drop-before', 'drop-after');
      const moving = d.tasks.find((x) => x.id === dragId);
      if (!moving || moving === task) return;
      d.tasks.splice(d.tasks.indexOf(moving), 1);
      moving.list = task.list;
      d.tasks.splice(d.tasks.indexOf(task) + (after ? 1 : 0), 0, moving);
      paint(); save();
    });
    return el;
  }

  async function remindAt(task) { // a time for this task: a notice comes then
    const v = await promptDialog({ title: task.at ? 'Change the reminder' : 'Remind me', confirm: 'Set', maxlength: '40',
      value: task.at ? new Date(task.at * 1000).toTimeString().slice(0, 5) : '', placeholder: '18:00 · in 20 min · tomorrow 9:00 (empty: no reminder)' });
    if (v == null) return;
    if (!v.trim()) { delete task.at; delete task.rung; paint(); save(); return; }
    const r = parseRemind(`${v.trim()} x`);
    if (!r) { toast('Try 18:00, in 20 min, or tomorrow 9:00.', 'error'); return; }
    task.at = r.at / 1000; task.rung = false;
    paint(); save();
    toast(`Reminder: ${remindWhen(r.at)}`);
  }

  function toggle(task, el) {
    if (task.done) { task.done = null; paint(); save(); return; }
    task.done = Date.now() / 1000;
    el.classList.add('is-done', 'just-done');
    if (task.list === 'today') window.dispatchEvent(new window.CustomEvent('today:done', { detail: { left: d.tasks.filter((t) => t.list === 'today' && !t.done).length } })); // the companion cheers
    el.querySelector('.td-check').setAttribute('aria-checked', 'true');
    paintHead();
    setTimeout(() => { paint(); }, 650); // a moment to see it ticked, then it goes under the list
    save();
  }

  function paintHead() {
    const now = new Date();
    const mine = d.tasks.filter((t) => t.list === 'today' && (!t.done || dayKey(t.done * 1000) === dayKey(now)));
    const n = mine.length, k = mine.filter((t) => t.done).length;
    const r = 15, len = 2 * Math.PI * r;
    clear(head,
      h('div.td-date',
        h('p.td-kicker', now.toLocaleDateString('en-GB', { weekday: 'long' }),
          about.birthday && about.birthday.slice(-5) === `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` ? h('span.td-bday', ' · happy birthday 🎂') : null),
        h('h1', now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }))),
      n ? h('div.td-progress', { title: `${k} of ${n} done` },
        h('span', { html: `<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="${r}" class="track"/><circle cx="18" cy="18" r="${r}" class="bar" style="stroke-dasharray:${len};stroke-dashoffset:${len * (1 - k / n)}"/></svg>` }),
        h('span.td-count', h('b', String(k)), `/${n}`)) : null);
  }

  function paint() {
    paintHead();
    const today = dayKey(Date.now());
    const open = d.tasks.filter((t) => t.list === 'today' && !t.done);
    const finished = d.tasks.filter((t) => t.list === 'today' && t.done && dayKey(t.done * 1000) === today).sort((a, b) => b.done - a.done);
    clear(list, open.length ? open.map(row)
      : h('div.td-empty', finished.length
        ? [h('span.td-empty-ic.ok', icon('check', 18)), h('b', 'All done'), h('span', 'Nothing left for today. Enjoy the rest of it.')]
        : [h('span.td-empty-ic', icon('tasks', 18)), h('b', 'A clear day'), h('span', 'What is the one thing that would make today a good day?')]));
    clear(done, finished.length ? [
      h('button.td-done-head', { type: 'button', 'aria-expanded': String(showDone), onclick: () => { showDone = !showDone; localStorage.setItem('today.done', showDone ? 'shown' : 'hidden'); paint(); } },
        icon(showDone ? 'down' : 'right', 13), `Done today`, h('small', String(finished.length))),
      showDone ? h('div.td-list', finished.map(row)) : null] : null);
    if (c.ui && c.ui.setTodayCount) c.ui.setTodayCount(open.length); // the badge in the sidebar
    const wait = d.tasks.filter((t) => t.list === 'later' && !t.done);
    clear(later, wait.length ? wait.map(row) : h('p.td-note', 'Things for another day. When their time comes, the arrow (or a drag) moves them to today.'));
  }

  // ------------------------------------------------------------ the weather of your town (Settings > Account)
  async function paintSky(fresh) {
    let w;
    try { w = (await api('GET', `/api/weather${fresh ? '?fresh=1' : ''}`)).weather; } catch { return; }
    if (!w) {
      sky.hidden = false;
      sky.classList.add('is-empty');
      clear(sky, h('a.td-sky-empty', { href: '#/settings?tab=Account' }, icon('globe', 13), 'Set town for weather'));
      return;
    }
    sky.hidden = false;
    sky.classList.remove('is-empty');
    const n = w.now;
    const draw = (code, day, size = 24) => h('span.td-sky-ic', { html: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SKY[skyOf(code, day)]}</svg>` });
    const t = (v) => (v == null ? '–' : `${Math.round(v)}°`);
    const when = w.at ? new Date(w.at * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
    const [today, ...next] = w.days || [];
    const condBits = [
      n ? n.words : 'No weather',
      today ? `${t(today.max)} / ${t(today.min)}` : null,
      today && today.rain_chance != null ? `rain ${today.rain_chance}%` : null,
    ].filter(Boolean).join(' · ');
    const forecastBits = next.slice(0, 2).map((x) => {
      const wd = new Date(`${x.date}T12:00`).toLocaleDateString('en-GB', { weekday: 'short' });
      return `${wd} ${t(x.max)}/${t(x.min)}`;
    });
    const subParts = [w.town, ...forecastBits, w.stale ? `offline ${when || '—'}` : when].filter(Boolean).join(' · ');
    clear(sky,
      h('div.td-sky-main',
        n ? draw(n.code, n.day, 24) : null,
        h('b.td-sky-temp', n ? t(n.t) : '–'),
        h('span.td-sky-cond', condBits)),
      h('button.td-sky-sub', { type: 'button', title: 'Refresh weather', onclick: () => paintSky(true) }, subParts));
  }
  paintSky(false);

  const hasRadar = (c.S && Array.isArray(c.S.extras)) && c.S.extras.some((x) => x.id === 'radar') && !(c.toolHidden && c.toolHidden('radar'));
  let radarTab = 'headlines';
  let radarData = null;
  function renderRadarCard() {
    const rd = radarData;
    if (!rd) { radarCard.hidden = true; return; }
    const enabled = (rd.sources || []).some((s) => s && s.enabled !== false);
    if (!enabled) { radarCard.hidden = true; return; }
    radarCard.hidden = false;
    const autoOn = !!(rd.prefs && rd.prefs.auto_refresh);
    const hasDigest = !!(rd.digest && rd.digest.markdown);
    if (!hasDigest && radarTab === 'briefing') radarTab = 'headlines';

    const tabs = hasDigest ? h('div.td-radar-tabs', { role: 'tablist' },
      ['headlines', 'briefing'].map((tab) => h('button.td-radar-tab', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(radarTab === tab),
        class: radarTab === tab ? 'on' : '',
        onclick: () => { radarTab = tab; renderRadarCard(); },
      }, tab === 'headlines' ? 'Headlines' : 'Briefing'))) : null;

    const toggleBtn = h('button.td-radar-auto', {
      type: 'button',
      class: autoOn ? 'on' : '',
      title: 'Auto-refresh Radar & weather when L1øıd opens',
      onclick: async () => {
        try {
          await api('POST', '/api/x/radar/prefs', { auto_refresh: !autoOn });
          rd.prefs = { ...(rd.prefs || {}), auto_refresh: !autoOn };
          renderRadarCard();
        } catch (e) { showError(e); }
      },
    }, h('span.td-dot'), autoOn ? 'Auto on' : 'Auto off');

    const openLink = h('a.td-radar-open', { href: '#/x/radar' }, 'Open ↗');
    const items = (rd.items || []).slice(0, 3);
    const content = radarTab === 'briefing' && hasDigest
      ? h('div.td-radar-md.md', { html: renderMarkdown ? renderMarkdown(rd.digest.markdown) : rd.digest.markdown })
      : items.length
        ? h('div.td-radar-list', items.map((it) =>
          h('a.td-radar-link', { href: it.url, target: '_blank', rel: 'noopener noreferrer', title: it.title || '' },
            h('span.td-radar-title', it.title || 'Untitled'),
            h('small', it.source || 'Feed'))))
        : h('p.td-note', 'No headlines cached yet — open Radar to refresh.');

    clear(radarCard,
      h('div.td-radar-head',
        h('h2.td-sec-h', 'Radar'),
        tabs,
        h('div.td-radar-acts', toggleBtn, openLink)),
      content);
  }
  async function paintRadar() {
    if (!hasRadar) { radarCard.hidden = true; return; }
    try { radarData = await api('GET', '/api/x/radar/today?fresh=1'); } catch { radarCard.hidden = true; return; }
    if (!body.isConnected) return;
    renderRadarCard();
  }
  paintRadar();
  const onRadarUpdated = () => { if (body.isConnected) paintRadar(); };
  window.addEventListener('radar:updated', onRadarUpdated);

  const onRing = () => setTimeout(async () => { // the clock marked it as rung: the page takes that in
    if (!body.isConnected) { window.removeEventListener('reminder', onRing); return; }
    try { const x = await api('GET', '/api/x/today'); d.rev = x.rev; for (const t of x.tasks) { const mine = d.tasks.find((y) => y.id === t.id); if (mine && t.rung) mine.rung = true; } paint(); } catch { /* fine */ }
  }, 2000);
  window.addEventListener('reminder', onRing);

  const acceptDrop = (container, targetList) => {
    container.addEventListener('dragover', (e) => {
      if (!dragId) return;
      e.preventDefault();
      container.classList.add('drop-target');
    });
    container.addEventListener('dragleave', (e) => {
      if (!container.contains(e.relatedTarget)) container.classList.remove('drop-target');
    });
    container.addEventListener('drop', (e) => {
      e.preventDefault();
      container.classList.remove('drop-target');
      const moving = d.tasks.find((x) => x.id === dragId);
      if (!moving) return;
      d.tasks.splice(d.tasks.indexOf(moving), 1);
      moving.list = targetList;
      if (targetList === 'today') moving.added = Date.now() / 1000;
      d.tasks.push(moving);
      paint(); save();
    });
  };
  acceptDrop(list, 'today');
  acceptDrop(later, 'later');

  paint();
  // past midnight the page turns to the new day by itself
  let shown = dayKey(Date.now());
  const tick = setInterval(() => {
    if (!body.isConnected) { clearInterval(tick); window.removeEventListener('reminder', onRing); window.removeEventListener('radar:updated', onRadarUpdated); return; }
    if (dayKey(Date.now()) !== shown) { shown = dayKey(Date.now()); paint(); }
    if (Date.now() - skyAt > 3600e3) { skyAt = Date.now(); paintSky(false); } // the server asks again at most once an hour
  }, 60000);
  let skyAt = Date.now();
  return () => { clearInterval(tick); window.removeEventListener('reminder', onRing); window.removeEventListener('radar:updated', onRadarUpdated); };
}
