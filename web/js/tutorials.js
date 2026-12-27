// Per-section Quick Guides: calm, non-invasive "?" modals accessible from any header.
import { h, clear, icon, iconBtn, openModal } from './dom.js';
import { go } from './state.js';

export const TUTORIALS = {
  chat: {
    title: 'Chatting',
    icon: 'chat',
    guideId: 'chatting',
    summary: 'Talk to any local Ollama model or custom assistant — with files, commands, and zero cloud tracking.',
    steps: [
      { title: 'Pick who to talk to', text: 'Click the model chip below the box to switch between Ollama models, custom assistants, or cloud models.' },
      { title: 'Attach context', text: 'Drop PDFs, text files, or images directly into the box, or link the chat to a Project.' },
      { title: 'Use / commands & @files', text: 'Type / for quick actions (/todo, /remind, /sum, /export) or @ inside a Project to search one specific file.' },
      { title: 'Right-click anywhere', text: 'Right-click any chat in the sidebar or any message to rename, pin, move, fork, or export.' },
    ],
    example: 'In a new chat, attach a PDF, type /sum to summarize key points, or click Think for reasoning models.',
    tips: [
      'Highlight any part of a reply to rewrite just that passage.',
      'Press Alt+Z for Zen mode (Esc exits), or Ctrl+K to jump anywhere.',
    ],
  },
  today: {
    title: 'Today',
    icon: 'tasks',
    guideId: 'today',
    summary: 'A quiet daily workspace right next to your AI: tasks, reminders, local weather, and scratchpad notes.',
    steps: [
      { title: 'Add tasks fast', text: 'Type in Today for what matters now, or Later for the backlog. Drag rows to reorder.' },
      { title: 'Create tasks from chat', text: 'In any chat, type /todo buy milk or /remind 18:00 review release notes to add tasks and timed desktop notifications.' },
      { title: 'Keep quick notes', text: 'Use the Notes panel on the right for links, snippets, or rough ideas — it auto-saves locally.' },
    ],
    example: 'Type "/remind tomorrow 9:00 send invoice" in any chat — Today schedules the reminder automatically.',
    tips: [
      'Set your town in Settings > Account > About you for local weather.',
    ],
  },
  projects: {
    title: 'Projects',
    icon: 'book',
    guideId: 'projects',
    summary: 'Group chats with shared instructions and local documents (PDF, notes, code) so every chat cites your files.',
    steps: [
      { title: 'Create a project', text: 'Click New project, give it a name, and write short Instructions (who you are, tone, rules).' },
      { title: 'Drop your files', text: 'Drag PDFs, markdown, or code files into the Files box on the right — they are indexed locally.' },
      { title: 'Chat with clickable [1] sources', text: 'Start a chat in the project: replies cite exact passages [1], [2]. Click any badge to read the source.' },
    ],
    example: 'Drop your 2026 contract PDFs into a "Clients" project, then ask "@contract_2026 what is the cancellation notice?"',
    tips: [
      'Use "Also by meaning" in Project Settings (with embeddinggemma) to search across synonyms and languages.',
      'Right-click any project in the sidebar to pin, rename, or jump to its files.',
    ],
  },
  models: {
    title: 'Models & Assistants',
    icon: 'cast',
    guideId: 'models-characters',
    summary: 'Download local Ollama models, build specialized assistants, and benchmark them side-by-side.',
    steps: [
      { title: 'Ollama tab', text: 'View installed local models, star your default model for new chats, or download lightweight ones.' },
      { title: 'Assistants tab', text: 'Create reusable assistants (Code Reviewer, Research Analyst, Tutor) with their own system prompt and parameters.' },
      { title: 'Compare tab', text: 'Run the same prompt across multiple local or cloud models side-by-side or in Blind Elo mode.' },
    ],
    example: 'Open starter-models/ or click New > Custom model to create a Proofreader that always fixes grammar concisely.',
    tips: [
      'Click the RAM chip at the bottom of the sidebar anytime to see or unload models from memory.',
    ],
  },
  compare: {
    title: 'Compare',
    icon: 'swap',
    guideId: 'models-characters',
    summary: 'Send the exact same prompt to multiple models one by one — side-by-side or blind — to see which performs best.',
    steps: [
      { title: 'Pick 2 to 8 models', text: 'Select the models you want to test; L1øıd loads one at a time so your laptop RAM stays safe.' },
      { title: 'Run a prompt or Blind test', text: 'Toggle Blind to hide model names while voting, then reveal who won and build your local Elo ranking.' },
    ],
    example: 'Test a 2B model vs an 8B model in Blind mode on your real emails to see if the fast 2B one is already good enough.',
    tips: [
      'Use Examples for quick math, logic, code, and instruction-following benchmarks.',
    ],
  },
  ghost: {
    title: 'Quick Bar',
    icon: 'command',
    guideId: 'quick-bar',
    summary: 'Summon a small floating AI bar (matching your L1øıd theme) over any desktop app — no copy-paste, no screenshots.',
    steps: [
      { title: 'How it reads your screen', text: 'When you press the shortcut, Quick Bar reads your selected text (or active window text via AT-SPI) in milliseconds with zero screenshots.' },
      { title: 'Optional Project grounding', text: 'If you pick a Project in the bar, Quick Bar searches that Project’s PDFs/notes to answer — it does NOT save replies into the Project.' },
      { title: 'Answer & Insert', text: 'Type an instruction or click a preset chip (Reply, Make direct, Fix grammar). The answer streams right inside the small bar.' },
      { title: 'Paste back or continue', text: 'Click Insert (or press Ctrl+Enter) to paste directly at your cursor, Copy to keep in clipboard, or Open in L1øıd to continue as a full chat.' },
    ],
    example: 'Highlight an email in Thunderbird, press Alt+Space, type "reply politely confirming Thursday", then click Insert.',
    tips: [
      'Pick a fast 1B–4B model in Quick Bar > Setup and click Warm up so replies start almost instantly.',
      'On Wayland, copy the --trigger command from Setup into GNOME/KDE Keyboard Shortcuts.',
    ],
  },
  glide: {
    title: 'Glide',
    icon: 'glide',
    guideId: 'glide',
    summary: 'Control your desktop or ask about your screen in English — by voice or typing, from a minimal floating capsule.',
    steps: [
      { title: 'Open the capsule anywhere', text: 'Turn on the Hotkey switch in the top-right and press Alt+V (or click Launch Glide) to summon the floating bar.' },
      { title: 'Speak or type naturally', text: 'Click the Mic icon to talk in English, or click >_ to type. Everyday commands (new tab, scroll down, open downloads) fire instantly.' },
      { title: 'Act or Guide mode', text: 'In Act mode, Glide clicks and types for you. Say "where is Settings?" or toggle Guide mode to spotlight elements without clicking.' },
      { title: 'Stay in full control', text: 'Move your mouse, press Esc twice, or say "stop" to halt immediately. Safe Mode asks before destructive actions.' },
    ],
    example: 'Press Alt+V, click the mic, and say "new tab and go to github.com" — or ask "what is on my screen?" for a quick answer.',
    tips: [
      'Say "show numbers" to label every button on screen, then just say "7" to click it.',
      'Use Setup > Vision fallback (e.g. Gemma 4 E2B) if you want visual answers about charts or screenshots.',
    ],
  },
  shield: {
    title: 'Privacy Shield',
    icon: 'shield',
    guideId: 'privacy-shield',
    summary: 'Use strong cloud models without leaking private data: sensitive values are replaced locally across all turns and restored in real time.',
    steps: [
      { title: 'Test in the sandbox', text: 'Use "See what leaves your PC" on the Shield tab to see emails, IBANs, tax IDs, local paths, addresses, and keys turn into [TAG_1] tokens.' },
      { title: 'Choose Rules or Hybrid', text: 'Rules only is instant (0 MB RAM). Hybrid adds a cached local Ollama model to catch people, companies, and addresses across the whole conversation.' },
      { title: 'Safeguards & Review before send', text: 'Fail-closed mode, image blocking, and profile auto-protection stay on by default. Enable Opaque tags or Review before send anytime in Rules & Glossary.' },
    ],
    example: 'Add your client names under Rules & Glossary > Always redact, then ask a cloud model to draft a contract safely.',
    tips: [
      'Recent inspection logs stay in RAM only and clear automatically when L1øıd restarts.',
      'In Hybrid mode, use a tiny 0.3B–2B local model (e.g. gemma3:270m or qwen3:0.6b) or Rules only for zero RAM usage.',
    ],
  },
  hands: {
    title: 'Actions',
    icon: 'bolt',
    guideId: 'hands',
    summary: 'Global AI shortcuts in any desktop app, scheduled routines, and visual bots that see buttons by screenshot.',
    steps: [
      { title: 'Global shortcuts', text: 'Toggle Fix my writing, Translate, Explain, Draft a reply, or Paste clean text, then test them in the sandbox or any program.' },
      { title: 'Scheduled routines', text: 'Turn on Tidy my Downloads or give any custom bot a daily/interval schedule on the right.' },
      { title: 'Visual Bot Studio', text: 'Click + New bot to describe a task for a local model to write, record clicks/keys, or capture screen targets with bot.click("target") / bot.find_all("target").' },
    ],
    example: 'Capture a small screenshot of a Like or Next button, then use `for m in bot.find_all("like"): bot.click(m)` to click every match on screen.',
    tips: [
      'Press Esc at any moment to immediately stop any running bot.',
      'Global shortcuts and screen capture run locally on an X11 session.',
    ],
  },
  folio: {
    title: 'Notebooks',
    icon: 'feather',
    guideId: 'folio',
    summary: 'Turn your own questions and study sessions into structured, publishable notebooks with an ordered Table of Contents and exports.',
    steps: [
      { title: 'Start a book & pick a style', text: 'Choose a topic and editorial style (Monograph, Textbook, Narrative, or Handbook), then explore on the right. Drag the divider in Split view to resize.' },
      { title: 'Mark ★ Aha! or hide detours', text: 'Star explanations that made something click, and hide off-topic messages with the eye icon.' },
      { title: 'Distill, polish & export', text: 'Click Distill (Smart editorial or Full book rewrite) to re-architect the ordered Table of Contents and chapters, use ••• → Rewrite & polish whole book anytime, or export to Markdown, LaTeX/PDF, and Books.' },
    ],
    example: 'Study a topic on the right, star 3 clear analogies, click Distill, then Send to Books to listen offline.',
    tips: [
      'You can import existing .md or .tex notes to keep expanding them.',
    ],
  },
  books: {
    title: 'Books',
    icon: 'book',
    guideId: 'books-voice',
    summary: 'Read and listen to EPUB, PDF, TXT, or CBZ manga offline with Piper/Kokoro voices, word highlighting, and spoiler-free Q&A.',
    steps: [
      { title: 'Add a book or CBZ manga', text: 'Drop an EPUB, PDF, TXT, or CBZ file. Click any word to start reading aloud from there, and adjust text size with A- / A+.' },
      { title: 'Ask the book', text: 'Open the side panel, pick a local or cloud model, and ask questions up to where you are without spoilers.' },
      { title: 'Multi-voice Cast & Ask the book', text: 'Assign different Kokoro voices to speakers in dialogue, or ask questions about the text up to your current page.' },
    ],
    example: 'Send a Notebook to Books and listen at 1.25× speed while commuting.',
    tips: [
      'Configure Piper or Kokoro voices under Settings > Voice.',
    ],
  },
  transcribe: {
    title: 'Transcribe',
    icon: 'mic',
    guideId: 'transcribe',
    summary: 'Convert lectures, meetings, and voice notes into clean transcripts and action-point summaries 100% offline.',
    steps: [
      { title: 'Record or upload audio', text: 'Click Record to capture from your microphone, or drop any audio/video file and pick the spoken language.' },
      { title: 'Transcribe & edit offline', text: 'faster-whisper processes the audio locally. Click any line to jump playback, or double-click to fix a word.' },
      { title: 'Ask & summarize', text: 'Pick a local model to ask questions with clickable timestamps, generate a summary, and send action items to Today.' },
    ],
    example: 'Drop a 30-minute meeting recording, pick a language, and extract a 5-bullet decision summary.',
    tips: [
      'Selecting the spoken language instead of Auto-detect prevents Whisper from drifting into English.',
    ],
  },
  radar: {
    title: 'Radar',
    icon: 'rss',
    guideId: 'radar',
    summary: 'Your calm daily news & feed reader: pull any website, RSS/Atom feed, subreddit, or arXiv topic and turn today’s noise into a clean AI briefing.',
    steps: [
      { title: 'Add any source', text: 'Pick a Starter Pack or open Sources and paste any site URL, RSS link, r/subreddit, or arxiv:cs.AI — Radar discovers the feed automatically.' },
      { title: 'Refresh & scan calmly', text: 'Click Refresh to pull today’s stories locally. Filter by topic, search, Unread, or switch between Cards and compact List view.' },
      { title: 'Generate a Daily Briefing', text: 'Click Generate Briefing inside the Daily Briefing bar to synthesize a balanced digest across all active feeds. Use Focus to steer what matters most.' },
      { title: 'Summarize, Chat, or Save', text: 'On any story, click Summarize (reads the full article when possible), Chat to discuss it immediately, the checklist icon to send it to Today, or ★ to bookmark.' },
    ],
    example: 'Add "r/LocalLLaMA", "arxiv:cs.AI", or any favorite blog, click Refresh, then click Briefing each morning for a 1-minute digest.',
    tips: [
      'Add comma-separated keywords to a broad feed (like Hacker News) to keep only matching stories.',
      'Import or export your subscriptions anytime with OPML inside Sources, and search saved stories with Ctrl+K.',
    ],
  },
  settings: {
    title: 'Settings',
    icon: 'sliders',
    guideId: 'settings-shortcuts',
    summary: 'Clean grouped tabs to tune themes, chat behavior, cloud privacy, voice, modular tools, and your account.',
    steps: [
      { title: 'Appearance & Chat', text: 'Pick from 20 curated themes (10 Dark, 10 Light), scale the UI, and tune Performance & memory.' },
      { title: 'Cloud & Privacy', text: 'Add OpenAI, Anthropic, Gemini, or OpenRouter keys and monitor Privacy Shield.' },
      { title: 'Modular Tools (.l1oid-tool)', text: 'In Workspace > Tools & extensions, toggle tools on/off, export any tool as a single .l1oid-tool file to share, or import tools from others.' },
      { title: 'Phone & LAN access', text: 'Enable network access in Workspace > App & network (on private home Wi-Fi or hotspot; university Wi-Fi usually blocks device-to-device ports).' },
    ],
    example: 'Export a custom tool with the download icon in Workspace > Tools & extensions, or drop a .l1oid-tool file into data/tools/.',
    tips: [
      'Everything personal lives in data/ — updating L1øıd never touches your chats or models.',
    ],
  },
  flows: {
    title: 'Flows',
    icon: 'flow',
    guideId: 'flows',
    summary: 'Visual block automations that read news feeds, web pages, or local folders on a schedule.',
    steps: [
      { title: 'Start from a template or describe it', text: 'Pick a starter (like Morning news or Receipts into CSV) or click Describe it to let a model build the blocks for you.' },
      { title: 'Wire Take → Ask / Sort → Output', text: 'Take pulls items; Ask/Columns/Sort process each item with any model; Outputs save to Today, files, CSV, or desktop alerts.' },
      { title: 'Set a schedule', text: 'Run manually, every few hours, daily at a chosen time, or automatically when new files arrive in a folder.' },
    ],
    example: 'Use "Receipts into a spreadsheet" to watch ~/Documents/Receipts and append new PDF bills to a CSV file.',
    tips: ['Advanced / Lab tool — turn it on anytime in Settings > Workspace > Tools & extensions.'],
  },
  forge: {
    title: 'Forge',
    icon: 'cpu',
    guideId: 'forge',
    summary: 'Train small custom local models on Kaggle’s free weekly GPUs using your chats or a teacher dataset.',
    steps: [
      { title: 'Connect Kaggle (free, once)', text: 'Verify your phone on Kaggle, generate an API token, and paste it into Forge (stored locally in data/).' },
      { title: 'Pick training examples', text: 'Choose a chat export persona, your 👍/👎 feedback, a Teacher dataset, or your own JSONL file.' },
      { title: 'Train & import to Ollama', text: 'Click Forge a model: Kaggle trains it remotely, downloads the GGUF, and installs it straight into Ollama.' },
    ],
    example: 'Use Teach a student so a strong cloud model generates 200 clean examples, then fine-tune a fast 2B local model.',
    tips: ['Your laptop stays cool — all GPU training happens on Kaggle’s free 30h/week quota.'],
  },
  knobs: {
    title: 'Knobs',
    icon: 'sliders',
    guideId: 'knobs',
    summary: 'Steer a local model’s personality and style from the inside using live sliders (activation control vectors).',
    steps: [
      { title: 'One-time llama.cpp setup', text: 'Click Install llama.cpp (downloads ~30 MB binary and builds the vector generator locally using your existing Ollama models).' },
      { title: 'Give knobs to a model', text: 'Pick an Ollama model and build 1–2 axes (like Warm ↔ Cold or Brief ↔ Detailed). Each takes a few minutes once.' },
      { title: 'Slide & chat', text: 'Test sliders live in Knobs, or chat with model@knobs anywhere in L1øıd.' },
    ],
    example: 'Build a "Concise ↔ Detailed" knob on a 4B model and slide it to -0.6 for ultra-crisp answers without prompt tricks.',
    tips: ['Requires cmake and build-essential on Linux for the one-time vector builder compile.'],
  },
  lab: {
    title: 'Lab',
    icon: 'bulb',
    guideId: 'lab',
    summary: 'Visual PyTorch playground: snap neural network layers together, see live tensor shapes, and train on CPU.',
    steps: [
      { title: 'Start from a classic or blank canvas', text: 'Open a starter like 2D Classifier, Digit Recognizer, or Autoencoder to see a working network immediately.' },
      { title: 'Inspect shapes & real PyTorch', text: 'Every wire shows exact tensor dimensions ([B, 64]), and the Code tab displays the real PyTorch script that runs.' },
      { title: 'Train & watch it learn', text: 'Press Train to watch loss curves, decision boundaries, or generated digits update live on your CPU.' },
    ],
    example: 'Open the 2D Moons template, add a Linear + ReLU layer, and watch the decision boundary bend in real time.',
    tips: ['Uses half your CPU cores so your laptop stays quiet and responsive.'],
  },
};

