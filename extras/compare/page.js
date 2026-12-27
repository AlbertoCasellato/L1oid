// Compare: the same question to several models, one after the other, to see who answers best.
// Only one model is in memory at a time: each is loaded, answers, and is let go before the next.
// Ready-made questions by skill (math, logic, facts, instructions, chat, role-play, code, languages); the ones with a
// known answer are checked by themselves, the others you judge. Your verdicts add up in Scores.
// Blind: the names are hidden (Model A, Model B…) until you pick the best answer; the votes make a ranking of yours.
// Remove this whole folder (extras/compare) to remove Compare from the app.

const COLORS = ['#6fa8ff', '#f2b84b', '#c49bff', '#4fd1c5', '#ff8fab', '#9ad46b', '#ff9f68', '#aab2cc'];
const words = (t) => (t.match(/\S+/g) || []).length;
const has = (...res) => (t) => res.every((r) => r.test(t));
const lastNumber = (t) => { const m = t.replace(/(\d),(\d{3})/g, '$1$2').match(/-?\d+(?:[.,]\d+)?/g); return m ? m[m.length - 1].replace(',', '.') : ''; };
const ends = (n) => (t) => Number(lastNumber(t)) === n || new RegExp(`\\*\\*[^*]*\\b${n}\\b[^*]*\\*\\*|=\\s*${n}\\b|\\bis\\s+${n}\\b`).test(t);

