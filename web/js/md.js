// A compact, safe Markdown renderer. Everything is HTML-escaped first;
// only the tags produced here ever reach the page.

const escMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => s.replace(/[&<>"']/g, (c) => escMap[c]);

function inline(src) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;

  // code spans first, so nothing inside them is touched
  let s = src.replace(/\u0000/g, '').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => keep(`<code>${esc(code.trim())}</code>`));
  // [text](url) and bare links before escaping, so trailing quotes/angle brackets are not mangled into &quot;
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return m;
    return keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${emphasis(esc(text))}</a>`);
  });
  s = s.replace(/(^|[\s(<"'「『])(https?:\/\/[^\s<>"'\u0000」』]+[^\s<>"'\u0000.,;:!?)\]'」』])/g,
    (_, pre, url) => pre + keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`));
  s = esc(s);
  s = emphasis(s);
  // restore (stashed items can themselves contain placeholders)
  for (let i = 0; i < 3 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[+n]);
  return s;
}

function emphasis(s) {
  return s
    .replace(/\*\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![\w*])/g, '<em>$1</em>')
    .replace(/(?<![\w_])__(?=\S)([^\n]+?)(?<=\S)__(?![\w_])/g, '<strong>$1</strong>')
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]+?)(?<=[^\s_])_(?![\w_])/g, '<em>$1</em>')
    .replace(/~~(?=\S)([^\n]+?)(?<=\S)~~/g, '<del>$1</del>');
}

