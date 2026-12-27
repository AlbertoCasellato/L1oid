"""Projects, the server half: a folder of chats becomes a project with its own instructions and files.

Every chat in the folder gets the instructions (always), a structural map of its files, and, next to your latest
message, the passages that fit it best, each with its file, section and page. Uses accent-folded dual-token BM25 +
bigram proximity + optional semantic Reciprocal Rank Fusion (RRF) + neighbor window expansion.
"""
import base64
import hashlib
import json
import math
import os
import re
import shutil
import sys
import threading
import time
import unicodedata
import urllib.parse
from array import array

api = None
LOCK = threading.RLock()
CACHE = {}  # folder id -> (mtime of index.json, prepared index)
Q_VEC_CACHE = {}  # (model, query) -> normalized embedding vector
WORK = {}  # folder id -> what is being done in the background ("Reading by meaning: 40%")
RUNNING, AGAIN = set(), set()  # projects being indexed, and those to index once more when it ends
PIECE, MOST = 800, 1300  # letters a piece aims at, and never goes beyond
STOP = set("""a an the and or but if of to in on at by for with from as is are was were be been being it its this that these
those there here what which who whom how why when where can could should would will shall may might do does did not no yes
so than then too very just also into about over under between i you he she we they me him her us them my your our their
il lo la i gli le un uno una di da in con su per tra fra e o ma se che chi cui come dove quando perche non si ci vi mi ti
del della dei degli delle al alla ai agli alle dal dalla nel nella sul sulla e sono era essere ho hai ha abbiamo hanno
questo questa quello quella anche piu molto parla parlano dimmi trova sezione section where talk talks about
thanks thank please ok okay hello hi hey bye ciao grazie prego bene perfetto great cool nice""".split())

_OVERVIEW_RE = re.compile(
    r"\b(summarize|summary|overview|outline|key\s+points|key\s+concepts|study\s+guide|compare|all\s+files|"
    r"riassumi|riassunto|di\s+cosa\s+parla|argomenti\s+principali|confronta|tutti\s+i\s+file|panoramica|concetti\s+chiave)\b",
    re.I,
)
_FOLLOWUP_RE = re.compile(
    r"\b(questo|questa|questi|queste|quello|quella|suo|sua|loro|spiega\s+meglio|approfondisci|esempio|dettagli|"
    r"this|that|these|those|it|its|more|explain|detail|example|elaborate|clarify)\b",
    re.I,
)


def _fold(text):
    """Lowercase and strip diacritics so 'perché' matches 'perche' and 'velocità' matches 'velocita'."""
    norm = unicodedata.normalize("NFKD", (text or "").lower())
    return "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")


def _stem(w):
    return w[:6] if len(w) >= 7 else w


def folder_dir(fid):
    if not re.fullmatch(r"[\w-]{4,40}", fid or ""):
        raise api.ApiError(404, "That folder does not exist.")
    return os.path.join(api.DATA_DIR, "projects", fid)


