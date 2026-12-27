#!/usr/bin/env python3
"""L1øıd Terminal — minimal, TrueColor, zero-dependency CLI & TUI for L1øıd."""

import argparse
import atexit
import base64
import datetime as dt
import getpass
import http.client
import json
import os
import re
try:
    import select
except ImportError:
    select = None
import shutil
import signal
import ssl
import subprocess
import sys
try:
    import termios
except ImportError:
    termios = None
import threading
import time
try:
    import tty
except ImportError:
    tty = None
import unicodedata
import urllib.parse

APP_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(APP_DIR, "data")
SESSION_FILE = os.path.join(DATA_DIR, "cli_session.json")
DEFAULT_URL = os.environ.get("L1OID_URL", "http://127.0.0.1:4747")
CLI_VERSION = "1.78"

# ---------------------------------------------------------------------------
# TrueColor Themes & ANSI Helpers
# ---------------------------------------------------------------------------

THEMES = {
    "amber": {
        "label": "Amber (L1øıd)",
        "grad": [(242, 166, 90), (235, 134, 91), (229, 115, 92)],
        "accent": (242, 166, 90),
        "accent2": (229, 115, 92),
        "text": (236, 236, 240),
        "dim": (132, 136, 148),
        "muted": (122, 128, 142),
        "border": (84, 90, 104),
        "ok": (98, 209, 143),
        "warn": (242, 184, 75),
        "err": (235, 102, 102),
        "code_bg": (30, 32, 40),
        "sel_bg": (70, 60, 48),
        "user_bg": (68, 60, 52),
        "kw": (235, 134, 91),
        "str": (152, 209, 143),
        "num": (242, 184, 75),
        "fn": (122, 184, 245),
        "cmt": (108, 114, 128),
    },
    "forest": {
        "label": "Forest",
        "grad": [(79, 209, 139), (132, 204, 158), (242, 184, 75)],
        "accent": (79, 209, 139),
        "accent2": (242, 184, 75),
        "text": (232, 240, 235),
        "dim": (130, 148, 138),
        "muted": (116, 134, 124),
        "border": (76, 98, 86),
        "ok": (98, 224, 150),
        "warn": (242, 184, 75),
        "err": (235, 108, 108),
        "code_bg": (24, 34, 29),
        "sel_bg": (46, 68, 56),
        "user_bg": (48, 66, 56),
        "kw": (79, 209, 139),
        "str": (242, 198, 110),
        "num": (146, 214, 235),
        "fn": (162, 230, 185),
        "cmt": (98, 118, 106),
    },
    "nord": {
        "label": "Nord",
        "grad": [(136, 192, 208), (129, 161, 193), (180, 142, 173)],
        "accent": (136, 192, 208),
        "accent2": (180, 142, 173),
        "text": (229, 233, 240),
        "dim": (144, 154, 173),
        "muted": (120, 132, 154),
        "border": (84, 96, 118),
        "ok": (163, 190, 140),
        "warn": (235, 203, 139),
        "err": (191, 97, 106),
        "code_bg": (40, 46, 58),
        "sel_bg": (60, 72, 92),
        "user_bg": (58, 68, 86),
        "kw": (129, 161, 193),
        "str": (163, 190, 140),
        "num": (180, 142, 173),
        "fn": (136, 192, 208),
        "cmt": (108, 120, 142),
    },
    "rose": {
        "label": "Rosé",
        "grad": [(235, 111, 146), (246, 193, 119), (196, 167, 231)],
        "accent": (235, 111, 146),
        "accent2": (246, 193, 119),
        "text": (235, 230, 242),
        "dim": (144, 140, 170),
        "muted": (126, 122, 152),
        "border": (88, 84, 114),
        "ok": (156, 207, 216),
        "warn": (246, 193, 119),
        "err": (235, 111, 146),
        "code_bg": (34, 31, 48),
        "sel_bg": (68, 54, 78),
        "user_bg": (66, 54, 74),
        "kw": (235, 111, 146),
        "str": (246, 193, 119),
        "num": (196, 167, 231),
        "fn": (156, 207, 216),
        "cmt": (110, 106, 134),
    },
    "mono": {
        "label": "Monochrome",
        "grad": [(245, 245, 245), (195, 195, 195), (145, 145, 145)],
        "accent": (240, 240, 240),
        "accent2": (185, 185, 185),
        "text": (235, 235, 235),
        "dim": (140, 140, 140),
        "muted": (124, 124, 124),
        "border": (86, 86, 86),
        "ok": (180, 220, 180),
        "warn": (230, 210, 150),
        "err": (230, 140, 140),
        "code_bg": (30, 30, 30),
        "sel_bg": (72, 72, 72),
        "user_bg": (68, 68, 68),
        "kw": (245, 245, 245),
        "str": (190, 190, 190),
        "num": (215, 215, 215),
        "fn": (230, 230, 230),
        "cmt": (110, 110, 110),
    },
}

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")


class Style:
    def __init__(self, theme="amber", color=True):
        self.theme_name = theme if theme in THEMES else "amber"
        self.color = bool(color and not os.environ.get("NO_COLOR"))

    @property
    def t(self):
        return THEMES[self.theme_name]

    def fg(self, rgb, text=""):
        if not self.color:
            return text
        r, g, b = rgb
        seq = f"\x1b[38;2;{r};{g};{b}m"
        return f"{seq}{text}\x1b[39m" if text else seq

    def bg(self, rgb, text=""):
        if not self.color:
            return text
        r, g, b = rgb
        seq = f"\x1b[48;2;{r};{g};{b}m"
        return f"{seq}{text}\x1b[49m" if text else seq

    def c(self, role, text="", bold=False, italic=False, dim=False, underline=False):
        if not self.color:
            return text
        codes = []
        if bold:
            codes.append("1")
        if dim:
            codes.append("2")
        if italic:
            codes.append("3")
        if underline:
            codes.append("4")
        if role in self.t:
            r, g, b = self.t[role]
            codes.append(f"38;2;{r};{g};{b}")
        prefix = f"\x1b[{';'.join(codes)}m" if codes else ""
        return f"{prefix}{text}\x1b[0m" if text else prefix

    def grad_text(self, text, bold=True):
        if not self.color or not text:
            return text
        stops = self.t["grad"]
        n = max(1, len(text) - 1)
        out = ["\x1b[1m"] if bold else []
        for i, ch in enumerate(text):
            if ch == " ":
                out.append(" ")
                continue
            pos = (i / n) * (len(stops) - 1)
            idx = min(len(stops) - 2, int(pos))
            frac = pos - idx
            c0, c1 = stops[idx], stops[idx + 1]
            r = int(c0[0] + (c1[0] - c0[0]) * frac)
            g = int(c0[1] + (c1[1] - c0[1]) * frac)
            b = int(c0[2] + (c1[2] - c0[2]) * frac)
            out.append(f"\x1b[38;2;{r};{g};{b}m{ch}")
        out.append("\x1b[0m")
        return "".join(out)


def char_width(ch):
    if ord(ch) < 32 or unicodedata.category(ch) in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def vis_len(s):
    clean = ANSI_RE.sub("", s)
    return sum(char_width(ch) for ch in clean)


def vis_trunc(s, max_w, ellipsis="…"):
    if max_w <= 0:
        return ""
    if vis_len(s) <= max_w:
        return s
    ell_w = vis_len(ellipsis)
    limit = max(0, max_w - ell_w)
    out, w, i, has_ansi = [], 0, 0, False
    while i < len(s):
        m = ANSI_RE.match(s, i)
        if m:
            out.append(m.group(0))
            has_ansi = True
            i = m.end()
            continue
        ch = s[i]
        cw = char_width(ch)
        if w + cw > limit:
            break
        out.append(ch)
        w += cw
        i += 1
    if max_w >= ell_w:
        out.append(ellipsis)
    if has_ansi:
        out.append("\x1b[0m")
    return "".join(out)


def wrap_plain(text, width):
    if width <= 4:
        return [text[:max(1, width)]] if text else [""]
    lines = []
    for raw in text.split("\n"):
        if not raw:
            lines.append("")
            continue
        cur, cur_w = [], 0
        for word in re.split(r"(\s+)", raw):
            if not word:
                continue
            ww = sum(char_width(ch) for ch in word)
            if cur_w + ww <= width:
                cur.append(word)
                cur_w += ww
            elif ww > width:
                if cur:
                    lines.append("".join(cur).rstrip())
                    cur, cur_w = [], 0
                for ch in word:
                    cw = char_width(ch)
                    if cur_w + cw > width and cur:
                        lines.append("".join(cur))
                        cur, cur_w = [], 0
                    cur.append(ch)
                    cur_w += cw
            else:
                lines.append("".join(cur).rstrip())
                cur = [] if word.isspace() else [word]
                cur_w = 0 if word.isspace() else ww
        lines.append("".join(cur).rstrip())
    return lines or [""]


_SGR_RE = re.compile(r"\x1b\[[0-9;]*m")


def _update_sgr(sgr_seq, active):
    return "" if sgr_seq in ("\x1b[0m", "\x1b[m") else (active + sgr_seq)


def wrap_ansi(styled_text, width):
    """Wrap ANSI-styled single-paragraph text to `width` visible columns, preserving active SGR across breaks."""
    if width <= 4:
        return [styled_text] if styled_text else [""]
    lines = []
    cur = []
    cur_w = 0
    active = ""

    def flush_line():
        nonlocal cur, cur_w
        s = "".join(cur)
        # Strip trailing plain spaces without dropping closing SGR
        s = re.sub(r" +(?=(?:\x1b\[[0-9;]*m)*$)", "", s)
        if active and not s.endswith(("\x1b[0m", "\x1b[m")):
            s += "\x1b[0m"
        lines.append(s)
        cur = [active] if active else []
        cur_w = 0

    for tok in re.split(r"(\s+)", styled_text):
        if not tok:
            continue
        tw = vis_len(tok)
        if cur_w + tw <= width:
            cur.append(tok)
            cur_w += tw
            for seq in _SGR_RE.findall(tok):
                active = _update_sgr(seq, active)
        elif tw > width:
            if cur_w > 0:
                flush_line()
            i = 0
            while i < len(tok):
                m = ANSI_RE.match(tok, i)
                if m:
                    seq = m.group(0)
                    cur.append(seq)
                    if seq.endswith("m"):
                        active = _update_sgr(seq, active)
                    i = m.end()
                    continue
                ch = tok[i]
                cw = char_width(ch)
                if cur_w + cw > width and cur_w > 0:
                    flush_line()
                cur.append(ch)
                cur_w += cw
                i += 1
        else:
            flush_line()
            if not tok.isspace():
                cur.append(tok)
                cur_w = tw
                for seq in _SGR_RE.findall(tok):
                    active = _update_sgr(seq, active)

    s = "".join(cur)
    s = re.sub(r" +(?=(?:\x1b\[[0-9;]*m)*$)", "", s)
    if active and not s.endswith(("\x1b[0m", "\x1b[m")):
        s += "\x1b[0m"
    lines.append(s)
    return lines or [""]


def term_size():
    sz = shutil.get_terminal_size((100, 30))
    return max(40, sz.columns), max(12, sz.lines)


# ---------------------------------------------------------------------------
# Terminal Lifecycle Safety
# ---------------------------------------------------------------------------

_ORIG_TERMIOS = None
_TERM_FD = None
_IN_ALT_SCREEN = False
_BRACKETED_PASTE = False
_OWNED_SERVER = None


def stop_owned_server():
    global _OWNED_SERVER
    proc = _OWNED_SERVER
    _OWNED_SERVER = None
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.send_signal(signal.SIGINT)
        proc.wait(timeout=2.5)
    except Exception:
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


atexit.register(stop_owned_server)


def restore_terminal():
    global _ORIG_TERMIOS, _TERM_FD, _IN_ALT_SCREEN, _BRACKETED_PASTE
    had_raw = _ORIG_TERMIOS is not None
    if _ORIG_TERMIOS is not None and _TERM_FD is not None:
        try:
            if termios is not None:
                termios.tcsetattr(_TERM_FD, termios.TCSADRAIN, _ORIG_TERMIOS)
        except OSError:
            pass
        _ORIG_TERMIOS = None
    seq = ""
    if _BRACKETED_PASTE:
        seq += "\x1b[?2004l"
        _BRACKETED_PASTE = False
    if _IN_ALT_SCREEN:
        seq += "\x1b[?1049l"
        _IN_ALT_SCREEN = False
    if sys.stdout.isatty() and (had_raw or seq):
        seq += "\x1b[?25h\x1b[0m"
    if not seq:
        return
    try:
        sys.stdout.write(seq)
        sys.stdout.flush()
    except OSError:
        pass