// ---------------------------------------------------------------- formulas
// $…$, $$…$$, \(…\) and \[…\] are lifted out before Markdown runs (code is left alone) and come back as
// elements that KaTeX fills in. KaTeX is fetched from this computer the first time a formula shows up,
// so chats without formulas never load or run any of it.
const MATH = /(^|\n)( {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\3[`~]*[ \t]*(?=\n|$)|$))|(`+)[\s\S]*?[^`]\4(?!`)|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?![\s$])((?:[^$\n\\]|\\.)+?)(?<![\s\\])\$(?![\w$])/g;

let katexState = 0; // 0 not asked for yet, 1 loading, 2 ready
let scheduled = false;

function typeset() {
  scheduled = false;
  const nodes = document.querySelectorAll('.math:not(.done)');
  if (!nodes.length) return;
  if (katexState === 0) {
    katexState = 1;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/vendor/katex/katex.min.css' }));
    const s = Object.assign(document.createElement('script'), { src: '/vendor/katex/katex.min.js' });
    s.onload = () => { katexState = 2; typeset(); };
    s.onerror = () => { katexState = 3; };
    document.head.append(s);
    return;
  }
  if (katexState !== 2) return;
  for (const el of nodes) {
    try { window.katex.render(el.dataset.tex, el, { displayMode: el.classList.contains('block'), throwOnError: false, output: 'html' }); } catch { /* the source text stays */ }
    el.classList.add('done');
  }
}

function mathHtml({ tex, block }) {
  if (!scheduled && typeof requestAnimationFrame === 'function') { scheduled = true; requestAnimationFrame(typeset); }
  return `<span class="math${block ? ' block' : ''}" data-tex="${esc(tex)}">${esc(block ? `$$${tex}$$` : `$${tex}$`)}</span>`;
}

// ---------------------------------------------------------------- colours for code
const words = (s) => new Set(s.split(' '));
const NUM = '\\b0[xXbBoO][\\da-fA-F_]+\\b|\\b\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?j?\\b';
const lang = (comment, string, kw, consts, builtins = '', ident = '[A-Za-z_]\\w*') => ({
  re: new RegExp(`(${comment})|(${string})|(${NUM})|(@[\\w.]+)|(${ident})`, 'g'), kw: words(kw), consts: words(consts), builtins: words(builtins),
});
const DQ = '"(?:[^"\\\\\\n]|\\\\.)*"?', SQ = "'(?:[^'\\\\\\n]|\\\\.)*'?";
const LANGS = {
  python: lang('#[^\\n]*', `[rRbBfFuU]{0,2}(?:"""[\\s\\S]*?(?:"""|$)|'''[\\s\\S]*?(?:'''|$)|${DQ}|${SQ})`,
    'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
    'True False None self cls',
    'print len range int float str list dict set tuple bool open enumerate zip map filter sorted reversed sum min max abs round isinstance type super input any all iter next repr format getattr setattr hasattr np pd plt torch'),
  js: lang('\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)', `${DQ}|${SQ}|\`(?:[^\`\\\\]|\\\\.)*\`?`,
    'async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new of return static switch throw try typeof var void while yield',
    'true false null undefined this', 'console document window Math JSON Object Array Promise', '[A-Za-z_$][\\w$]*'),
  bash: lang('#[^\\n]*', `${DQ}|${SQ}`, 'if then else elif fi for do done while until case esac function in select return exit export local', 'true false',
    'echo cd ls cat grep sed awk sudo apt pip python python3 npm node git curl wget mkdir rm cp mv chmod unzip tar ollama'),
  json: lang('(?!)', DQ, '', 'true false null'),
  c: lang('\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)', `${DQ}|${SQ}`,
    'auto break case char class const continue default do double else enum extern float for goto if inline int long namespace new delete private protected public return short signed sizeof static struct switch template typedef union unsigned using virtual void volatile while',
    'true false NULL nullptr this'),
};
const ALIAS = { py: 'python', python3: 'python', ipython: 'python', javascript: 'js', ts: 'js', typescript: 'js', jsx: 'js', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', cpp: 'c', 'c++': 'c', h: 'c', java: 'c', rust: 'c', go: 'c' };

/** LaTeX and Markdown are coloured by their own small rules: commands, maths marks, headings, emphasis. */
function paintWith(code, re, pick) {
  let out = '', at = 0;
  re.lastIndex = 0;
  for (let m; (m = re.exec(code));) {
    if (!m[0]) { re.lastIndex++; continue; }
    out += esc(code.slice(at, m.index)) + pick(m);
    at = re.lastIndex;
  }
  return out + esc(code.slice(at));
}
const span = (cls, text) => `<span class="tk-${cls}">${esc(text)}</span>`;
const TEX = /(%[^\n]*)|(\\(?:begin|end))(\{)([^}\n]*)(\})|(\\[a-zA-Z@]+\*?|\\[^a-zA-Z\s])|(\$\$?|[&^_~])|(\b\d+(?:\.\d+)?\b)/g;
const MD = /(^ {0,3}#{1,6} .*$)|(`[^`\n]+`)|(\*\*[^*\n]+\*\*|__[^_\n]+__)|(\*[^*\s][^*\n]*\*|\b_[^_\n]+_\b)|(\[[^\]\n]*\]\([^)\n]*\))|(^\s*(?:[-*+]|\d+[.)])\s)|(^ {0,3}>.*$)/gm;
const SPECIAL = {
  latex: (code) => paintWith(code, TEX, (m) => (m[1] != null ? span('c', m[1])
    : m[2] != null ? span('k', m[2]) + esc(m[3]) + span('d', m[4]) + esc(m[5])
      : m[6] != null ? span('k', m[6]) : m[7] != null ? span('o', m[7]) : span('n', m[8]))),
  markdown: (code) => paintWith(code, MD, (m) => span(['k', 's', 'd', 'i', 'f', 'o', 'c'][m.slice(1).findIndex((g) => g != null)], m[0])),
};

/** A code block with no language named: say what it most likely is, from a few unmistakable marks. */
function guessLang(code) {
  if (/\\(begin|frac|documentclass|usepackage|section|left|right|sum|int|alpha|mathrm)\b/.test(code)) return 'latex';
  if (/^\s*(def |class |import |from \w[\w.]* import |print\(|if .*:\s*$|for \w+ in )/m.test(code)) return 'python';
  return '';
}

/** Escaped code with a few <span class="tk-…"> around comments, strings, numbers, keywords and names. */
function highlight(code, name) {
  const key = (name || guessLang(code)).toLowerCase();
  const id = { tex: 'latex', latex: 'latex', md: 'markdown', markdown: 'markdown' }[key];
  if (id && code.length <= 60000) return SPECIAL[id](code);
  const L = LANGS[ALIAS[key] || key];
  if (!L || code.length > 60000) return esc(code);
  let out = '', at = 0, defNext = false;
  L.re.lastIndex = 0;
  for (let m; (m = L.re.exec(code));) {
    if (!m[0]) { L.re.lastIndex++; continue; }
    let cls = null;
    if (m[1] != null) cls = 'c';
    else if (m[2] != null) cls = 's';
    else if (m[3] != null || m[4] != null) cls = 'n';
    else if (L.kw.has(m[5])) cls = 'k';
    else if (L.consts.has(m[5])) cls = 'n';
    else if (defNext) cls = 'd';
    else if (L.builtins.has(m[5])) cls = 'b';
    else if (/^\s*\(/.test(code.slice(L.re.lastIndex, L.re.lastIndex + 3))) cls = 'f';
    defNext = m[5] != null && (m[5] === 'def' || m[5] === 'class' || m[5] === 'function');
    out += esc(code.slice(at, m.index)) + (cls ? `<span class="tk-${cls}">${esc(m[0])}</span>` : esc(m[0]));
    at = L.re.lastIndex;
  }
  return out + esc(code.slice(at));
}

const RE = {
  fence: /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/,
  heading: /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/,
  hr: /^ {0,3}([-*_])(\s*\1){2,}\s*$/,
  quote: /^ {0,3}>\s?/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
  tableSep: /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/,
};

function splitRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function renderList(lines) {
  // lines: [{indent, ordered, start, text, extra: []}]
  let i = 0;
  function build(indent) {
    const ordered = lines[i].ordered;
    const start = lines[i].start;
    let html = ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>` : '<ul>';
    while (i < lines.length && lines[i].indent >= indent) {
      const it = lines[i];
      if (it.indent > indent + 1) { html += build(it.indent); continue; }
      if (it.ordered !== ordered && it.indent <= indent + 1) break;
      i++;
      let body = inline(it.text);
      for (const e of it.extra) body += `<br>${inline(e)}`;
      let nested = '';
      while (i < lines.length && lines[i].indent > indent + 1) nested += build(lines[i].indent);
      html += `<li>${body}${nested}</li>`;
    }
    return html + (ordered ? '</ol>' : '</ul>');
  }
  let out = '';
  while (i < lines.length) out += build(lines[i].indent);
  return out;
}

export function renderMarkdown(src) {
  let text = String(src || '').replace(/\r\n?/g, '\n').replace(/\u0001/g, '');
  if (!/\$|\\[([]/.test(text)) return render(text); // no formula in sight: nothing extra to do
  const stash = [];
  text = text.replace(MATH, (m, pre, fence, mark, tick, dd, br, par, inl) => {
    if (fence != null || tick != null) return m;
    const block = dd != null || br != null;
    const n = stash.push({ tex: (dd ?? br ?? par ?? inl).trim(), block }) - 1;
    return block ? `\n\n\u0001${n}\u0001\n\n` : `\u0001${n}\u0001`;
  });
  return render(text).replace(/<p>\u0001(\d+)\u0001<\/p>|\u0001(\d+)\u0001/g, (m, a, b) => mathHtml(stash[a ?? b]));
}

/** Split streaming markdown into completed top-level chunks + trailing active chunk, so finished
 *  paragraphs/code/KaTeX blocks stay untouched in DOM instead of being re-parsed every 80 ms. */
function splitBlocks(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let cur = [], fence = null, inMath = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (fence) {
      cur.push(ln);
      if (ln.trim().startsWith(fence) && /^[`~\s]+$/.test(ln)) fence = null;
      continue;
    }
    const fm = ln.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fm) { fence = fm[1][0].repeat(fm[1].length); cur.push(ln); continue; }
    if (!inMath && /^\s*(\$\$|\\\[)/.test(ln) && !/(\$\$|\\\])\s*$/.test(ln.replace(/^\s*(\$\$|\\\[)/, ''))) {
      inMath = true; cur.push(ln); continue;
    }
    if (inMath) {
      cur.push(ln);
      if (/(\$\$|\\\])\s*$/.test(ln)) inMath = false;
      continue;
    }
    if (!ln.trim()) {
      if (cur.length) { blocks.push(cur.join('\n')); cur = []; }
    } else {
      cur.push(ln);
    }
  }
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

export function renderStreaming(el, src) {
  const blocks = splitBlocks(src);
  if (!blocks.length) { el.innerHTML = ''; el._streamChunks = []; return; }
  const prev = el._streamChunks || [];
  let keep = 0;
  // Never freeze the very last block since it is still growing
  const limit = Math.min(prev.length, Math.max(0, blocks.length - 1));
  while (keep < limit && prev[keep] === blocks[keep]) keep++;
  while (el.children.length > keep) el.lastChild.remove();
  for (let i = keep; i < blocks.length; i++) {
    const box = document.createElement('div');
    box.className = 'md-chunk';
    box.innerHTML = renderMarkdown(blocks[i]);
    el.appendChild(box);
  }
  el._streamChunks = blocks;
}

function render(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let out = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    let m = line.match(RE.fence);
    if (m) {
      const fence = m[1], lang = m[2] || '';
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[0].repeat(fence.length)) && /^[`~\s]+$/.test(lines[i]))) body.push(lines[i++]);
      i++;
      out += `<pre><div class="code-head"><span>${esc(lang)}</span><button type="button" class="code-copy">Copy</button></div><code>${highlight(body.join('\n'), lang)}</code></pre>`;
      continue;
    }

    m = line.match(RE.heading);
    if (m) { out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; i++; continue; }

    if (RE.hr.test(line)) { out += '<hr>'; i++; continue; }

    if (RE.quote.test(line)) {
      const body = [];
      while (i < lines.length && (RE.quote.test(lines[i]) || (lines[i].trim() && body.length && !RE.fence.test(lines[i])))) {
        body.push(lines[i].replace(RE.quote, ''));
        i++;
      }
      out += `<blockquote>${render(body.join('\n'))}</blockquote>`;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      const cell = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c || '')}</${tag}>`;
      out += `<div class="table-wrap"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k], k)).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }

    m = line.match(RE.item);
    if (m && !RE.hr.test(line)) {
      const items = [];
      while (i < lines.length) {
        const im = lines[i].match(RE.item);
        if (im && !RE.hr.test(lines[i])) {
          const ordered = /\d/.test(im[2]);
          items.push({ indent: im[1].replace(/\t/g, '    ').length, ordered, start: ordered ? parseInt(im[2], 10) : 1, text: im[3], extra: [] });
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
          items[items.length - 1].extra.push(lines[i].trim());
          i++;
        } else if (!lines[i].trim() && i + 1 < lines.length && RE.item.test(lines[i + 1])) {
          i++;
        } else break;
      }
      out += renderList(items);
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !RE.fence.test(lines[i]) && !RE.heading.test(lines[i])
      && !RE.hr.test(lines[i]) && !RE.quote.test(lines[i])
      && !(para.length && RE.item.test(lines[i]))
      && !(lines[i].includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-'))) {
      para.push(lines[i++]);
    }
    if (!para.length) para.push(lines[i++]);
    out += `<p>${para.map(inline).join('<br>')}</p>`;
  }
  return out;
}

/** Older Ollama versions leave reasoning inline as <think>…</think>; split it out for display. */
export function splitThinking(content) {
  const m = /^\s*<think>([\s\S]*?)(<\/think>\s*|$)/.exec(content || '');
  if (!m) return { thinking: '', content: content || '' };
  return { thinking: m[1].trim(), content: content.slice(m[0].length) };
}