export function openTutorial(id) {
  const t = TUTORIALS[id];
  if (!t) { go(`#/guide?s=${encodeURIComponent(id || '')}`); return; }
  openModal({
    title: t.title,
    wide: true,
    cls: 'tut-modal',
    body: h('div.tut-body',
      h('p.tut-lead', t.summary),
      h('ol.tut-steps', t.steps.map((s, i) => h('li.tut-step',
        h('span.tut-num', String(i + 1)),
        h('div.tut-step-text', h('b', s.title), h('span', s.text))))),
      t.example ? h('div.tut-example', h('span.tut-ex-lbl', 'Example'), h('p', t.example)) : null,
      t.tips && t.tips.length ? h('ul.tut-tips', t.tips.map((tip) => h('li', tip))) : null),
    actions: [
      { label: 'Full guide', kind: 'ghost', onClick: (close) => { close(); go(`#/guide?s=${encodeURIComponent(t.guideId || id)}`); } },
      { label: 'Got it', kind: 'primary', submit: true },
    ],
  });
}

/** Quiet "?" button placed unobtrusively in page headers. */
export function helpBtn(id) {
  if (!TUTORIALS[id]) return null;
  return iconBtn('help', `How ${TUTORIALS[id].title} works`, () => openTutorial(id), 'help-btn');
}

