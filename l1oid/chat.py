"""Chat generation streaming, warm-up, local tools, auto-router, search, and export/import."""
import atexit
import base64
import collections
import glob
import gzip
import hashlib
import hmac
import html.parser
import http.client
import io
import ipaddress
import json
import math
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import config as cfg
from .config import (
    ACTIVE, ACTIVE_LOCK, APP_ID, AUTH_HOOKS, BUILTIN_THEMES, CFG, CHAT_HOOKS,
    CLOUD_HOOKS, COMMUNITY_DIR, CONTEXT_HOOKS, COOKIE, DEFAULT_HUB_URL,
    DEFAULT_NAME, EXTRAS, EXTRAS_DIR, FONTS_DIR, JOBS_PROVIDERS, KEEP_ALIVE,
    LIBRARY_DIR, LIBRARY_TEXT, MAX_ATTACH_TOTAL, MAX_FONT, MAX_IMAGE,
    MAX_IMPORT, MAX_JSON, MAX_PDF, MAX_PDF_TEXT, MAX_TOOL_BUNDLE, PUBLIC_PAGES,
    ROOT, ROUTES, SEARCH_PROVIDERS, SESSION_DAYS, SHUTDOWN_HOOKS, SLUG_RE,
    THEME_KEYS, THEMES_DIR, THINK_ROOM, TOOL_BINARY_EXT, TOOL_SAFE_EXT,
    TRASH_DAYS, VERSION, WEB_DIR, physical_cores, route, safe_chmod, total_ram_gb,
)


# -- continuing a reply ---------------------------------------------------------------------------------------------
# "Continue" (and taking another word in a reply) sends the reply so far as the model's own last message, and most
# models carry on from where it stops. Some cannot: Ollama's own template for Gemma 4 closes that message, and the model
# starts a new reply instead ("Ciao! Come posso" + "Sto bene, grazie"). Each model is tried once with a tiny test; the
# ones that fail are asked instead to repeat the last few words and go on, and the repeated words are cut away.
PREFILL = {}
CONTINUE_NOTE = ("(Your last message was cut off. Go on with it from exactly where it stops. Begin your answer with its "
                 "last words, «%s», then carry on the same sentence. Do not start over, do not greet, do not comment.)")


def prefill_ok(model, num_ctx=None, keep=None):
    if model in PREFILL:
        return PREFILL[model]
    saved = kv_get("prefill") or {}
    if model in saved:
        PREFILL[model] = bool(saved[model])
        return PREFILL[model]
    body = {"model": model, "stream": False, "options": {"num_predict": 4, "temperature": 0},
            "messages": [{"role": "user", "content": "Write the word butterfly, nothing else."}, {"role": "assistant", "content": "butter"}]}
    if num_ctx:
        body["options"]["num_ctx"] = num_ctx  # as in the chat, so Ollama does not load the model again
    if keep in KEEP_ALIVE:
        body["keep_alive"] = -1 if keep == "-1" else keep
    if model_thinks(model):
        body["think"] = False
    try:
        status, data = ollama_json("POST", "/api/chat", body, timeout=120)
    except Exception:
        return True  # not known: do as before
    if status != 200:
        return True
    SEEN.pop(model, None)  # Ollama now holds the test, not the chat
    out = THINK_RE.sub("", (data.get("message") or {}).get("content") or "").lstrip().lower()
    PREFILL[model] = out.startswith("fly")
    saved[model] = PREFILL[model]
    kv_set("prefill", saved)
    return PREFILL[model]


def echo_plan(text):
    """The last words of a reply, and how to find them again at the start of what the model writes next."""
    tail = THINK_RE.sub("", text).rstrip()
    words = re.findall(r"\S+", tail)[-6:]
    toks = re.findall(r"\w+", " ".join(words))
    if not toks:
        return None
    anchor = " ".join(words)
    after = anchor[anchor.rfind(toks[-1]) + len(toks[-1]):].strip()
    rx = r"^[\W_]*" + r"[\W_]+".join(re.escape(t) for t in toks)  # the last word may be cut: "Ly" finds "Lyon"
    if after:
        rx += r"(?:\s*" + re.escape(after) + ")?"
    return {"anchor": anchor, "rx": re.compile(rx, re.I), "need": len(anchor) + 12}


def echo_release(heard, held, echo):
    """What the model wrote after repeating the anchor (everything, if it did not repeat it), and the pieces for doubt."""
    m = echo["rx"].match(heard)
    cut = m.end() if m else 0
    feed, off = [], 0
    for piece, lp in held:
        a, b = off, off + len(piece)
        off = b
        if b <= cut:
            continue
        feed.append((piece[cut - a:], None) if a < cut else (piece, lp))
    return heard[cut:], feed


# -- doubt: the words a model was unsure of ------------------------------------------------------------------------
# With "Fade unsure words" on (Settings > Chat), Ollama also says how likely each word was (logprobs). Words the model
# picked with little confidence are kept in the reply's meta as {"s": start, "w": word, "p": probability,
# "o": where the deciding token starts, from s, "a": [[other token, probability], ...]} and drawn faint (web/js/doubt.js).
# A second opinion asks a model to check only those words. To take it all out: delete web/js/doubt.js, this section,
# and every line marked [doubt].
DOUBT_FAINT = 0.6  # a word picked with less than this probability is faint
DOUBT_MAX = 300  # faint words kept per reply
DOUBT_WORD = re.compile(r"\w+(?:['’]\w+)*")
DOUBT_SPOTS = 10  # places a second opinion looks at


def doubt_on(user):
    try:
        return bool(json.loads(user["settings"] or "{}").get("doubt"))
    except (ValueError, TypeError):
        return False


def _doubt_p(lp):
    try:
        return max(0.0, min(1.0, math.exp(float(lp))))
    except (TypeError, ValueError, OverflowError):
        return 1.0


def _doubt_alts(t, chosen):
    out, seen = [], {chosen.strip().lower()}
    for x in (t.get("top_logprobs") or []) if isinstance(t, dict) else []:
        tok = str((x or {}).get("token") or "")
        key = tok.strip().lower()
        p = _doubt_p((x or {}).get("logprob"))
        if not key or key in seen or p < 0.03 or (tok.startswith("<") and tok.endswith(">")):
            continue
        seen.add(key)
        out.append([tok, round(p, 2)])
    return sorted(out, key=lambda a: -a[1])[:3]


class DoubtTape:
    """What Ollama says about each token of a reply while it streams: where it starts, how likely it was, the others."""

    def __init__(self):
        self.toks, self.pos = [], 0

    def add(self, text, logprobs):
        start = self.pos
        self.pos += len(text)
        lps = [t for t in logprobs if isinstance(t, dict)] if isinstance(logprobs, list) else []
        if not lps:
            return
        if "".join(str(t.get("token") or "") for t in lps) == text:
            at = start
            for t in lps:
                tok = str(t.get("token") or "")
                self.toks.append((at, len(tok), _doubt_p(t.get("logprob")), _doubt_alts(t, tok)))
                at += len(tok)
        else:  # the pieces do not add up to the text (a template tag was cut, say): the whole piece gets its weakest token
            worst = min(lps, key=lambda t: t.get("logprob") if isinstance(t.get("logprob"), (int, float)) else 0)
            self.toks.append((start, len(text), _doubt_p(worst.get("logprob")), _doubt_alts(worst, str(worst.get("token") or ""))))

    def spans(self, text):
        if not self.toks or not text:
            return []
        n = len(text)
        owner = [-1] * n
        for i, (at, ln, _p, _a) in enumerate(self.toks):
            for j in range(max(0, at), min(n, at + ln)):
                owner[j] = i
        out = []
        for m in DOUBT_WORD.finditer(text):
            s, e = m.span()
            idx = [owner[j] for j in range(s, e) if owner[j] >= 0]
            if not idx:
                continue
            i = min(idx, key=lambda k: self.toks[k][2])
            at, _ln, p, alts = self.toks[i]
            if p < DOUBT_FAINT:
                out.append({"s": s, "w": m.group(), "p": round(p, 2), "o": at - s, "a": alts})
        return out[:DOUBT_MAX]


def doubt_fit(spans, text):
    """Keep the faint words that are still in the text, moved a little if the text around them changed."""
    out = []
    for sp in spans or []:
        if not isinstance(sp, dict) or not isinstance(sp.get("s"), int) or not sp.get("w"):
            continue
        w, s = str(sp["w"]), sp["s"]
        if text[s:s + len(w)] != w:
            near = [i for i in (text.rfind(w, max(0, s - 400), s + len(w)), text.find(w, s, s + 400 + len(w))) if i >= 0]
            if not near:
                continue
            sp = dict(sp, s=min(near, key=lambda i: abs(i - s)))
        out.append(sp)
    return out[:DOUBT_MAX]


def doubt_spots(text, spans):
    """The places worth a second look: faint words next to each other become one, the least sure first."""
    spans = sorted(doubt_fit(spans, text), key=lambda x: x["s"])
    groups = []
    for sp in spans:
        s, e = sp["s"], sp["s"] + len(sp["w"])
        if groups and s - groups[-1]["e"] <= 2 and not text[groups[-1]["e"]:s].strip(" ,'’-"):
            g = groups[-1]
            g["e"], g["p"] = e, min(g["p"], sp["p"])
        else:
            groups.append({"s": s, "e": e, "p": sp["p"]})
    best = sorted(sorted(groups, key=lambda g: g["p"])[:DOUBT_SPOTS], key=lambda g: g["s"])
    return [{"n": i + 1, "s": g["s"], "e": g["e"], "w": text[g["s"]:g["e"]]} for i, g in enumerate(best)]


SECOND_OPINION = """Check a reply for mistakes. Its writer was unsure about the parts marked [[n: ...]].
%s
The reply:
<<<
%s
>>>

For each marked part, decide whether it is right where it stands: a fact, a name, a number, a word that fits the sentence.
Answer with exactly one line per marked part, in order, and nothing else:
n: OK
n: FIX the better words | a reason in a few words
Write the better words in the language of the reply, and only the words that replace the marked part."""