def read_project(fid):
    try:
        with open(os.path.join(folder_dir(fid), "project.json"), encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        d = {}
    d.setdefault("instructions", "")
    d.setdefault("files", [])
    d.setdefault("search", "words")
    d.setdefault("amount", 5)
    d.setdefault("embed", "")
    d.setdefault("about", "")
    d.setdefault("sources", True)
    return d


def write_project(fid, d):
    os.makedirs(folder_dir(fid), exist_ok=True)
    tmp = os.path.join(folder_dir(fid), "project.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, os.path.join(folder_dir(fid), "project.json"))


# -- cutting a file into pieces, each knowing its chapter, section and page --
MD_HEAD = re.compile(r"^(#{1,6})\s+(.+?)\s*#*$")
TEX_HEAD = re.compile(r"^\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\{(.+)\}\s*$")
NUM_HEAD = re.compile(r"^((?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,3})\.?\s+([A-ZÀ-ÖØ-Ý][^.!?]{1,90})$")
CODE_HEAD = re.compile(r"^(?:def|class)\s+(\w+)")
PAGE_MARK = re.compile(r"<!--\s*page\s*(\d+)\s*-->|^\s*-{0,3}\s*page\s+(\d+)\s*-{0,3}\s*$", re.I)
TEX_LEVEL = {"part": 0, "chapter": 1, "section": 2, "subsection": 3, "subsubsection": 4, "paragraph": 5}
_LIST_OR_TABLE = re.compile(r"^\s*(?:\||[-*+]\s+|\d+[.)]\s+)")


def heading(line, alone=True):
    """(level, title) when a line is a heading, else None."""
    line = line.strip()
    if not line or len(line) > 120:
        return None
    m = MD_HEAD.match(line)
    if m:
        return len(m.group(1)), m.group(2).strip("*_ ")
    m = TEX_HEAD.match(line)
    if m:
        return TEX_LEVEL[m.group(1)], re.sub(r"\\\w+\{([^}]*)\}", r"\1", m.group(2)).strip()
    m = NUM_HEAD.match(line) if alone else None
    if m and not re.search(r"\d\s*$", m.group(2)) and len(m.group(2).split()) <= 12:
        return m.group(1).count(".") + 1, "%s %s" % (m.group(1), m.group(2).strip())
    m = CODE_HEAD.match(line)
    if m:
        return 6, m.group(1)
    return None


def tidy(text):
    """Text out of a PDF: words cut at the end of a line joined again."""
    text = text.replace("\r", "")
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)
    return text


def pieces(name, text):
    out, path, page, buf, buf_page = [], [], 1, [], 1

    def flush(carry=False):
        nonlocal buf, buf_page
        body = "\n".join(buf).strip()
        if len(body) >= 40:
            out.append({"f": name, "s": " › ".join(t for _, t in path)[-160:], "p": buf_page, "t": body, "i": len(out)})
        last = buf[-1] if carry and buf else ""
        tail = re.split(r"(?<=[.!?])\s+", last)[-1] if last else ""
        buf, buf_page = ([tail] if tail and len(tail) < 300 else []), page

    for block in re.split(r"\n[ \t]*\n", tidy(text).replace("\f", "\n\n\f\n\n")):
        page += block.count("\f")
        lines = [l for l in block.replace("\f", "\n").split("\n")]
        alone = len([l for l in lines if l.strip()]) == 1
        para = []
        in_code = False

        def emit_para():
            nonlocal para, buf_page
            if not para:
                return
            joined = "\n".join(para)
            para = []
            if not buf:
                buf_page = page
            while len(joined) > MOST:
                cut = max(joined.rfind(". ", 0, PIECE), joined.rfind("; ", 0, PIECE), joined.rfind("\n", 0, PIECE))
                cut = cut + 1 if cut > PIECE // 3 else PIECE
                buf.append(joined[:cut])
                flush(carry=True)
                joined = joined[cut:].strip()
            if sum(len(x) for x in buf) + len(joined) > PIECE and buf:
                flush(carry=True)
            buf.append(joined)

        for line in lines:
            pm = PAGE_MARK.search(line)
            if pm:
                page = int(pm.group(1) or pm.group(2))
                continue
            stripped = line.strip()
            if stripped.startswith("```"):
                in_code = not in_code
                para.append(line.rstrip())
                continue
            if in_code:
                para.append(line.rstrip())
                continue
            hd = heading(line, alone)
            if hd:
                emit_para()
                flush()
                level, title = hd
                path[:] = [x for x in path if x[0] < level] + [(level, title[:80])]
                buf_page = page
                continue
            if stripped:
                if _LIST_OR_TABLE.match(line):
                    if para and not _LIST_OR_TABLE.match(para[-1]):
                        para.append(stripped)
                    else:
                        para.append(stripped)
                else:
                    if para and not _LIST_OR_TABLE.match(para[-1]) and not para[-1].startswith("```"):
                        para[-1] = para[-1] + " " + " ".join(stripped.split())
                    else:
                        para.append(" ".join(stripped.split()))
        emit_para()
    flush()
    if all(c["p"] == 1 for c in out):
        for c in out:
            c["p"] = 0
    return out


def words(text):
    return [w for w in re.findall(r"[^\W_]{2,}", _fold(text)) if w not in STOP]


def embed(model, texts, keep="30m"):
    out = []
    for i in range(0, len(texts), 16):
        status, data = api.ollama_json("POST", "/api/embed", {"model": model, "input": texts[i:i + 16], "keep_alive": keep}, timeout=600, alone=False)
        if status != 200:
            raise RuntimeError((data or {}).get("error") or "The embedding model did not answer.")
        for v in data.get("embeddings") or []:
            n = math.sqrt(sum(x * x for x in v)) or 1.0
            out.append([x / n for x in v])
    return out


def embed_query(model, query):
    k = (model, query)
    v = Q_VEC_CACHE.get(k)
    if v is not None:
        return v
    v = embed(model, [query])[0]
    if len(Q_VEC_CACHE) >= 64:
        Q_VEC_CACHE.pop(next(iter(Q_VEC_CACHE)))
    Q_VEC_CACHE[k] = v
    return v


def pack(v):
    return base64.b64encode(array("f", v).tobytes()).decode()


def unpack(s):
    a = array("f")
    a.frombytes(base64.b64decode(s))
    return a


def key_of(c):
    return hashlib.sha1(("%s\n%s" % (c["s"], c["t"])).encode()).hexdigest()[:20]


def rebuild(fid, with_vectors=None):
    """Cut every file again; searching by meaning, give each new piece its vector (the others keep theirs)."""
    d = read_project(fid)
    chunks = []
    for f in d["files"]:
        try:
            with open(os.path.join(folder_dir(fid), "files", f["name"] + ".txt"), encoding="utf-8") as fh:
                ps = pieces(f["name"], fh.read())
        except OSError:
            ps = []
        f["pieces"] = len(ps)
        f["pages"] = max([c["p"] for c in ps] or [0])
        chunks += ps
    model = d["embed"] if (with_vectors if with_vectors is not None else d["search"] == "meaning") else ""
    have = {}
    vpath = os.path.join(folder_dir(fid), "vectors.json")
    if model:
        try:
            with open(vpath, encoding="utf-8") as fh:
                raw = json.load(fh)
            have = raw.get("vecs") or {} if raw.get("model") == model else {}
        except (OSError, ValueError):
            have = {}
        keys = [key_of(c) for c in chunks]
        todo = [(k, c) for k, c in zip(keys, chunks) if k not in have]
        for i in range(0, len(todo), 32):
            if hasattr(api, "bg_yield"):
                api.bg_yield(10.0)
            WORK[fid] = "Reading by meaning: %d%%" % (100 * i // max(1, len(todo)))
            part = todo[i:i + 32]
            for (k, _), v in zip(part, embed(model, ["%s · %s\n%s" % (c["f"], c["s"], c["t"]) for _, c in part])):
                have[k] = pack(v)
        have = {k: have[k] for k in keys if k in have}
        with open(vpath + ".tmp", "w", encoding="utf-8") as fh:
            json.dump({"model": model, "vecs": have}, fh)
        os.replace(vpath + ".tmp", vpath)
        for c, k in zip(chunks, keys):
            c["k"] = k
    with LOCK:
        if not os.path.isdir(folder_dir(fid)):
            WORK.pop(fid, None)
            CACHE.pop(fid, None)
            return
        tmp = os.path.join(folder_dir(fid), "index.json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"chunks": chunks, "model": model}, fh, ensure_ascii=False)
        os.replace(tmp, os.path.join(folder_dir(fid), "index.json"))
        info = {f["name"]: (f.get("pieces"), f.get("pages")) for f in d["files"]}
        cur = read_project(fid)
        for f in cur["files"]:
            f["pieces"], f["pages"] = info.get(f["name"], (f.get("pieces"), f.get("pages")))
        write_project(fid, cur)
    WORK.pop(fid, None)


def reindex(fid, with_vectors=None):
    """One indexing at a time per project; asked again meanwhile, it runs once more at the end with what is there then."""
    with LOCK:
        if fid in RUNNING:
            AGAIN.add(fid)
            return
        RUNNING.add(fid)

    def run():
        while True:
            try:
                rebuild(fid, with_vectors)
            except Exception as e:
                try:
                    rebuild(fid, with_vectors=False)
                except Exception:
                    pass
                WORK[fid] = "Could not read by meaning: %s" % e
            with LOCK:
                if fid in AGAIN:
                    AGAIN.discard(fid)
                    continue
                RUNNING.discard(fid)
                return
    threading.Thread(target=run, daemon=True).start()


def index_of(fid):
    path = os.path.join(folder_dir(fid), "index.json")
    try:
        mt = os.path.getmtime(path)
    except OSError:
        return None
    hit = CACHE.get(fid)
    if hit and hit[0] == mt:
        return hit[1]
    with open(path, encoding="utf-8") as fh:
        raw = json.load(fh)
    chunks = raw.get("chunks") or []
    if chunks and "i" not in chunks[0] and fid not in RUNNING:
        WORK[fid] = "Reading the files again, better…"
        reindex(fid)
    vecs = None
    if raw.get("vecs"):
        vecs = [unpack(v) for v in raw["vecs"]]
    elif raw.get("model"):
        try:
            with open(os.path.join(folder_dir(fid), "vectors.json"), encoding="utf-8") as fh:
                have = json.load(fh).get("vecs") or {}
            vecs = [unpack(have[c["k"]]) if c.get("k") in have else None for c in chunks]
        except (OSError, ValueError):
            vecs = None
    tfs = [{} for _ in chunks]
    heads = [set(words(c["s"])) for c in chunks]
    leaf_heads = [set(words(c["s"].split(" › ")[-1])) for c in chunks]
    file_stems = [set(words(os.path.splitext(c["f"])[0].replace("_", " ").replace("-", " "))) for c in chunks]
    df, postings = {}, {}
    text_lc = [re.sub(r"\s+", " ", _fold(c["s"] + " " + c["t"])) for c in chunks]
    for i, c in enumerate(chunks):
        for w in words("%s %s" % (c["s"], c["t"])):
            tfs[i][w] = tfs[i].get(w, 0) + 1
        for w in tfs[i]:
            df[w] = df.get(w, 0) + 1
            postings.setdefault(w, []).append((i, tfs[i][w]))
    lens = [sum(t.values()) for t in tfs]
    ix = {
        "chunks": chunks, "tfs": tfs, "heads": heads, "leaf_heads": leaf_heads,
        "file_stems": file_stems, "df": df, "postings": postings, "text_lc": text_lc,
        "lens": lens, "avg": (sum(lens) / len(lens)) if lens else 1, "vecs": vecs, "model": raw.get("model") or "",
    }
    if len(CACHE) >= 8:
        CACHE.pop(next(iter(CACHE)))
    CACHE[fid] = (mt, ix)
    return ix


def short_name(name):
    return re.sub(r"[^a-z0-9]", "", os.path.splitext(name.lower())[0])


def extract_phrases(query):
    """Exact quoted phrases in a search query, accent-folded, whitespace-normalized."""
    return [re.sub(r"\s+", " ", _fold(p)).strip() for p in re.findall(r'["“]([^"”]{2,120})["”]', query) if p.strip()]


def mentioned(text, files):
    """"@notes what does it say about…": the files named with @, and the message without them."""
    picked = set()
    for m in re.finditer(r"@([\w.\-()]{2,80})", text):
        t = short_name(m.group(1))
        names = [f["name"] for f in files if t and (short_name(f["name"]).startswith(t) or t in short_name(f["name"]))]
        picked.update(names)
    rest = re.sub(r"@[\w.\-()]{2,80}", " ", text) if picked else text
    return picked, rest


def _expand_neighbors(chunks, picked, max_chars=1900, top_n=2):
    """Expand the top retrieved chunks with immediate same-section neighbors up to max_chars."""
    out = []
    n = len(chunks)
    for sc, c, orig_idx in picked:
        c = dict(c)
        if len(out) < top_n and 0 <= orig_idx < n:
            cur_t = c["t"]
            # Previous neighbor
            if orig_idx - 1 >= 0:
                p = chunks[orig_idx - 1]
                if p["f"] == c["f"] and p["s"] == c["s"] and len(p["t"]) + len(cur_t) <= max_chars:
                    cur_t = p["t"].rstrip() + "\n" + cur_t.lstrip()
            # Next neighbor
            if orig_idx + 1 < n:
                nx = chunks[orig_idx + 1]
                if nx["f"] == c["f"] and nx["s"] == c["s"] and len(cur_t) + len(nx["t"]) <= max_chars:
                    cur_t = cur_t.rstrip() + "\n" + nx["t"].lstrip()
            c["t"] = cur_t
        out.append((sc, c))
    return out


def search(fid, query, amount, d=None, only=None, most=None, allow_semantic=True, expand=False, expand_chars=1900, expand_top=2):
    """High-accuracy hybrid search: accent-folded BM25 + heading/filename + bigram proximity + RRF semantic fusion."""
    ix = index_of(fid)
    d = d or read_project(fid)
    if not ix or not ix["chunks"] or not query.strip():
        return []
    live = {f["name"] for f in d["files"] if not f.get("off")}
    if only:
        live &= set(only)
    if not live:
        return []
    phrases = extract_phrases(query)
    q = list(dict.fromkeys(words(query)))
    bigrams = ["%s %s" % (q[k], q[k + 1]) for k in range(len(q) - 1)]
    n = len(ix["chunks"])
    raw = [0.0] * n
    postings = ix.get("postings") or {}
    cands = set()
    for w in q:
        if w in postings:
            cands.update(i for i, _ in postings[w])
        st = _stem(w)
        if len(st) >= 5:
            for k, lst in postings.items():
                if k.startswith(st):
                    cands.update(i for i, _ in lst)
    if phrases or len(live) <= 4:
        cands.update(i for i in range(n) if ix["chunks"][i]["f"] in live)

    text_lc = ix.get("text_lc") or []
    file_stems = ix.get("file_stems") or [set()] * n
    for i in cands:
        if ix["chunks"][i]["f"] not in live:
            continue
        tf, s = ix["tfs"][i], 0.0
        for w in q:
            f = tf.get(w, 0)
            mult = 1.0
            if not f:
                st = _stem(w)
                if len(st) >= 5:
                    f = sum(v for k, v in tf.items() if k.startswith(st))
                    mult = 0.7
            if f:
                df_w = ix["df"].get(w) or min(n, sum(ix["df"].get(k, 0) for k in tf if k.startswith(_stem(w))) or 1)
                idf = math.log(1 + (n - df_w + 0.5) / (df_w + 0.5))
                s += mult * idf * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * ix["lens"][i] / max(1.0, ix["avg"])))
                if w in ix.get("leaf_heads", [set()] * n)[i]:
                    s += idf * 2.2
                elif w in ix["heads"][i]:
                    s += idf * 0.6
            if w in file_stems[i]:
                s += 1.4
        txt = text_lc[i] if i < len(text_lc) else _fold(ix["chunks"][i]["s"] + " " + ix["chunks"][i]["t"])
        for bg in bigrams:
            if bg in txt:
                s += 1.8
        for ph in phrases:
            if ph in txt:
                s += 4.5 + len(ph.split())
        raw[i] = s

    top = max(raw) or 1.0
    scores = [s / top for s in raw]

    if allow_semantic and ix["vecs"] and d.get("search") == "meaning":
        try:
            qv = embed_query(ix["model"], query)
            sims = [sum(a * b for a, b in zip(qv, v)) if v is not None and ix["chunks"][i]["f"] in live else 0.0
                    for i, v in enumerate(ix["vecs"])]
            bm_order = sorted((i for i in range(n) if raw[i] > 0), key=lambda i: -raw[i])
            sm_order = sorted((i for i in range(n) if sims[i] > 0.28), key=lambda i: -sims[i])
            bm_rank = {idx: r + 1 for r, idx in enumerate(bm_order)}
            sm_rank = {idx: r + 1 for r, idx in enumerate(sm_order)}
            rrf = [0.0] * n
            for i in set(bm_rank) | set(sm_rank):
                sb = (1.0 / (40 + bm_rank[i])) if i in bm_rank else 0.0
                ss = (1.15 / (40 + sm_rank[i])) if i in sm_rank else 0.0
                rrf[i] = sb + ss
            rmax = max(rrf) or 1.0
            scores = [r / rmax for r in rrf]
        except (OSError, RuntimeError):
            pass

    order = sorted((i for i in range(n) if scores[i] > 0.12), key=lambda i: -scores[i])
    if not order:
        return []
    limit = most or amount
    best = scores[order[0]]
    cutoff = best * (0.22 if most else 0.28)
    picked, seen = [], []
    per_file = {}
    max_per_file = max(2, math.ceil(limit * 0.7)) if len(live) >= 2 and limit >= 3 else limit

    for i in order:
        if scores[i] < cutoff or len(picked) >= limit:
            break
        c = ix["chunks"][i]
        if per_file.get(c["f"], 0) >= max_per_file and any(scores[j] >= best * 0.35 and ix["chunks"][j]["f"] != c["f"] for j in order):
            continue
        sig = set(words(c["t"]))
        twin = next((p for p, s in zip(picked, seen) if len(sig & s) > 0.8 * max(1, min(len(sig), len(s)))), None)
        if twin:
            twin[1]["also"] = sorted(set(twin[1].get("also", [])) | {c["f"]} - {twin[1]["f"]})
            continue
        picked.append([scores[i], dict(c), i])
        seen.append(sig)
        per_file[c["f"]] = per_file.get(c["f"], 0) + 1

    if expand:
        return _expand_neighbors(ix["chunks"], picked, max_chars=expand_chars, top_n=expand_top)

    picked.sort(key=lambda x: (x[1]["f"], x[1].get("i", 0)))
    joined = []
    for sc, c, _ in picked:
        prev = joined[-1][1] if joined else None
        if prev and prev["f"] == c["f"] and prev["s"] == c["s"] and c.get("i", -9) - prev.get("last", prev.get("i", -99)) == 1:
            prev["t"] += "\n" + c["t"]
            prev["last"] = c["i"]
            joined[-1][0] = max(joined[-1][0], sc)
        else:
            joined.append([sc, c])
    joined.sort(key=lambda x: -x[0])
    return [(sc, c) for sc, c in joined]


def _file_outline(ix, live, max_chars=1200):
    """Build a compact structural map of active files (filenames + top headings)."""
    if not ix or not ix["chunks"]:
        return ""
    by_file = {}
    for c in ix["chunks"]:
        if c["f"] not in live:
            continue
        hs = by_file.setdefault(c["f"], [])
        sec = (c.get("s") or "").strip()
        if sec and sec not in hs and len(hs) < 6:
            hs.append(sec)
    lines = []
    for fname, hs in by_file.items():
        lines.append(f"- {fname}" + (f": {' | '.join(hs)}" if hs else ""))
    out = "\n".join(lines)
    return out[:max_chars]


def _sample_overview(ix, live, amount):
    """Spread representative passages evenly across all active files for summaries/overviews."""
    if not ix or not ix["chunks"]:
        return []
    by_file = {}
    for c in ix["chunks"]:
        if c["f"] in live:
            by_file.setdefault(c["f"], []).append(c)
    if not by_file:
        return []
    picked = []
    fnames = list(by_file.keys())
    per = max(1, math.ceil(amount / len(fnames)))
    for fn in fnames:
        cs = by_file[fn]
        if len(cs) <= per:
            for c in cs:
                picked.append((0.9, dict(c)))
        else:
            for k in range(per):
                idx = round(k * (len(cs) - 1) / max(1, per - 1))
                picked.append((0.9 - 0.05 * k, dict(cs[idx])))
    return picked[:amount]


def where(c):
    return " · ".join(x for x in (c["f"], c["s"], "p. %d" % c["p"] if c.get("p") else "") if x)


def _enrich_followup(chat_id, asked):
    """Enrich short or anaphoric follow-up questions with anchor keywords from the previous user turn."""
    q_words = words(asked)
    if len(q_words) >= 8 and not _FOLLOWUP_RE.search(asked):
        return asked
    try:
        rows = api.db().execute(
            "SELECT content FROM messages WHERE chat_id=? AND role='user' ORDER BY seq DESC LIMIT 3",
            (chat_id,),
        ).fetchall()
        cur_norm = asked.strip()
        for r in rows:
            prev = (r["content"] or "").strip()
            if prev and prev != cur_norm:
                anchors = [w for w in words(prev) if w not in q_words][:6]
                if anchors:
                    return asked + " " + " ".join(anchors)
                break
    except Exception:
        pass
    return asked


def _effective_ctx(chat):
    """Resolve the effective context window (tokens) for a chat from overrides, persona, or model type."""
    keys = set(chat.keys()) if hasattr(chat, "keys") else set()
    ov_raw = chat["overrides"] if "overrides" in keys else "{}"
    try:
        ov = json.loads(ov_raw or "{}") if isinstance(ov_raw, str) else (ov_raw or {})
    except (ValueError, TypeError):
        ov = {}
    ctx = (ov.get("params") or {}).get("num_ctx")
    model = (ov.get("base_model") or (chat["model"] if "model" in keys else "") or "")
    pid = chat["persona_id"] if "persona_id" in keys else None
    if not ctx and pid:
        try:
            prow = api.db().execute("SELECT params, base_model FROM personas WHERE id=?", (pid,)).fetchone()
            if prow:
                pp = json.loads(prow["params"] or "{}")
                ctx = pp.get("num_ctx")
                if not model:
                    model = prow["base_model"] or ""
        except Exception:
            pass
    if ctx:
        return max(512, int(ctx))
    return 32768 if (model and api.is_cloud(model)) else 4096


def _trim_passage(text, limit):
    """Trim a passage cleanly at a sentence/line/word boundary without exceeding limit."""
    if len(text) <= limit:
        return text
    cut = text[:max(1, limit - 1)]
    for sep in ("\n\n", "\n", ". ", " "):
        pos = cut.rfind(sep)
        if pos >= int(limit * 0.6):
            return cut[:pos].rstrip() + "…"
    return cut.rstrip() + "…"


def context(chat, asked):
    """For a chat in a project: instructions + file map + best passages wrapped in <sources>, scaled to num_ctx."""
    fid = chat["folder_id"] if "folder_id" in chat.keys() else None
    if not fid or not os.path.isfile(os.path.join(api.DATA_DIR, "projects", fid, "project.json")):
        return "", ""
    d = read_project(fid)
    row = api.db().execute("SELECT name FROM folders WHERE id=?", (fid,)).fetchone()
    name = row["name"] if row else "this project"
    files = [f for f in d["files"] if not f.get("off")]
    ix = index_of(fid) if files else None
    live = {f["name"] for f in files}
    ctx = _effective_ctx(chat)
    rag_budget = max(1800, min(16000, int(ctx * 1.25)))
    full_dump_max = min(14000, int(rag_budget * 0.9))
    outline_cap = max(350, min(1200, int(ctx * 0.16)))
    expand_chars = 950 if ctx <= 2500 else (1400 if ctx <= 4500 else 1900)
    expand_top = 1 if ctx <= 2500 else 2
    fixed = []
    if d["instructions"].strip() or files:
        fixed.append("This conversation is part of the project “%s”." % name)
    if d["instructions"].strip():
        fixed.append(d["instructions"].strip())
    if files:
        outline = _file_outline(ix, live, outline_cap) if ix else ", ".join(f["name"] for f in files)
        if ctx <= 2500:
            fixed.append(
                "Project files:\n%s\n\n"
                "Use <sources> strictly, cite [1][2] inline, keep exact numbers, and never invent missing facts. Answer in the user's language." % outline
            )
        else:
            fixed.append(
                "Project files map:\n%s\n\n"
                "GROUNDING RULES:\n"
                "1. For facts about the project files, rely strictly on the numbered <sources> attached to the user's message.\n"
                "2. Cite the source inline immediately after each claim using [1], [2], etc.\n"
                "3. Keep exact numbers, symbols, equations, and code identifiers verbatim.\n"
                "4. If the answer is not in <sources>, clearly state what the sources DO cover and what is missing — never invent facts, sections, pages, or quotes.\n"
                "5. Always answer in the same language as the user." % outline
            )
    now_, used = "", []
    if asked.strip() and files:
        only, query = mentioned(asked, files)
        active = [f for f in files if not only or f["name"] in only]
        total_chars = sum(int(f.get("chars") or 0) for f in active)
        if 0 < total_chars <= full_dump_max and active:
            full = []
            for f in active:
                try:
                    with open(os.path.join(folder_dir(fid), "files", f["name"] + ".txt"), encoding="utf-8") as fh:
                        txt = fh.read().strip()
                    if txt:
                        full.append((f["name"], txt))
                except OSError:
                    pass
            if full:
                now_ = "<sources>\n" + "\n\n".join(
                    "[%d] %s\n%s" % (k + 1, fname, txt) for k, (fname, txt) in enumerate(full)
                ) + "\n</sources>"
                if d.get("sources", True):
                    used = [{"file": fname, "section": "", "page": 0, "also": [], "text": txt[:3000], "score": 1.0, "terms": []}
                            for fname, txt in full]
        else:
            amt = min(int(d.get("amount") or 5), 3 if ctx <= 2500 else (5 if ctx <= 4500 else 10))
            enriched = _enrich_followup(chat["id"], query)
            hits = []
            if _OVERVIEW_RE.search(query) and ix:
                hits = _sample_overview(ix, only or live, amt)
            if not hits and (only or words(enriched) or extract_phrases(enriched)):
                hits = search(fid, enriched, amt, d, only=only or None, expand=True,
                              expand_chars=expand_chars, expand_top=expand_top)
            if not hits and ix:
                hits = _sample_overview(ix, only or live, min(amt, 4))
            kept, used_chars = [], 0
            for sc, c in hits:
                c = dict(c)
                txt = c["t"]
                if not kept:
                    if len(txt) > max(600, rag_budget):
                        c["t"] = _trim_passage(txt, max(600, rag_budget))
                    kept.append((sc, c))
                    used_chars += len(c["t"])
                elif used_chars + len(txt) <= rag_budget:
                    kept.append((sc, c))
                    used_chars += len(txt)
                else:
                    rem = rag_budget - used_chars
                    if rem >= 320:
                        c["t"] = _trim_passage(txt, rem)
                        kept.append((sc, c))
                    break
            hits = kept
            scope = " (only %s, as asked)" % ", ".join(sorted(only)) if only else ""
            if hits:
                terms = list(dict.fromkeys(re.findall(r"[^\W_]{3,}", _fold(enriched))))[:16]
                now_ = ("<sources scope=\"%s\">\n" % (scope.strip() or "all")) + "\n\n".join(
                    "[%d] %s\n%s" % (k + 1, where(c), c["t"]) for k, (_, c) in enumerate(hits)
                ) + "\n</sources>"
                if d.get("sources", True):
                    used = [{"file": c["f"], "section": c["s"], "page": c.get("p") or 0, "also": c.get("also") or [],
                             "text": c["t"][:3000], "score": round(sc, 2), "terms": terms} for sc, c in hits]
            else:
                now_ = "No passage of the project files%s fits the next message." % scope
    return "\n\n".join(fixed), now_, used


def setup(a):
    global api
    api = a
    api.add_context(context)
    api.add_jobs_provider(lambda _uid: [
        {"id": f"project:{fid}", "extra": "projects", "label": "Indexing project", "status": st, "progress": None, "can_cancel": False}
        for fid, st in list(WORK.items())
    ])

    def _search_projects(uid, low):
        out = []
        for r in api.db().execute("SELECT id, name FROM folders WHERE user_id=?", (uid,)).fetchall():
            fid, pname = r["id"], r["name"]
            if low in (pname or "").lower():
                out.append({"kind": "Project", "title": pname, "snippet": "Project folder", "hash": f"#/x/projects?f={fid}", "icon": "book"})
            ix_p = os.path.join(folder_dir(fid), "index.json")
            if os.path.isfile(ix_p):
                try:
                    chunks = (json.load(open(ix_p, encoding="utf-8")).get("chunks") or [])
                    for ch in chunks:
                        txt = ch.get("t") or ""
                        pos = txt.lower().find(low)
                        if pos >= 0 or low in (ch.get("f") or "").lower():
                            snip = txt[max(0, pos - 30):pos + 90].replace("\n", " ") if pos >= 0 else (ch.get("s") or "")
                            out.append({"kind": "Project", "title": f"{pname} · {ch.get('f', '')}", "snippet": snip[:140], "hash": f"#/x/projects?f={fid}", "icon": "book"})
                            break
                except (OSError, ValueError):
                    pass
            if len(out) >= 6:
                break
        return out

    api.add_search_provider(_search_projects)

    def project_search(fid, query, amount=4):
        """For other extras (Flows, Quick Bar): the passages of a project that fit best."""
        if not re.fullmatch(r"[\w-]{4,40}", fid or "") or not os.path.isfile(os.path.join(folder_dir(fid), "project.json")):
            raise RuntimeError("That project no longer exists, or has no files yet.")
        d = read_project(fid)
        only, query = mentioned(query, d["files"])
        return [{"file": c["f"], "section": c.get("s") or "", "page": c.get("p") or 0, "text": c["t"], "score": round(sc, 3)}
                for sc, c in search(fid, query, amount, d, only=only or None, expand=True)]
    api.project_search = project_search

    def project_list(user_id=None):
        """For other extras (Quick Bar): available folders/projects."""
        sql = "SELECT * FROM folders WHERE user_id=? ORDER BY created" if user_id else "SELECT * FROM folders ORDER BY created"
        rows = api.db().execute(sql, (user_id,) if user_id else ()).fetchall()
        out_list = []
        for r in rows:
            d = read_project(r["id"])
            out_list.append({"id": r["id"], "name": r["name"], "about": d.get("about", ""),
                             "files_count": len(d.get("files") or []), "instructions": d.get("instructions", ""),
                             "on": os.path.isfile(os.path.join(folder_dir(r["id"]), "project.json"))})
        return out_list
    api.project_list = project_list

    def project_ingest(fid, name, text):
        """Add or update a file in a project and reindex it."""
        if not re.fullmatch(r"[\w-]{4,40}", fid or ""):
            raise RuntimeError("Invalid project id.")
        if not api.db().execute("SELECT 1 FROM folders WHERE id=?", (fid,)).fetchone():
            raise RuntimeError("That project no longer exists.")
        clean_name = re.sub(r"[^\w.\- ()]", "_", api.clean_str(name, 120)).strip(" .") or "notes.txt"
        clean_text = api.clean_str(text, 4_000_000)
        if not clean_text.strip():
            raise RuntimeError("That file has no text in it.")
        os.makedirs(os.path.join(folder_dir(fid), "files"), exist_ok=True)
        with open(os.path.join(folder_dir(fid), "files", clean_name + ".txt"), "w", encoding="utf-8") as fh:
            fh.write(clean_text)
        with LOCK:
            d = read_project(fid)
            d["files"] = [x for x in d["files"] if x["name"] != clean_name] + [{"name": clean_name, "chars": len(clean_text), "added": api.now()}]
            write_project(fid, d)
        WORK[fid] = "Reading %s…" % clean_name
        reindex(fid)
        return {"name": clean_name, "chars": len(clean_text)}
    api.project_ingest = project_ingest

    def project_remove_file(fid, name):
        """Remove a file from a project cleanly."""
        if not re.fullmatch(r"[\w-]{4,40}", fid or ""):
            return
        clean_name = re.sub(r"[^\w.\- ()]", "_", api.clean_str(name, 120)).strip(" .") or name
        with LOCK:
            d = read_project(fid)
            d["files"] = [x for x in d["files"] if x["name"] != clean_name and x["name"] != name]
            write_project(fid, d)
        for cand in {clean_name, os.path.basename(name)}:
            try:
                os.remove(os.path.join(folder_dir(fid), "files", cand + ".txt"))
            except OSError:
                pass
        WORK[fid] = "Tidying up…"
        reindex(fid)
    api.project_remove_file = project_remove_file

    def own(h, fid):
        r = api.db().execute("SELECT * FROM folders WHERE id=? AND user_id=?", (fid, h.user["id"])).fetchone()
        if not r:
            raise api.ApiError(404, "That folder does not exist.")
        return r

    def out(fid, folder):
        d = read_project(fid)
        c = api.db().execute("SELECT COUNT(*) AS n, MAX(updated) AS u FROM chats WHERE folder_id=? AND deleted IS NULL", (fid,)).fetchone()
        st = json.loads(folder["style"] or "{}")
        return dict(d, id=fid, name=folder["name"], emoji=(st.get("emoji") or ""), color=(st.get("color") or ""), working=WORK.get(fid),
                    chats=c["n"], updated=c["u"] or folder["created"],
                    on=os.path.isfile(os.path.join(folder_dir(fid), "project.json")))

    @api.route("GET", "/api/x/projects")
    def projects_list(h):
        rows = api.db().execute("SELECT * FROM folders WHERE user_id=? ORDER BY created", (h.user["id"],)).fetchall()
        try:
            alive = {r["id"] for r in api.db().execute("SELECT id FROM folders")}
            for name in os.listdir(os.path.join(api.DATA_DIR, "projects")):
                if name not in alive:
                    shutil.rmtree(os.path.join(api.DATA_DIR, "projects", name), ignore_errors=True)
        except OSError:
            pass
        h.send_json({"projects": [out(r["id"], r) for r in rows]})

    @api.route("GET", r"/api/x/projects/(?P<fid>[\w-]+)")
    def project_get(h, fid):
        h.send_json({"project": out(fid, own(h, fid))})

    @api.route("PUT", r"/api/x/projects/(?P<fid>[\w-]+)")
    def project_put(h, fid):
        folder = own(h, fid)
        b = h.read_json()
        with LOCK:
            d = read_project(fid)
            was = (d["search"], d["embed"])
            if "instructions" in b:
                d["instructions"] = api.clean_str(b.get("instructions"), 20000)
            if "about" in b:
                d["about"] = api.clean_str(b.get("about"), 300).strip()
            if "sources" in b:
                d["sources"] = bool(b["sources"])
            if b.get("search") in ("words", "meaning"):
                d["search"] = b["search"]
            if "embed" in b:
                d["embed"] = api.clean_str(b.get("embed"), 200).strip()
            if "amount" in b:
                d["amount"] = int(api.clamp(b.get("amount"), 1, 8, 5))
            write_project(fid, d)
        if (d["search"], d["embed"]) != was and d["search"] == "meaning" and d["embed"] and d["files"]:
            WORK[fid] = "Reading by meaning…"
            reindex(fid)
        h.send_json({"project": out(fid, folder)})

    @api.route("POST", r"/api/x/projects/(?P<fid>[\w-]+)/files")
    def project_add(h, fid):
        folder = own(h, fid)
        b = h.read_json(20 * 1024 * 1024)
        name = re.sub(r"[^\w.\- ()]", "_", api.clean_str(b.get("name"), 120)).strip(" .") or "notes.txt"
        text = api.clean_str(b.get("text"), 4_000_000)
        if not text.strip():
            raise api.ApiError(400, "That file has no text in it.")
        os.makedirs(os.path.join(folder_dir(fid), "files"), exist_ok=True)
        with open(os.path.join(folder_dir(fid), "files", name + ".txt"), "w", encoding="utf-8") as f:
            f.write(text)
        with LOCK:
            d = read_project(fid)
            d["files"] = [x for x in d["files"] if x["name"] != name] + [{"name": name, "chars": len(text), "added": api.now()}]
            write_project(fid, d)
        WORK[fid] = "Reading %s…" % name
        reindex(fid)
        h.send_json({"project": out(fid, folder)})

    @api.route("POST", r"/api/x/projects/(?P<fid>[\w-]+)/url")
    def project_add_url(h, fid):
        """Fetch a public web page safely and add its clean text as a project source."""
        folder = own(h, fid)
        b = h.read_json()
        if not hasattr(api, "read_url_text"):
            raise api.ApiError(500, "URL reader is unavailable.")
        res = api.read_url_text(b.get("url"))
        if not (res.get("text") or "").strip():
            raise api.ApiError(400, "That page had no readable text.")
        stem = re.sub(r"[^\w.\- ()]+", "_", res.get("title") or "web-page").strip(" ._")[:64] or "web-page"
        name = f"{stem}.md"
        body = f"# {res.get('title') or stem}\nSource: {res.get('url')}\n\n{res['text']}"
        os.makedirs(os.path.join(folder_dir(fid), "files"), exist_ok=True)
        with open(os.path.join(folder_dir(fid), "files", name + ".txt"), "w", encoding="utf-8") as f:
            f.write(body)
        with LOCK:
            d = read_project(fid)
            d["files"] = [x for x in d["files"] if x["name"] != name] + [{"name": name, "chars": len(body), "added": api.now()}]
            write_project(fid, d)
        WORK[fid] = "Reading %s…" % name
        reindex(fid)
        h.send_json({"project": out(fid, folder), "file": name})

    @api.route("POST", r"/api/x/projects/(?P<fid>[\w-]+)/to-folio")
    def project_to_folio(h, fid):
        """Convert active project files into a structured Folio study book."""
        folder = own(h, fid)
        h.read_body(1024)
        ef = sys.modules.get("extra_folio")
        if ef is None or not hasattr(ef, "create_book_from_project"):
            raise api.ApiError(409, "Folio (extras/folio) is not installed.")
        d = read_project(fid)
        files = [f for f in d["files"] if not f.get("off")]
        if not files:
            raise api.ApiError(400, "Add at least one active file first.")
        chapters = []
        for f in files:
            try:
                with open(os.path.join(folder_dir(fid), "files", f["name"] + ".txt"), encoding="utf-8") as fh:
                    txt = fh.read().strip()
                if txt:
                    chapters.append({"title": os.path.splitext(f["name"])[0][:120], "body": txt[:80000]})
            except OSError:
                pass
        if not chapters:
            raise api.ApiError(400, "Could not read any active files.")
        book = ef.create_book_from_project(
            uid=h.user["id"],
            title=folder["name"],
            subtitle=d.get("about") or f"Study book from project {folder['name']}",
            chapters_list=chapters,
        )
        h.send_json({"book_id": book["id"]})

    @api.route("GET", r"/api/x/projects/(?P<fid>[\w-]+)/files/(?P<name>[^/]+)")
    def project_file_get(h, fid, name):
        own(h, fid)
        name = os.path.basename(urllib.parse.unquote(name))
        path = os.path.join(folder_dir(fid), "files", name + ".txt")
        if not os.path.isfile(path):
            raise api.ApiError(404, "That file is not in this project.")
        with open(path, encoding="utf-8") as f:
            text = f.read()
        h.send_json({"name": name, "text": text[:200000], "truncated": len(text) > 200000})

    @api.route("PATCH", r"/api/x/projects/(?P<fid>[\w-]+)/files/(?P<name>[^/]+)")
    def project_file_set(h, fid, name):
        folder = own(h, fid)
        b = h.read_json()
        name = urllib.parse.unquote(name)
        with LOCK:
            d = read_project(fid)
            for f in d["files"]:
                if f["name"] == name:
                    if b.get("off"):
                        f["off"] = True
                    else:
                        f.pop("off", None)
            write_project(fid, d)
        h.send_json({"project": out(fid, folder)})

    @api.route("DELETE", r"/api/x/projects/(?P<fid>[\w-]+)/files/(?P<name>[^/]+)")
    def project_remove(h, fid, name):
        folder = own(h, fid)
        h.read_body(4096)
        name = urllib.parse.unquote(name)
        with LOCK:
            d = read_project(fid)
            d["files"] = [x for x in d["files"] if x["name"] != name]
            write_project(fid, d)
        try:
            os.remove(os.path.join(folder_dir(fid), "files", os.path.basename(name) + ".txt"))
        except OSError:
            pass
        WORK[fid] = "Tidying up…"
        reindex(fid)
        h.send_json({"project": out(fid, folder)})

    @api.route("POST", r"/api/x/projects/(?P<fid>[\w-]+)/try")
    def project_try(h, fid):
        """Search the files: every place that fits, best first, with file, section and page."""
        own(h, fid)
        b = h.read_json()
        d = read_project(fid)
        t = time.time()
        want_sem = bool(b.get("semantic", True))
        only, query = mentioned(api.clean_str(b.get("text"), 4000), d["files"])
        hits = search(fid, query, int(d.get("amount") or 5), d, only=only or None, most=int(api.clamp(b.get("most"), 1, 20, 12)), allow_semantic=want_sem)
        h.send_json({"hits": [{"score": round(s, 2), "file": c["f"], "section": c["s"], "page": c.get("p") or 0,
                               "also": c.get("also") or [], "text": c["t"]} for s, c in hits],
                     "words": list(dict.fromkeys(re.findall(r"[^\W_]{3,}", _fold(query)))),
                     "phrases": extract_phrases(query),
                     "semantic": bool(want_sem and d.get("search") == "meaning"),
                     "ms": int((time.time() - t) * 1000),
                     "only": sorted(only)})

    @api.route("DELETE", r"/api/x/projects/(?P<fid>[\w-]+)")
    def project_off(h, fid):
        own(h, fid)
        h.read_body(4096)
        shutil.rmtree(folder_dir(fid), ignore_errors=True)
        CACHE.pop(fid, None)
        h.send_json({"ok": True})