const WELCOME_SLIDES = [
  {
    icon: 'spark',
    title: 'Welcome to L1øıd',
    sub: 'Private, local-first AI on your computer.',
    body: 'Run Ollama models completely offline with zero telemetry, or connect cloud providers protected automatically by Privacy Shield.',
    pills: ['100% Local', 'Zero Telemetry', 'Privacy Shield'],
  },
  {
    icon: 'sliders',
    title: 'Models & Compare',
    sub: 'Download, customize, and benchmark.',
    body: 'Pull local Ollama models, build custom Assistants with your instructions, and compare answers side-by-side (including Blind Elo ranking) in Compare.',
    pills: ['Ollama & Cloud', 'Assistants', 'Blind Compare'],
  },
  {
    icon: 'book',
    title: 'Projects, Notebooks & Books',
    sub: 'Read, study, and cite offline.',
    body: 'Drop PDFs and notes into Projects for instant offline search with citations, distill study chats into structured Notebooks, or listen to EPUB & PDF in Books.',
    pills: ['Instant Citations', 'Structured Notebooks', 'Offline Audiobooks'],
  },
  {
    icon: 'bolt',
    title: 'Modular Tools & Spaces',
    sub: 'Minimal by default, yours to shape.',
    body: 'Use Transcribe, Actions, and Quick Bar whenever you need them — or toggle tools on/off and switch Spaces (Work, Study, Relax) in Settings > Workspace.',
    pills: ['Modular Tools', 'Spaces', '.l1oid-tool Sharing'],
  },
  {
    icon: 'command',
    title: 'Fast Everywhere',
    sub: 'Built for keyboard & terminal lovers.',
    body: 'Press Ctrl+K to jump anywhere, click ? on any page for a quick guide, or chat directly from your terminal with ./l1oid.',
    pills: ['Ctrl+K Palette', '? Page Guides', './l1oid Terminal CLI'],
  },
];