atexit.register(restore_terminal)


# ---------------------------------------------------------------------------
# Logo & Banner
# ---------------------------------------------------------------------------

LOGO_ROWS = [
    "██      ▄██          ▄▀          ██",
    "██       ██    ▄████▀█▄  ██      ██",
    "██       ██   ██  ▄▀ ██  ██  ▄█████",
    "██       ██   ██▄▀   ██  ██ ██   ██",
    "██████  ████  ▀██████▀   ██  ▀█████",
]


def render_banner(st, info, cols=None):
    if cols is None:
        cols, _ = term_size()
    lines = [""]
    if cols >= 44:
        for row in LOGO_ROWS:
            lines.append("  " + st.grad_text(row, bold=True))
    else:
        lines.append("  " + st.grad_text("L1øıd", bold=True) + st.c("dim", f"  v{CLI_VERSION}"))

    sub = (
        f"  {st.c('dim', 'Local-first AI workspace')}  {st.c('muted', '·')}  "
        f"{st.c('accent', f'v{CLI_VERSION}')}  {st.c('muted', '·')}  "
        f"{st.c('dim', info.get('url', DEFAULT_URL))}"
    )
    lines.append(vis_trunc(sub, cols - 1))
    lines.append("")

    # Compact status strip
    model_lbl = info.get("model_label") or "no model"
    proj_lbl = info.get("project_name") or "none"
    ram_lbl = info.get("ram") or "idle"
    today_n = info.get("today_open")
    parts = [
        f"{st.c('dim', 'Model:')} {st.c('text', model_lbl, bold=True)}",
        f"{st.c('dim', 'Project:')} {st.c('accent' if info.get('project_name') else 'dim', proj_lbl)}",
        f"{st.c('dim', 'RAM:')} {st.c('text', ram_lbl)}",
    ]
    if today_n is not None:
        parts.append(f"{st.c('dim', 'Today:')} {st.c('warn' if today_n else 'ok', f'{today_n} open')}")
    lines.append(vis_trunc("  " + f"  {st.c('muted', '│')}  ".join(parts), cols - 1))
    lines.append("")

    # Minimal tips (Gemini / OpenCode inspired)
    tips = [
        f"{st.c('muted', '1.')} Ask anything, or type {st.c('accent', '/')} for commands ({st.c('text', '/model')}, {st.c('text', '/chats')}, {st.c('text', '/project')}, {st.c('text', '/today')}).",
        f"{st.c('muted', '2.')} Reference local files inline with {st.c('accent', '@path/to/file')} or {st.c('text', '/attach')}.",
        f"{st.c('muted', '3.')} Press {st.c('text', 'Ctrl+K')} for quick menu · {st.c('text', 'Alt+M')} switch model · {st.c('text', 'Alt+Enter')} newline.",
    ]
    for tip in tips:
        lines.append(vis_trunc("  " + tip, cols - 1))
    lines.append("")
    lines.append(vis_trunc(f"  {st.c('accent', '●')} {st.c('dim', 'Tip:')} {st.c('text', 'Use')} {st.c('accent', '/search <query>')} {st.c('text', 'inside a project for <5 ms offline search.')}", cols - 1))
    return "\n".join(lines)


def render_user_message(text, st, cols, attachments=None, when=None):
    """Render a user turn as a full-width tinted card with a left accent rail."""
    box_w = max(24, cols - 4)
    lines = wrap_plain(text or "", max(16, box_w - 6))
    stamp = when or dt.datetime.now().strftime("%H:%M")

    if not st.color:
        out = [f"  ┃ › {lines[0]}"]
        for ln in lines[1:]:
            out.append(f"  ┃   {ln}")
        if attachments:
            out.append(f"  ┃   [attached: {', '.join(attachments)}]")
        return "\n".join(out)

    bg_seq = st.bg(st.t["user_bg"])

    def _tint(inner):
        inner = inner.replace("\x1b[0m", f"\x1b[0m{bg_seq}")
        pad = max(0, box_w - vis_len(inner))
        return f"  {bg_seq}{inner}{' ' * pad}\x1b[0m"

    rail = st.c("accent", "┃", bold=True)
    stamp_s = st.c("dim", stamp)
    first_body = f"{rail} {st.c('accent', '›', bold=True)} {st.c('text', lines[0], bold=True)}"
    stamped = False
    gap = box_w - vis_len(first_body) - vis_len(stamp_s) - 1
    if gap >= 2:
        first_body = f"{first_body}{' ' * gap}{stamp_s} "
        stamped = True
    rows = [_tint(first_body)]
    for idx, ln in enumerate(lines[1:], 1):
        body = f"{rail}   {st.c('text', ln, bold=True)}"
        if not stamped and idx == len(lines) - 1:
            g2 = box_w - vis_len(body) - vis_len(stamp_s) - 1
            if g2 >= 2:
                body = f"{body}{' ' * g2}{stamp_s} "
                stamped = True
        rows.append(_tint(body))
    if attachments:
        att_txt = vis_trunc("📎 " + ", ".join(attachments), max(12, box_w - 6))
        rows.append(_tint(f"{rail}   {st.c('accent2', att_txt)}"))
    return "\n".join(rows)


# ---------------------------------------------------------------------------
# Pure-Python Syntax Highlighter & Terminal Markdown Renderer
# ---------------------------------------------------------------------------

KEYWORDS = {
    "python": {"def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is", "import",
               "from", "as", "try", "except", "finally", "raise", "with", "yield", "lambda", "pass", "break", "continue",
               "async", "await", "True", "False", "None", "self"},
    "js": {"function", "const", "let", "var", "return", "if", "else", "for", "while", "of", "in", "import", "from",
           "export", "default", "class", "new", "try", "catch", "finally", "throw", "async", "await", "true", "false",
           "null", "undefined", "this", "typeof"},
    "bash": {"if", "then", "elif", "else", "fi", "for", "do", "done", "while", "case", "esac", "function", "return",
             "local", "export", "echo", "exit", "cd", "ls", "grep", "rg", "python3", "git", "sudo"},
    "c": {"int", "char", "float", "double", "void", "struct", "typedef", "return", "if", "else", "for", "while",
          "switch", "case", "break", "continue", "const", "static", "include", "define", "NULL", "true", "false"},
    "rust": {"fn", "let", "mut", "pub", "struct", "enum", "impl", "trait", "for", "in", "while", "loop", "match",
             "if", "else", "return", "use", "mod", "crate", "self", "true", "false", "Some", "None", "Ok", "Err"},
    "sql": {"SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE",
            "JOIN", "LEFT", "INNER", "ON", "GROUP", "BY", "ORDER", "LIMIT", "AND", "OR", "NOT", "NULL", "AS"},
}
LANG_ALIASES = {"py": "python", "python3": "python", "javascript": "js", "typescript": "js", "ts": "js", "jsx": "js",
                "tsx": "js", "sh": "bash", "zsh": "bash", "shell": "bash", "cpp": "c", "c++": "c", "go": "c", "rs": "rust"}


def highlight_code_line(line, lang, st):
    if not st.color:
        return line
    key = LANG_ALIASES.get(lang.lower(), lang.lower())
    kws = KEYWORDS.get(key, set())
    if key == "json":
        tok_re = re.compile(r'("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b')
        out, pos = [], 0
        for m in tok_re.finditer(line):
            if m.start() > pos:
                out.append(st.c("text", line[pos:m.start()]))
            if m.group(1):
                role = "fn" if m.group(2) else "str"
                out.append(st.c(role, m.group(1)))
                if m.group(2):
                    out.append(st.c("dim", m.group(2)))
            elif m.group(3):
                out.append(st.c("num", m.group(3)))
            else:
                out.append(st.c("kw", m.group(4)))
            pos = m.end()
        if pos < len(line):
            out.append(st.c("text", line[pos:]))
        return "".join(out)

    cmt_pat = r"#.*$" if key in ("python", "bash", "") else r"//.*$|#.*$"
    tok_re = re.compile(
        rf"({cmt_pat})|(\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*')|(@[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b)"
    )
    out, pos = [], 0
    for m in tok_re.finditer(line):
        if m.start() > pos:
            out.append(st.c("text", line[pos:m.start()]))
        if m.group(1):
            out.append(st.c("cmt", m.group(1), italic=True))
        elif m.group(2):
            out.append(st.c("str", m.group(2)))
        elif m.group(3):
            out.append(st.c("accent", m.group(3)))
        elif m.group(4):
            out.append(st.c("num", m.group(4)))
        elif m.group(5):
            w = m.group(5)
            is_kw = w in kws or (key == "sql" and w.upper() in kws)
            if is_kw:
                out.append(st.c("kw", w, bold=True))
            elif m.end() < len(line) and line[m.end()] == "(":
                out.append(st.c("fn", w))
            else:
                out.append(st.c("text", w))
        pos = m.end()
    if pos < len(line):
        out.append(st.c("text", line[pos:]))
    return "".join(out)


def render_inline_md(text, st):
    stash = []

    def keep(rendered):
        idx = len(stash)
        stash.append(rendered)
        return f"\x00{idx}\x00"

    s = text.replace("\x00", "")
    s = re.sub(r"`([^`\n]+)`", lambda m: keep(st.c("accent", m.group(1), bold=True)), s)
    s = re.sub(r"\[([^\]\n]+)\]\((https?://[^)\s]+)\)",
               lambda m: keep(f"{st.c('accent', m.group(1), underline=True)} {st.c('dim', f'({m.group(2)})')}"), s)
    s = re.sub(r"\*\*\*([^\n*]+?)\*\*\*", lambda m: keep(st.c("text", m.group(1), bold=True, italic=True)), s)
    s = re.sub(r"\*\*([^\n*]+?)\*\*", lambda m: keep(st.c("text", m.group(1), bold=True)), s)
    s = re.sub(r"(?<!\*)\*([^\n*]+?)\*(?!\*)", lambda m: keep(st.c("dim", m.group(1), italic=True)), s)
    s = re.sub(r"\[(\d+(?:\s*,\s*\d+)*)\]", lambda m: keep(st.c("accent", f"[{m.group(1)}]", bold=True)), s)
    s = st.c("text", s)
    for _ in range(3):
        if "\x00" not in s:
            break
        s = re.sub(r"\x00(\d+)\x00", lambda m: stash[int(m.group(1))], s)
    return s


def render_markdown(md_text, st, width, indent="  "):
    out = []
    avail = max(24, width - vis_len(indent))
    lines = (md_text or "").replace("\r\n", "\n").split("\n")
    in_code = False
    code_lang = ""
    code_buf = []

    def flush_code():
        nonlocal code_buf, code_lang
        box_w = min(avail, max([len(code_lang) + 6] + [vis_len(l) + 4 for l in code_buf] + [32]))
        inner_w = max(12, box_w - 4)
        lbl = f" {code_lang} " if code_lang else ""
        top_fill = max(0, box_w - 3 - len(lbl))
        out.append(f"{indent}{st.c('border', '╭─')}{st.c('accent', lbl, bold=True)}{st.c('border', '─' * top_fill + '╮')}")
        for cl in code_buf:
            for sub in (wrap_plain(cl, inner_w) if vis_len(cl) > inner_w else [cl]):
                hl = highlight_code_line(sub, code_lang, st)
                pad = max(0, inner_w - vis_len(sub))
                out.append(f"{indent}{st.c('border', '│')} {hl}{' ' * pad} {st.c('border', '│')}")
        out.append(f"{indent}{st.c('border', '╰' + '─' * (box_w - 2) + '╯')}")
        code_buf = []
        code_lang = ""

    for raw in lines:
        m_fence = re.match(r"^\s*```([\w.+-]*)\s*$", raw)
        if m_fence:
            if in_code:
                flush_code()
                in_code = False
            else:
                in_code = True
                code_lang = m_fence.group(1)
            continue
        if in_code:
            code_buf.append(raw)
            continue

        s = raw.strip()
        if not s:
            if out and out[-1] != "":
                out.append("")
            continue
        if re.match(r"^[-*_]{3,}$", s):
            out.append(f"{indent}{st.c('muted', '─' * min(40, avail))}")
            continue
        m_h = re.match(r"^(#{1,6})\s+(.+?)\s*#*$", s)
        if m_h:
            lvl = len(m_h.group(1))
            title = m_h.group(2)
            for wl in wrap_plain(title, avail):
                out.append(f"{indent}{st.c('accent' if lvl <= 2 else 'accent2', wl, bold=True)}")
            continue
        m_q = re.match(r"^>\s?(.*)$", s)
        if m_q:
            for wl in wrap_ansi(render_inline_md(m_q.group(1), st), max(12, avail - 3)):
                out.append(f"{indent}{st.c('accent', '│')} {wl}")
            continue
        m_ul = re.match(r"^[-*•]\s+(.+)$", s)
        if m_ul:
            wlines = wrap_ansi(render_inline_md(m_ul.group(1), st), max(12, avail - 2))
            out.append(f"{indent}{st.c('accent', '•')} {wlines[0]}")
            for wl in wlines[1:]:
                out.append(f"{indent}  {wl}")
            continue
        m_ol = re.match(r"^(\d+[.)])\s+(.+)$", s)
        if m_ol:
            prefix = m_ol.group(1) + " "
            wlines = wrap_ansi(render_inline_md(m_ol.group(2), st), max(12, avail - len(prefix)))
            out.append(f"{indent}{st.c('accent', prefix, bold=True)}{wlines[0]}")
            for wl in wlines[1:]:
                out.append(f"{indent}{' ' * len(prefix)}{wl}")
            continue
        for wl in wrap_ansi(render_inline_md(s, st), avail):
            out.append(f"{indent}{wl}")

    if in_code:
        flush_code()
    while out and out[-1] == "":
        out.pop()
    return "\n".join(out)


