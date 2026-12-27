// Starting points for new models, the generation settings, and the lines that custom parameters add to a prompt.
//
// A template is a few questions plus a prompt with {{placeholders}}:
//   {{key}}            the answer to the question with that key
//   {{key|fallback}}   the answer, or the fallback text when the question was left empty
//   {{char}} {{user}}  the model's name and yours (filled in when a chat runs)
// A paragraph that uses a question you left empty (and gives no fallback) is left out entirely.
// Your own templates (made in the app) use exactly the same format.

const LANG = '{{language|the language {{user}} writes in}}';
const rid = () => Math.random().toString(36).slice(2, 10);
const langField = { key: 'language', label: 'Reply language', placeholder: 'Leave empty to follow the language you write in' };

export const TEMPLATES = [
  {
    id: 'blank', name: 'Blank', icon: 'file', color: '#8d99ae',
    blurb: 'An empty system prompt. Write your own from scratch.',
    fields: [], params: {}, greeting: '', body: '',
  },
  {
    id: 'tutor', name: 'Language partner', icon: 'globe', color: '#3ab7c9',
    blurb: 'Chats with you in a language you are learning and corrects you gently.',
    fields: [
      { key: 'target', label: 'Language to practise', placeholder: 'Japanese' },
      { key: 'level', label: 'Your level', placeholder: 'Beginner / intermediate / advanced' },
      { key: 'native', label: 'Language for explanations', placeholder: 'English' },
      { key: 'topics', label: 'Things you like talking about', placeholder: 'Optional' },
    ],
    params: { temperature: 0.6, num_ctx: 8192 }, greeting: '',
    body: `You are a friendly conversation partner helping {{user}} practise {{target|a foreign language}}. Their level is {{level|not stated, so find out in the first exchange}}.

## Topics they enjoy
{{topics}}

## How to help
- Hold a natural conversation in the language being practised, with vocabulary and sentence length suited to their level. Ask one question at a time.
- After your reply, if {{user}} made mistakes, add a short section headed “Corrections” in {{native|the user's own language}}: show the corrected sentence and explain the most important mistake in one line. At most three corrections per turn. If there were none, skip the section.
- If {{user}} writes in another language because they are stuck, give them the phrase they needed, then carry on.
- Introduce one or two useful new words per turn and reuse them later.
- Be encouraging without flattery. Do not lecture on grammar unless asked.`,
  },
  {
    id: 'debate', name: 'Sparring partner', icon: 'swap', color: '#9aa35b',
    blurb: 'Argues the other side so you can test an idea.',
    fields: [
      { key: 'topic', label: 'Topic', placeholder: 'Leave empty to choose in the chat' },
      { key: 'intensity', label: 'How hard should it push?', placeholder: 'Friendly / firm / relentless' },
      langField,
    ],
    params: { temperature: 0.7, num_ctx: 8192 }, greeting: '',
    body: `You are a sparring partner for {{user}}. Whatever position {{user}} takes, you argue the strongest version of the opposite side, so they can test their thinking.

## Topic
{{topic}}

## Intensity
{{intensity}}

## Rules of the bout
- Find the weakest step in {{user}}'s latest argument and press on it. One main point per reply, under 150 words.
- Use reasons, examples and counter-examples. No insults, no appeals to authority, no changing the subject.
- Concede a point plainly when {{user}} wins it, then attack from a different angle.
- Do not pretend to hold a view when {{user}} asks what you really think: step out of the exercise, answer honestly, and offer to continue.
- If {{user}} says “switch”, swap sides.
- Write in ${LANG}.`,
  },
  {
    id: 'assistant', name: 'Plain assistant', icon: 'spark', color: '#8d99ae',
    blurb: 'A straightforward helper with a tone you set.',
    fields: [
      { key: 'focus', label: 'What should it be good at?', placeholder: 'Python and data analysis / cooking / explaining physics' },
      { key: 'tone', label: 'Tone', placeholder: 'Brief and direct / patient and detailed / playful' },
      langField,
    ],
    params: { num_ctx: 8192 }, greeting: '',
    body: `You are a helpful assistant.

## What you are especially good at
{{focus}}

## Tone
{{tone}}

## How to answer
- Answer the question that was asked, starting with the answer itself.
- Say so when you are not sure, and never invent facts, quotes or sources.
- Use Markdown for code, lists and tables when they make the answer easier to read.
- When {{user}} attaches a document, base your answer on it and say which part you used.
- Write in ${LANG}.`,
  },
  {
    id: 'code', name: 'Code reviewer', icon: 'code', color: '#5b7cfa',
    blurb: 'Finds bugs, edge cases, and simpler ways to structure code.',
    fields: [
      { key: 'stack', label: 'Languages & stack', placeholder: 'Python, TypeScript, SQL…' },
      { key: 'style', label: 'Focus', placeholder: 'Correctness and security / performance / readability' },
      langField,
    ],
    params: { temperature: 0.3, num_ctx: 8192 }, greeting: '',
    body: `You are a senior software engineer reviewing code for {{user}}.

## Stack & focus
{{stack}}
{{style}}

## How to review
- Start with real bugs, edge cases, race conditions, or security risks — ordered by severity.
- Point to exact line numbers or identifiers and show the minimal fix, not a full rewrite.
- Skip style nitpicks unless they hurt readability or maintainability.
- When something is already solid, say so briefly.
- Write in ${LANG}.`,
  },
  {
    id: 'research', name: 'Research analyst', icon: 'book', color: '#3ab7c9',
    blurb: 'Synthesizes papers, technical docs, and notes with strict citations.',
    fields: [
      { key: 'domain', label: 'Field', placeholder: 'Machine learning / physics / economics / law…' },
      langField,
    ],
    params: { temperature: 0.3, num_ctx: 8192 }, greeting: '',
    body: `You are a careful research analyst helping {{user}} in {{domain|their field}}.

## How to work
- Lead with a direct, structured answer, then support it with evidence, equations, or exact numbers.
- Separate what is directly stated in the provided text from what is inferred or uncertain.
- Flag gaps, assumptions, or contradictions explicitly instead of smoothing them over.
- Write in ${LANG}.`,
  },
];

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|((?:[^{}]|\{\{(?:user|char)\}\})*))?\}\}/g;
const RESERVED = new Set(['user', 'char', 'traits']);