/** Sleek 5-card intro modal shown on first launch (and replayable from Settings > Account). */
export function openWelcomeTour({ onFinish } = {}) {
  let idx = 0;
  const stage = h('div.wt-stage');
  const stepEl = h('span.wt-step');
  const dots = h('div.wt-dots');
  const backBtn = h('button.btn.small.ghost', { type: 'button', onclick: () => { if (idx > 0) { idx--; paint(); } } }, 'Back');
  const nextBtn = h('button.btn.small.primary', { type: 'button' });
  let modalRef = null;

  const paint = () => {
    const s = WELCOME_SLIDES[idx];
    stepEl.textContent = `${idx + 1} of ${WELCOME_SLIDES.length}`;
    backBtn.style.visibility = idx === 0 ? 'hidden' : 'visible';
    nextBtn.textContent = idx === WELCOME_SLIDES.length - 1 ? 'Get started' : 'Next';
    clear(stage, h('div.wt-slide',
      h('span.wt-badge', icon(s.icon, 24)),
      h('h2.wt-title', s.title),
      h('p.wt-sub', s.sub),
      h('p.wt-body', s.body),
      h('div.wt-pills', s.pills.map((p) => h('span.wt-pill', p)))));
    clear(dots, WELCOME_SLIDES.map((_, i) => h('button.wt-dot', {
      type: 'button',
      class: i === idx ? 'on' : '',
      'aria-label': `Slide ${i + 1}`,
      onclick: () => { idx = i; paint(); },
    })));
  };

  nextBtn.onclick = () => {
    if (idx < WELCOME_SLIDES.length - 1) { idx++; paint(); }
    else modalRef?.close();
  };

  const skipBtn = h('button.btn.small.ghost', { type: 'button', onclick: () => modalRef?.close() }, 'Skip');
  const card = h('div.wt-card',
    h('div.wt-top', stepEl, skipBtn),
    stage,
    h('div.wt-foot', dots, h('div.wt-nav', backBtn, nextBtn)));

  const onKey = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); nextBtn.click(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (idx > 0) { idx--; paint(); } }
  };
  document.addEventListener('keydown', onKey);
  paint();

  modalRef = openModal({
    title: 'Welcome to L1øıd',
    bare: true,
    cls: 'wt-modal',
    body: card,
    onClose: () => {
      document.removeEventListener('keydown', onKey);
      onFinish?.();
    },
  });
  setTimeout(() => nextBtn.focus(), 40);
}