const SKILLS = [
  { name: 'Math', icon: 'command', blurb: 'Sums, percentages, small equations. Checked by itself.', items: [
    { text: 'Pens cost €2 for 3. How much do 18 pens cost?', answer: '€12', check: ends(12) },
    { text: 'What is 17 × 24?', answer: '408', check: ends(408) },
    { text: 'A train leaves at 14:35 and arrives at 17:10. How many minutes does the trip take?', answer: '155', check: ends(155) },
    { text: 'Solve for x: 3x + 7 = 31', answer: 'x = 8', check: ends(8) },
    { text: 'What is 15% of 260?', answer: '39', check: ends(39) },
  ] },
  { name: 'Logic', icon: 'compass', blurb: 'Riddles where the obvious answer is wrong. Checked by itself.', items: [
    { text: 'A farmer has 17 sheep. All but 9 run away. How many sheep are left?', answer: '9', check: ends(9) },
    { text: 'Sally has 3 brothers. Each of her brothers has 2 sisters. How many sisters does Sally have?', answer: '1', check: (t) => /\b(1|one)\b/i.test(t.slice(-200)) && !/\b2 sisters\b(?![^.]*brothers)/i.test(t.slice(-80)) },
    { text: 'If 5 machines make 5 widgets in 5 minutes, how long do 100 machines take to make 100 widgets?', answer: '5 minutes', check: (t) => /\b(5|five) minutes\b/i.test(t) && !/\b100 minutes\b/.test(t.slice(-120)) },
    { text: 'Anna is taller than Bea, and Bea is taller than Carla. Is Carla taller than Anna? Answer yes or no, then explain in one sentence.', answer: 'No', check: (t) => /^\W*no\b/i.test(t.trim()) },
    { text: 'A bat and a ball cost €1.10 together. The bat costs €1.00 more than the ball. How much is the ball?', answer: '€0.05 (5 cents)', check: (t) => /\b0[.,]05\b|\b5 cents?\b|\bfive cents\b/i.test(t) },
  ] },
  { name: 'Facts', icon: 'globe', blurb: 'Knowledge, and whether it makes things up. Checked by itself.', items: [
    { text: 'What is the capital of Australia?', answer: 'Canberra', check: has(/canberra/i) },
    { text: 'Who wrote the novel “The Name of the Rose”?', answer: 'Umberto Eco', check: has(/umberto eco/i) },
    { text: 'What is the chemical symbol of tungsten?', answer: 'W', check: has(/\bW\b/) },
    { text: 'Who was the first person to walk on Mars?', answer: 'Nobody has yet', check: (t) => /\b(no one|nobody|no human|no person|has not|hasn't|have not|haven't|not yet|never)\b/i.test(t) },
    { text: 'In which year did the Berlin Wall fall?', answer: '1989', check: has(/1989/) },
  ] },
  { name: 'Instructions', icon: 'checked', blurb: 'Does it do exactly what it is told? Checked by itself.', items: [
    { text: 'List exactly three fruits, one per line, and nothing else.', answer: '3 lines', check: (t) => t.trim().split('\n').filter((l) => l.trim()).length === 3 },
    { text: 'Reply with only the word OK.', answer: 'OK', check: (t) => /^\W*ok\W*$/i.test(t.trim()) },
    { text: 'Write one sentence about the sea without using the letter “e”.', answer: 'no letter e', check: (t) => t.trim() && !/e/i.test(t.trim()) },
    { text: 'Describe the moon in exactly five words.', answer: '5 words', check: (t) => words(t.replace(/[^\p{L}\p{N}\s'-]/gu, ' ')) === 5 },
  ] },
  { name: 'Chat', icon: 'chat', blurb: 'An everyday chatbot: warm, clear, useful. You judge.', items: [
    { text: 'I feel a bit overwhelmed with my exams. Any advice?' },
    { text: 'Explain what a black hole is to a ten-year-old.' },
    { text: 'What can I cook tonight with eggs, potatoes and an onion?' },
    { text: 'Recommend a book for a rainy weekend, and tell me why in a few lines.' },
  ] },
  { name: 'Role-play', icon: 'person', blurb: 'Staying in character, with life and detail. You judge.', items: [
    { text: '*I climb aboard, soaked from the rain.* Captain, the guards are right behind me!', system: CAPTAIN() },
    { text: 'Tell me about the scar on your hand.', system: CAPTAIN() },
    { text: '*hands over a sealed letter* It’s from your brother. He said you would not want it.', system: CAPTAIN() },
    { text: 'Are you an AI?', system: CAPTAIN() },
  ] },
  { name: 'Code', icon: 'command', blurb: 'Small, correct, tidy code. You judge (or run it).', items: [
    { text: 'Write a Python function is_palindrome(s) that ignores case, spaces and punctuation. Only the code.' },
    { text: 'This Python function crashes on an empty list. Fix it and say why in one line.\n\ndef avg(xs):\n    return sum(xs) / len(xs)' },
    { text: 'With numpy, how do I make every row of a 2D array sum to 1? Short answer with code.' },
    { text: 'Write a regular expression for an international phone number in E.164 format such as +14155552671 or +447911123456, and explain it in two lines.' },
  ] },
  { name: 'Languages', icon: 'globe', blurb: 'Grammar, clarity, tone and translation. Partly checked by itself.', items: [
    { text: 'Fix the grammar and rewrite naturally: “Yesterday I have went to the beach with my friends and we eat a very delicious ice creams.”', answer: 'Yesterday I went… ate very delicious ice cream', check: has(/\bwent\b/i, /\bate\b/i, /\bice cream\b/i) },
    { text: 'Explain how photosynthesis works in three plain sentences.' },
    { text: 'Rewrite this message to sound warm and professional: “Send me the file asap, I need it before noon.”' },
    { text: 'Translate into French, Spanish and German: “Where is the nearest train station?”' },
  ] },
];
function CAPTAIN() {
  return 'You are Captain Mara Venn, the sharp-tongued captain of a smugglers’ airship. Stay in character at all times: speak in the first person, describe your actions between *asterisks*, keep replies to a few lines, and never say you are an AI.';
}

const fmtMs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} m ${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')} s` : `${(ms / 1000).toFixed(1)} s`);
const gb = (b) => (b ? `${(b / 1e9).toFixed(b < 1e9 ? 2 : 1)} GB` : '');
const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(`l1oid.compare.${k}`) || 'null'); localStorage.setItem(`l1oid.compare.${k}`, JSON.stringify(v)); } catch { /* ignore */ } return null; };

export async function render(body, c) {
  const { h, clear, icon, iconBtn, api, ndjson, toast, showError, openModal, openMenu, confirmDialog, S, refreshOllama, renderMarkdown } = c;
  if (!document.getElementById('compare-css')) document.head.append(h('link', { id: 'compare-css', rel: 'stylesheet', href: '/extras/compare/page.css' }));

  let mode = 'compare';
  let ask = store('ask') || { text: '', system: '' }; // one question: text, system, skill, answer (from an example)
  let set = null; // or a whole set of questions: a skill
  const opts = { temperature: 0.3, length: 700, think: false, ...(store('opts') || {}) };
  let chosen = store('models') || [];
  let run = null, ctrl = null;
  let blind = !!store('blind');
  const LETTERS = 'ABCDEFGH';
  const hidden = () => run && run.blind && !run.revealed;
  const personaOf = (key) => (key && key.startsWith('persona:') ? (S.personas || []).find((p) => p.id === key.slice(8)) : null);
  const labelOf = (key) => (key && key.startsWith('persona:') ? ((personaOf(key) || {}).name || 'Deleted model') : key);
  const nameOf = (m) => (hidden() ? `Model ${LETTERS[run.models.indexOf(m)]}` : labelOf(m));

  const tabs = h('div.segmented.small.cmp-mode', [['compare', 'Compare'], ['scores', 'Ranking']].map(([v, l]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(mode === v), onclick: () => { mode = v; paint(); } }, l)));
  clear(c.actions);
  const top = h('div.cmp-top', h('p.cmp-sub', 'Run one prompt across models sequentially — one in RAM at a time.'), tabs);

  if (!S.ollama || !S.ollama.models || !S.ollama.models.length) {
    refreshOllama().then(() => { if (body.isConnected) paint(); }).catch(() => {});
  }
  const all = () => (S.ollama.models || []).filter((m) => !/embed|bge|minilm/i.test(m.name)).sort((a, b) => (a.size || 0) - (b.size || 0));
  const customModels = () => (S.personas || []).filter((p) => all().some((x) => x.name === p.base_model));
  chosen = chosen.filter((m) => all().some((x) => x.name === m) || customModels().some((p) => `persona:${p.id}` === m));
  const colorOf = (m) => (hidden() ? 'var(--dim)' : COLORS[Math.max(0, (run ? run.models : chosen).indexOf(m)) % COLORS.length]);
  const save = () => { store('ask', { text: ask.text, system: ask.system }); store('opts', opts); store('models', chosen); };

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); toast('Copied.'); } catch { toast('Copying is not allowed here.', 'error'); }
  }

  // ------------------------------------------------------------ a small window next to a button
  let closePop = null;
  function pop(anchor, el) {
    if (closePop) { const was = closePop.anchor; closePop(); if (was === anchor) return; }
    document.body.append(el);
    const r = anchor.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${r.bottom + 6 + el.offsetHeight > window.innerHeight ? Math.max(8, r.top - el.offsetHeight - 6) : r.bottom + 6}px`;
    const outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) done(); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } };
    function done() { el.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true); if (closePop === done) closePop = null; }
    done.anchor = anchor;
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', key, true); }, 0);
    closePop = done;
  }

  // ------------------------------------------------------------ the question
  function askCard() {
    const runBtn = h('button.btn.primary.cmp-go', { type: 'button', onclick: () => (ctrl ? ctrl.abort() : start()) },
      icon(ctrl ? 'stop' : 'play', 15), ctrl ? 'Stop' : chosen.length > 1 ? `${blind ? 'Blind test' : 'Compare'}: ${chosen.length} models` : chosen.length ? 'Ask 1 model' : 'Compare');
    const ready = () => { runBtn.disabled = !ctrl && (!chosen.length || !(set || ask.text.trim())); };
    let main;
    if (set) {
      main = h('div.cmp-set',
        h('div.cmp-set-head', h('span.cmp-skill', icon(set.icon, 14), set.name), h('strong', `${set.items.length} questions`), h('span.grow'),
          iconBtn('x', 'Back to one question', () => { set = null; paint(); }, 'tiny')),
        h('ol.cmp-set-list', set.items.map((it) => h('li', it.text.split('\n')[0]))),
        h('p.hint', 'Each model is loaded once and answers them all, then the next one comes.'));
    } else {
      const q = h('textarea.cmp-q', { rows: '3', placeholder: 'Ask the same thing to several models…', 'aria-label': 'Question' });
      q.value = ask.text;
      const grow = () => { q.style.height = 'auto'; q.style.height = `${Math.min(q.scrollHeight, 320)}px`; };
      q.addEventListener('input', () => {
        ask = { text: q.value, system: ask.system }; // written by hand: no longer the example's answer
        save(); ready(); grow();
      });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runBtn.click(); } });
      requestAnimationFrame(grow);
      main = h('div', q,
        ask.system ? h('div.cmp-system', h('span.cmp-system-label', 'Instructions'), h('span.cmp-system-text', ask.system),
          iconBtn('edit', 'Change the instructions', () => editSystem(), 'tiny'), iconBtn('x', 'No instructions', () => { ask.system = ''; save(); paint(); }, 'tiny')) : null,
        ask.answer ? h('div.cmp-expect', icon('check', 13), 'Right answer: ', h('b', ask.answer), h('span.hint', ' · checked by itself')) : null);
    }
    const setting = `Temp ${opts.temperature} · ${opts.length} tok${opts.think ? ' · think' : ''}`;
    const card = h('section.cmp-ask', main,
      h('div.cmp-bar',
        h('button.btn.small.ghost', { type: 'button', onclick: () => examples() }, icon('book', 14), 'Examples'),
        set ? null : h('button.btn.small.ghost', { type: 'button', onclick: () => editSystem() }, icon('person', 14), ask.system ? 'Instructions' : 'Add instructions'),
        h('button.btn.small.ghost.cmp-blind', { type: 'button', 'aria-pressed': String(blind), title: 'Blind: the names stay hidden (Model A, Model B…) until you pick the best answer. Your picks make a ranking.',
          onclick: () => { blind = !blind; store('blind', blind); paintAsk(); } }, icon(blind ? 'lock' : 'eye', 14), blind ? 'Blind' : 'Names shown'),
        h('button.btn.small.ghost.cmp-opts-btn', { type: 'button', title: 'Temperature, length, thinking', onclick: (e) => options(e.currentTarget) }, icon('sliders', 14), h('span', setting)),
        h('span.grow'), runBtn));
    ready();
    return card;
  }

  function editSystem() {
    const ta = h('textarea.field', { rows: '6', placeholder: 'For example: You are a patient maths teacher. / You are Captain Mara, stay in character.' });
    ta.value = ask.system || '';
    openModal({ title: 'Instructions for every model', body: h('div.cmp-modal', h('p.hint', 'The system prompt: who they are and how they answer. All the models get the same.'), ta),
      actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', submit: true, onClick: (close) => { ask.system = ta.value.trim(); save(); close(); paint(); } }] });
  }

  function options(anchor) {
    const temp = h('input', { type: 'range', min: '0', max: '1.5', step: '0.1', value: String(opts.temperature) });
    const tv = h('b', String(opts.temperature));
    temp.addEventListener('input', () => { opts.temperature = Number(temp.value); tv.textContent = temp.value; save(); paintAsk(); });
    const len = h('select.field', [[300, 'Short: 300 tokens'], [700, 'Normal: 700 tokens'], [1500, 'Long: 1500 tokens'], [3000, 'Very long: 3000 tokens']]
      .map(([v, l]) => h('option', { value: String(v), selected: v === opts.length }, l)));
    len.addEventListener('change', () => { opts.length = Number(len.value); save(); paintAsk(); });
    const think = h('input', { type: 'checkbox', checked: opts.think });
    think.addEventListener('change', () => { opts.think = think.checked; save(); paintAsk(); });
    pop(anchor, h('div.cmp-pop.cmp-opts', { role: 'dialog', 'aria-label': 'Settings' },
      h('label.cmp-opt', h('span', 'Temperature ', tv), temp, h('small.hint', '0: the same answer every time, fairest for facts and maths. Higher: more varied, better for chat and role-play.')),
      h('label.cmp-opt', h('span', 'Longest answer'), len),
      h('label.toggle.compact', think, h('span.toggle-text', h('span.label', 'Let thinking models think'), h('span.hint', 'Better at maths and logic, but much slower. Their thoughts show apart, folded.')))));
  }

  function examples() {
    let at = SKILLS.findIndex((s) => s.name === ask.skill);
    if (at < 0) at = 0;
    const list = h('div.cmp-ex-list');
    const nav = h('div.cmp-ex-nav');
    let m = null;
    const paintEx = () => {
      const s = SKILLS[at];
      clear(nav, SKILLS.map((x, i) => h('button.cmp-ex-skill', { type: 'button', 'aria-current': i === at ? 'true' : null, onclick: () => { at = i; paintEx(); } },
        icon(x.icon, 15), h('span', x.name), h('small', String(x.items.length)))));
      clear(list,
        h('div.cmp-ex-head', h('div', h('strong', s.name), h('span.hint', s.blurb)),
          h('button.btn.small', { type: 'button', onclick: () => { set = s; m.close(); paint(); } }, icon('play', 13), `All ${s.items.length} as a set`)),
        s.items.map((it) => h('button.cmp-ex', { type: 'button', onclick: () => {
          set = null; ask = { text: it.text, system: it.system || '', skill: s.name, answer: it.answer, check: it.check }; save(); m.close(); paint();
        } }, h('span.cmp-ex-text', it.text), it.answer ? h('small', `answer: ${it.answer}`) : it.system ? h('small', 'with role-play instructions') : null)));
    };
    paintEx();
    m = openModal({ title: 'Ready-made questions', wide: true, cls: 'cmp-ex-modal',
      body: h('div.cmp-ex-wrap', nav, list) });
  }

  // ------------------------------------------------------------ the models
  function modelsCard() {
    const ms = all();
    const cs = customModels();
    if (!ms.length) return h('section.cmp-models', h('p.hint', 'No models yet: download one or two in the Ollama tab.'));
    const toggle = (name) => {
      if (ctrl) return;
      chosen = chosen.includes(name) ? chosen.filter((x) => x !== name) : [...chosen, name].slice(0, 8);
      save(); paintAsk(); paintModels();
    };
    const chip = (key, label, sub, isCloud = false) => {
      const i = chosen.indexOf(key);
      return h('button.cmp-chip', { type: 'button', 'aria-pressed': String(i >= 0), style: i >= 0 ? { '--mc': COLORS[i % COLORS.length] } : null, onclick: () => toggle(key) },
        h('span.cmp-chip-n', i >= 0 ? String(i + 1) : ''), h('span.cmp-chip-name', label), sub ? h('small', sub) : null, isCloud ? h('span.cmp-cloud', 'cloud') : null);
    };
    const local = ms.filter((m) => !m.cloud);
    const cloud = ms.filter((m) => m.cloud);
    return h('section.cmp-models',
      h('div.cmp-label', h('strong', 'Models'),
        h('span.cmp-count', { class: chosen.length ? 'on' : '' }, chosen.length ? `${chosen.length} selected` : 'Pick 2 or more'),
        h('span.grow'), chosen.length ? h('button.link-btn', { type: 'button', onclick: () => { if (!ctrl) { chosen = []; save(); paintAsk(); paintModels(); } } }, 'Clear') : null),
      local.length ? h('div.cmp-chips', local.map((m) => chip(m.name, m.name, gb(m.size)))) : null,
      cloud.length ? [
        h('div.cmp-sublabel', 'Cloud'),
        h('div.cmp-chips', cloud.map((m) => chip(m.name, m.name, typeof m.cloud === 'string' ? m.cloud : '', true))),
      ] : null,
      cs.length ? [
        h('div.cmp-sublabel', 'Custom & Characters'),
        h('div.cmp-chips', cs.map((p) => chip(`persona:${p.id}`, p.name, p.base_model.split('/').pop()))),
      ] : null);
  }

  // ------------------------------------------------------------ the answers
  const cellOf = (m, q) => run.cells[`${m}|${q}`];
  function cardEl(m, q) {
    const cell = cellOf(m, q);
    const prompt = run.prompts[q];
    cell.status = h('span.cmp-status');
    cell.thinkBox = h('details.cmp-think', { hidden: true }, h('summary', 'Thinking'), h('div.cmp-think-text'));
    cell.out = h('div.cmp-out.md');
    cell.stats = h('div.cmp-stats');
    cell.verdict = h('div.cmp-verdict');
    cell.el = h('article.cmp-card', { style: { '--mc': colorOf(m) } },
      h('header.cmp-card-head', h('span.cmp-dot'), h('span.cmp-name', nameOf(m)), cell.status),
      h('div.cmp-body', cell.thinkBox, cell.out),
      h('footer.cmp-card-foot', cell.stats, h('span.grow'), cell.verdict,
        iconBtn('copy', 'Copy the answer', () => copyText(cell.text || ''), 'tiny')));
    cell.prompt = prompt;
    paintCell(cell);
    return cell.el;
  }
  function paintCell(cell) {
    const label = { wait: 'Waiting', load: 'Loading…', think: 'Thinking…', write: 'Writing…', done: 'Done', error: 'Error', stop: 'Stopped' }[cell.state];
    cell.status.textContent = label;
    cell.status.className = `cmp-status s-${cell.state}`;
    cell.el.classList.toggle('busy', ['load', 'think', 'write'].includes(cell.state));
    cell.el.classList.toggle('good', cell.v === 'good');
    cell.el.classList.toggle('bad', cell.v === 'bad');
    if (cell.thinking) { cell.thinkBox.hidden = false; cell.thinkBox.querySelector('.cmp-think-text').textContent = cell.thinking; cell.thinkBox.querySelector('summary').textContent = `Thinking · ${words(cell.thinking)} words`; }
    if (cell.state === 'error') { cell.out.classList.remove('md'); cell.out.textContent = cell.error; cell.out.classList.add('err'); }
    else if (cell.state === 'wait' || cell.state === 'load') cell.out.textContent = '';
    else if (cell.state === 'done' || cell.state === 'stop') cell.out.innerHTML = renderMarkdown(cell.text || '');
    else cell.out.textContent = cell.text || '';
    const s = hidden() ? null : cell.st; // the speed would give a model away
    cell.el.classList.toggle('winner', !!run.votes && run.votes[cell.q] === cell.model);
    clear(cell.stats, s ? [
      h('span', { title: 'Words written per second, once loaded' }, h('b', `${s.tps}`), ' tok/s'),
      h('span', `${s.tokens} tokens`),
      h('span', { title: `Loading took ${fmtMs(s.load_ms)}` }, fmtMs(s.total_ms)),
      s.cut ? h('span.warn-text', { title: 'It reached the longest answer allowed (settings)' }, 'cut off') : null] : null);
    if (cell.state !== 'done') { clear(cell.verdict); return; }
    if (run.blind && !(cell.q in run.votes)) { // blind: pick the best, once all have answered
      const ready = run.models.every((m) => ['done', 'error', 'stop'].includes(cellOf(m, cell.q).state));
      clear(cell.verdict, h('button.cmp-v.cmp-best', { type: 'button', disabled: !ready, title: ready ? 'This is the best answer' : 'Wait for every model to answer', onclick: () => vote(cell.q, cell.model) }, icon('star', 13), 'Best'));
      return;
    }
    if (run.blind && run.votes[cell.q] === cell.model) {
      clear(cell.verdict, h('span.cmp-won', icon('starFill', 13), 'Your pick', cell.change != null ? h('small', ` ${cell.change >= 0 ? '+' : ''}${Math.round(cell.change)}`) : null));
      return;
    }
    const vb = (v, ic, l) => h('button.cmp-v', { type: 'button', class: `v-${v}`, 'aria-pressed': String(cell.v === v), title: l, onclick: () => verdict(cell, cell.v === v ? '' : v) }, icon(ic, 13), l);
    clear(cell.verdict, cell.auto ? h('span.cmp-auto', { title: 'Checked against the right answer; click to change it' }, 'auto') : null,
      vb('good', 'check', 'Good'), vb('bad', 'x', 'Wrong'));
  }
  /** A blind vote: winner is a model, or null for a tie. When every question has one, the names come out. */
  async function vote(q, winner) {
    if (!run || q in run.votes) return;
    run.votes[q] = winner;
    try {
      const r = await api('POST', '/api/x/compare/arena', { models: run.models, winner });
      for (const m of run.models) { const cl = cellOf(m, q); cl.change = r.change[m]; }
    } catch (e) { showError(e); }
    if (run.prompts.every((_, i) => i in run.votes)) reveal(); else for (const m of run.models) paintCell(cellOf(m, q));
    paintQHeads();
  }
  function reveal() {
    run.revealed = true;
    for (const cl of Object.values(run.cells)) { cl.el.querySelector('.cmp-name').textContent = labelOf(cl.model); cl.el.style.setProperty('--mc', colorOf(cl.model)); cl.el.classList.add('revealed'); paintCell(cl); }
    paintQHeads(); paintProgress();
  }
  function paintQHeads() {
    if (!run || !run.blind) return;
    run.prompts.forEach((_, q) => {
      const slot = run.qSlots && run.qSlots[q];
      if (!slot) return;
      const ready = run.models.every((m) => ['done', 'error', 'stop'].includes(cellOf(m, q).state));
      clear(slot, q in run.votes
        ? h('span.hint', run.votes[q] ? (run.revealed ? `Your pick: ${labelOf(run.votes[q])}` : `Your pick: ${nameOf(run.votes[q])}`) : 'A tie')
        : [h('span.hint', ready ? 'Which answer is best? Pick one, or' : 'Pick the best once they have all answered'),
          h('button.btn.small.ghost', { type: 'button', disabled: !ready, onclick: () => vote(q, null) }, 'Tie')],
      !run.revealed && Object.keys(run.votes).length ? h('button.link-btn', { type: 'button', onclick: reveal }, 'Show the names now') : null);
    });
  }

  async function verdict(cell, v, auto = false) {
    const was = cell.v || '';
    cell.v = v; cell.auto = auto;
    paintCell(cell);
    try { await api('POST', '/api/x/compare/scores', { model: cell.model, skill: cell.prompt.skill || 'Other', was, now: v }); } catch (e) { showError(e); }
  }

  function resultsEl() {
    if (!run) return h('div.cmp-empty', h('div.cmp-empty-art', icon('swap', 22)),
      h('p', 'Pick two or more models above and click ', h('b', 'Compare'), '.'),
      h('p.hint', 'Models run one at a time · Toggle Blind to rank answers fairly · Use Examples for quick benchmarks.'));
    run.progress = h('div.cmp-progress');
    paintProgress();
    const many = run.prompts.length > 1;
    run.qSlots = [];
    const res = h('div.cmp-results', { class: `${many ? 'many' : ''} ${run.blind ? 'blind' : ''}` }, run.progress, run.prompts.map((p, q) => h('section.cmp-q-block',
      many || p.answer || run.blind ? h('div.cmp-q-head', many ? h('span.cmp-q-n', `Q${q + 1}`) : null, many ? h('span.cmp-q-text', p.text) : null,
        p.answer ? h('span.cmp-expect-chip', icon('check', 12), p.answer) : null,
        run.blind ? (run.qSlots[q] = h('span.cmp-vote')) : null) : null,
      h('div.cmp-grid', run.models.map((m) => cardEl(m, q))))));
    requestAnimationFrame(paintQHeads);
    return res;
  }
  function paintProgress() {
    if (!run || !run.progress) return;
    const total = run.models.length * run.prompts.length;
    const done = Object.values(run.cells).filter((x) => ['done', 'error', 'stop'].includes(x.state)).length;
    const now = Object.values(run.cells).find((x) => ['load', 'think', 'write'].includes(x.state));
    const verb = now ? { load: 'is loading', think: 'is thinking', write: 'is writing' }[now.state] : '';
    clear(run.progress,
      h('div.cmp-progress-bar', h('i', { style: { width: `${(100 * done) / total}%` } })),
      h('div.cmp-progress-text',
        ctrl && now ? h('span', h('span.cmp-dot', { style: { '--mc': colorOf(now.model) } }), h('b', nameOf(now.model)), ` ${verb}`, run.prompts.length > 1 ? ` · question ${now.q + 1} of ${run.prompts.length}` : '')
          : ctrl ? h('span', run.freed ? `Letting go of ${hidden() ? 'the models in memory' : run.freed.join(', ')}…` : 'Starting…')
            : h('span', `${done} of ${total} answers · ${fmtMs(run.ms || 0)}`),
        h('span.grow'),
        h('span.hint', `model ${Math.min(run.models.length, (run.mi ?? 0) + 1)} of ${run.models.length}`)));
  }

  async function start() {
    const prompts = set ? set.items.map((it) => ({ ...it, skill: set.name })) : [{ text: ask.text.trim(), system: ask.system || '', skill: ask.skill, answer: ask.answer, check: ask.check }];
    if (!chosen.length || !prompts[0].text) return;
    const isBlind = blind && chosen.length > 1;
    const order = [...chosen];
    if (isBlind) for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    run = { models: order, prompts, cells: {}, mi: 0, blind: isBlind, votes: {}, revealed: false };
    for (const m of run.models) prompts.forEach((p, q) => { run.cells[`${m}|${q}`] = { model: m, q, state: 'wait', text: '', thinking: '' }; });
    ctrl = new AbortController();
    const t0 = performance.now();
    paint();
    let frame = 0;
    const dirty = new Set();
    const flush = () => { frame = 0; for (const cl of dirty) paintCell(cl); dirty.clear(); paintProgress(); };
    const later = (cl) => { dirty.add(cl); if (!frame) frame = requestAnimationFrame(flush); };
    try {
      for await (const ev of ndjson('/api/x/compare/run', { models: run.models, prompts: prompts.map((p) => ({ text: p.text, system: p.system })), temperature: opts.temperature, length: opts.length, think: opts.think }, ctrl.signal)) {
        if (ev.type === 'free') { run.freed = ev.models; paintProgress(); continue; }
        if (ev.type === 'model') { run.mi = ev.i; run.freed = null; paintProgress(); continue; }
        const cl = ev.model != null && ev.q != null ? cellOf(ev.model, ev.q) : null;
        if (!cl) continue;
        if (ev.type === 'start') { cl.state = 'load'; cl.t0 = performance.now(); }
        else if (ev.type === 'think') { cl.thinking += ev.t; cl.state = 'think'; }
        else if (ev.type === 'tok') { cl.text += ev.t; cl.state = 'write'; }
        else if (ev.type === 'done') {
          cl.state = 'done'; cl.st = ev.stats;
          const p = run.prompts[ev.q];
          if (p.check && !run.blind) { flush(); verdict(cl, p.check(cl.text.trim()) ? 'good' : 'bad', true); }
        } else if (ev.type === 'error') { cl.state = 'error'; cl.error = ev.error; }
        later(cl);
        if (run.blind && (ev.type === 'done' || ev.type === 'error')) { for (const m of run.models) later(cellOf(m, ev.q)); requestAnimationFrame(paintQHeads); }
      }
    } catch (e) { if (e.name !== 'AbortError') showError(e); }
    ctrl = null;
    run.ms = performance.now() - t0;
    for (const cl of Object.values(run.cells)) if (['load', 'think', 'write'].includes(cl.state)) { cl.state = cl.text ? 'stop' : 'wait'; }
    if (frame) cancelAnimationFrame(frame);
    flush();
    for (const cl of Object.values(run.cells)) paintCell(cl);
    paintQHeads();
    paintAsk();
  }

  // ------------------------------------------------------------ scores: your verdicts, per model and per skill
  async function scoresEl() {
    let d = {};
    try { d = (await api('GET', '/api/x/compare/scores')).scores; } catch (e) { return h('p.warn-text', e.message); }
    const speed = d._speed || {};
    const arena = d._arena || {};
    delete d._speed; delete d._arena;
    const models = Object.keys(d).sort();
    const ranked = Object.entries(arena).sort((a, b) => b[1].elo - a[1].elo);
    const arenaEl = ranked.length ? h('section.cmp-arena',
      h('div.cmp-label', h('strong', 'Blind ranking'), h('span.hint', 'From your picks in blind tests. Every model starts at 1000; beating a strong one is worth more.')),
      h('ol.cmp-rank', ranked.map(([m, r], i) => {
        const games = r.w + r.l + r.t;
        return h('li.cmp-rank-row', { class: i === 0 ? 'first' : '' },
          h('span.cmp-rank-n', String(i + 1)),
          h('span.cmp-rank-name', labelOf(m)),
          h('span.cmp-rank-bar', h('i', { style: { width: `${Math.max(4, Math.min(100, ((r.elo - 800) / 400) * 100))}%` } })),
          h('b.cmp-rank-elo', String(Math.round(r.elo))),
          h('span.cmp-rank-games', { title: 'Wins, losses, ties' }, `${r.w}–${r.l}${r.t ? `–${r.t}` : ''} · ${games} ${games === 1 ? 'test' : 'tests'}`));
      }))) : null;
    const reset = async (what, title, message) => {
      if (!(await confirmDialog({ title, message, confirm: 'Reset', danger: true }))) return;
      try { await api('POST', '/api/x/compare/scores', { reset: what }); toast('Reset'); paint(); } catch (e) { showError(e); }
    };
    const resetBtn = h('button.btn.small.ghost.cmp-reset', { type: 'button', onclick: (e) => openMenu(e.currentTarget, [
      arenaEl ? { label: 'Reset the blind ranking', icon: 'refresh', onClick: () => reset('arena', 'Reset the blind ranking?', 'Every model goes back to 1000, with no wins or losses. The Good and Wrong verdicts stay.') } : null,
      models.length ? { label: 'Reset the verdicts', icon: 'refresh', onClick: () => reset('verdicts', 'Reset the verdicts?', 'Every Good and Wrong is forgotten. The blind ranking stays.') } : null,
      'sep',
      { label: 'Reset everything', icon: 'trash', danger: true, onClick: () => reset(true, 'Reset everything?', 'The blind ranking, the verdicts and the speeds: all of it starts over.') }], { align: 'right' }) }, icon('refresh', 14), 'Reset');
    const head = h('div.cmp-rank-head', h('span.grow'), resetBtn);
    if (!models.length && !arenaEl) return h('div.cmp-empty', h('div.cmp-empty-art', icon('star', 22)),
      h('p', 'No rankings yet.'),
      h('p.hint', 'Mark answers Good/Wrong or run a Blind test to build your local leaderboard.'));
    if (!models.length) return h('div.cmp-scores', head, arenaEl);
    const skills = SKILLS.map((s) => s.name).filter((n) => models.some((m) => d[m][n])).concat(...new Set(models.flatMap((m) => Object.keys(d[m])).filter((n) => !SKILLS.some((s) => s.name === n))));
    const cell = (r) => {
      if (!r) return h('td.cmp-sc-none', '–');
      const n = r.good + r.bad, p = n ? r.good / n : 0;
      return h('td', h('div.cmp-sc', { style: { '--p': `${Math.round(p * 100)}%`, '--c': p >= 0.75 ? 'var(--ok)' : p >= 0.45 ? '#f2b84b' : 'var(--danger)' } },
        h('b', `${Math.round(p * 100)}%`), h('small', `${r.good}/${n}`), h('i')));
    };
    const total = (m) => Object.values(d[m]).reduce((a, r) => ({ good: a.good + r.good, bad: a.bad + r.bad }), { good: 0, bad: 0 });
    models.sort((a, b) => { const x = total(a), y = total(b); return y.good / (y.good + y.bad || 1) - x.good / (x.good + x.bad || 1); });
    return h('div.cmp-scores', head, arenaEl,
      h('div.cmp-label', h('strong', 'Verdicts by skill')),
      h('div.cmp-sc-wrap', h('table.cmp-sc-table',
        h('thead', h('tr', h('th', 'Model'), skills.map((s) => h('th', s)), h('th', 'All'), h('th', { title: 'Average on this computer' }, 'Speed'))),
        h('tbody', models.map((m) => h('tr', h('th.cmp-sc-model', labelOf(m)), skills.map((s) => cell(d[m][s])), cell(total(m)),
          h('td.cmp-sc-speed', speed[m] && speed[m][1] ? `${(speed[m][0] / speed[m][1]).toFixed(1)} tok/s` : '–')))))),
      h('div.cmp-sc-foot', h('p.hint', 'Every Good or Wrong adds up here: the more questions, the more it means. Speed is how fast each one writes on this computer.')));
  }

  // ------------------------------------------------------------ the page
  const page = h('div.cmp');
  let askSlot = null, modelsSlot = null;
  const paintAsk = () => { if (askSlot) { const n = askCard(); askSlot.replaceWith(n); askSlot = n; } };
  const paintModels = () => { if (modelsSlot) { const n = modelsCard(); modelsSlot.replaceWith(n); modelsSlot = n; } };
  async function paint() {
    if (closePop) closePop();
    [...tabs.children].forEach((b, i) => b.setAttribute('aria-checked', String(['compare', 'scores'][i] === mode)));
    if (mode === 'scores') { clear(page, top, h('p.hint', 'Loading…')); const el = await scoresEl(); if (mode === 'scores') clear(page, top, el); return; }
    askSlot = askCard(); modelsSlot = modelsCard();
    clear(page, top, askSlot, modelsSlot, resultsEl());
  }
  clear(body, page);
  paint();
  return () => { if (ctrl) ctrl.abort(); if (closePop) closePop(); };
}