@route("POST", r"/api/messages/(?P<mid>[\w-]+)/second-opinion")
def api_second_opinion(h, mid):
    b = h.read_json()
    row = get_message(h, mid)
    chat = get_chat(h, row["chat_id"])
    text = row["content"]
    spots = doubt_spots(text, json.loads(row["meta"] or "{}").get("doubt"))
    if row["role"] != "assistant" or not spots:
        raise ApiError(400, "This reply has no faint words to check.")
    marked, last = [], 0
    for sp in spots:
        marked += [text[last:sp["s"]], "[[%d: %s]]" % (sp["n"], sp["w"])]
        last = sp["e"]
    marked.append(text[last:])
    ask = db().execute("SELECT content FROM messages WHERE chat_id=? AND seq<? AND role='user' ORDER BY seq DESC LIMIT 1",
                       (row["chat_id"], row["seq"])).fetchone()
    question = "\nIt answers this message:\n<<<\n%s\n>>>\n" % THINK_RE.sub("", ask["content"]).strip()[-4000:] if ask else ""
    prompt = SECOND_OPINION % (question, THINK_RE.sub("", "".join(marked)).strip()[-16000:])
    model = clean_str(b.get("model"), 200).strip() or None

    def work(gen):
        out, error, ok = run_once(h, chat, [{"role": "user", "content": prompt}],
                                  {"temperature": 0.1, "num_predict": 80 + 40 * len(spots)}, gen, keep_going=False, model=model)
        finish_once(h, {"type": "done", "text": out, "error": error, "spots": spots}, ok)
    exclusive(chat["id"], work)


# -- folders --

def stop_generation(cid):
    with ACTIVE_LOCK:
        gen = ACTIVE.get(cid)
    if not gen:
        return False
    gen["stop"].set()
    conn = gen.get("conn")
    try:
        if conn and conn.sock:
            conn.sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    return True


@route("POST", r"/api/chats/(?P<cid>[\w-]+)/stop")
def api_stop(h, cid):
    h.read_body(MAX_JSON)
    get_chat(h, cid)
    h.send_json({"stopped": stop_generation(cid)})


def title_job(cid, model, first_message, num_ctx, history=None, keep=None, reply=""):
    """After the first reply, ask the model for a short title. Runs on its own: the chat never waits for it.
    With the chat itself in front (history), Ollama reuses what it has just read for the reply, so the title costs a
    few seconds. If that fails (a model that does not like it, a context too long), it asks again with only the first
    message and the start of the reply: a few hundred tokens, quick even on a slow processor."""
    bg_yield(10.0)
    def ask(msgs, ctx):
        body = {"model": model, "stream": False, "options": {"num_predict": 80, "temperature": 0.3}, "messages": msgs}
        if keep in KEEP_ALIVE:
            body["keep_alive"] = -1 if keep == "-1" else keep
        if ctx:
            body["options"]["num_ctx"] = ctx  # same as the chat, so Ollama does not reload the model
        if model_thinks(model):
            body["think"] = False  # otherwise the few tokens allowed are spent thinking and no title comes out
        status, data = ollama_json("POST", "/api/chat", body, timeout=300)
        if status != 200:
            raise RuntimeError((data or {}).get("error") or "status %s" % status)
        note_read(model, msgs, (data.get("message") or {}).get("content") or "")
        text = THINK_RE.sub("", (data.get("message") or {}).get("content") or "")
        line = next((x for x in (re.sub(r"[#*_`\"“”«»]", "", ln).strip(" .:-") for ln in text.splitlines()) if x), "")
        line = re.sub(r"^(title|titolo)\s*:\s*", "", line, flags=re.I)
        return " ".join(line.split()[:9])[:70].strip()

    if is_cloud(model):
        if not cloud_cfg().get("titles"):  # free requests are few: the title comes from your first words
            words = re.sub(r"[#*_`\"“”«»\[\]()<>]", "", " ".join((first_message or "").split())).split(" ")[:6]
            line = " ".join(words)[:60].strip(" .,:;!?-")
            if len(line) >= 2:
                try:
                    db().execute("UPDATE chats SET title=? WHERE id=? AND auto_title=1", (line[:1].upper() + line[1:], cid))
                except Exception:
                    pass
            return
        history = None  # one short request, not the whole chat sent again
    short = [{"role": "user", "content": "Write a title of at most six words for a conversation that begins like this. Answer with the "
              "title only, in the language of the conversation, without quotes.\n\nThe person: %s\n\nThe answer: %s"
              % (first_message[:800], (reply or "")[:600])}]
    line = ""
    for msgs, ctx in ((list(history) + [{"role": "user", "content": "(Pause the conversation for one moment.) Write a title of at most "
                                         "six words for this conversation. Answer with the title only, in the language of the "
                                         "conversation, without quotes."}], num_ctx) if history else (None, None), (short, None)):
        if not msgs:
            continue
        try:
            line = ask(msgs, ctx)
        except Exception as e:  # noqa: BLE001 - said in the terminal; the chat keeps the title it has
            sys.stderr.write("A title for chat %s did not come: %s\n" % (cid, e))
            line = ""
        if len(line) >= 2:
            break
    if len(line) >= 2:
        try:
            db().execute("UPDATE chats SET title=? WHERE id=? AND auto_title=1", (line, cid))
        except Exception:
            pass


OPENING_ASK = ("(This is the start of a new conversation.) Write {{char}}'s brief opening message to {{user}}: one to "
               "three short paragraphs that set where we are and the mood, and end with something {{user}} can answer. %s"
               "Write only {{char}}'s message, never what {{user}} says or does.")


OPENING_REWRITE = ("(This is the start of a new conversation.) Here is {{char}}'s first message to {{user}}:\n\n%s\n\n"
                   "Write it again for this conversation. %s Keep {{char}}'s voice and about the same length, and end with "
                   "something {{user}} can answer. Write only the new message, never what {{user}} says or does.")


@route("POST", r"/api/personas/(?P<pid>[\w-]+)/opening")
def api_persona_opening(h, pid):
    """A first message written by the model for one new chat, streamed while you look at it. Nothing is saved here:
    the text goes with the chat when you send your first message."""
    b = h.read_json()
    overrides = clean_overrides(b.get("overrides"))
    persona = persona_out(get_persona(h, pid))
    for hook in CHAT_HOOKS:
        fn = hook.get("on_persona")
        if fn:
            persona = fn(persona, overrides)
    system = compose_system(persona, overrides, h.user["name"])
    hint = clean_str(b.get("hint"), 400).strip()
    current = clean_str(b.get("current"), 6000).strip()
    if current:  # rewrite the opening you see, the way you asked
        ask = fill_placeholders(OPENING_REWRITE % (current, "Change: %s." % hint.rstrip(".") if hint else
                                                   "Make it a different opening, with a new place or moment."), h.user["name"], persona["name"])
    else:
        ask = fill_placeholders(OPENING_ASK % ("The opening should be: %s. " % hint.rstrip(".") if hint else ""), h.user["name"], persona["name"])
    msgs = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": ask}]
    chat = {"persona_id": pid, "overrides": json.dumps(overrides), "model": persona["base_model"]}
    gen = {"stop": threading.Event(), "conn": None}
    opts = {"temperature": max(0.9, float((persona.get("params") or {}).get("temperature") or 0.9)), "num_predict": 400}
    text, error, ok = run_once(h, chat, msgs, opts, gen, keep_going=False)
    finish_once(h, {"type": "done", "text": text, "error": error}, ok)


def run_once(h, chat, messages, options, gen, keep_going=True, model=None):
    """One extra question to this chat's model (or to another one). The answer is streamed to the browser; nothing is saved here."""
    persona = chat_persona(chat)
    opts = dict(options)
    num_ctx = (json.loads(chat["overrides"] or "{}").get("params") or {}).get("num_ctx") or ((persona or {}).get("params") or {}).get("num_ctx")
    if num_ctx:
        opts["num_ctx"] = num_ctx
    payload = {"model": model or (persona["base_model"] if persona else chat["model"]), "messages": messages, "stream": True, "options": opts}
    keep = json.loads(h.user["settings"] or "{}").get("keepAlive")
    if keep in KEEP_ALIVE:
        payload["keep_alive"] = -1 if keep == "-1" else keep
    if model_thinks(payload["model"]):
        payload["think"] = False
    h.start_stream()
    h.emit({"type": "start"})
    warm_before(payload["model"], messages, stop=gen["stop"])
    parts, error, conn, client_ok = [], None, None, True
    if gen["stop"].is_set():
        return "", None, client_ok
    try:
        conn = ollama_conn(timeout=8)
        conn.request("POST", "/api/chat", body=json.dumps(with_threads(payload)).encode(), headers={"Content-Type": "application/json"})
        gen["conn"] = conn
        if conn.sock:
            conn.sock.settimeout(3600)
        resp = conn.getresponse()
        if resp.status != 200:
            raw = resp.read()
            try:
                error = json.loads(raw).get("error") or "Ollama returned an error."
            except ValueError:
                error = "Ollama returned an error."
        else:
            while not gen["stop"].is_set():
                line = resp.readline()
                if not line:
                    break
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                if obj.get("error"):
                    error = str(obj["error"])
                    break
                piece = (obj.get("message") or {}).get("content") or ""
                if piece:
                    parts.append(piece)
                    if client_ok:
                        try:
                            h.emit({"type": "delta", "content": piece})
                        except OSError:
                            client_ok = False
                            if not keep_going:
                                break  # nobody is waiting for it any more: free the model for what comes next
                if obj.get("done"):
                    break
    except (OSError, http.client.HTTPException, ValueError):
        if not gen["stop"].is_set():
            error = "The connection to Ollama was lost." if parts else unreachable_msg()
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
    if error or gen["stop"].is_set():
        SEEN.pop(payload["model"], None)
    else:
        note_read(payload["model"], messages, "".join(parts))
    return THINK_RE.sub("", "".join(parts)).strip(), error, client_ok