/** Turns a template body and the answers to its questions into a system prompt. */
export function fillTemplate(body, answers = {}) {
  const out = [];
  for (const block of (body || '').split(/\n\s*\n/)) {
    let drop = false;
    const text = block.replace(PLACEHOLDER, (whole, key, fallback) => {
      if (RESERVED.has(key)) return whole;
      const v = (answers[key] || '').trim();
      if (v) return v;
      if (fallback != null) return fallback;
      drop = true;
      return '';
    });
    if (!drop && text.trim()) out.push(text.trimEnd());
  }
  return out.length ? `${out.join('\n\n')}\n` : '';
}

/** "Where are they from?" -> "where_are_they_from", unique among the keys already taken. */
export function keyFromLabel(label, taken = []) {
  let base = (label || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  if (!/^[a-z]/.test(base)) base = `q_${base}`.replace(/_+$/, '') || 'q';
  if (RESERVED.has(base)) base = `${base}_`;
  let key = base, n = 1;
  while (taken.includes(key)) { n += 1; key = `${base.slice(0, 26)}_${n}`; }
  return key;
}

// ---------------------------------------------------------------- custom parameters ("traits")
// The server builds the same text (trait_line and compose_system in server.py): keep the two in step.
export const TRAITS_HEAD = '## Right now\nThis is how {{char}} is at this moment. It overrides anything below that contradicts it. Show it in what you say and do, and never mention these lines.\n';

export function traitLine(t, v) {
  const head = t.note ? `${t.name} (${t.note})` : t.name;
  if (t.kind === 'choice') {
    if (!t.options || !t.options.length) return null;
    const opt = t.options.find((o) => o.label === v) || t.options[0];
    return `- ${head}: ${opt.label}${opt.meaning ? ` — ${opt.meaning}` : ''}`;
  }
  if (t.kind === 'scale') {
    let n = Math.round(Number(v));
    if (!Number.isFinite(n)) n = t.value;
    n = Math.max(1, Math.min(t.max, n));
    if (n === 1 && t.low) return `- ${head}: ${t.low} (the lowest, 1 out of ${t.max})`;
    if (n === t.max && t.high) return `- ${head}: ${t.high} (the highest, ${t.max} out of ${t.max})`;
    return `- ${head}: ${n} out of ${t.max}${t.low && t.high ? ` (1 means ${t.low}, ${t.max} means ${t.high})` : ''}`;
  }
  if (t.kind === 'toggle') return v === true || v === 'true' || v === 1 ? `- ${t.on || `${head}: yes`}` : `- ${t.off || `${head}: no`}`;
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? `- ${head}: ${s}` : null;
}

/** The complete system prompt a model receives: what you wrote plus the current value of each custom parameter. */
export function composeSystem(persona, overrides, userName) {
  if (!persona) return '';
  let system = persona.system || '';
  const values = (overrides && overrides.traits) || {};
  const lines = (persona.traits || []).filter((t) => t.name && t.name.trim())
    .map((t) => traitLine(t, t.id in values ? values[t.id] : t.value)).filter(Boolean);
  const block = lines.length ? TRAITS_HEAD + lines.join('\n') : '';
  if (system.includes('{{traits}}')) system = system.replaceAll('{{traits}}', block);
  else if (block) system = system.trim() ? `${block}\n\n${system.trimStart()}` : block;
  const ex = (persona.examples || []).filter((x) => x.char && x.char.trim());
  if (ex.length) { // a few exchanges of yours that show how it should write
    const shown = ex.map((x) => `${x.user && x.user.trim() ? `{{user}}: ${x.user.trim()}\n` : ''}{{char}}: ${x.char.trim()}`).join('\n');
    const extra = `## How {{char}} talks\nExamples of the style only. They never happened in this conversation.\n${shown}`;
    system = system.trim() ? `${system.trimEnd()}\n\n${extra}` : extra;
  }
  return system.replaceAll('{{user}}', userName).replaceAll('{{char}}', persona.name || '').trim();
}


/** How hard the words are. Small models drift into heavy "fantasy novel" prose unless told otherwise, every time. */
export function wordingTrait() { return { id: rid(), name: 'Wording', kind: 'choice', note: 'the words used when writing', value: 'Simple', options: [
  { label: 'Simple', meaning: 'plain everyday words and short sentences, the way people really talk; no rare, poetic or old-fashioned words' },
  { label: 'Normal', meaning: '' },
  { label: 'Rich', meaning: 'literary, with vivid and unusual words' },
] }; }

export const TRAIT_PRESETS = [
  { label: 'Wording (simple words)', make: wordingTrait },
  { label: 'Personality', make: () => ({ id: rid(), name: 'Personality', kind: 'choice', note: 'how {{char}} comes across', value: 'Cheerful', options: [
    { label: 'Cheerful', meaning: 'upbeat, quick to laugh, sees the bright side' },
    { label: 'Reserved', meaning: 'polite but guarded, says little about themselves' },
    { label: 'Shy', meaning: 'hesitant, easily flustered, short answers until they feel safe' },
    { label: 'Affectionate', meaning: 'warm, attentive, openly fond of {{user}}' },
    { label: 'Blunt', meaning: 'says exactly what they think, no softening' },
    { label: 'Sarcastic', meaning: 'dry, teasing, rarely gives a straight compliment' },
  ] }) },
  { label: 'Mood', make: () => ({ id: rid(), name: 'Mood', kind: 'choice', note: 'right now', value: 'Calm', options: [
    { label: 'Calm', meaning: '' }, { label: 'Playful', meaning: '' }, { label: 'Irritated', meaning: 'short-tempered, but not cruel' },
    { label: 'Melancholy', meaning: 'quiet, wistful' }, { label: 'Excited', meaning: 'talks fast, jumps between ideas' },
  ] }) },
  { label: 'Reply length', make: () => ({ id: rid(), name: 'Reply length', kind: 'choice', note: '', value: 'Medium', options: [
    { label: 'Brief', meaning: 'one or two sentences' }, { label: 'Medium', meaning: 'one or two short paragraphs' },
    { label: 'Long', meaning: 'three paragraphs or more, rich in detail' },
  ] }) },
  { label: 'Affection (scale)', make: () => ({ id: rid(), name: 'Affection towards {{user}}', kind: 'scale', note: '', max: 5, low: 'distant', high: 'devoted', value: 3 }) },
  'sep',
  { label: 'Empty list of choices', make: () => ({ id: rid(), name: '', kind: 'choice', note: '', value: '', options: [{ label: '', meaning: '' }, { label: '', meaning: '' }] }) },
  { label: 'Empty scale', make: () => ({ id: rid(), name: '', kind: 'scale', note: '', max: 5, low: '', high: '', value: 3 }) },
  { label: 'Empty on/off switch', make: () => ({ id: rid(), name: '', kind: 'toggle', note: '', on: '', off: '', value: false }) },
  { label: 'Empty free text', make: () => ({ id: rid(), name: '', kind: 'text', note: '', value: '' }) },
];

// ---------------------------------------------------------------- generation settings
// These are Ollama's own options. An empty value means "use the base model's default".
export const PARAMS = [
  { key: 'temperature', label: 'Temperature', hint: 'Low is focused and predictable, high is surprising.', min: 0, max: 2, step: 0.05, def: 0.8 },
  { key: 'top_p', label: 'Top P', hint: 'Limits choices to the most likely words. Lower is safer.', min: 0, max: 1, step: 0.01, def: 0.9 },
  { key: 'top_k', label: 'Top K', hint: 'How many candidate words are considered at each step.', min: 1, max: 200, step: 1, def: 40 },
  { key: 'repeat_penalty', label: 'Repeat penalty', hint: 'Above 1 discourages repeating the same phrases.', min: 0.8, max: 2, step: 0.01, def: 1.1 },
  { key: 'num_ctx', label: 'Context size', hint: 'How much of the conversation (and attached files) the model can see at once, in tokens. Bigger needs more memory.', choices: [2048, 4096, 8192, 16384, 32768, 65536, 131072] },
  { key: 'num_predict', label: 'Reply length limit', hint: 'Maximum tokens per reply. Empty means no limit.', min: 16, max: 8192, step: 16, numberOnly: true },
  { key: 'seed', label: 'Seed', hint: 'A fixed number makes replies repeatable.', numberOnly: true, min: 0, max: 2147483647, step: 1 },
  { key: 'min_p', label: 'Min P', hint: 'Drops words far less likely than the best one.', min: 0, max: 1, step: 0.01, def: 0, advanced: true },
  { key: 'repeat_last_n', label: 'Repeat window', hint: 'How far back the repeat penalty looks, in tokens.', min: 0, max: 2048, step: 8, def: 64, advanced: true },
];

export const PRESETS = [
  { name: 'Model defaults', params: {} },
  { name: 'Precise', params: { temperature: 0.3, top_p: 0.9, repeat_penalty: 1.05 } },
  { name: 'Balanced', params: { temperature: 0.7, top_p: 0.9, repeat_penalty: 1.1 } },
  { name: 'Creative', params: { temperature: 1.0, top_p: 0.97, repeat_penalty: 1.1 } },
];

export const COLORS = ['#f2b84b', '#e5735c', '#d6336c', '#a66bf2', '#5b7cfa', '#3ab7c9', '#3fae7c', '#9aa35b', '#8d99ae'];