class StreamMarkdown:
    """Line-buffered streaming Markdown renderer with multi-line live wrapping in TTY."""

    def __init__(self, st, cols, tty_mode=True, indent="  "):
        self.st = st
        self.cols = cols
        self.avail = max(24, cols - vis_len(indent) - 2)
        self.tty_mode = tty_mode
        self.indent = indent
        self.buf = ""
        self.in_code = False
        self.code_lang = ""
        self.code_w = 0
        self.preview_rows = 0
        self.committed_preview = 0

    def _clear_preview_seq(self):
        if self.tty_mode and self.preview_rows > 0:
            up = f"\x1b[{self.preview_rows - 1}A" if self.preview_rows > 1 else ""
            self.preview_rows = 0
            return f"{up}\r\x1b[J"
        return ""

    def _format_lines(self, raw, is_preview=False):
        st, avail, indent = self.st, self.avail, self.indent
        out = []
        m_fence = re.match(r"^\s*```([\w.+-]*)\s*$", raw)
        if m_fence:
            if is_preview:
                txt = raw if self.in_code else raw.strip()
                out.append(f"{indent}{st.c('dim', txt)}")
            elif self.in_code:
                out.append(f"{indent}{st.c('border', '╰' + '─' * (self.code_w - 2) + '╯')}")
                self.in_code = False
                self.code_lang = ""
            else:
                self.in_code = True
                self.code_lang = m_fence.group(1)
                self.code_w = min(avail, max(len(self.code_lang) + 10, 44))
                lbl = f" {self.code_lang} " if self.code_lang else ""
                top_fill = max(0, self.code_w - 3 - len(lbl))
                out.append(f"{indent}{st.c('border', '╭─')}{st.c('accent', lbl, bold=True)}{st.c('border', '─' * top_fill + '╮')}")
        elif self.in_code:
            inner_w = max(12, self.code_w - 4)
            subs = wrap_plain(raw, inner_w) if vis_len(raw) > inner_w else [raw]
            for sub in subs:
                hl = highlight_code_line(sub, self.code_lang, st)
                pad = max(0, inner_w - vis_len(sub))
                out.append(f"{indent}{st.c('border', '│')} {hl}{' ' * pad} {st.c('border', '│')}")
        else:
            s = raw.strip()
            if not s:
                if not is_preview:
                    out.append("")
            elif is_preview and re.match(r"^\s*[-*•]\s*$", raw):
                out.append(f"{indent}{st.c('accent', '•')} ")
            elif not is_preview and re.match(r"^[-*_]{3,}$", s):
                out.append(f"{indent}{st.c('muted', '─' * min(40, avail))}")
            else:
                m_h = re.match(r"^(#{1,6})\s+(.+?)\s*#*$", s)
                if m_h:
                    lvl = len(m_h.group(1))
                    for wl in wrap_plain(m_h.group(2), avail):
                        out.append(f"{indent}{st.c('accent' if lvl <= 2 else 'accent2', wl, bold=True)}")
                elif re.match(r"^>\s?(.*)$", s):
                    m_q = re.match(r"^>\s?(.*)$", s)
                    for wl in wrap_ansi(render_inline_md(m_q.group(1), st), max(12, avail - 3)):
                        out.append(f"{indent}{st.c('accent', '│')} {wl}")
                elif re.match(r"^[-*•]\s+(.+)$", s):
                    m_ul = re.match(r"^[-*•]\s+(.+)$", s)
                    wlines = wrap_ansi(render_inline_md(m_ul.group(1), st), max(12, avail - 2))
                    out.append(f"{indent}{st.c('accent', '•')} {wlines[0]}")
                    for wl in wlines[1:]:
                        out.append(f"{indent}  {wl}")
                elif re.match(r"^(\d+[.)])\s+(.+)$", s):
                    m_ol = re.match(r"^(\d+[.)])\s+(.+)$", s)
                    prefix = m_ol.group(1) + " "
                    wlines = wrap_ansi(render_inline_md(m_ol.group(2), st), max(12, avail - len(prefix)))
                    out.append(f"{indent}{st.c('accent', prefix, bold=True)}{wlines[0]}")
                    for wl in wlines[1:]:
                        out.append(f"{indent}{' ' * len(prefix)}{wl}")
                else:
                    for wl in wrap_ansi(render_inline_md(s, st), avail):
                        out.append(f"{indent}{wl}")

        return [vis_trunc(line, self.cols - 1) for line in out]

    def feed(self, chunk):
        if not chunk:
            return
        if not self.tty_mode:
            sys.stdout.write(chunk)
            sys.stdout.flush()
            return
        self.buf += chunk.replace("\r\n", "\n")
        parts = []
        while "\n" in self.buf:
            raw, self.buf = self.buf.split("\n", 1)
            parts.append(self._clear_preview_seq())
            lines = self._format_lines(raw, is_preview=False)
            tail_lines = lines[self.committed_preview:]
            self.committed_preview = 0
            if tail_lines:
                parts.append("\n".join(tail_lines) + "\n")
            elif not lines:
                parts.append("\n")
        if self.buf:
            parts.append(self._clear_preview_seq())
            lines = self._format_lines(self.buf, is_preview=True)
            _, rows = term_size()
            max_live = max(4, rows - 3)
            while len(lines) - self.committed_preview > max_live:
                parts.append(lines[self.committed_preview] + "\n")
                self.committed_preview += 1
            live = lines[self.committed_preview:]
            if live:
                parts.append("\n".join(live))
                self.preview_rows = len(live)
        if parts:
            sys.stdout.write("".join(parts))
            sys.stdout.flush()

    def finish(self):
        if not self.tty_mode:
            if not self.buf:
                sys.stdout.write("\n")
            sys.stdout.flush()
            return
        parts = [self._clear_preview_seq()]
        if self.buf:
            lines = self._format_lines(self.buf, is_preview=False)
            tail_lines = lines[self.committed_preview:]
            if tail_lines:
                parts.append("\n".join(tail_lines) + "\n")
            self.buf = ""
        self.committed_preview = 0
        if self.in_code:
            parts.append(f"{self.indent}{self.st.c('border', '╰' + '─' * (self.code_w - 2) + '╯')}\n")
            self.in_code = False
        out_str = "".join(parts)
        if out_str:
            sys.stdout.write(out_str)
            sys.stdout.flush()


# ---------------------------------------------------------------------------
# Natural Time Parser (/remind) — matches web/js/state.js
# ---------------------------------------------------------------------------

def parse_remind(s):
    t = (s or "").strip()
    m = re.match(r"^(?:in)?\s*(\d+(?:[.,]\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)\b\s*(.*)$", t, re.I)
    if m and (t.lower().startswith("in") or not re.search(r"[:.]", t.split()[0])):
        n = float(m.group(1).replace(",", "."))
        unit = m.group(2).lower()
        secs = n * (3600 if unit.startswith(("h", "o")) else 60)
        text = m.group(3).strip()
        if text and secs > 0:
            return time.time() + secs, text

    m = re.match(r"^(tomorrow|at)?\s*(\d{1,2})(?:[:.](\d{2}))?\b\s*(.*)$", t, re.I)
    if not m:
        return None
    has_word = bool(m.group(1))
    has_min = m.group(3) is not None
    hr, mn = int(m.group(2)), int(m.group(3) or 0)
    text = m.group(4).strip()
    if hr > 23 or mn > 59 or not text or (not has_word and not has_min):
        return None
    now_dt = dt.datetime.now()
    target = now_dt.replace(hour=hr, minute=mn, second=0, microsecond=0)
    if (m.group(1) or "").lower() == "tomorrow":
        target += dt.timedelta(days=1)
    elif target <= now_dt:
        target += dt.timedelta(days=1)
    return target.timestamp(), text


# ---------------------------------------------------------------------------
# HTTP Client for L1øıd Server
# ---------------------------------------------------------------------------