def exclusive(cid, work):
    gen = {"stop": threading.Event(), "conn": None}
    with ACTIVE_LOCK:
        if cid in ACTIVE:
            raise ApiError(409, "This chat is still writing a reply.")
        ACTIVE[cid] = gen
    try:
        work(gen)
    finally:
        with ACTIVE_LOCK:
            ACTIVE.pop(cid, None)


def finish_once(h, payload, client_ok):
    if not client_ok:
        h.close_connection = True
        return
    try:
        h.emit(payload)
        h.end_stream()
    except OSError:
        h.close_connection = True


# ----------------------------------------------------------------------------
@route("POST", r"/api/chats/(?P<cid>[\w-]+)/ask")
def api_ask(h, cid):
    """Ask this chat's model something on the side (write a random table, for instance). Not added to the chat."""
    b = h.read_json()
    chat = get_chat(h, cid)
    prompt = clean_str(b.get("prompt"), 8000).strip()
    if not prompt:
        raise ApiError(400, "There is nothing to ask.")

    def work(gen):
        persona = chat_persona(chat)
        system = compose_system(persona, json.loads(chat["overrides"] or "{}"), h.user["name"])
        msgs = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
        text, error, ok = run_once(h, chat, msgs, {"temperature": 0.9, "num_predict": 700}, gen, keep_going=False)
        finish_once(h, {"type": "done", "text": text, "error": error}, ok)
    exclusive(cid, work)


# ----------------------------------------------------------------------------
# How long Ollama will take to read. Ollama does not say how far it has got while it reads, so the app works it out:
# it remembers what each model read last (that part stays in Ollama's memory and is not read again), how fast this
# computer reads with that model, and how long the model takes to load. The browser shows it as a thin bar.

# ----------------------------------------------------------------------------
# Getting ready while you type. When you start writing, Ollama is sent the conversation as the next reply will begin,
# and asked for a single word: it loads the model and reads what it has not read yet, while you are still typing.
# The real request then begins where that left off. There is only ever one: a new one (another chat) stops the old
# one, and a real request waits for a matching one to finish instead of reading the same thing a second time.
# ----------------------------------------------------------------------------
WARM = {"lock": threading.Lock(), "job": None}


# ----------------------------------------------------------------------------
# Ultra-fast Local Tool Calling for small 2B-4B models on CPU
# Micro-tools only: calculate, current_time, read_url (smart-gated so normal chats pay 0 ms)
# ----------------------------------------------------------------------------
import ast as _ast
import math as _math
import operator as _operator

LOCAL_TOOL_SPECS = {
    "calculate": {
        "type": "function",
        "function": {
            "name": "calculate",
            "description": "Evaluate a math expression accurately (e.g. '1485 * 0.22', 'sqrt(144) + 5').",
            "parameters": {
                "type": "object",
                "properties": {
                    "expr": {
                        "type": "string",
                        "description": "Math expression using numbers, + - * / ** % ( ), sqrt, sin, cos, tan, log, round, abs, pi, e.",
                    }
                },
                "required": ["expr"],
            },
        },
    },
    "current_time": {
        "type": "function",
        "function": {
            "name": "current_time",
            "description": "Get the current local date, weekday, and time.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    "read_url": {
        "type": "function",
        "function": {
            "name": "read_url",
            "description": "Fetch and read the clean text of a public web page URL.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "Full http:// or https:// URL to read.",
                    }
                },
                "required": ["url"],
            },
        },
    },
}

_TOOL_URL_RE = re.compile(r"https?://|www\.|\b(?:url|link|website|webpage|page|sito|pagina|articolo)\b", re.I)
_TOOL_MATH_RE = re.compile(
    r"\d\s*[\+\-\*\/\^%]\s*\d|\b(?:sqrt|sin|cos|tan|log|percent|calcol|quanto fa|compute|calculate|convert|multiply|divide|average|factorial)\b|%",
    re.I,
)
_TOOL_TIME_RE = re.compile(
    r"\b(?:time|date|today|tomorrow|yesterday|weekday|now|current)\b",
    re.I,
)

_SAFE_MATH_BINOPS = {
    _ast.Add: _operator.add,
    _ast.Sub: _operator.sub,
    _ast.Mult: _operator.mul,
    _ast.Div: _operator.truediv,
    _ast.FloorDiv: _operator.floordiv,
    _ast.Mod: _operator.mod,
    _ast.Pow: _operator.pow,
}
_SAFE_MATH_UNARY = {_ast.UAdd: _operator.pos, _ast.USub: _operator.neg}
_SAFE_MATH_CONSTS = {"pi": _math.pi, "e": _math.e, "tau": _math.tau}
_SAFE_MATH_FUNCS = {
    "abs": abs, "round": round, "min": min, "max": max, "pow": pow,
    "sqrt": _math.sqrt, "sin": _math.sin, "cos": _math.cos, "tan": _math.tan,
    "asin": _math.asin, "acos": _math.acos, "atan": _math.atan,
    "log": _math.log, "log10": _math.log10, "log2": _math.log2,
    "exp": _math.exp, "floor": _math.floor, "ceil": _math.ceil,
    "factorial": _math.factorial,
}


def _safe_math_eval(expr):
    s = str(expr or "").strip()
    if not s or len(s) > 300:
        raise ValueError("Expression is empty or too long.")
    s = s.replace("^", "**").replace("×", "*").replace("÷", "/")
    tree = _ast.parse(s, mode="eval")

    def walk(node):
        if isinstance(node, _ast.Expression):
            return walk(node.body)
        if isinstance(node, _ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return node.value
        if isinstance(node, _ast.Name) and node.id in _SAFE_MATH_CONSTS:
            return _SAFE_MATH_CONSTS[node.id]
        if isinstance(node, _ast.UnaryOp) and type(node.op) in _SAFE_MATH_UNARY:
            val = walk(node.operand)
            return _SAFE_MATH_UNARY[type(node.op)](val)
        if isinstance(node, _ast.BinOp) and type(node.op) in _SAFE_MATH_BINOPS:
            a, b = walk(node.left), walk(node.right)
            if isinstance(node.op, _ast.Pow) and abs(b) > 1000:
                raise ValueError("Exponent too large.")
            if isinstance(node.op, _ast.Mult) and isinstance(a, int) and isinstance(b, int) and (abs(a).bit_length() + abs(b).bit_length()) > 4096:
                raise ValueError("Result too large.")
            res = _SAFE_MATH_BINOPS[type(node.op)](a, b)
            if isinstance(res, int) and abs(res).bit_length() > 4096:
                raise ValueError("Result too large.")
            return res
        if isinstance(node, _ast.Call) and isinstance(node.func, _ast.Name) and node.func.id in _SAFE_MATH_FUNCS and not node.keywords:
            args = [walk(x) for x in node.args]
            if node.func.id == "factorial" and (len(args) != 1 or not isinstance(args[0], int) or args[0] < 0 or args[0] > 170):
                raise ValueError("factorial requires an integer between 0 and 170.")
            if node.func.id == "pow" and len(args) == 2 and abs(args[1]) > 1000:
                raise ValueError("Exponent too large.")
            return _SAFE_MATH_FUNCS[node.func.id](*args)
        raise ValueError("Unsupported syntax in expression.")

    val = walk(tree)
    if isinstance(val, float):
        if not _math.isfinite(val):
            raise ValueError("Result is not finite.")
        if val.is_integer() and abs(val) < 1e15:
            return str(int(val))
        return "%.10g" % val
    return str(val)


def select_chat_tools(user_text, enabled):
    """Smart gating: returns 0 tools when disabled; otherwise only the micro-tools relevant to this message."""
    if not enabled:
        return []
    t = str(user_text or "")
    picked = []
    if _TOOL_MATH_RE.search(t):
        picked.append(LOCAL_TOOL_SPECS["calculate"])
    if _TOOL_TIME_RE.search(t):
        picked.append(LOCAL_TOOL_SPECS["current_time"])
    if _TOOL_URL_RE.search(t):
        picked.append(LOCAL_TOOL_SPECS["read_url"])
    if not picked:
        picked = [LOCAL_TOOL_SPECS["calculate"], LOCAL_TOOL_SPECS["current_time"]]
    return picked


def run_local_tool(name, args):
    """Execute one local micro-tool safely. Returns (ok, result_str, duration_ms)."""
    t0 = time.time()
    args = args if isinstance(args, dict) else {}
    try:
        if name == "calculate":
            out = _safe_math_eval(args.get("expr", ""))
            return True, out, round((time.time() - t0) * 1000, 1)
        if name == "current_time":
            out = time.strftime("%A, %Y-%m-%d %H:%M:%S %Z (UTC%z)")
            return True, out, round((time.time() - t0) * 1000, 1)
        if name == "read_url":
            url = clean_str(args.get("url"), 1000).strip()
            res = read_url_text(url)
            if isinstance(res, dict):
                title = (res.get("title") or "").strip()
                body = (res.get("text") or "").strip()
                text = (f"{title}\n\n{body}" if title else body)[:1800]
            else:
                text = str(res)[:1800]
            if not text.strip():
                return False, "No readable text found at that URL.", round((time.time() - t0) * 1000, 1)
            return True, text, round((time.time() - t0) * 1000, 1)
        return False, "Unknown tool: %s" % name, round((time.time() - t0) * 1000, 1)
    except ApiError as e:
        return False, e.message, round((time.time() - t0) * 1000, 1)
    except Exception as e:
        return False, "%s" % e, round((time.time() - t0) * 1000, 1)


def reply_request(h, chat, persona):
    """The parts of a reply's request to Ollama that decide what is loaded and how the prompt is laid out.
    Must stay as _generate builds them, or the model would be loaded twice with different settings."""
    overrides = json.loads(chat["overrides"] or "{}") if chat else {}
    model = persona["base_model"] if persona else chat["model"]
    options = dict(persona.get("params") or {}) if persona else {}
    options.update(overrides.get("params") or {})
    payload = {"model": model}
    if options:
        payload["options"] = options
    keep = json.loads(h.user["settings"] or "{}").get("keepAlive")
    if keep in KEEP_ALIVE:
        payload["keep_alive"] = -1 if keep == "-1" else keep
    think = overrides.get("think") or (persona.get("think") if persona else "auto")
    if think == "auto" and model_thinks(model):
        think = "off"
    if think in ("on", "off"):
        payload["think"] = think == "on"
    return payload


def _warm_stop(job):
    job["cancel"] = True
    conn = job.get("conn")
    try:
        if conn is not None and conn.sock is not None:
            conn.sock.shutdown(socket.SHUT_RDWR)  # Ollama sees you leave and stops reading
    except OSError:
        pass


def warm_matching(model, messages):
    """The warm-up being read now, if this request begins with what it reads."""
    with WARM["lock"]:
        job = WARM["job"]
    if not job or job["done"].is_set() or job["model"] != model:
        return None
    head = job["messages"]
    if not head or len(messages) >= len(head) and \
            [(m["role"], m.get("content")) for m in messages[:len(head) - 1]] == [(m["role"], m.get("content")) for m in head[:-1]]:
        return job
    return None


def request_estimate(model, messages):
    """What the browser is told before a reply: seconds of loading and of reading, and how many tokens."""
    job = warm_matching(model, messages)
    if job and job.get("est"):
        left = max(0.0, job["est"]["read"] + job["est"]["load"] - (time.time() - job["t0"]))
        rest = reading_estimate(model, messages, seen=prompt_text(job["messages"]), loaded=True)
        return {"tokens": rest["tokens"] + int(job["est"]["tokens"] * left / max(0.1, job["est"]["read"] + job["est"]["load"])),
                "read": round(left + rest["read"], 1), "load": 0}
    return reading_estimate(model, messages)


def warm_before(model, messages, stop=None):
    """Before a request to Ollama: a warm-up that is the start of this same request is let finish (what it read is
    reused), any other one is stopped so that it does not hold Ollama up."""
    with WARM["lock"]:
        job = WARM["job"]
    if not job or job["done"].is_set():
        return
    head = job["messages"]
    same = job["model"] == model and (not head or len(messages) >= len(head) and
                                      [(m["role"], m.get("content")) for m in messages[:len(head) - 1]] == [(m["role"], m.get("content")) for m in head[:-1]])
    if same:
        end = time.time() + 1800
        while not job["done"].is_set() and time.time() < end:
            if stop and stop.is_set():
                _warm_stop(job)
                return
            job["done"].wait(0.25)
    else:
        _warm_stop(job)


def _warm_run(job, payload):
    conn = None
    try:
        conn = ollama_conn(timeout=8)
        job["conn"] = conn
        if job["cancel"]:
            return
        conn.request("POST", "/api/chat", body=json.dumps(with_threads(payload)).encode(), headers={"Content-Type": "application/json"})
        if conn.sock:
            conn.sock.settimeout(1800)
        resp = conn.getresponse()
        raw = resp.read()
        if resp.status == 200 and not job["cancel"]:
            try:
                stats = json.loads(raw)
            except ValueError:
                stats = {}
            note_read(payload["model"], payload["messages"], "", stats, job.get("est"))
            job["ok"] = True
    except (OSError, http.client.HTTPException, ValueError):
        pass
    finally:
        job["done"].set()
        try:
            if conn is not None:
                conn.close()
        except OSError:
            pass


@route("POST", "/api/warm")
def api_warm(h):
    b = h.read_json()
    if b.get("chat_id"):
        chat = get_chat(h, b["chat_id"])
        if chat["id"] in ACTIVE:
            return h.send_json({"ok": False})
        if any(hook.get("on_before_warm") and hook["on_before_warm"](chat["id"]) for hook in CHAT_HOOKS):
            return h.send_json({"ok": False, "later": True})
        persona = chat_persona(chat)
        req = reply_request(h, chat, persona)
        req["messages"] = build_messages(chat, persona, h.user["name"], pending=True)
    elif b.get("persona_id") or b.get("model"):
        # a new chat that has no message yet: its system prompt and its opening
        overrides = clean_overrides(b.get("overrides"))
        persona = persona_out(get_persona(h, b["persona_id"])) if b.get("persona_id") else None
        if persona:
            for hook in CHAT_HOOKS:
                fn = hook.get("on_persona")
                if fn:
                    persona = fn(persona, overrides)
        if persona and overrides.get("base_model"):
            persona["base_model"] = overrides["base_model"]
        fake = {"overrides": json.dumps(overrides), "model": clean_str(b.get("model"), 200).strip()}
        if not persona and not fake["model"]:
            raise ApiError(400, "Choose who to chat with.")
        req = reply_request(h, fake, persona)
        msgs = []
        if persona:
            system = compose_system(persona, overrides, h.user["name"], {}, "", state=False)
            if system:
                msgs.append({"role": "system", "content": system})
            opening = clean_str(b.get("greeting"), 20000).strip() if isinstance(b.get("greeting"), str) else ""
            if not opening and persona.get("greeting_mode") != "model":
                opening = fill_placeholders(persona.get("greeting", ""), h.user["name"], persona["name"]).strip()
            if opening:
                msgs.append({"role": "assistant", "content": opening})
        req["messages"] = msgs
    else:
        raise ApiError(400, "Nothing to get ready.")
    if not req["model"] or req["model"] == AUTO_MODEL or is_cloud(req["model"]):
        return h.send_json({"ok": False})  # nothing to warm for auto-routed or cloud models
    req["stream"] = False
    req["options"] = dict(req.get("options") or {}, num_predict=1)
    sig = hashlib.sha1(json.dumps([req["model"], req["messages"]], sort_keys=True).encode()).hexdigest()
    with WARM["lock"]:
        old = WARM["job"]
        if old and old["sig"] == sig and not old["cancel"]:
            # the same thing is being read, or was just read
            left = max(0.0, (old["est"]["read"] + old["est"]["load"]) - (time.time() - old["t0"])) if not old["done"].is_set() else 0
            return h.send_json({"ok": True, "already": True, "sig": sig, "estimate": dict(old["est"], read=round(left, 1), load=0)})
        if old and not old["done"].is_set():
            _warm_stop(old)
        job = WARM["job"] = {"sig": sig, "model": req["model"], "messages": req["messages"], "cancel": False,
                             "conn": None, "done": threading.Event(), "t0": time.time(),
                             "est": {"tokens": 0, "read": 0, "load": 0}}
    job["est"] = est = reading_estimate(req["model"], req["messages"])
    threading.Thread(target=_warm_run, args=(job, req), daemon=True).start()
    h.send_json({"ok": True, "sig": sig, "estimate": est})


@route("GET", "/api/warm")
def api_warm_wait(h):
    """Answers when the warm-up you started has finished (done), was stopped for another (stopped), or after a minute."""
    sig = h.query.get("sig", "")
    with WARM["lock"]:
        job = WARM["job"]
    if not job or job["sig"] != sig:
        return h.send_json({"state": "stopped"})
    job["done"].wait(60)
    if not job["done"].is_set():
        return h.send_json({"state": "reading"})
    h.send_json({"state": "done" if job.get("ok") else "stopped"})


EMBED_RE = re.compile(r"embed|bge|minilm|nomic|snowflake-arctic|mxbai|\be5\b|gte", re.I)
AUTO_MODEL = "auto"


def auto_cfg():
    d = {"fast": "", "strong": "", "cloud": "", "default_mode": "auto", "escalate_doubt": True, "auto_cloud": False, "doubt_threshold": 0.35}
    cur = kv_get("auto_router")
    if isinstance(cur, dict):
        d.update(cur)
    if d.get("default_mode") not in ("auto", "fast", "strong", "cloud", "deep", "private"):
        d["default_mode"] = "auto"
    return d


def auto_save(d):
    kv_set("auto_router", d)


def _compare_elo():
    p = os.path.join(cfg.DATA_DIR, "compare", "scores.json")
    try:
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        arena = d.get("_arena") or {}
        return {k: float(v.get("elo") or 1000.0) for k, v in arena.items() if isinstance(v, dict)}
    except (OSError, ValueError, TypeError):
        return {}


_COMPLEX_RE = re.compile(
    r"```|\b(?:traceback|exception|stack\s*trace|debug|refactor|algorithm|complexity|prove|proof|theorem|equation|integral|differential|architecture|benchmark|sql|regex|async|concurrency)\b",
    re.I,
)


def _resolve_auto_target(user_id, val, installed_names):
    val = (val or "").strip()
    if not val:
        return None
    if val.startswith("persona:"):
        pid = val[8:].strip()
        r = db().execute("SELECT * FROM personas WHERE id=? AND user_id=?", (pid, user_id)).fetchone()
        if not r:
            return None
        p = persona_out(r)
        if not installed_names or p["base_model"] in installed_names:
            return {"model": p["base_model"], "persona": p, "label": p["name"]}
        return None
    if val in installed_names:
        return {"model": val, "persona": None, "label": ""}
    return None


def _auto_pick(user, prompt_text, has_attachments=False, mode="auto"):
    mode = mode if mode in ("auto", "fast", "strong", "cloud", "deep", "private") else "auto"
    if mode == "private":
        mode = "strong"
    elif mode == "deep":
        mode = "cloud"
    cfg = auto_cfg()
    try:
        status, data = ollama_json("GET", "/api/tags", timeout=3)
    except (OSError, http.client.HTTPException, ValueError):
        status, data = 0, {}
    raw_models = (data.get("models") or []) if status == 200 and isinstance(data, dict) else []
    locals_m = [m for m in raw_models if not m.get("cloud") and not EMBED_RE.search(m.get("name", ""))]
    clouds_m = [m for m in raw_models if m.get("cloud")]
    cloud_names = {m["name"] for m in clouds_m}
    elo = _compare_elo()
    ram = total_ram_gb() or 16.0

    def _score_fast(m):
        return (m.get("size") or 0, -elo.get(m["name"], 1000.0))

    def _score_strong(m):
        sz_gb = (m.get("size") or 0) / 1e9
        fits = 1 if sz_gb <= ram * 0.72 else 0
        return (fits, elo.get(m["name"], 1000.0), sz_gb)

    installed_names = {m["name"] for m in raw_models}
    uid = user["id"] if user else ""

    def _local_fallback(fn, pool):
        return {"model": fn(pool)["name"], "persona": None, "label": ""} if pool else None

    fast_t = _resolve_auto_target(uid, cfg.get("fast"), installed_names) or _local_fallback(lambda p: min(p, key=_score_fast), locals_m)
    strong_t = _resolve_auto_target(uid, cfg.get("strong"), installed_names) or _local_fallback(lambda p: max(p, key=_score_strong), locals_m)
    cloud_t = _resolve_auto_target(uid, cfg.get("cloud"), installed_names) or ({"model": clouds_m[0]["name"], "persona": None, "label": ""} if clouds_m else None)

    def _out(t, reason, tier, cf=""):
        return {
            "model": t["model"],
            "persona": t["persona"],
            "label": t["label"],
            "reason": reason,
            "tier": tier,
            "mode": mode,
            "cloud_fallback": cf,
        }

    def _is_local_t(t):
        return bool(t and t["model"] and t["model"] not in cloud_names and not is_cloud(t["model"]))

    txt = (prompt_text or "").strip()
    is_complex = has_attachments or len(txt) > 600 or bool(_COMPLEX_RE.search(txt))
    cloud_name = cloud_t["model"] if cloud_t else ""
    doubt_cf = cloud_name if cfg.get("escalate_doubt") else ""

    if mode == "fast":
        if fast_t:
            return _out(fast_t, f"Fast · {fast_t['label'] or fast_t['model']}", "fast", doubt_cf)
        if strong_t:
            return _out(strong_t, "Fast · local fallback", "strong", doubt_cf)
        if cloud_t:
            return _out(cloud_t, "Fast · cloud fallback (no local model)", "cloud", cloud_name)
        return {"model": "", "persona": None, "label": "", "reason": "No model available", "tier": "fast", "mode": "fast", "cloud_fallback": ""}

    if mode == "strong":
        local_strong = strong_t if _is_local_t(strong_t) else _local_fallback(lambda p: max(p, key=_score_strong), locals_m)
        local_fast = fast_t if _is_local_t(fast_t) else _local_fallback(lambda p: min(p, key=_score_fast), locals_m)
        if local_strong:
            return _out(local_strong, f"Deep · {local_strong['label'] or local_strong['model']} (local)", "strong", doubt_cf)
        if local_fast:
            return _out(local_fast, f"Deep · {local_fast['label'] or local_fast['model']} (local)", "fast", doubt_cf)
        return {"model": "", "persona": None, "label": "", "reason": "Deep mode requires a local Ollama model.", "tier": "local", "mode": "strong", "cloud_fallback": ""}

    if mode == "cloud":
        if cloud_t:
            return _out(cloud_t, f"Cloud · {cloud_t['label'] or cloud_t['model']} (Privacy Shield)", "cloud", cloud_name)
        if strong_t:
            return _out(strong_t, "Cloud · Strong local fallback (no cloud configured)", "strong", "")
        if fast_t:
            return _out(fast_t, "Cloud · Local fallback", "fast", "")
        return {"model": "", "persona": None, "label": "", "reason": "No model available", "tier": "cloud", "mode": "cloud", "cloud_fallback": ""}

    if is_complex:
        if cfg.get("auto_cloud") and cloud_t:
            return _out(cloud_t, "Complex task routed to cloud (Shielded)", "cloud", cloud_name)
        if strong_t:
            return _out(strong_t, "Complex task routed to strong local model", "strong", cloud_name)
        if cloud_t:
            return _out(cloud_t, "Routed to cloud (no local model)", "cloud", cloud_name)
    if fast_t:
        return _out(fast_t, "Fast local model for everyday chat", "fast", cloud_name)
    if strong_t:
        return _out(strong_t, "Local model", "strong", cloud_name)
    if cloud_t:
        return _out(cloud_t, "Cloud model (no local model installed)", "cloud", cloud_name)
    return {"model": "", "persona": None, "label": "", "reason": "No model available", "tier": "fast", "mode": "auto", "cloud_fallback": ""}


@route("GET", "/api/auto")
def api_auto_get(h):
    h.send_json({"cfg": auto_cfg()})


@route("PUT", "/api/auto")
def api_auto_put(h):
    b = h.read_json()
    cur = auto_cfg()
    for k in ("fast", "strong", "cloud"):
        if k in b:
            cur[k] = clean_str(b[k], 200)
    if b.get("default_mode") in ("auto", "fast", "strong", "cloud", "deep", "private"):
        cur["default_mode"] = b["default_mode"]
    if "escalate_doubt" in b:
        cur["escalate_doubt"] = bool(b["escalate_doubt"])
    if "auto_cloud" in b:
        cur["auto_cloud"] = bool(b["auto_cloud"])
    if "doubt_threshold" in b:
        cur["doubt_threshold"] = clamp(b["doubt_threshold"], 0.1, 0.9, 0.35)
    auto_save(cur)
    h.send_json({"cfg": cur})


@route("POST", r"/api/chats/(?P<cid>[\w-]+)/generate")
def api_generate(h, cid):
    b = h.read_json()
    chat = get_chat(h, cid)
    gen = {"stop": threading.Event(), "conn": None}
    with ACTIVE_LOCK:
        if cid in ACTIVE:
            raise ApiError(409, "This chat is still writing a reply.")
        ACTIVE[cid] = gen
    try:
        _generate(h, chat, b, gen)
    finally:
        with ACTIVE_LOCK:
            ACTIVE.pop(cid, None)


def _generate(h, chat, b, gen):
    c, cid = db(), chat["id"]
    user_message, cont, regen = None, None, None
    with tx():
        if b.get("continue_from"):
            m = get_message(h, b["continue_from"])
            last = c.execute("SELECT id FROM messages WHERE chat_id=? ORDER BY seq DESC LIMIT 1", (cid,)).fetchone()
            if m["chat_id"] != cid or m["role"] != "assistant" or last["id"] != m["id"]:
                raise ApiError(400, "Only the latest reply can be continued.")
            if not THINK_RE.sub("", m["content"]).strip():
                raise ApiError(400, "There is nothing to continue yet.")
            cont = m
        elif b.get("edit"):
            m = get_message(h, b["edit"])
            if m["chat_id"] != cid or m["role"] != "user":
                raise ApiError(400, "Only your own messages can be edited and resent.")
            c.execute("UPDATE messages SET content=? WHERE id=?", (clean_str(b.get("content"), 2000000), m["id"]))
            c.execute("DELETE FROM messages WHERE chat_id=? AND seq>?", (cid, m["seq"]))
            user_message = message_out(get_message(h, m["id"]))
        elif b.get("regenerate_from"):
            m = get_message(h, b["regenerate_from"])
            if m["chat_id"] != cid or m["role"] != "assistant":
                raise ApiError(400, "Only replies can be regenerated.")
            if not c.execute("SELECT 1 FROM messages WHERE chat_id=? AND seq<? AND role='user'", (cid, m["seq"])).fetchone():
                raise ApiError(400, "Write a message first.")
            c.execute("DELETE FROM messages WHERE chat_id=? AND seq>?", (cid, m["seq"]))
            regen = m  # the reply stays where it is; the new text becomes another version of it
        elif "content" in b or b.get("attachments"):
            content = clean_str(b.get("content"), 2000000)
            atts = clean_attachments(b.get("attachments"), h.user["id"])
            if not content.strip() and not atts:
                raise ApiError(400, "Write a message first.")
            user_message = add_message(cid, "user", content, attachments=atts)
            if chat["auto_title"] and c.execute(
                    "SELECT COUNT(*) AS n FROM messages WHERE chat_id=? AND role='user'", (cid,)).fetchone()["n"] == 1:
                c.execute("UPDATE chats SET title=? WHERE id=?", (title_from(content, atts), cid))
        last = c.execute("SELECT role FROM messages WHERE chat_id=? ORDER BY seq DESC LIMIT 1", (cid,)).fetchone()
        if not cont and not regen and (not last or last["role"] != "user"):
            raise ApiError(400, "Write a message first.")

    for hook in CHAT_HOOKS:
        fn = hook.get("on_before_wait")
        if fn:
            fn(cid)
    chat = get_chat(h, cid)
    persona = chat_persona(chat)
    model = persona["base_model"] if persona else chat["model"]
    once_model = clean_str((b.get("once") or {}).get("model") if isinstance(b.get("once"), dict) else "", 200)
    if once_model:
        model = once_model
    overrides = json.loads(chat["overrides"] or "{}")
    auto_info = None
    if model == AUTO_MODEL:
        last_u = db().execute("SELECT content, attachments FROM messages WHERE chat_id=? AND role='user' ORDER BY seq DESC LIMIT 1", (cid,)).fetchone()
        u_txt = (last_u["content"] if last_u else "") or ""
        u_atts = json.loads(last_u["attachments"] or "[]") if last_u else []
        req_mode = b.get("auto_mode") or overrides.get("auto_mode") or auto_cfg().get("default_mode") or "auto"
        pick = _auto_pick(h.user, u_txt, has_attachments=bool(u_atts), mode=req_mode)
        if not pick["model"]:
            raise ApiError(400, pick.get("reason") or "No local or cloud model is available for Auto routing.")
        model = pick["model"]
        if pick.get("persona"):
            persona = pick["persona"]
        auto_info = {k: v for k, v in pick.items() if k != "persona"}
    options = dict(persona.get("params") or {}) if persona else {}
    options.update(overrides.get("params") or {})
    once = clean_params(b.get("once"))  # settings for this one reply only ("try three temperatures")
    options.update(once)
    think = overrides.get("think") or (persona.get("think") if persona else "auto")
    payload = {"model": model, "stream": True,
               "messages": build_messages(chat, persona, h.user["name"], regen["seq"] if regen else None)}
    if options:
        payload["options"] = options
    keep = json.loads(h.user["settings"] or "{}").get("keepAlive")
    if keep in KEEP_ALIVE:
        payload["keep_alive"] = -1 if keep == "-1" else keep
    if think == "auto" and model_thinks(model):
        think = "off"  # the account's default: no thinking unless a model or a chat switches it on
    echo = None
    if cont:
        if model_thinks(model):
            payload["think"] = False  # picking up mid-reply: there is nothing to think over again
        if not prefill_ok(model, options.get("num_ctx"), keep):
            echo = echo_plan(cont["content"])
            if echo:  # it cannot carry on its own message: it is asked to repeat its last words and go on; those are cut
                payload["messages"].append({"role": "user", "content": CONTINUE_NOTE % echo["anchor"]})
    elif think in ("on", "off"):
        payload["think"] = think == "on"
    # The reply length limit is for the answer you read. A thinking model writes its thoughts first, and Ollama counts
    # them in the same limit: with a short limit the answer was cut off before it began. So it gets room to think, and
    # the app stops it itself once the answer reaches the limit.
    room = None
    lim = (payload.get("options") or {}).get("num_predict")
    if isinstance(lim, int) and lim > 0 and payload.get("think") is not False and model_thinks(model):
        room = lim
        payload["options"] = dict(payload["options"], num_predict=lim + THINK_ROOM)
    tools_on = bool(b["tools"]) if isinstance(b.get("tools"), bool) else bool(overrides.get("tools"))
    last_user_text = next((m.get("content") or "" for m in reversed(payload["messages"]) if m.get("role") == "user"), "")
    selected_tools = select_chat_tools(last_user_text, tools_on) if (not cont and not regen) else (select_chat_tools(last_user_text, tools_on) if not cont else [])
    if selected_tools:
        payload["tools"] = selected_tools
    tool_log = []
    doubt = DoubtTape() if (doubt_on(h.user) or (auto_info and auto_cfg().get("escalate_doubt") and auto_info.get("cloud_fallback") and not is_cloud(model))) else None  # [doubt]
    if doubt:  # [doubt]
        payload["logprobs"], payload["top_logprobs"] = True, 4  # [doubt]

    h.start_stream()
    h.emit({"type": "start", "user_message": user_message, "chat": chat_out(chat)})
    if auto_info:
        h.emit({"type": "route", "model": model, "reason": auto_info["reason"], "tier": auto_info["tier"], "mode": auto_info.get("mode", "auto"), "label": auto_info.get("label") or ""})

    # A photo goes with the reply: the app picks it, tells the model in a note what it shows and that the model is the
    # one sending it, and puts "*sends a photo: …*" at the start of the saved reply.
    picture, prefix = None, ""
    for hook in CHAT_HOOKS:
        fn = hook.get("on_before_generate")
        if fn:
            try:
                res = fn(h, cid, b, chat, persona, payload, options, keep, regen, cont, user_message)
                if isinstance(res, dict):
                    picture = res.get("picture") or picture
                    prefix = res.get("prefix") or prefix
            except Exception as e:
                print("A chat hook on_before_generate failed: %s" % e)

    # Ollama counts only the tokens it had to read anew, so the context meter also gets a rough estimate of the whole prompt
    prompt_est = int(sum(len(m.get("content") or "") for m in payload["messages"]) / 4.0)
    content, thinking, stats, error, stopped, client_ok = [], [], {}, None, False, True
    said, capped = 0, False
    held, heard = [], ""  # a continuation's first words, until it is clear they repeat the anchor
    conn = None
    est = request_estimate(payload["model"], payload["messages"])
    try:
        h.emit({"type": "reading", "tokens": est["tokens"], "read": est["read"], "load": est["load"]})
    except OSError:
        client_ok = False
    warm_before(payload["model"], payload["messages"], stop=gen["stop"])
    SHIELD_META.pop(threading.get_ident(), None)
    t0 = time.time()
    try:
        if gen["stop"].is_set():
            stopped = True
        else:
            for tool_round in range(3):
                if gen["stop"].is_set():
                    stopped = True
                    break
                if tool_round == 2:
                    payload.pop("tools", None)
                round_tool_calls = []
                retry_no_tools = False
                conn = ollama_conn(timeout=8)
                conn.request("POST", "/api/chat", body=json.dumps(with_threads(payload)).encode(),
                             headers={"Content-Type": "application/json"})
                gen["conn"] = conn
                if conn.sock:
                    conn.sock.settimeout(3600)
                resp = conn.getresponse()
                if resp.status != 200:
                    raw = resp.read()
                    try:
                        error = json.loads(raw).get("error") or "Ollama returned an error."
                    except ValueError:
                        error = raw.decode("utf-8", "replace")[:400] or "Ollama returned an error."
                    if resp.status == 400 and payload.get("tools") and "tool" in error.lower():
                        payload.pop("tools", None)
                        error = None
                        retry_no_tools = True
                    elif resp.status == 404:
                        error = "“%s” isn't installed in Ollama. Download it from Models > Download a model, or pick another base model." % model
                    elif SYSTEM_FIRST_RE.search(error):
                        system_first(model, learn=True)
                        error = ("This model's chat template accepts instructions only at the very start, and the app had put a note "
                                 "later on. Now it knows: press Try again.")
                else:
                    while not gen["stop"].is_set():
                        line = resp.readline()
                        if not line:
                            break
                        try:
                            obj = json.loads(line)
                        except ValueError:
                            continue
                        if obj.get("error"):
                            error = str(obj["error"])
                            if SYSTEM_FIRST_RE.search(error):
                                system_first(model, learn=True)
                                error = "This model accepts instructions only at the very start. Now the app knows: press Try again."
                            break
                        msg = obj.get("message") or {}
                        if msg.get("tool_calls"):
                            round_tool_calls.extend(msg["tool_calls"])
                        dc, dt = msg.get("content") or "", msg.get("thinking") or ""
                        feed = [(dc, obj.get("logprobs"))] if dc else []
                        if echo and dc:
                            held.append((dc, obj.get("logprobs")))
                            heard += dc
                            dc, feed = "", []
                            if len(heard) >= echo["need"]:
                                dc, feed = echo_release(heard, held, echo)
                                echo = None
                        if dc or dt:
                            content.append(dc)
                            thinking.append(dt)
                            for piece, lp in feed if doubt else ():  # [doubt]
                                doubt.add(piece, lp)  # [doubt]
                            if client_ok:
                                try:
                                    h.emit({"type": "delta", "content": dc, "thinking": dt})
                                except OSError:
                                    # The browser went away (tab closed, phone locked). Keep writing:
                                    # the reply is saved and will be there when they come back.
                                    client_ok = False
                            if room and dc:
                                said += 1
                                if said >= room:  # the answer reached its limit: stop here, as Ollama would have
                                    capped = True
                                    break
                        if obj.get("done"):
                            for k in ("eval_count", "prompt_eval_count", "eval_duration", "total_duration",
                                      "load_duration", "prompt_eval_duration", "done_reason"):
                                if k in obj:
                                    stats[k] = obj[k]
                            break
                    else:
                        stopped = True
                try:
                    conn.close()
                except Exception:
                    pass
                conn = None
                if retry_no_tools:
                    continue
                if round_tool_calls and not stopped and not error and tool_round < 2:
                    payload["messages"].append({"role": "assistant", "content": "".join(content), "tool_calls": round_tool_calls})
                    for tc in round_tool_calls[:4]:
                        fn_info = (tc.get("function") or {}) if isinstance(tc, dict) else {}
                        t_name = str(fn_info.get("name") or "").strip()
                        t_args = fn_info.get("arguments") or {}
                        if isinstance(t_args, str):
                            try:
                                t_args = json.loads(t_args)
                            except ValueError:
                                t_args = {}
                        if client_ok:
                            try:
                                h.emit({"type": "tool", "status": "running", "name": t_name, "args": t_args})
                            except OSError:
                                client_ok = False
                        ok_t, res_t, ms_t = run_local_tool(t_name, t_args)
                        entry = {"name": t_name, "args": t_args, "result": res_t[:600], "ok": ok_t, "ms": ms_t}
                        tool_log.append(entry)
                        if client_ok:
                            try:
                                h.emit({"type": "tool", "status": "done", **entry})
                            except OSError:
                                client_ok = False
                        payload["messages"].append({"role": "tool", "tool_name": t_name, "content": res_t})
                    content, thinking = [], []
                    if doubt:
                        doubt = DoubtTape()
                    continue
                break
    except (OSError, http.client.HTTPException, ValueError) as e:
        if gen["stop"].is_set():
            stopped = True
        elif not content and not thinking and isinstance(e, (ConnectionError, socket.gaierror, socket.timeout)):
            error = unreachable_msg()
        else:
            error = "The connection to Ollama was lost (%s)." % (e.__class__.__name__)
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
    if echo and heard:  # the continuation was shorter than the words it had to repeat
        dc, feed = echo_release(heard, held, echo)
        content.append(dc)
        for piece, lp in feed if doubt else ():  # [doubt]
            doubt.add(piece, lp)  # [doubt]
        if client_ok and dc:
            try:
                h.emit({"type": "delta", "content": dc, "thinking": ""})
            except OSError:
                client_ok = False
    if gen["stop"].is_set():
        stopped = True
    if capped:
        stats["done_reason"] = "length"
    if stats and not error:
        note_read(model, payload["messages"], "".join(content), stats,
                  est if not est.get("load") or stats.get("load_duration", 0) > 5e8 else dict(est, load=0))
    elif error or stopped:
        SEEN.pop(model, None)

    text, thought = "".join(content), "".join(thinking)
    raw_text = text  # [doubt]
    saved, sheet_changes = None, []
    for hook in CHAT_HOOKS:
        fn = hook.get("on_after_reply")
        if fn:
            try:
                res = fn(h, cid, text, persona, cont, regen, error, prefix, picture, user_message)
                if isinstance(res, dict):
                    text = res.get("text", text)
                    sheet_changes = res.get("sheet_changes") or sheet_changes
                    picture = res.get("picture") or picture
                    prefix = res.get("prefix") or prefix
            except Exception as e:
                print("A chat hook on_after_reply failed: %s" % e)
    if text and not cont and persona and isinstance(persona.get("shape"), dict):
        text = shape_reply(text, persona["shape"])  # a model from a chat: written the way that person writes

    def reply_meta():
        meta = dict(stats)
        meta["prompt_est"] = prompt_est
        meta["model"] = model
        meta["seconds"] = round(time.time() - t0, 2)
        if options.get("num_ctx"):
            meta["num_ctx"] = options["num_ctx"]
        if once:
            meta["once"] = once
        if sheet_changes:
            meta["sheet"] = sheet_changes
        if prefix:
            meta["photo"] = prefix  # what the model sees of the photo in later replies; you see the photo itself
        if stopped:
            meta["stopped"] = True
        if error:
            meta["error"] = error
        sources = CONTEXT_INFO.pop(cid, None)
        if sources:
            meta["sources"] = sources[:8]
        shield = SHIELD_META.pop(threading.get_ident(), None)
        if shield:
            meta["shield"] = shield
        if doubt:  # [doubt]
            spans = doubt_fit(doubt.spans(raw_text), text)  # [doubt]
            if spans:  # [doubt]
                meta["doubt"] = spans  # [doubt]
                if auto_info and auto_info.get("cloud_fallback") and not is_cloud(model):
                    spots = doubt_spots(text, spans)
                    words_n = max(1, len(text.split()))
                    thresh = float(auto_cfg().get("doubt_threshold") or 0.35)
                    if len(text) >= 24 and spots and (len(spots) / words_n >= thresh or any(s.get("p", 1.0) < 0.25 for s in spots)):
                        auto_info["low_confidence"] = True
                        auto_info["suggested_cloud"] = auto_info["cloud_fallback"]
        if tool_log:
            meta["tools"] = tool_log
        if auto_info:
            meta["auto"] = auto_info
        return meta

    if regen:
        row = db().execute("SELECT * FROM messages WHERE id=?", (regen["id"],)).fetchone()
        if row and (text or thought):
            v = variants_of(row) or {"a": 0, "v": [{}]}
            v["v"][v["a"]] = {"content": row["content"], "thinking": row["thinking"], "meta": json.loads(row["meta"])}
            v["v"].append({})  # the newest version lives in the row itself
            v["v"] = v["v"][-12:]
            v["a"] = len(v["v"]) - 1
            db().execute("UPDATE messages SET content=?, thinking=?, meta=?, variants=? WHERE id=?",
                         (text, thought, json.dumps(reply_meta()), json.dumps(v), row["id"]))
            db().execute("UPDATE chats SET updated=? WHERE id=?", (now(), cid))
            row = db().execute("SELECT * FROM messages WHERE id=?", (regen["id"],)).fetchone()
        saved = message_out(row) if row else None
    elif cont:
        # the same message grows: nothing new is added to the chat
        row = db().execute("SELECT * FROM messages WHERE id=?", (cont["id"],)).fetchone()
        if row and text:
            meta = json.loads(row["meta"])
            meta.pop("stopped", None)
            meta.pop("done_reason", None)
            meta.update(stats)
            meta["prompt_est"] = prompt_est
            meta["model"] = model
            meta["continued"] = int(meta.get("continued") or 0) + 1
            if options.get("num_ctx"):
                meta["num_ctx"] = options["num_ctx"]
            if stopped:
                meta["stopped"] = True
            joined = row["content"] + join_gap(row["content"], text) + text
            if doubt or meta.get("doubt"):  # [doubt] what was faint stays faint, and the new part brings its own
                start = len(joined) - len(text)  # [doubt]
                fresh = [dict(x, s=x["s"] + start) for x in doubt_fit(doubt.spans(raw_text), text)] if doubt else []  # [doubt]
                meta["doubt"] = (doubt_fit(meta.get("doubt"), row["content"]) + fresh)[-DOUBT_MAX:]  # [doubt]
            db().execute("UPDATE messages SET content=?, meta=? WHERE id=?", (joined, json.dumps(meta), row["id"]))
            db().execute("UPDATE chats SET updated=? WHERE id=?", (now(), cid))
            row = db().execute("SELECT * FROM messages WHERE id=?", (cont["id"],)).fetchone()
        saved = message_out(row) if row else None
    elif text or thought or (prefix and not error):
        if db().execute("SELECT 1 FROM chats WHERE id=? AND deleted IS NULL", (cid,)).fetchone():
            saved = add_message(cid, "assistant", text, thinking=thought, meta=reply_meta(),
                                attachments=[{"kind": "image", "name": picture["file"], "picture": picture}] if picture else None)
            first = db().execute("SELECT content FROM messages WHERE chat_id=? AND role='user' ORDER BY seq LIMIT 2", (cid,)).fetchall()
            if (text and not error and chat["auto_title"] and not chat["temp"] and len(first) == 1 and first[0]["content"].strip()
                    and json.loads(h.user["settings"] or "{}").get("aiTitles", True)):
                story = [m for m in payload["messages"] if not (m["role"] == "system" and m is payload["messages"][-1])]
                threading.Thread(target=title_job, args=(cid, model, first[0]["content"], options.get("num_ctx"),
                                                         story + [{"role": "assistant", "content": text}], keep, text), daemon=True).start()
    remembering = False
    if saved and not error and not stopped:
        for hook in CHAT_HOOKS:
            fn = hook.get("on_after_saved")
            if fn:
                try:
                    if fn(h.user, cid):
                        remembering = True
                except Exception as e:
                    print("A chat hook on_after_saved failed: %s" % e)
    if not client_ok:
        h.close_connection = True
        return
    try:
        if error and (not saved or cont or regen):
            h.emit({"type": "error", "error": error, "message": saved if (cont or regen) else None})
        else:
            row = db().execute("SELECT * FROM chats WHERE id=?", (cid,)).fetchone()
            h.emit({"type": "done", "message": saved, "stopped": stopped, "error": error,
                    "continued": bool(cont), "added": len(text) if cont else None, "replaced": bool(regen),
                    "remembering": remembering, "chat": chat_out(row) if row else None})
        h.end_stream()
    except OSError:
        h.close_connection = True


# ----------------------------------------------------------------------------
# API: several chats at once, search, export and import

# ----------------------------------------------------------------------------
def own_chat_ids(h, ids):
    own = {r["id"] for r in db().execute("SELECT id FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0", (h.user["id"],))}
    return [i for i in (ids if isinstance(ids, list) else []) if isinstance(i, str) and i in own][:5000]


@route("POST", "/api/chats/batch")
def api_chats_batch(h):
    b = h.read_json()
    ids = own_chat_ids(h, b.get("ids"))
    if b.get("action") == "delete":
        for i in ids:
            stop_generation(i)
        with tx():
            for i in ids:
                db().execute("UPDATE chats SET deleted=? WHERE id=?", (now(), i))
    elif b.get("action") == "move":
        fid = b.get("folder_id") or None
        if fid:
            get_folder(h, fid)
        with tx():
            for i in ids:
                db().execute("UPDATE chats SET folder_id=? WHERE id=?", (fid, i))
    else:
        raise ApiError(400, "Unknown action.")
    h.send_json({"ok": True, "ids": ids})


@route("GET", "/api/search")
def api_search(h):
    """Looks in chat titles and inside every message of this account."""
    q = clean_str(h.query.get("q"), 200).strip()
    if len(q) < 2:
        return h.send_json({"results": []})
    like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    uid, c = h.user["id"], db()
    out, per_chat = [], {}
    for r in c.execute("SELECT id, title FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0 AND title LIKE ? ESCAPE '\\' "
                       "ORDER BY updated DESC LIMIT 15", (uid, like)):
        out.append({"chat_id": r["id"], "title": r["title"], "message_id": None, "role": None, "snippet": ""})
    rows = c.execute("SELECT m.id, m.chat_id, m.role, m.content, c.title FROM messages m JOIN chats c ON c.id=m.chat_id "
                     "WHERE c.user_id=? AND c.deleted IS NULL AND c.temp=0 AND m.content LIKE ? ESCAPE '\\' ORDER BY m.created DESC LIMIT 200", (uid, like))
    low = q.lower()
    for r in rows:
        if per_chat.get(r["chat_id"], 0) >= 3 or len(out) >= 60:
            continue
        per_chat[r["chat_id"]] = per_chat.get(r["chat_id"], 0) + 1
        text = r["content"]
        i = text.lower().find(low)
        if i < 0:
            i = 0
        a, z = max(0, i - 50), min(len(text), i + len(q) + 110)
        snippet = ("…" if a else "") + re.sub(r"\s+", " ", text[a:z]) + ("…" if z < len(text) else "")
        out.append({"chat_id": r["chat_id"], "title": r["title"], "message_id": r["id"], "role": r["role"],
                    "snippet": snippet})
    extra_hits = []
    for fn in list(SEARCH_PROVIDERS):
        try:
            for item in (fn(uid, low) or []):
                if isinstance(item, dict) and item.get("title") and item.get("hash"):
                    extra_hits.append(item)
        except Exception:
            pass
    out.extend(extra_hits[:20])
    h.send_json({"results": out})


def safe_name(text, default="chat"):
    text = re.sub(r"\s+", "-", re.sub(r"[^\w\- ]+", "", text or "").strip())[:60].strip("-")
    return text or default


def chat_messages(cid):
    return db().execute("SELECT * FROM messages WHERE chat_id=? ORDER BY seq", (cid,)).fetchall()


def chat_markdown(row, user_name):
    persona = chat_persona(row)
    who = persona["name"] if persona else (row["model"] or "Model")
    sub = "%s (%s)" % (who, persona["base_model"]) if persona else who
    lines = ["# %s" % row["title"], "",
             "_%s, %s_" % (sub, time.strftime("%Y-%m-%d %H:%M", time.localtime(row["created"] or 0))), ""]
    for m in chat_messages(row["id"]):
        lines += ["### %s" % (user_name if m["role"] == "user" else who), ""]
        for a in json.loads(m["attachments"]):
            lines += ["> Attached: %s" % a["name"], ""]
        lines += [(THINK_RE.sub("", m["content"]) if m["role"] == "assistant" else m["content"]).strip(), ""]
    return "\n".join(lines)


def chat_bundle(row, folder_names):
    persona = None
    if row["persona_id"]:
        r = db().execute("SELECT data FROM personas WHERE id=?", (row["persona_id"],)).fetchone()
        if r:
            persona = json.loads(r["data"])
            persona["avatar"] = persona["background"] = None  # pictures stay behind: export the model itself for those
    return {"title": row["title"], "auto_title": bool(row["auto_title"]), "created": row["created"],
            "updated": row["updated"], "folder": folder_names.get(row["folder_id"]), "model": row["model"],
            "persona": persona, "overrides": json.loads(row["overrides"] or "{}"),
            "memory": json.loads(row["memory"] or "{}"),
            "messages": [{"role": m["role"], "content": m["content"], "thinking": m["thinking"],
                          "attachments": [export_attachment(a) for a in json.loads(m["attachments"])],
                          "meta": json.loads(m["meta"]), "created": m["created"]} for m in chat_messages(row["id"])]}


def export_attachment(a):
    if a.get("kind") != "image":
        return a
    try:  # pictures travel inside the file, so the chat is complete wherever it is imported
        if a.get("file"):
            p = file_path(a["file"])
        elif isinstance(a.get("picture"), dict):
            p = None
            for hook in CHAT_HOOKS:
                fn = hook.get("on_picture_path")
                if fn:
                    p = fn(a["picture"].get("album"), a["picture"].get("file"))
                    if p:
                        break
            if not p:
                raise OSError("picture hook unavailable")
        else:
            raise OSError("no file")
        with open(p, "rb") as f:
            return {"name": a.get("name") or "image", "kind": "image", "data": base64.b64encode(f.read()).decode()}
    except (OSError, ApiError, KeyError):
        return {"name": a.get("name") or "image", "content": "(picture not available)"}


def import_attachments(uid, items):
    out = []
    for a in (items if isinstance(items, list) else [])[:12]:
        if not isinstance(a, dict):
            continue
        if a.get("kind") == "image" and isinstance(a.get("data"), str):
            try:
                raw = base64.b64decode(a["data"][:16 * 1024 * 1024])
            except ValueError:
                continue
            mime = sniff_image(raw)
            if not mime:
                continue
            fid = new_id(12)
            with open(file_path(fid), "wb") as f:
                f.write(raw)
            db().execute("INSERT INTO files(id,user_id,mime,size,created) VALUES(?,?,?,?,?)", (fid, uid, mime, len(raw), now()))
            out.append({"name": clean_str(a.get("name"), 200, "image") or "image", "kind": "image", "file": fid})
        elif isinstance(a.get("content"), str):
            out.append({"name": clean_str(a.get("name"), 200, "file.txt") or "file.txt",
                        "content": a["content"].replace("\x00", ""), "size": len(a["content"])})
    return out


@route("POST", "/api/export")
def api_export(h):
    b = h.read_json()
    uid, c = h.user["id"], db()
    folder_names = {r["id"]: r["name"] for r in c.execute("SELECT id, name FROM folders WHERE user_id=?", (uid,))}
    stamp = time.strftime("%Y-%m-%d")
    if b.get("all"):
        rows = c.execute("SELECT * FROM chats WHERE user_id=? AND deleted IS NULL AND temp=0 ORDER BY created", (uid,)).fetchall()
        label = "all-chats-" + stamp
    elif b.get("folder_id"):
        f = get_folder(h, b["folder_id"])
        rows = c.execute("SELECT * FROM chats WHERE user_id=? AND folder_id=? AND deleted IS NULL AND temp=0 ORDER BY created",
                         (uid, f["id"])).fetchall()
        label = safe_name(f["name"], "folder")
    else:
        ids = set(own_chat_ids(h, b.get("ids")))
        rows = [r for r in c.execute("SELECT * FROM chats WHERE user_id=? ORDER BY created", (uid,)) if r["id"] in ids]
        label = safe_name(rows[0]["title"]) if len(rows) == 1 else "chats-" + stamp
    if not rows:
        raise ApiError(400, "There are no chats to export.")
    if b.get("format") == "book":
        exported = None
        for hook in CHAT_HOOKS:
            fn = hook.get("on_export_book")
            if fn:
                exported = fn(c, uid, rows, h.user["name"], label)
                if exported:
                    break
        if not exported:
            raise ApiError(404, "Story book export is provided by the Characters tool.")
        body, name, ctype = exported
    elif b.get("format") == "md":
        if len(rows) == 1:
            body, name, ctype = chat_markdown(rows[0], h.user["name"]).encode(), label + ".md", "text/markdown; charset=utf-8"
        else:
            buf, used = io.BytesIO(), set()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                for r in rows:
                    folder = folder_names.get(r["folder_id"])
                    base = (safe_name(folder, "folder") + "/" if folder else "") + safe_name(r["title"])
                    path, n = base, 1
                    while path.lower() in used:
                        n += 1
                        path = "%s-%d" % (base, n)
                    used.add(path.lower())
                    z.writestr(path + ".md", chat_markdown(r, h.user["name"]))
            body, name, ctype = buf.getvalue(), label + ".zip", "application/zip"
    else:
        bundle = {"l1oid_chats": 1, "exported": now(), "chats": [chat_bundle(r, folder_names) for r in rows]}
        body, name, ctype = json.dumps(bundle, ensure_ascii=False, indent=1).encode(), label + ".chats.json", "application/json"
    quoted = urllib.parse.quote(name)
    h.send_bytes(200, body, ctype, {"Cache-Control": "no-store", "X-Filename": quoted,
                                    "Content-Disposition": "attachment; filename*=UTF-8''" + quoted})


def _when(v):
    try:
        v = float(v)
        return v if 0 < v < 4e10 else now()
    except (TypeError, ValueError):
        return now()


@route("POST", "/api/import")
def api_import(h):
    b = h.read_json(MAX_IMPORT)
    bundle = b.get("bundle")
    if not isinstance(bundle, dict) or not bundle.get("l1oid_chats") or not isinstance(bundle.get("chats"), list):
        raise ApiError(400, "That is not a chat export file.")
    uid, c = h.user["id"], db()
    target = b.get("folder_id") or None
    if target:
        get_folder(h, target)
    personas = {}
    for r in c.execute("SELECT id, data FROM personas WHERE user_id=?", (uid,)):
        d = json.loads(r["data"])
        personas[d["name"].lower()] = (r["id"], d["base_model"])
    folders = {r["name"].lower(): r["id"] for r in c.execute("SELECT id, name FROM folders WHERE user_id=?", (uid,))}
    n_chats = n_personas = n_folders = 0
    with tx():
        for ch in bundle["chats"][:5000]:
            if not isinstance(ch, dict):
                continue
            pid, model = None, clean_str(ch.get("model"), 200).strip() or None
            pd = ch.get("persona")
            if isinstance(pd, dict) and clean_str(pd.get("name"), 80).strip():
                key = clean_str(pd["name"], 80).strip().lower()
                if key not in personas:  # bring the model along, without its pictures
                    pd = dict(pd, avatar=None, background=None)
                    try:
                        d = clean_persona(uid, pd)
                    except ApiError:
                        d = None
                    if d:
                        new_pid = new_id()
                        c.execute("INSERT INTO personas(id,user_id,data,created,updated) VALUES(?,?,?,?,?)",
                                  (new_pid, uid, json.dumps(d), now(), now()))
                        personas[key] = (new_pid, d["base_model"])
                        n_personas += 1
                if key in personas:
                    pid, model = personas[key]
            if not model:
                continue
            fid = target
            fname = clean_str(ch.get("folder"), 60).strip()
            if not fid and fname:
                fid = folders.get(fname.lower())
                if not fid:
                    fid = new_id()
                    c.execute("INSERT INTO folders(id,user_id,name,created) VALUES(?,?,?,?)", (fid, uid, fname, now()))
                    folders[fname.lower()] = fid
                    n_folders += 1
            cid = new_id()
            c.execute("INSERT INTO chats(id,user_id,folder_id,persona_id,model,title,auto_title,created,updated,overrides,memory) "
                      "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                      (cid, uid, fid, pid, model, clean_str(ch.get("title"), 120).strip() or "Imported chat",
                       0, _when(ch.get("created")), _when(ch.get("updated")),
                       json.dumps(clean_overrides(ch.get("overrides"))), json.dumps(clean_memory(ch.get("memory")))))
            seq = 0
            for m in (ch.get("messages") if isinstance(ch.get("messages"), list) else [])[:50000]:
                if not isinstance(m, dict) or m.get("role") not in ("user", "assistant"):
                    continue
                seq += 1
                atts = import_attachments(uid, m.get("attachments"))
                meta = m.get("meta") if isinstance(m.get("meta"), dict) and len(json.dumps(m["meta"])) < 4000 else {}
                c.execute("INSERT INTO messages(id,chat_id,seq,role,content,thinking,attachments,meta,created) "
                          "VALUES(?,?,?,?,?,?,?,?,?)",
                          (new_id(), cid, seq, m["role"], clean_str(m.get("content"), 2000000),
                           clean_str(m.get("thinking"), 2000000), json.dumps(atts), json.dumps(meta), _when(m.get("created"))))
            n_chats += 1
    if not n_chats:
        raise ApiError(400, "That file holds no chats that can be imported.")
    h.send_json({"chats": n_chats, "personas": n_personas, "folders": n_folders})