class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class L1oidClient:
    def __init__(self, base_url=DEFAULT_URL):
        u = urllib.parse.urlparse(base_url.rstrip("/"))
        self.scheme = u.scheme or "http"
        self.host = u.hostname or "127.0.0.1"
        self.port = u.port or (443 if self.scheme == "https" else 80)
        self.base_url = f"{self.scheme}://{self.host}:{self.port}"
        self.cookie = ""
        self.prefs = {}
        self._load_session()

    def _load_session(self):
        try:
            with open(SESSION_FILE, encoding="utf-8") as f:
                d = json.load(f)
            if isinstance(d, dict):
                self.cookie = d.get("cookie") or ""
                self.prefs = d.get("prefs") or {}
        except (OSError, ValueError):
            pass

    def save_session(self):
        try:
            os.makedirs(DATA_DIR, exist_ok=True)
            tmp = SESSION_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"cookie": self.cookie, "prefs": self.prefs}, f, indent=1)
            try:
                os.chmod(tmp, 0o600)
            except (OSError, NotImplementedError):
                pass
            os.replace(tmp, SESSION_FILE)
        except OSError:
            pass

    def _conn(self, timeout=15):
        if self.scheme == "https":
            ctx = ssl._create_unverified_context() if str(self.host).lower() in ("127.0.0.1", "localhost", "::1") else None
            return http.client.HTTPSConnection(self.host, self.port, timeout=timeout, context=ctx)
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout)

    def req(self, method, path, body=None, raw_bytes=None, content_type="application/json", timeout=15):
        headers = {}
        if self.cookie:
            headers["Cookie"] = self.cookie
        payload = None
        if raw_bytes is not None:
            payload = raw_bytes
            headers["Content-Type"] = content_type
        elif body is not None:
            payload = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        conn = self._conn(timeout=timeout)
        try:
            conn.request(method, path, body=payload, headers=headers)
            resp = conn.getresponse()
            for k, v in resp.getheaders():
                if k.lower() == "set-cookie":
                    pair = v.split(";", 1)[0].strip()
                    cname, _, cval = pair.partition("=")
                    if cname in ("l1oid_session", "l1oid_s"):
                        self.cookie = pair if cval else ""
                        self.save_session()
            data = resp.read()
            try:
                parsed = json.loads(data) if data else {}
            except ValueError:
                parsed = {"error": data.decode("utf-8", "replace")[:300]}
            if resp.status >= 400:
                raise ApiError(resp.status, (parsed or {}).get("error") or f"HTTP {resp.status}")
            return parsed
        finally:
            conn.close()

    def stream(self, path, body, on_event, stop_event):
        headers = {"Content-Type": "application/json"}
        if self.cookie:
            headers["Cookie"] = self.cookie
        conn = self._conn(timeout=1800)
        try:
            conn.request("POST", path, body=json.dumps(body).encode("utf-8"), headers=headers)
            resp = conn.getresponse()
            if resp.status >= 400:
                raw = resp.read()
                try:
                    msg = json.loads(raw).get("error")
                except ValueError:
                    msg = raw.decode("utf-8", "replace")[:300]
                raise ApiError(resp.status, msg or f"HTTP {resp.status}")
            while not stop_event.is_set():
                line = resp.readline()
                if not line:
                    break
                line = line.decode("utf-8", "replace").strip()
                if not line:
                    continue
                try:
                    on_event(json.loads(line))
                except ValueError:
                    continue
        finally:
            conn.close()

    def ping(self):
        return self.req("GET", "/api/state", timeout=3)

    def ensure_server(self, st, auto_start=True, keep_server=False):
        global _OWNED_SERVER
        try:
            return self.ping()
        except (OSError, http.client.HTTPException):
            if not auto_start or self.host not in ("127.0.0.1", "localhost", "::1"):
                raise RuntimeError(f"Cannot reach L1øıd server at {self.base_url}.")
        srv_py = os.path.join(APP_DIR, "server.py")
        if not os.path.isfile(srv_py):
            raise RuntimeError(f"Cannot reach L1øıd server at {self.base_url}.")
        print(st.c("dim", f"  Starting L1øıd server at {self.base_url}…"))
        os.makedirs(DATA_DIR, exist_ok=True)
        log_path = os.path.join(DATA_DIR, "cli-server.log")
        log_fh = open(log_path, "ab")
        cmd = [sys.executable, srv_py, "--no-browser", "--port", str(self.port)]
        if self.scheme == "https":
            cmd.append("--https")
        proc = subprocess.Popen(
            cmd,
            cwd=APP_DIR,
            stdout=log_fh,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        log_fh.close()
        if not keep_server:
            _OWNED_SERVER = proc
        deadline = time.time() + 10.0
        while time.time() < deadline:
            time.sleep(0.25)
            try:
                return self.ping()
            except (OSError, http.client.HTTPException):
                pass
        stop_owned_server()
        raise RuntimeError(f"L1øıd server did not start in time. Check {log_path}.")


# ---------------------------------------------------------------------------
# Raw Keyboard & Interactive Overlay Picker
# ---------------------------------------------------------------------------

def read_key(fd):
    b = os.read(fd, 1)
    if not b:
        return ("EOF", "")
    if b == b"\x1b":
        if not select.select([fd], [], [], 0.04)[0]:
            return ("ESC", "")
        nxt = os.read(fd, 1)
        if nxt == b"[":
            seq = b""
            while select.select([fd], [], [], 0.02)[0]:
                c = os.read(fd, 1)
                seq += c
                if 0x40 <= c[0] <= 0x7E:
                    break
                if len(seq) > 24:
                    break
            if seq == b"200~":
                pasted = bytearray()
                while True:
                    ch = os.read(fd, 1)
                    if not ch:
                        break
                    pasted.extend(ch)
                    if pasted.endswith(b"\x1b[201~"):
                        pasted = pasted[:-6]
                        break
                return ("PASTE", pasted.decode("utf-8", "replace"))
            mapping = {
                b"A": "UP", b"B": "DOWN", b"C": "RIGHT", b"D": "LEFT",
                b"H": "HOME", b"F": "END", b"1~": "HOME", b"4~": "END",
                b"3~": "DEL", b"5~": "PGUP", b"6~": "PGDN", b"Z": "BTAB",
            }
            if seq in mapping:
                return (mapping[seq], "")
            if seq in (b"13;2u", b"27;2;13~"):
                return ("NEWLINE", "")
            return ("ESC", "")
        if nxt in (b"\r", b"\n"):
            return ("NEWLINE", "")
        return ("ALT", nxt.decode("utf-8", "replace"))
    if b in (b"\r", b"\n"):
        return ("ENTER", "") if b == b"\r" else ("NEWLINE", "")
    if b == b"\t":
        return ("TAB", "")
    if b in (b"\x7f", b"\x08"):
        return ("BACKSPACE", "")
    if b == b"\x03":
        return ("CTRL_C", "")
    if b == b"\x04":
        return ("CTRL_D", "")
    if b == b"\x01":
        return ("CTRL_A", "")
    if b == b"\x05":
        return ("CTRL_E", "")
    if b == b"\x0b":
        return ("CTRL_K", "")
    if b == b"\x0c":
        return ("CTRL_L", "")
    if b == b"\x0d":
        return ("ENTER", "")
    if b == b"\x0e":
        return ("DOWN", "")
    if b == b"\x10":
        return ("UP", "")
    if b == b"\x15":
        return ("CTRL_U", "")
    if b == b"\x17":
        return ("CTRL_W", "")
    if b == b"\x0a":
        return ("NEWLINE", "")
    if b[0] < 32:
        return ("CTRL", chr(b[0] + 64))
    # UTF-8 multibyte character
    first = b[0]
    need = 0
    if first >= 0xF0:
        need = 3
    elif first >= 0xE0:
        need = 2
    elif first >= 0xC0:
        need = 1
    buf = bytearray(b)
    for _ in range(need):
        if select.select([fd], [], [], 0.02)[0]:
            buf.extend(os.read(fd, 1))
    return ("CHAR", buf.decode("utf-8", "replace"))


def pick_menu(title, items, st, subtitle="", initial_id=None, toggle_mode=False):
    """Alternate-screen interactive picker with live search and zero flicker.

    Each item is a dict:
      {"id": any, "label": str, "desc": str, "badge": str, "group": str, "checked": bool, "header": bool}
    If toggle_mode=True, Space toggles item["checked"] and returns ("toggle", item) or Enter returns ("select", item).
    """
    global _ORIG_TERMIOS, _TERM_FD, _IN_ALT_SCREEN
    if not sys.stdin.isatty() or termios is None or tty is None or select is None:
        return None
    fd = sys.stdin.fileno()
    _TERM_FD = fd
    _ORIG_TERMIOS = termios.tcgetattr(fd)
    query = ""
    cursor = 0

    def filtered():
        q = query.strip().lower()
        if not q:
            return items
        out = []
        for it in items:
            if it.get("header"):
                continue
            hay = f"{it.get('label', '')} {it.get('desc', '')} {it.get('group', '')} {it.get('badge', '')}".lower()
            if q in hay:
                out.append(it)
        return out

    def move(delta, vis):
        nonlocal cursor
        if not vis:
            cursor = 0
            return
        for _ in range(len(vis)):
            cursor = (cursor + delta) % len(vis)
            if not vis[cursor].get("header"):
                break

    if initial_id is not None:
        for idx, it in enumerate(items):
            if not it.get("header") and it.get("id") == initial_id:
                cursor = idx
                break

    resized = [True]
    old_winch = signal.getsignal(signal.SIGWINCH) if hasattr(signal, "SIGWINCH") else None

    def on_winch(_sig, _frame):
        resized[0] = True

    if hasattr(signal, "SIGWINCH"):
        signal.signal(signal.SIGWINCH, on_winch)
    try:
        tty.setraw(fd)
        _IN_ALT_SCREEN = True
        sys.stdout.write("\x1b[?1049h\x1b[?25l")
        sys.stdout.flush()

        while True:
            cols, rows = term_size()
            vis = filtered()
            if vis:
                cursor = max(0, min(cursor, len(vis) - 1))
                if vis[cursor].get("header"):
                    move(1, vis)

            buf = ["\x1b[H\x1b[2J"]
            # Header
            buf.append(f"  {st.grad_text(title, bold=True)}")
            if subtitle:
                buf.append(vis_trunc(f"  {st.c('dim', subtitle)}", cols - 1))
            buf.append(f"  {st.c('accent', '›')} {st.c('text', query) if query else st.c('muted', 'type to filter…')}")
            buf.append(f"  {st.c('border', '─' * max(10, cols - 4))}")

            list_h = max(3, rows - 7)
            start = 0
            if cursor >= list_h:
                start = cursor - list_h + 1
            shown = vis[start:start + list_h]
            if not shown:
                buf.append(f"  {st.c('dim', 'No matches.')}")
            for i, it in enumerate(shown):
                real_i = start + i
                if it.get("header"):
                    buf.append(vis_trunc(f"  {st.c('dim', it['label'].upper(), bold=True)}", cols - 1))
                    continue
                sel = real_i == cursor
                arrow = st.c("accent", "❯", bold=True) if sel else " "
                check = ""
                if "checked" in it:
                    check = (st.c("ok", "● ") if it["checked"] else st.c("muted", "○ "))
                lbl = it.get("label", "")
                desc = it.get("desc", "")
                badge = it.get("badge", "")
                badge_w = vis_len(badge) + (2 if badge else 0)
                left_max = max(16, cols - 6 - badge_w)
                left_txt = f"{check}{lbl}"
                if desc and vis_len(left_txt) + 3 < left_max:
                    left_txt = f"{left_txt}  {st.c('dim', desc)}"
                left_txt = vis_trunc(left_txt, left_max)
                pad = max(1, cols - 4 - vis_len(left_txt) - vis_len(badge))
                line = f"  {arrow} {left_txt}{' ' * pad}{st.c('dim', badge)}"
                if sel and st.color:
                    r, g, b = st.t["sel_bg"]
                    bg_s = f"\x1b[48;2;{r};{g};{b}m"
                    tail_pad = max(0, cols - 2 - vis_len(line))
                    line = f"{bg_s}{line.replace(chr(27) + '[0m', chr(27) + '[0m' + bg_s)}{' ' * tail_pad}\x1b[0m"
                buf.append(line)

            # Footer
            legend = "↑/↓ move · PgUp/PgDn · Enter select · Esc cancel"
            if toggle_mode:
                legend = "↑/↓ move · Space/Enter toggle · Esc close"
            buf.append(f"\x1b[{rows - 1};1H  {st.c('border', '─' * max(10, cols - 4))}")
            buf.append(f"\x1b[{rows};1H" + vis_trunc(f"  {st.c('dim', legend)}", cols - 1))
            sys.stdout.write("\r\n".join(buf))
            sys.stdout.flush()

            kind, val = read_key(fd)
            if kind in ("ESC", "CTRL_C", "CTRL_D", "EOF"):
                return None
            if kind == "UP":
                move(-1, vis)
            elif kind == "DOWN":
                move(1, vis)
            elif kind == "PGUP":
                move(-max(1, list_h - 1), vis)
            elif kind == "PGDN":
                move(max(1, list_h - 1), vis)
            elif kind == "BACKSPACE":
                query = query[:-1]
                cursor = 0
            elif kind == "CTRL_U":
                query = ""
                cursor = 0
            elif kind == "CHAR":
                if toggle_mode and val == " " and not query and vis and not vis[cursor].get("header"):
                    return ("toggle", vis[cursor])
                query += val
                cursor = 0
            elif kind == "ENTER":
                if vis and not vis[cursor].get("header"):
                    return ("toggle" if toggle_mode else "select", vis[cursor])
    finally:
        if hasattr(signal, "SIGWINCH") and old_winch is not None:
            signal.signal(signal.SIGWINCH, old_winch)
        restore_terminal()


# ---------------------------------------------------------------------------
# Sleek Raw-Mode Composer with Live Slash Autocomplete
# ---------------------------------------------------------------------------

COMMANDS = [
    ("/new", "Start a fresh chat"),
    ("/model", "Switch model or character (Alt+M)"),
    ("/chats", "Resume a previous chat"),
    ("/project", "Attach or detach a Project"),
    ("/search", "<query> Search inside project files"),
    ("/today", "Interactive Today task list"),
    ("/todo", "<text> Add a task to Today (! important)"),
    ("/remind", "<when> <text> Add a timed reminder"),
    ("/attach", "<path> Attach a file or PDF"),
    ("/think", "[on|off|auto] Toggle reasoning mode"),
    ("/temp", "Toggle temporary chat (not saved)"),
    ("/regen", "Regenerate the last reply"),
    ("/copy", "Copy last reply to clipboard"),
    ("/sources", "Show passages cited in last reply"),
    ("/ram", "Inspect & unload models from RAM"),
    ("/stats", "Show last reply speed, tokens & context"),
    ("/theme", "Switch CLI color theme"),
    ("/menu", "Open quick command menu (Ctrl+K)"),
    ("/clear", "Clear screen"),
    ("/help", "Show all commands & shortcuts"),
    ("/quit", "Exit L1øıd CLI (Ctrl+D)"),
]


def layout_composer_lines(buf, pos, inner_w):
    """Soft-wrap `buf` to `inner_w` columns and map flat `pos` to `(v_row, v_col)`."""
    w = max(8, inner_w)
    vlines = []
    rs = 0
    for logical in buf.split("\n"):
        re_idx = rs + len(logical)
        if rs == re_idx:
            vlines.append((rs, rs, ""))
        else:
            i = rs
            while i < re_idx:
                cur_w = 0
                last_space = -1
                j = i
                while j < re_idx:
                    cw = char_width(buf[j])
                    if cur_w + cw > w and j > i:
                        end = last_space + 1 if last_space >= i else j
                        vlines.append((i, end, buf[i:end]))
                        i = end
                        break
                    if buf[j] == " ":
                        last_space = j
                    cur_w += cw
                    j += 1
                else:
                    vlines.append((i, re_idx, buf[i:re_idx]))
                    i = re_idx
        rs = re_idx + 1

    v_row, v_col = 0, 0
    for idx, (s, e, txt) in enumerate(vlines):
        if s <= pos <= e:
            if pos == e and idx + 1 < len(vlines) and vlines[idx + 1][0] == e:
                continue
            v_row = idx
            v_col = vis_len(txt[:pos - s])
            break
    return vlines, v_row, v_col


def _move_vrow(vlines, target_row, target_vcol):
    s, e, txt = vlines[target_row]
    is_wrapped = target_row + 1 < len(vlines) and vlines[target_row + 1][0] == e
    max_k = max(0, (e - s - 1) if is_wrapped else (e - s))
    best_k, best_diff = 0, 10**9
    w = 0
    for k in range(max_k + 1):
        diff = abs(w - target_vcol)
        if diff < best_diff:
            best_diff = diff
            best_k = k
        if k < len(txt):
            w += char_width(txt[k])
    return s + best_k


def read_composer(st, status_left, status_right):
    """Raw-mode prompt box with left accent rail, history, bracketed paste, and slash autocomplete."""
    global _ORIG_TERMIOS, _TERM_FD, _BRACKETED_PASTE
    if not sys.stdin.isatty() or termios is None or tty is None or select is None:
        try:
            return input()
        except EOFError:
            return None

    fd = sys.stdin.fileno()
    _TERM_FD = fd
    _ORIG_TERMIOS = termios.tcgetattr(fd)
    buf = ""
    pos = 0
    hist = read_composer.history
    hist_idx = len(hist)
    saved_buf = ""
    prev_up = 0

    def matching_cmds():
        if not buf.startswith("/") or " " in buf or "\n" in buf:
            return []
        q = buf.lower()
        return [(cmd, desc) for cmd, desc in COMMANDS if cmd.startswith(q)][:6]

    def erase_box():
        if prev_up > 0:
            sys.stdout.write(f"\x1b[{prev_up}A")
        sys.stdout.write("\r\x1b[J")
        sys.stdout.flush()

    def paint():
        nonlocal prev_up
        cols, rows = term_size()
        inner_w = max(16, cols - 6)
        vlines, v_row, v_col = layout_composer_lines(buf, pos, inner_w)
        max_v = max(3, rows - 8)
        win_start = max(0, min(v_row - max_v + 1, len(vlines) - max_v)) if len(vlines) > max_v else 0
        shown = vlines[win_start:win_start + max_v]
        rel_row = v_row - win_start

        if prev_up > 0:
            frame_head = f"\x1b[?25l\x1b[{prev_up}A\r\x1b[J"
        else:
            frame_head = "\x1b[?25l\r\x1b[J"

        out = []
        rule = st.c("border", "─" * max(12, cols - 4))
        out.append(f"  {rule}")
        rail = st.c("accent", "┃", bold=True)
        for r_i, (_s, _e, txt) in enumerate(shown):
            if r_i == 0 and not buf:
                line_txt = st.c("muted", "Message L1øıd… (/ for commands, @file to attach)")
            else:
                line_txt = st.c("text", txt)
            out.append(f"  {rail} {line_txt}")
        out.append(f"  {rule}")

        # Status bar (always keep right shortcuts visible)
        max_bar = max(20, cols - 4)
        s_left, s_right = status_left, status_right
        if vis_len(s_left) + vis_len(s_right) + 2 > max_bar:
            s_left = vis_trunc(s_left, max(8, max_bar - vis_len(s_right) - 2))
        gap = max(2, max_bar - vis_len(s_left) - vis_len(s_right))
        out.append(vis_trunc(f"  {s_left}{' ' * gap}{s_right}", cols - 2))

        # Live slash suggestions
        cmds = matching_cmds()
        for cmd, desc in cmds:
            out.append(vis_trunc(f"    {st.c('accent', f'{cmd:<11}', bold=True)} {st.c('dim', desc)}", cols - 2))

        body = "\x1b[K\r\n".join(out) + "\x1b[K\r"
        total_below = 2 + len(cmds) + (len(shown) - 1 - rel_row)
        move_up = f"\x1b[{total_below}A" if total_below > 0 else ""
        col_x = min(cols, 5 + v_col)
        col_move = f"\r\x1b[{col_x - 1}C" if col_x > 1 else "\r"
        sys.stdout.write(f"{frame_head}{body}{move_up}{col_move}\x1b[?25h")
        sys.stdout.flush()
        prev_up = 1 + rel_row

    try:
        tty.setraw(fd)
        _BRACKETED_PASTE = True
        sys.stdout.write("\x1b[?2004h")
        sys.stdout.flush()
        paint()
        while True:
            kind, val = read_key(fd)
            if kind == "EOF" or (kind == "CTRL_D" and not buf):
                erase_box()
                return None
            if kind == "CTRL_C":
                if buf:
                    buf, pos = "", 0
                    paint()
                    continue
                erase_box()
                return ""
            if kind == "CTRL_K":
                erase_box()
                return "/menu"
            if (kind == "ALT" and val.lower() == "m") or (kind == "CTRL" and val == "O"):
                erase_box()
                return "/model"
            if kind == "CTRL_L":
                erase_box()
                return "/clear"
            if kind == "ENTER":
                if buf.endswith("\\"):
                    buf = buf[:-1] + "\n"
                    pos = len(buf)
                    paint()
                    continue
                erase_box()
                res = buf.strip()
                if res and (not hist or hist[-1] != res):
                    hist.append(res)
                    if len(hist) > 200:
                        hist.pop(0)
                return res
            if kind == "NEWLINE":
                buf = buf[:pos] + "\n" + buf[pos:]
                pos += 1
            elif kind == "PASTE":
                clean = val.replace("\r\n", "\n").replace("\r", "\n")
                buf = buf[:pos] + clean + buf[pos:]
                pos += len(clean)
            elif kind == "TAB":
                cmds = matching_cmds()
                if cmds:
                    buf = cmds[0][0] + (" " if "<" in cmds[0][1] or "[" in cmds[0][1] else "")
                    pos = len(buf)
            elif kind == "BACKSPACE":
                if pos > 0:
                    buf = buf[:pos - 1] + buf[pos:]
                    pos -= 1
            elif kind == "DEL":
                if pos < len(buf):
                    buf = buf[:pos] + buf[pos + 1:]
            elif kind == "LEFT":
                pos = max(0, pos - 1)
            elif kind == "RIGHT":
                pos = min(len(buf), pos + 1)
            elif kind in ("HOME", "CTRL_A"):
                ls = buf.rfind("\n", 0, pos)
                pos = ls + 1 if ls >= 0 else 0
            elif kind in ("END", "CTRL_E"):
                le = buf.find("\n", pos)
                pos = le if le >= 0 else len(buf)
            elif kind == "CTRL_U":
                buf, pos = "", 0
            elif kind == "CTRL_W":
                i = pos
                while i > 0 and buf[i - 1].isspace():
                    i -= 1
                while i > 0 and not buf[i - 1].isspace():
                    i -= 1
                buf = buf[:i] + buf[pos:]
                pos = i
            elif kind == "UP":
                vlines, v_row, v_col = layout_composer_lines(buf, pos, max(16, term_size()[0] - 6))
                if v_row > 0:
                    pos = _move_vrow(vlines, v_row - 1, v_col)
                elif hist_idx > 0:
                    if hist_idx == len(hist):
                        saved_buf = buf
                    hist_idx -= 1
                    buf = hist[hist_idx]
                    pos = len(buf)
            elif kind == "DOWN":
                vlines, v_row, v_col = layout_composer_lines(buf, pos, max(16, term_size()[0] - 6))
                if v_row + 1 < len(vlines):
                    pos = _move_vrow(vlines, v_row + 1, v_col)
                elif hist_idx < len(hist):
                    hist_idx += 1
                    buf = saved_buf if hist_idx == len(hist) else hist[hist_idx]
                    pos = len(buf)
            elif kind == "CHAR":
                buf = buf[:pos] + val + buf[pos:]
                pos += len(val)
            paint()
    finally:
        restore_terminal()


read_composer.history = []


# ---------------------------------------------------------------------------
# Clipboard Helper
# ---------------------------------------------------------------------------

def copy_clipboard(text):
    for cmd in (["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"], ["pbcopy"]):
        exe = shutil.which(cmd[0])
        if exe:
            try:
                subprocess.run([exe, *cmd[1:]], input=text.encode("utf-8"), timeout=3, check=True)
                return True
            except (OSError, subprocess.SubprocessError):
                pass
    # OSC 52 fallback for modern terminals
    if sys.stdout.isatty():
        b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
        sys.stdout.write(f"\x1b]52;c;{b64}\x07")
        sys.stdout.flush()
        return True
    return False


# ---------------------------------------------------------------------------
# Main L1øıd CLI Application
# ---------------------------------------------------------------------------

class L1oidCLI:
    def __init__(self, args):
        self.args = args
        self.client = L1oidClient(args.url)
        theme = args.theme or self.client.prefs.get("theme") or "amber"
        self.st = Style(theme=theme, color=not args.no_color and (sys.stdout.isatty() or bool(args.theme)))
        self.me = None
        self.boot = {}
        self.ollama = []
        self.ps = []
        self.projects = []
        self.today_open = None
        self.chat = None
        self.persona = None
        self.model = None
        self.project = None
        self.think = "auto"
        self.temp_mode = False
        self.attachments = []
        self.last_reply = ""
        self.last_sources = []
        self.last_meta = {}
        self.last_elapsed = 0.0

    def _persona_by_id(self, pid):
        return next((p for p in self.boot.get("personas", []) if p["id"] == pid), None)

    def _model_label(self):
        if self.persona:
            return str(self.persona.get("name") or self.persona.get("base_model") or "model")
        if isinstance(self.model, str) and self.model:
            return self.model
        return "no model"

    def _ram_label(self):
        if not self.ps:
            return "idle"
        total = sum(m.get("size", 0) for m in self.ps)
        return f"{total / 1e9:.1f} GB" if total else f"{len(self.ps)} loaded"

    def _ctx_label(self):
        meta = self.last_meta or {}
        if meta.get("prompt_eval_count") and meta.get("num_ctx"):
            used = meta["prompt_eval_count"] + (meta.get("eval_count") or 0)
            pct = min(100, int(round(used * 100 / meta["num_ctx"])))
            return f"ctx {pct}%"
        return ""

    def refresh_data(self):
        self.boot = self.client.req("GET", "/api/bootstrap")
        try:
            ol = self.client.req("GET", "/api/ollama/models")
            self.ollama = ol.get("models") or []
        except (OSError, ApiError):
            self.ollama = []
        try:
            ps = self.client.req("GET", "/api/ollama/ps")
            self.ps = ps.get("models") or []
        except (OSError, ApiError):
            self.ps = []
        try:
            pj = self.client.req("GET", "/api/x/projects")
            self.projects = pj.get("projects") or []
        except (OSError, ApiError):
            self.projects = []
        try:
            td = self.client.req("GET", "/api/x/today")
            self.today_open = sum(1 for t in (td.get("tasks") or []) if t.get("list") == "today" and not t.get("done"))
        except (OSError, ApiError):
            self.today_open = None

    def ensure_auth(self, interactive=True):
        state = self.client.ensure_server(self.st, auto_start=interactive or self.args.start, keep_server=self.args.keep_server)
        other_dir = (state.get("app") or {}).get("data_dir")
        if other_dir and os.path.abspath(other_dir) != os.path.abspath(DATA_DIR):
            print(self.st.c("warn", f"  Note: connected to server using {other_dir}"))
        if state.get("me"):
            self.me = state["me"]
            return
        if state.get("first_run"):
            if not interactive:
                raise RuntimeError("No user account exists yet. Run python3 cli.py interactively first to create one.")
            print(self.st.c("accent", "\n  Welcome to L1øıd — let's create your local account.", bold=True))
            name = input("  Your name: ").strip() or "User"
            pw = getpass.getpass("  Password (leave empty for none): ")
            res = self.client.req("POST", "/api/users", {"name": name, "password": pw})
            self.me = res["me"]
            return
        users = state.get("users") or []
        if len(users) == 1 and not users[0].get("has_password"):
            res = self.client.req("POST", "/api/login", {"user_id": users[0]["id"], "password": ""})
            self.me = res["me"]
            return
        if not interactive:
            raise RuntimeError("Authentication required. Run python3 cli.py interactively to sign in.")
        if not users:
            raise RuntimeError("No password-protected accounts are available for remote sign-in.")
        items = [{"id": u["id"], "label": u["name"], "desc": "password" if u.get("has_password") else "no password", "user": u} for u in users]
        picked = pick_menu("Select account", items, self.st) if len(users) > 1 else ("select", items[0])
        if not picked:
            raise SystemExit(0)
        u = picked[1]["user"]
        if not u.get("has_password"):
            res = self.client.req("POST", "/api/login", {"user_id": u["id"], "password": ""})
            self.me = res["me"]
            return
        for attempt in range(3):
            pw = getpass.getpass(f"  Password for {u['name']}: ")
            try:
                res = self.client.req("POST", "/api/login", {"user_id": u["id"], "password": pw})
                self.me = res["me"]
                return
            except ApiError as e:
                if e.status == 401 and attempt < 2:
                    print(f"  {self.st.c('err', '✗ Wrong password. Try again.')}")
                    continue
                raise

    def resolve_target(self):
        # CLI -m/--model override
        if self.args.model:
            q = self.args.model.strip().lower()
            p = next((x for x in self.boot.get("personas", []) if x["name"].lower() == q or q in x["name"].lower()), None)
            if p:
                self.persona = p
                self.model = p["base_model"]
                return
            m = next((x for x in self.ollama if x["name"].lower() == q or q in x["name"].lower()), None)
            if m:
                self.persona = None
                self.model = m["name"]
                return
            self.persona = None
            self.model = self.args.model.strip()
            return

        # Saved CLI preference -> account default -> first persona -> first chat Ollama model
        lp = self.client.prefs.get("last_persona")
        lm = self.client.prefs.get("last_model")
        if lp and self._persona_by_id(lp):
            self.persona = self._persona_by_id(lp)
            self.model = self.persona["base_model"]
            return
        if isinstance(lm, str) and any(m["name"] == lm for m in self.ollama):
            self.persona = None
            self.model = lm
            return

        st_def = (self.me or {}).get("settings", {})
        if st_def.get("defaultPersona") and self._persona_by_id(st_def["defaultPersona"]):
            self.persona = self._persona_by_id(st_def["defaultPersona"])
            self.model = self.persona["base_model"]
            return
        dm = st_def.get("defaultModel")
        if isinstance(dm, dict):
            pid = dm.get("persona_id")
            if pid and self._persona_by_id(pid):
                self.persona = self._persona_by_id(pid)
                self.model = self.persona["base_model"]
                return
            mname = dm.get("model")
            if isinstance(mname, str) and mname:
                self.persona = None
                self.model = mname
                return
        elif isinstance(dm, str) and dm:
            self.persona = None
            self.model = dm
            return
        chat_models = [m for m in self.ollama if not re.search(r"embed|bge|minilm|nomic|mxbai", m["name"], re.I)]
        if chat_models:
            self.model = chat_models[0]["name"]
        elif self.boot.get("personas"):
            self.persona = self.boot["personas"][0]
            self.model = self.persona["base_model"]

    def resolve_project(self):
        if self.args.project:
            q = self.args.project.strip().lower()
            pj = next((x for x in self.projects if x["name"].lower() == q or q in x["name"].lower()), None)
            if not pj:
                raise RuntimeError(f"Project '{self.args.project}' not found.")
            self.project = pj
            return
        lp = self.client.prefs.get("last_project")
        if lp:
            self.project = next((x for x in self.projects if x["id"] == lp), None)

    def save_prefs(self):
        self.client.prefs["theme"] = self.st.theme_name
        self.client.prefs["last_persona"] = self.persona["id"] if self.persona else None
        self.client.prefs["last_model"] = self.model if (not self.persona and isinstance(self.model, str)) else None
        self.client.prefs["last_project"] = self.project["id"] if self.project else None
        self.client.save_session()

    def attach_file(self, path_str):
        p = os.path.expanduser(path_str.strip())
        if not os.path.isfile(p):
            raise FileNotFoundError(f"File not found: {path_str}")
        name = os.path.basename(p)
        size = os.path.getsize(p)
        if p.lower().endswith(".pdf"):
            if size > 30 * 1024 * 1024:
                raise ValueError(f"{name} is larger than 30 MB.")
            with open(p, "rb") as f:
                res = self.client.req("POST", "/api/convert/pdf", raw_bytes=f.read(), content_type="application/pdf", timeout=60)
            content = res.get("content") or ""
        else:
            if size > 4 * 1024 * 1024:
                raise ValueError(f"{name} is larger than 4 MB.")
            with open(p, encoding="utf-8", errors="replace") as f:
                content = f.read()
        self.attachments.append({"name": name, "content": content, "size": len(content)})
        return name, len(content)

    def expand_inline_files(self, text):
        notes = []

        def repl(m):
            cand = os.path.expanduser(m.group(1))
            if os.path.isfile(cand):
                try:
                    name, sz = self.attach_file(cand)
                    notes.append(f"{name} ({sz:,} chars)")
                    return ""
                except Exception as e:
                    print(self.st.c("err", f"  ✗ Could not attach {cand}: {e}"))
            return m.group(0)

        cleaned = re.sub(r"@([\w./~-]+\.[\w]+)", repl, text).strip()
        if notes:
            print(self.st.c("dim", f"  Attached: {', '.join(notes)}"))
        return cleaned

    def ensure_chat(self):
        if self.chat:
            return self.chat
        if not self.model and not self.persona:
            raise RuntimeError("No model selected. Use /model or download one in Ollama.")
        payload = {
            "persona_id": self.persona["id"] if self.persona else None,
            "model": None if self.persona else self.model,
            "folder_id": None if self.temp_mode else (self.project["id"] if self.project else None),
            "temp": self.temp_mode,
        }
        if self.think != "auto":
            payload["overrides"] = {"think": self.think}
        res = self.client.req("POST", "/api/chats", payload)
        self.chat = res["chat"]
        return self.chat

    def send_and_stream(self, content=None, regenerate_from=None):
        chat = self.ensure_chat()
        cid = chat["id"]
        body = {}
        if regenerate_from:
            body["regenerate_from"] = regenerate_from
        else:
            body["content"] = content
            if self.attachments:
                body["attachments"] = self.attachments

        stop_ev = threading.Event()
        state = {"text": "", "thinking": "", "reading": None, "done": None, "err": None, "started": False, "t0": time.time()}
        lock = threading.Lock()

        def on_ev(ev):
            with lock:
                tp = ev.get("type")
                if tp == "start":
                    state["started"] = True
                elif tp == "reading":
                    state["reading"] = ev
                elif tp == "delta":
                    state["reading"] = None
                    if ev.get("thinking"):
                        state["thinking"] += ev["thinking"]
                    if ev.get("content"):
                        state["text"] += ev["content"]
                elif tp == "done":
                    state["done"] = ev
                elif tp == "error":
                    state["err"] = ev.get("error") or "Generation failed."

        worker = threading.Thread(
            target=lambda: self._run_stream(cid, body, on_ev, stop_ev, state, lock),
            daemon=True,
        )
        worker.start()

        frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
        fi = 0
        tty_mode = sys.stdout.isatty()
        cols, _ = term_size()
        streamed_len = 0
        in_think = False
        header_printed = False
        md_stream = StreamMarkdown(self.st, cols, tty_mode=tty_mode, indent="    ")

        old_sigint = signal.getsignal(signal.SIGINT)
        interrupted = [False]

        def on_sigint(_s, _f):
            interrupted[0] = True
            stop_ev.set()
            try:
                self.client.req("POST", f"/api/chats/{cid}/stop", {}, timeout=3)
            except Exception:
                pass

        signal.signal(signal.SIGINT, on_sigint)
        try:
            if tty_mode:
                sys.stdout.write("\x1b[?25l")
                sys.stdout.flush()
            while worker.is_alive():
                with lock:
                    rd = state["reading"]
                    th = state["thinking"]
                    tx = state["text"]
                elapsed = time.time() - state["t0"]
                if not tx and tty_mode:
                    if th and not in_think:
                        sys.stdout.write(f"\r\x1b[K  {self.st.c('dim', '╭─ Thinking')}\n")
                        in_think = True
                    msg = f"Thinking… ({elapsed:.1f}s)" if th else (
                        f"Reading ~{rd.get('tokens', '?')} tokens… ({elapsed:.1f}s)" if rd else f"Waiting for {self._model_label()}… ({elapsed:.1f}s)"
                    )
                    sys.stdout.write(f"\r\x1b[K  {self.st.c('accent', frames[fi % len(frames)])} {self.st.c('dim', msg)}")
                    sys.stdout.flush()
                    fi += 1
                elif tx:
                    if not header_printed:
                        if tty_mode:
                            sys.stdout.write("\r\x1b[K")
                        if in_think:
                            sys.stdout.write(f"  {self.st.c('dim', '╰─')}\n")
                            in_think = False
                        print(f"  {self.st.c('accent', '◆', bold=True)} {self.st.c('text', self._model_label(), bold=True)}")
                        header_printed = True
                    chunk = tx[streamed_len:]
                    if chunk:
                        md_stream.feed(chunk)
                        streamed_len = len(tx)
                time.sleep(0.06)
            worker.join()
            with lock:
                rem = state["text"][streamed_len:]
                streamed_len = len(state["text"])
            if rem:
                if not header_printed:
                    if tty_mode:
                        sys.stdout.write("\r\x1b[K")
                    if in_think:
                        sys.stdout.write(f"  {self.st.c('dim', '╰─')}\n")
                        in_think = False
                    print(f"  {self.st.c('accent', '◆', bold=True)} {self.st.c('text', self._model_label(), bold=True)}")
                    header_printed = True
                md_stream.feed(rem)
        finally:
            signal.signal(signal.SIGINT, old_sigint)
            if tty_mode:
                sys.stdout.write("\x1b[?25h")
                sys.stdout.flush()

        self.attachments = []
        if tty_mode and not header_printed:
            sys.stdout.write("\r\x1b[K")
        if in_think:
            print(f"  {self.st.c('dim', '╰─')}")

        if state["err"]:
            print(f"\n  {self.st.c('err', '✗ ' + state['err'])}\n")
            return
        if interrupted[0] and not state["text"]:
            print(f"  {self.st.c('dim', 'Stopped.')}\n")
            return

        done = state["done"] or {}
        msg = done.get("message") or {}
        final_text = msg.get("content") or state["text"]
        meta = msg.get("meta") or {}
        self.last_reply = final_text
        self.last_sources = meta.get("sources") or []
        self.last_meta = meta
        self.last_elapsed = time.time() - state["t0"]

        # Refresh local chat message list & live Ollama RAM usage
        try:
            self.chat = self.client.req("GET", f"/api/chats/{cid}")["chat"]
        except Exception:
            pass
        try:
            self.ps = self.client.req("GET", "/api/ollama/ps", timeout=2).get("models") or []
        except Exception:
            pass

        # Finish streaming Markdown cleanly without duplicating the reply
        if header_printed:
            md_stream.finish()
        elif final_text:
            cols, _ = term_size()
            print(f"  {self.st.c('accent', '◆', bold=True)} {self.st.c('text', self._model_label(), bold=True)}")
            print(render_markdown(final_text, self.st, cols, indent="    "))

        # Project sources
        if self.last_sources:
            cited = {int(x) for x in re.findall(r"\[(\d+)\]", final_text)}
            chips = []
            for idx, src in enumerate(self.last_sources, 1):
                lbl = src.get("file", "file")
                if src.get("page"):
                    lbl += f" p.{src['page']}"
                is_cited = not cited or idx in cited
                chip = f"[{idx}] {lbl}"
                chips.append(self.st.c("accent" if is_cited else "muted", chip))
            print("    " + self.st.c("dim", "Sources: ") + "  ".join(chips))

        if interrupted[0]:
            print(f"    {self.st.c('dim', '(stopped)')}")
        print()

    def _run_stream(self, cid, body, on_ev, stop_ev, state, lock):
        try:
            self.client.stream(f"/api/chats/{cid}/generate", body, on_ev, stop_ev)
        except Exception as e:
            with lock:
                state["err"] = str(e)

    # -----------------------------------------------------------------------
    # Slash Commands
    # -----------------------------------------------------------------------

    def cmd_model(self):
        self.refresh_data()
        loaded = {m.get("name") or m.get("model") for m in self.ps}
        items = []
        customs = [p for p in self.boot.get("personas", []) if "character" not in [t.lower() for t in (p.get("tags") or [])]]
        chars = [p for p in self.boot.get("personas", []) if "character" in [t.lower() for t in (p.get("tags") or [])]]
        local = [m for m in self.ollama if not m.get("cloud") and not re.search(r"embed|bge|minilm|nomic|mxbai", m["name"], re.I)]
        cloud = [m for m in self.ollama if m.get("cloud")]

        if customs:
            items.append({"header": True, "label": "Custom models"})
            for p in customs:
                items.append({"id": f"p:{p['id']}", "kind": "persona", "obj": p, "label": p["name"],
                              "desc": p.get("tagline") or p["base_model"], "badge": p["base_model"].split("/")[-1]})
        if chars:
            items.append({"header": True, "label": "Characters"})
            for p in chars:
                items.append({"id": f"p:{p['id']}", "kind": "persona", "obj": p, "label": p["name"],
                              "desc": p.get("tagline") or p["base_model"], "badge": "Character"})
        if local:
            items.append({"header": True, "label": "Local (Ollama)"})
            for m in local:
                sz = f"{m['size'] / 1e9:.1f} GB" if m.get("size") else ""
                badge = f"In RAM · {sz}".strip(" ·") if m["name"] in loaded else sz
                items.append({"id": f"m:{m['name']}", "kind": "model", "obj": m["name"], "label": m["name"],
                              "desc": m.get("params") or "", "badge": badge})
        if cloud:
            items.append({"header": True, "label": "Cloud"})
            for m in cloud:
                items.append({"id": f"m:{m['name']}", "kind": "model", "obj": m["name"], "label": m["name"],
                              "desc": "", "badge": m["cloud"]})

        cur_id = f"p:{self.persona['id']}" if self.persona else (f"m:{self.model}" if self.model else None)
        res = pick_menu("Choose model or character", items, self.st, "Switching starts a fresh chat or updates current target", initial_id=cur_id)
        if not res:
            return
        it = res[1]
        if it["kind"] == "persona":
            self.persona = it["obj"]
            self.model = self.persona["base_model"]
        else:
            self.persona = None
            self.model = it["obj"]
        self.chat = None
        self.last_meta = {}
        self.save_prefs()
        print(f"  {self.st.c('ok', '✓')} Switched to {self.st.c('accent', self._model_label(), bold=True)}\n")

    def cmd_chats(self):
        self.refresh_data()
        chats = self.boot.get("chats") or []
        if not chats:
            print(f"  {self.st.c('dim', 'No saved chats yet.')}\n")
            return
        folders = {f["id"]: f["name"] for f in (self.boot.get("folders") or [])}
        items = []
        for ch in chats[:80]:
            fname = folders.get(ch.get("folder_id"), "")
            p = self._persona_by_id(ch.get("persona_id"))
            who = p["name"] if p else (ch.get("model") or "")
            desc = f"{fname} · {who}" if fname else who
            when_s = dt.datetime.fromtimestamp(ch.get("updated") or 0).strftime("%b %d %H:%M")
            items.append({"id": ch["id"], "label": ch.get("title") or "Chat", "desc": desc, "badge": when_s})
        res = pick_menu("Resume chat", items, self.st, "Select a conversation to load and continue")
        if not res:
            return
        cid = res[1]["id"]
        self.chat = self.client.req("GET", f"/api/chats/{cid}")["chat"]
        self.persona = self._persona_by_id(self.chat.get("persona_id"))
        self.model = self.persona["base_model"] if self.persona else self.chat.get("model")
        self.project = next((x for x in self.projects if x["id"] == self.chat.get("folder_id")), None)
        self.temp_mode = False
        cols, _ = term_size()
        print(f"\n  {self.st.c('accent', 'Resumed:', bold=True)} {self.st.c('text', self.chat.get('title', 'Chat'), bold=True)}\n")
        for m in (self.chat.get("messages") or [])[-6:]:
            if m["role"] == "user":
                atts = [a.get("name", "file") for a in (m.get("attachments") or []) if isinstance(a, dict)]
                print(render_user_message(m["content"], self.st, cols, attachments=atts) + "\n")
            else:
                print(f"  {self.st.c('accent', '◆', bold=True)} {self.st.c('text', self._model_label(), bold=True)}")
                print(render_markdown(m["content"], self.st, cols, indent="    ") + "\n")
                self.last_reply = m["content"]
                self.last_sources = (m.get("meta") or {}).get("sources") or []
                self.last_meta = m.get("meta") or {}

    def cmd_project(self):
        self.refresh_data()
        items = [{"id": None, "label": "No project (plain chat)", "desc": "Detach from any project", "badge": ""}]
        for pj in self.projects:
            n_files = len(pj.get("files") or [])
            items.append({"id": pj["id"], "label": pj["name"], "desc": pj.get("about") or "",
                          "badge": f"{pj.get('chats', 0)} chats · {n_files} files"})
        res = pick_menu("Select project", items, self.st, "Chats inside a project use its instructions and search its files",
                        initial_id=self.project["id"] if self.project else None)
        if not res:
            return
        pid = res[1]["id"]
        self.project = next((x for x in self.projects if x["id"] == pid), None) if pid else None
        self.chat = None
        self.last_meta = {}
        self.save_prefs()
        lbl = self.project["name"] if self.project else "none"
        print(f"  {self.st.c('ok', '✓')} Project: {self.st.c('accent', lbl, bold=True)}\n")

    def cmd_search(self, query):
        if not self.project:
            print(f"  {self.st.c('warn', 'Attach a project first with /project.')}\n")
            return
        if not query.strip():
            msg = 'Usage: /search <keywords or "exact phrase">'
            print(f"  {self.st.c('dim', msg)}\n")
            return
        r = self.client.req("POST", f"/api/x/projects/{self.project['id']}/try", {"text": query, "most": 6, "semantic": False})
        hits = r.get("hits") or []
        if not hits:
            print(f"  {self.st.c('dim', 'No matching passages found.')}\n")
            return
        cols, _ = term_size()
        pname = self.project["name"]
        ms = r.get("ms", 0)
        print(f"\n  {self.st.c('accent', f'{len(hits)} hits', bold=True)} {self.st.c('dim', f'in {pname} ({ms} ms)')}")
        for idx, h in enumerate(hits, 1):
            where = f"{h['file']}" + (f" · {h['section']}" if h.get("section") else "") + (f" · p.{h['page']}" if h.get("page") else "")
            print(f"  {self.st.c('accent', f'[{idx}]', bold=True)} {self.st.c('text', where, bold=True)} {st.score_bar(self.st, h.get('score', 0))}")
            snippet = h["text"].replace("\n", " ")[:240]
            for wl in wrap_plain(snippet, max(24, cols - 8)):
                print(f"      {self.st.c('dim', wl)}")
        print()

    def cmd_today(self):
        while True:
            d = self.client.req("GET", "/api/x/today")
            tasks = d.get("tasks") or []
            open_today = [t for t in tasks if t.get("list") == "today" and not t.get("done")]
            later = [t for t in tasks if t.get("list") == "later" and not t.get("done")]
            done_today = [t for t in tasks if t.get("list") == "today" and t.get("done")]
            self.today_open = len(open_today)
            items = []
            if open_today:
                items.append({"header": True, "label": f"Today ({len(open_today)})"})
                for t in open_today:
                    items.append({"id": t["id"], "label": ("★ " if t.get("star") else "") + t["t"],
                                  "desc": "", "badge": "done" if t.get("done") else "", "checked": False})
            if later:
                items.append({"header": True, "label": f"Later ({len(later)})"})
                for t in later:
                    items.append({"id": t["id"], "label": t["t"], "desc": "later", "badge": "", "checked": False})
            if done_today:
                items.append({"header": True, "label": f"Done today ({len(done_today)})"})
                for t in done_today[:10]:
                    items.append({"id": t["id"], "label": t["t"], "desc": "", "badge": "✓", "checked": True})
            if not items:
                print(f"  {self.st.c('ok', '✓')} Today is clear! Add one with {self.st.c('accent', '/todo <task>')}.\n")
                return
            res = pick_menu("Today", items, self.st, "Synced live with L1øıd Today", toggle_mode=True)
            if not res:
                return
            tid = res[1]["id"]
            for t in tasks:
                if t["id"] == tid:
                    t["done"] = None if t.get("done") else time.time()
                    break
            self.client.req("POST", "/api/x/today", {"rev": d["rev"], "tasks": tasks, "notes": d.get("notes", "")})

    def cmd_ram(self):
        self.refresh_data()
        if not self.ps:
            print(f"  {self.st.c('ok', '✓')} No models currently loaded in RAM.\n")
            return
        items = [{"id": "__all__", "label": "Unload all models from RAM", "desc": f"Free {self._ram_label()}", "badge": ""}]
        for m in self.ps:
            nm = m.get("name") or m.get("model")
            sz = f"{m.get('size', 0) / 1e9:.1f} GB" if m.get("size") else ""
            items.append({"id": nm, "label": nm, "desc": "Loaded in Ollama", "badge": sz})
        res = pick_menu("Models in RAM", items, self.st, "Select a model to unload")
        if not res:
            return
        target = res[1]["id"]
        targets = [m.get("name") or m.get("model") for m in self.ps] if target == "__all__" else [target]
        for nm in targets:
            self.client.req("POST", "/api/ollama/unload", {"name": nm})
        self.refresh_data()
        print(f"  {self.st.c('ok', '✓')} Unloaded. RAM: {self.st.c('text', self._ram_label())}\n")

    def cmd_theme(self):
        items = [{"id": k, "label": v["label"], "desc": k, "badge": "active" if k == self.st.theme_name else ""} for k, v in THEMES.items()]
        res = pick_menu("CLI Theme", items, self.st, "Changes colors immediately and saves to cli_session.json", initial_id=self.st.theme_name)
        if not res:
            return
        self.st.theme_name = res[1]["id"]
        self.save_prefs()
        self.redraw_home()

    def cmd_menu(self):
        items = [{"id": cmd, "label": cmd, "desc": desc, "badge": ""} for cmd, desc in COMMANDS]
        res = pick_menu("Quick commands", items, self.st, "Pick any command to run")
        if not res:
            return
        cmd = res[1]["id"]
        if cmd in ("/todo", "/remind", "/attach", "/search"):
            print(f"  {self.st.c('dim', f'Type {cmd} followed by your argument.')}\n")
            return
        self.handle_command(cmd)

    def cmd_help(self):
        cols, _ = term_size()
        print(f"\n  {self.st.grad_text('Commands', bold=True)}")
        for cmd, desc in COMMANDS:
            print(vis_trunc(f"  {self.st.c('accent', f'{cmd:<11}', bold=True)} {self.st.c('dim', desc)}", cols - 1))
        print(f"\n  {self.st.c('dim', 'Shortcuts: Ctrl+K menu · Alt+M model · Ctrl+L clear · Alt+Enter newline · Ctrl+D quit')}\n")

    def redraw_home(self):
        if sys.stdout.isatty():
            sys.stdout.write("\x1b[2J\x1b[H")
            sys.stdout.flush()
        print(render_banner(self.st, {
            "url": self.client.base_url,
            "model_label": self._model_label(),
            "project_name": self.project["name"] if self.project else None,
            "ram": self._ram_label(),
            "today_open": self.today_open,
        }))

    def handle_command(self, line):
        parts = line.strip().split(None, 1)
        cmd = parts[0].lower()
        arg = parts[1].strip() if len(parts) > 1 else ""

        if cmd in ("/quit", "/exit", "/q"):
            return False
        if cmd == "/help":
            self.cmd_help()
        elif cmd == "/clear":
            self.redraw_home()
        elif cmd == "/new":
            self.chat = None
            self.attachments = []
            self.last_meta = {}
            print(f"  {self.st.c('ok', '✓')} Started a new chat.\n")
        elif cmd in ("/model", "/m"):
            self.cmd_model()
        elif cmd in ("/chats", "/resume"):
            self.cmd_chats()
        elif cmd in ("/project", "/p"):
            self.cmd_project()
        elif cmd == "/search":
            self.cmd_search(arg)
        elif cmd == "/today":
            self.cmd_today()
        elif cmd == "/todo":
            if not arg:
                print(f"  {self.st.c('dim', 'Usage: /todo <task text>')}\n")
            else:
                r = self.client.req("POST", "/api/x/today/add", {"t": arg})
                self.today_open = r.get("open")
                print(f"  {self.st.c('ok', '✓')} Added to Today ({self.today_open} open).\n")
        elif cmd == "/remind":
            parsed = parse_remind(arg)
            if not parsed:
                print(f"  {self.st.c('dim', 'Try: /remind 18:00 call home  or  /remind in 20 min stretch')}\n")
            else:
                at_s, text = parsed
                r = self.client.req("POST", "/api/x/today/add", {"t": text, "at": at_s})
                self.today_open = r.get("open")
                when_s = dt.datetime.fromtimestamp(at_s).strftime("%H:%M")
                print(f"  {self.st.c('ok', '✓')} Reminder set for {self.st.c('accent', when_s)}: {text}\n")
        elif cmd == "/attach":
            if not arg:
                print(f"  {self.st.c('dim', 'Usage: /attach <path/to/file>')}\n")
            else:
                try:
                    name, sz = self.attach_file(arg)
                    print(f"  {self.st.c('ok', '✓')} Attached {self.st.c('accent', name)} ({sz:,} chars)\n")
                except Exception as e:
                    print(f"  {self.st.c('err', '✗ ' + str(e))}\n")
        elif cmd == "/think":
            if arg.lower() in ("on", "off", "auto"):
                self.think = arg.lower()
            else:
                self.think = {"auto": "on", "on": "off", "off": "auto"}[self.think]
            if self.chat:
                try:
                    ov = dict(self.chat.get("overrides") or {})
                    ov["think"] = self.think
                    self.client.req("PATCH", f"/api/chats/{self.chat['id']}", {"overrides": ov})
                    self.chat["overrides"] = ov
                except Exception:
                    pass
            print(f"  {self.st.c('ok', '✓')} Thinking: {self.st.c('accent', self.think)}\n")
        elif cmd == "/temp":
            self.temp_mode = not self.temp_mode
            self.chat = None
            self.last_meta = {}
            print(f"  {self.st.c('ok', '✓')} Temporary chat: {self.st.c('accent', 'on' if self.temp_mode else 'off')}\n")
        elif cmd == "/regen":
            if not self.chat:
                print(f"  {self.st.c('dim', 'Nothing to regenerate yet.')}\n")
            else:
                last_ai = next((m for m in reversed(self.chat.get("messages") or []) if m["role"] == "assistant"), None)
                if not last_ai:
                    print(f"  {self.st.c('dim', 'No assistant reply to regenerate.')}\n")
                else:
                    self.send_and_stream(regenerate_from=last_ai["id"])
        elif cmd == "/copy":
            if not self.last_reply:
                print(f"  {self.st.c('dim', 'No reply to copy yet.')}\n")
            elif copy_clipboard(self.last_reply):
                print(f"  {self.st.c('ok', '✓')} Copied last reply to clipboard.\n")
            else:
                print(f"  {self.st.c('warn', 'Clipboard tool not found (wl-copy / xclip / xsel).')}\n")
        elif cmd == "/sources":
            if not self.last_sources:
                print(f"  {self.st.c('dim', 'No project sources on the last reply.')}\n")
            else:
                cols, _ = term_size()
                print()
                for idx, src in enumerate(self.last_sources, 1):
                    hdr = f"[{idx}] {src.get('file', '')}" + (f" · {src['section']}" if src.get("section") else "") + (f" · p.{src['page']}" if src.get("page") else "")
                    print(f"  {self.st.c('accent', hdr, bold=True)}")
                    for wl in wrap_plain((src.get("text") or "").strip(), max(24, cols - 6)):
                        print(f"    {self.st.c('dim', wl)}")
                    print()
        elif cmd in ("/ram", "/unload"):
            self.cmd_ram()
        elif cmd == "/stats":
            meta = self.last_meta or {}
            if not meta:
                print(f"  {self.st.c('dim', 'No reply stats yet.')}\n")
            else:
                bits = [f"model: {self._model_label()}"]
                if meta.get("eval_count") and meta.get("eval_duration"):
                    bits.append(f"speed: {meta['eval_count'] / (meta['eval_duration'] / 1e9):.1f} tok/s")
                if meta.get("eval_count"):
                    bits.append(f"output: {meta['eval_count']} tokens")
                if self.last_elapsed:
                    bits.append(f"time: {self.last_elapsed:.1f}s")
                if meta.get("prompt_eval_count") and meta.get("num_ctx"):
                    used = meta["prompt_eval_count"] + (meta.get("eval_count") or 0)
                    pct = min(100, int(round(used * 100 / meta["num_ctx"])))
                    bits.append(f"context: {used:,}/{meta['num_ctx']:,} ({pct}%)")
                print(f"  {self.st.c('accent', '●')} {self.st.c('text', ' · '.join(bits))}\n")
        elif cmd == "/theme":
            self.cmd_theme()
        elif cmd == "/menu":
            self.cmd_menu()
        else:
            print(f"  {self.st.c('warn', f'Unknown command: {cmd}. Type /help.')}\n")
        return True

    def run_interactive(self):
        self.ensure_auth(interactive=True)
        self.refresh_data()
        self.resolve_target()
        self.resolve_project()

        if self.args.cont and self.boot.get("chats"):
            cid = self.boot["chats"][0]["id"]
            self.chat = self.client.req("GET", f"/api/chats/{cid}")["chat"]
            self.persona = self._persona_by_id(self.chat.get("persona_id"))
            self.model = self.persona["base_model"] if self.persona else self.chat.get("model")
            self.project = next((x for x in self.projects if x["id"] == self.chat.get("folder_id")), None)

        self.redraw_home()
        if self.chat:
            print(f"  {self.st.c('dim', 'Resumed:')} {self.st.c('text', self.chat.get('title', 'Chat'), bold=True)}\n")

        while True:
            left_bits = [f"{self.st.c('accent', '●')} {self.st.c('text', self._model_label(), bold=True)}"]
            if self.project:
                left_bits.append(self.st.c("accent2", f"📁 {self.project['name']}"))
            if self.temp_mode:
                left_bits.append(self.st.c("warn", "temp"))
            if self.think != "auto":
                left_bits.append(self.st.c("dim", f"think:{self.think}"))
            if self.attachments:
                left_bits.append(self.st.c("ok", f"{len(self.attachments)} file(s)"))
            left = f" {self.st.c('muted', '·')} ".join(left_bits)
            right_bits = [f"RAM {self._ram_label()}"]
            ctx_lbl = self._ctx_label()
            if ctx_lbl:
                right_bits.append(ctx_lbl)
            right_bits.extend(["Ctrl+K menu", "/help"])
            right = self.st.c("dim", " · ".join(right_bits))

            line = read_composer(self.st, left, right)
            if line is None:
                print(f"  {self.st.c('dim', 'Goodbye.')}")
                break
            if not line:
                continue
            if line.startswith("/"):
                try:
                    keep_going = self.handle_command(line)
                    if not keep_going:
                        print(f"  {self.st.c('dim', 'Goodbye.')}")
                        break
                except Exception as e:
                    print(f"  {self.st.c('err', '✗ ' + str(e))}\n")
                continue

            cleaned = self.expand_inline_files(line)
            if not cleaned and not self.attachments:
                continue
            att_names = [a["name"] for a in self.attachments]
            print(render_user_message(line, self.st, term_size()[0], attachments=att_names) + "\n")
            try:
                self.send_and_stream(content=cleaned or "See attached file(s).")
            except Exception as e:
                print(f"  {self.st.c('err', '✗ ' + str(e))}\n")

    def run_oneshot(self, prompt_text):
        self.ensure_auth(interactive=False)
        self.refresh_data()
        self.resolve_target()
        self.resolve_project()
        if self.args.cont and self.boot.get("chats"):
            cid = self.boot["chats"][0]["id"]
            self.chat = self.client.req("GET", f"/api/chats/{cid}")["chat"]
        self.temp_mode = not self.args.cont
        cleaned = self.expand_inline_files(prompt_text)
        self.send_and_stream(content=cleaned or "See attached file(s).")

    def run_today_print(self):
        self.ensure_auth(interactive=False)
        d = self.client.req("GET", "/api/x/today")
        tasks = d.get("tasks") or []
        open_t = [t for t in tasks if t.get("list") == "today" and not t.get("done")]
        later_t = [t for t in tasks if t.get("list") == "later" and not t.get("done")]
        print(f"\n  {self.st.grad_text('Today', bold=True)}  {self.st.c('dim', f'({len(open_t)} open)')}")
        if not open_t:
            print(f"  {self.st.c('ok', '✓ All done for today.')}")
        for t in open_t:
            star = self.st.c("accent", "★ ") if t.get("star") else "  "
            print(f"  {star}{self.st.c('dim', '○')} {self.st.c('text', t['t'])}")
        if later_t:
            print(f"\n  {self.st.c('dim', f'Later ({len(later_t)})')}")
            for t in later_t[:8]:
                print(f"    {self.st.c('muted', '○')} {self.st.c('dim', t['t'])}")
        print()


class _ScoreHelper:
    @staticmethod
    def score_bar(st, sc):
        pct = int(round(max(0.0, min(1.0, sc)) * 100))
        filled = max(1, round(pct / 20))
        return st.c("accent", "●" * filled) + st.c("muted", "○" * (5 - filled))


st_helper = _ScoreHelper()
st = st_helper


def parse_args(argv=None):
    p = argparse.ArgumentParser(prog="l1oid", description="L1øıd Terminal — minimal, TrueColor CLI & TUI for L1øıd.")
    p.add_argument("prompt", nargs="*", help="Optional one-shot prompt (reads stdin if piped)")
    p.add_argument("-m", "--model", help="Model or character name (fuzzy match)")
    p.add_argument("-p", "--project", help="Project name for local RAG context")
    p.add_argument("-c", "--continue", dest="cont", action="store_true", help="Resume the most recent chat")
    p.add_argument("--today", action="store_true", help="Show Today's open tasks and exit")
    p.add_argument("--data", default=DATA_DIR, help=f"L1øıd data folder (default: {DATA_DIR})")
    p.add_argument("--url", default=DEFAULT_URL, help=f"L1øıd server URL (default: {DEFAULT_URL})")
    p.add_argument("--theme", choices=list(THEMES.keys()), help="Color theme (amber, forest, nord, rose, mono)")
    p.add_argument("--no-color", action="store_true", help="Disable ANSI colors")
    p.add_argument("--start", action="store_true", help="Auto-start server.py if not running")
    p.add_argument("--keep-server", action="store_true", help="Leave an auto-started server.py running after exiting")
    p.add_argument("--version", action="version", version=f"L1øıd CLI {CLI_VERSION}")
    return p.parse_args(argv)


def _cmd_install_tool(argv):
    ap = argparse.ArgumentParser(prog="l1oid install", description="Install a .l1oid-tool bundle (including Python tools) from the terminal.")
    ap.add_argument("file", help="Path to .l1oid-tool file")
    ap.add_argument("--overwrite", action="store_true", help="Replace an already-installed tool")
    ap.add_argument("--data", default=DATA_DIR, help=f"L1øıd data folder (default: {DATA_DIR})")
    ns = ap.parse_args(argv)
    path = os.path.abspath(ns.file)
    if not os.path.isfile(path):
        print(f"Error: file not found: {ns.file}", file=sys.stderr)
        return 1
    try:
        with open(path, encoding="utf-8") as f:
            bundle = json.load(f)
    except Exception as e:
        print(f"Error: invalid .l1oid-tool JSON ({e})", file=sys.stderr)
        return 1
    if APP_DIR not in sys.path:
        sys.path.insert(0, APP_DIR)
    from l1oid import config as cfg, load_package
    load_package()
    from l1oid import extras as ex_mod
    from l1oid.db import ApiError
    cfg.DATA_DIR = os.path.abspath(ns.data)
    cfg.USER_TOOLS_DIR = os.path.join(cfg.DATA_DIR, "tools")
    try:
        tid, info, has_server = ex_mod._install_tool_bundle(bundle, overwrite=ns.overwrite)
    except ApiError as e:
        msg = getattr(e, "message", str(e))
        hint = " Use --overwrite to replace it." if getattr(e, "status", None) == 409 else ""
        print(f"Error: {msg}{hint}", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1
    label = info.get("label") or tid
    n_files = len(bundle.get("files") or {}) + len(bundle.get("binary_files") or {})
    print(f"Installed tool “{label}” ({tid}, {n_files} file{'s' if n_files != 1 else ''}) into {cfg.USER_TOOLS_DIR}.")
    if has_server:
        print("Restart L1øıd so its Python backend loads cleanly.")
    return 0


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "install":
        return _cmd_install_tool(sys.argv[2:])
    def _on_term(_s, _f):
        restore_terminal()
        stop_owned_server()
        raise SystemExit(0)

    for sig_name in ("SIGTERM", "SIGHUP"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            signal.signal(sig, _on_term)

    args = parse_args()
    app = L1oidCLI(args)
    try:
        if args.today:
            app.run_today_print()
            return 0
        stdin_txt = ""
        if not sys.stdin.isatty() or termios is None or tty is None or select is None:
            stdin_txt = sys.stdin.read().strip()
        prompt_arg = " ".join(args.prompt).strip()
        if prompt_arg or stdin_txt:
            full = f"{prompt_arg}\n\n{stdin_txt}".strip() if (prompt_arg and stdin_txt) else (prompt_arg or stdin_txt)
            app.run_oneshot(full)
            return 0
        app.run_interactive()
        return 0
    except KeyboardInterrupt:
        restore_terminal()
        print()
        return 0
    except Exception as e:
        restore_terminal()
        print(f"  Error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
