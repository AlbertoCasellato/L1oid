"""Radar backend: generic daily news & feed reader with local Ollama briefings.

Python stdlib only. Stores all data inside <DATA_DIR>/radar/.
Supports RSS 2.0, Atom 1.0, RDF/RSS 1.0, Reddit JSON/RSS, arXiv Atom API,
Hacker News Algolia API, JSON Feed, OPML import/export, and HTML feed discovery.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime
import email.utils
import hashlib
import html
import json
import os
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

api = None
LOCK = threading.Lock()

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
EMBED_RE = re.compile(r"embed|bge|minilm|nomic|snowflake-arctic|mxbai|\be5\b|gte", re.I)
FEED_LINK_RE = re.compile(
    r"""<link\b[^>]*rel=["'][^"']*alternate[^"']*["'][^>]*>""",
    re.I,
)
ATTR_RE = re.compile(r"""(\w+)\s*=\s*["']([^"']+)["']""")

DEFAULT_UA = "Mozilla/5.0 (compatible; L1oid-Radar/1.0; +https://github.com/AlbertoCasellato/L1oid)"
REDDIT_UA = "l1oid.radar:v1.0 (local feed reader)"

MAX_ITEMS_PER_SOURCE = 15
MAX_CACHE_ITEMS = 220

STARTER_PACKS = [
    {
        "id": "ai",
        "name": "AI & Local LLMs",
        "description": "Models, research papers, open-source tools, and AI industry news.",
        "sources": [
            {
                "id": "hn-ai",
                "name": "Hacker News AI",
                "url": "https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points>35&hitsPerPage=80",
                "type": "hn_algolia",
                "topic": "Community",
                "keywords": ["ai", "llm", "ollama", "gpt", "claude", "gemini", "model", "neural", "agent", "openai", "anthropic", "deepmind", "hugging face", "qwen", "llama", "mistral", "deepseek", "transformer", "inference", "gguf", "mcp"],
                "enabled": True,
            },
            {
                "id": "hf-blog",
                "name": "Hugging Face Blog",
                "url": "https://huggingface.co/blog/feed.xml",
                "type": "rss",
                "topic": "Models",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "simon-willison",
                "name": "Simon Willison",
                "url": "https://simonwillison.net/atom/everything/",
                "type": "rss",
                "topic": "Tools",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "techcrunch-ai",
                "name": "TechCrunch AI",
                "url": "https://techcrunch.com/category/artificial-intelligence/feed/",
                "type": "rss",
                "topic": "Industry",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "arxiv-ai",
                "name": "arXiv cs.CL + cs.AI",
                "url": "https://export.arxiv.org/api/query?search_query=cat:cs.CL+OR+cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=15",
                "type": "rss",
                "topic": "Research",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "lobsters-ai",
                "name": "Lobsters AI",
                "url": "https://lobste.rs/t/ai.rss",
                "type": "rss",
                "topic": "Community",
                "keywords": [],
                "enabled": True,
            },
        ],
    },
    {
        "id": "tech",
        "name": "Tech & Engineering",
        "description": "Software engineering, web development, systems, and developer culture.",
        "sources": [
            {
                "id": "hn-top",
                "name": "Hacker News Top",
                "url": "https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points>80&hitsPerPage=30",
                "type": "hn_algolia",
                "topic": "Engineering",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "lobsters",
                "name": "Lobsters",
                "url": "https://lobste.rs/rss",
                "type": "rss",
                "topic": "Engineering",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "arstechnica",
                "name": "Ars Technica",
                "url": "https://feeds.arstechnica.com/arstechnica/index",
                "type": "rss",
                "topic": "Tech",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "github-blog",
                "name": "GitHub Blog",
                "url": "https://github.blog/feed/",
                "type": "rss",
                "topic": "Tools",
                "keywords": [],
                "enabled": True,
            },
        ],
    },
    {
        "id": "science",
        "name": "Science & Discovery",
        "description": "Physics, biology, math, space, and scientific breakthroughs.",
        "sources": [
            {
                "id": "quanta",
                "name": "Quanta Magazine",
                "url": "https://api.quantamagazine.org/feed/",
                "type": "rss",
                "topic": "Science",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "nature-news",
                "name": "Nature News",
                "url": "https://www.nature.com/nature.rss",
                "type": "rss",
                "topic": "Research",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "sciencedaily",
                "name": "ScienceDaily",
                "url": "https://www.sciencedaily.com/rss/top/science.xml",
                "type": "rss",
                "topic": "Science",
                "keywords": [],
                "enabled": True,
            },
        ],
    },
    {
        "id": "world",
        "name": "World & Culture",
        "description": "Global headlines, essays, and design.",
        "sources": [
            {
                "id": "bbc-world",
                "name": "BBC World",
                "url": "https://feeds.bbci.co.uk/news/world/rss.xml",
                "type": "rss",
                "topic": "World",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "guardian-world",
                "name": "The Guardian World",
                "url": "https://www.theguardian.com/world/rss",
                "type": "rss",
                "topic": "World",
                "keywords": [],
                "enabled": True,
            },
            {
                "id": "smashing",
                "name": "Smashing Magazine",
                "url": "https://www.smashingmagazine.com/feed/",
                "type": "rss",
                "topic": "Design",
                "keywords": [],
                "enabled": True,
            },
        ],
    },
]


def _data_dir():
    path = os.path.join(api.DATA_DIR, "radar")
    os.makedirs(path, exist_ok=True)
    return path


def _today_str():
    return datetime.date.today().isoformat()


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _clean_date(raw):
    s = str(raw or "").strip()
    return s if DATE_RE.match(s) else _today_str()


def _read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _sources_path():
    return os.path.join(_data_dir(), "sources.json")


def _saved_path():
    return os.path.join(_data_dir(), "saved.json")


def _read_path():
    return os.path.join(_data_dir(), "read.json")


def _prefs_path():
    return os.path.join(_data_dir(), "prefs.json")


def _summaries_path():
    return os.path.join(_data_dir(), "summaries.json")


def _cache_path(date_str):
    return os.path.join(_data_dir(), f"cache_{date_str}.json")


def _digest_path(date_str):
    return os.path.join(_data_dir(), f"digest_{date_str}.json")


def _load_sources():
    with LOCK:
        data = _read_json(_sources_path(), [])
        return data if isinstance(data, list) else []


def _save_sources(sources):
    with LOCK:
        _write_json(_sources_path(), sources)


def _load_saved():
    with LOCK:
        data = _read_json(_saved_path(), [])
        return data if isinstance(data, list) else []


def _write_saved(items):
    with LOCK:
        _write_json(_saved_path(), items)


def _load_read_ids():
    with LOCK:
        data = _read_json(_read_path(), [])
        return [str(x) for x in data if isinstance(x, str)] if isinstance(data, list) else []


def _write_read_ids(ids):
    with LOCK:
        # Keep most recent 1500 read IDs to stay tiny on disk
        _write_json(_read_path(), ids[-1500:])


def _load_prefs():
    with LOCK:
        data = _read_json(_prefs_path(), {})
        if not isinstance(data, dict):
            data = {}
        return {
            "focus": str(data.get("focus") or "").strip()[:240],
            "view": "list" if data.get("view") == "list" else "cards",
            "model": str(data.get("model") or "").strip()[:160],
            "auto_refresh": bool(data.get("auto_refresh")),
            "auto_briefing": bool(data.get("auto_briefing")),
        }


def _save_prefs(patch):
    with LOCK:
        cur = _read_json(_prefs_path(), {})
        if not isinstance(cur, dict):
            cur = {}
        for k in ("focus", "view", "model"):
            if k in patch and patch[k] is not None:
                cur[k] = str(patch[k]).strip()[:240]
        for k in ("auto_refresh", "auto_briefing"):
            if k in patch:
                cur[k] = bool(patch[k])
        _write_json(_prefs_path(), cur)
        return {
            "focus": str(cur.get("focus") or "").strip()[:240],
            "view": "list" if cur.get("view") == "list" else "cards",
            "model": str(cur.get("model") or "").strip()[:160],
            "auto_refresh": bool(cur.get("auto_refresh")),
            "auto_briefing": bool(cur.get("auto_briefing")),
        }


def _load_summaries():
    with LOCK:
        data = _read_json(_summaries_path(), {})
        return data if isinstance(data, dict) else {}


def _save_summary(iid, entry):
    with LOCK:
        data = _read_json(_summaries_path(), {})
        if not isinstance(data, dict):
            data = {}
        data[iid] = entry
        if len(data) > 200:
            # Trim oldest entries
            ordered = sorted(data.items(), key=lambda kv: (kv[1] or {}).get("at", ""), reverse=True)[:200]
            data = dict(ordered)
        _write_json(_summaries_path(), data)


def _load_cache(date_str):
    with LOCK:
        data = _read_json(_cache_path(date_str), None)
        if not isinstance(data, dict):
            return {"date": date_str, "updated_at": None, "items": [], "sources_status": []}
        return {
            "date": data.get("date") or date_str,
            "updated_at": data.get("updated_at"),
            "items": data.get("items") if isinstance(data.get("items"), list) else [],
            "sources_status": data.get("sources_status") if isinstance(data.get("sources_status"), list) else [],
        }


def _write_cache(date_str, cache_obj):
    with LOCK:
        _write_json(_cache_path(date_str), cache_obj)


def _load_digest(date_str):
    with LOCK:
        data = _read_json(_digest_path(date_str), None)
        return data if isinstance(data, dict) else None


def _write_digest(date_str, digest_obj):
    with LOCK:
        _write_json(_digest_path(date_str), digest_obj)


def _available_dates():
    dates = {_today_str()}
    try:
        for fn in os.listdir(_data_dir()):
            if fn.startswith("cache_") and fn.endswith(".json"):
                d = fn[6:-5]
                if DATE_RE.match(d):
                    dates.add(d)
    except OSError:
        pass
    return sorted(dates, reverse=True)


def _strip_html(text, limit=300):
    if not text:
        return ""
    s = html.unescape(str(text))
    s = TAG_RE.sub(" ", s)
    s = WS_RE.sub(" ", s).strip()
    if len(s) > limit:
        s = s[: limit - 1].rstrip() + "…"
    return s


def _normalize_url(url):
    raw = str(url or "").strip()
    if not raw:
        return ""
    try:
        p = urllib.parse.urlsplit(raw)
        host = (p.netloc or "").lower()
        if host.startswith("www."):
            host = host[4:]
        path = (p.path or "").rstrip("/")
        q = [
            (k, v)
            for k, v in urllib.parse.parse_qsl(p.query, keep_blank_values=False)
            if not k.lower().startswith("utm_") and k.lower() not in ("ref", "source", "fbclid", "gclid")
        ]
        query = urllib.parse.urlencode(sorted(q))
        return f"{host}{path}" + (f"?{query}" if query else "")
    except ValueError:
        return raw.lower()


def _item_id(url, title):
    norm = _normalize_url(url)
    if norm:
        key = f"u:{norm}"
    else:
        key = "t:" + re.sub(r"[^a-z0-9]+", " ", str(title or "").lower()).strip()
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]


def _parse_date(raw):
    if not raw:
        return _now_iso()
    if isinstance(raw, (int, float)):
        try:
            dt = datetime.datetime.fromtimestamp(float(raw), tz=datetime.timezone.utc)
            return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        except (ValueError, OSError, OverflowError):
            return _now_iso()
    s = str(raw).strip()
    if not s:
        return _now_iso()
    try:
        dt = email.utils.parsedate_to_datetime(s)
        dt = dt.replace(tzinfo=datetime.timezone.utc) if dt.tzinfo is None else dt.astimezone(datetime.timezone.utc)
        return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except (TypeError, ValueError):
        pass
    try:
        dt = datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))
        dt = dt.replace(tzinfo=datetime.timezone.utc) if dt.tzinfo is None else dt.astimezone(datetime.timezone.utc)
        return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except ValueError:
        return _now_iso()


def _matches_keywords(title, snippet, keywords):
    if not keywords:
        return True
    hay = f" {title} {snippet} ".lower()
    for kw in keywords:
        k = str(kw or "").strip().lower()
        if not k:
            continue
        if len(k) <= 3 and k.isalnum():
            if re.search(rf"\b{re.escape(k)}\b", hay):
                return True
        elif k in hay:
            return True
    return False


def _local_tag(tag):
    return tag.split("}", 1)[1].lower() if "}" in tag else tag.lower()


def _child_text(el, *names):
    want = {n.lower() for n in names}
    for ch in el:
        if _local_tag(ch.tag) in want:
            txt = "".join(ch.itertext()).strip()
            if txt:
                return txt
    return ""


def _atom_link(entry):
    fallback = ""
    for ch in entry:
        if _local_tag(ch.tag) != "link":
            continue
        href = (ch.attrib.get("href") or ch.text or "").strip()
        if not href:
            continue
        rel = (ch.attrib.get("rel") or "alternate").lower()
        if rel == "alternate":
            return href
        if not fallback:
            fallback = href
    return fallback


def _fetch_bytes(url, timeout=12):
    ua = REDDIT_UA if "reddit.com" in url.lower() else DEFAULT_UA
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": ua,
            "Accept": "application/rss+xml, application/atom+xml, application/xml, application/json, text/xml;q=0.9, */*;q=0.5",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(2 * 1024 * 1024), (resp.headers.get("Content-Type") or "").lower(), resp.geturl() or url


def _make_item(title, url, src, published, snippet):
    topic = str(src.get("topic") or src.get("category") or "General").strip() or "General"
    return {
        "id": _item_id(url, title),
        "title": title,
        "url": url,
        "source": src["name"],
        "source_id": src.get("id", ""),
        "topic": topic,
        "published": published,
        "snippet": snippet,
        "saved": False,
    }


def _parse_hn_algolia(raw_bytes, src):
    data = json.loads(raw_bytes.decode("utf-8", "replace"))
    hits = data.get("hits") if isinstance(data, dict) else []
    kws = src.get("keywords") or []
    items = []
    for hit in hits if isinstance(hits, list) else []:
        if not isinstance(hit, dict):
            continue
        title = _strip_html(hit.get("title") or hit.get("story_title") or "", 220)
        oid = str(hit.get("objectID") or "").strip()
        url = str(hit.get("url") or "").strip() or (f"https://news.ycombinator.com/item?id={oid}" if oid else "")
        if not title or not url:
            continue
        raw_text = _strip_html(hit.get("story_text") or "", 260)
        if not _matches_keywords(title, raw_text, kws):
            continue
        pts = hit.get("points") or 0
        comms = hit.get("num_comments") or 0
        snippet = raw_text or f"{pts} points · {comms} comments on Hacker News"
        pub = _parse_date(hit.get("created_at") or hit.get("created_at_i"))
        items.append(_make_item(title, url, src, pub, snippet))
        if len(items) >= MAX_ITEMS_PER_SOURCE:
            break
    return items


def _parse_reddit_json(raw_bytes, src):
    data = json.loads(raw_bytes.decode("utf-8", "replace"))
    children = ((data.get("data") or {}).get("children") or []) if isinstance(data, dict) else []
    kws = src.get("keywords") or []
    items = []
    for ch in children:
        post = (ch or {}).get("data") if isinstance(ch, dict) else None
        if not isinstance(post, dict) or post.get("stickied"):
            continue
        title = _strip_html(post.get("title") or "", 220)
        permalink = post.get("permalink") or ""
        url = f"https://www.reddit.com{permalink}" if permalink else str(post.get("url") or "").strip()
        if not title or not url:
            continue
        body_txt = _strip_html(post.get("selftext") or "", 260)
        if not _matches_keywords(title, body_txt, kws):
            continue
        score = post.get("score") or 0
        comms = post.get("num_comments") or 0
        snippet = body_txt or f"{score} upvotes · {comms} comments"
        pub = _parse_date(post.get("created_utc"))
        items.append(_make_item(title, url, src, pub, snippet))
        if len(items) >= MAX_ITEMS_PER_SOURCE:
            break
    return items


def _parse_json_feed(raw_bytes, src):
    data = json.loads(raw_bytes.decode("utf-8", "replace"))
    if isinstance(data, dict) and isinstance(data.get("data"), dict) and isinstance(data["data"].get("children"), list):
        return _parse_reddit_json(raw_bytes, src)
    rows = data if isinstance(data, list) else (data.get("items") or data.get("entries") or data.get("hits") or [])
    kws = src.get("keywords") or []
    items = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        title = _strip_html(row.get("title") or "", 220)
        url = str(row.get("url") or row.get("external_url") or row.get("link") or "").strip()
        if not title or not url:
            continue
        snippet = _strip_html(row.get("summary") or row.get("content_text") or row.get("content_html") or row.get("description") or "", 280)
        if not _matches_keywords(title, snippet, kws):
            continue
        pub = _parse_date(row.get("date_published") or row.get("published") or row.get("date_modified") or row.get("created_at"))
        items.append(_make_item(title, url, src, pub, snippet))
        if len(items) >= MAX_ITEMS_PER_SOURCE:
            break
    return items


def _parse_xml_feed(raw_bytes, src):
    text = raw_bytes.decode("utf-8", "replace").lstrip("\ufeff")
    root = ET.fromstring(text)
    root_tag = _local_tag(root.tag)
    kws = src.get("keywords") or []
    items = []

    if root_tag == "feed":
        for entry in root:
            if _local_tag(entry.tag) != "entry":
                continue
            title = _strip_html(_child_text(entry, "title"), 220)
            url = _atom_link(entry) or _child_text(entry, "id")
            if not title or not url:
                continue
            snippet = _strip_html(_child_text(entry, "summary", "content", "description"), 280)
            if not _matches_keywords(title, snippet, kws):
                continue
            pub = _parse_date(_child_text(entry, "published", "updated"))
            items.append(_make_item(title, url, src, pub, snippet))
            if len(items) >= MAX_ITEMS_PER_SOURCE:
                break
    else:
        for entry in root.iter():
            if _local_tag(entry.tag) != "item":
                continue
            title = _strip_html(_child_text(entry, "title"), 220)
            url = _child_text(entry, "link") or _atom_link(entry) or _child_text(entry, "guid")
            if not title or not url:
                continue
            snippet = _strip_html(_child_text(entry, "description", "encoded", "summary", "content"), 280)
            if not _matches_keywords(title, snippet, kws):
                continue
            pub = _parse_date(_child_text(entry, "pubdate", "date", "updated", "published"))
            items.append(_make_item(title, url, src, pub, snippet))
            if len(items) >= MAX_ITEMS_PER_SOURCE:
                break
    return items


def _fetch_source(src):
    stype = str(src.get("type") or "rss").lower()
    url = src["url"]
    try:
        raw, ctype, _ = _fetch_bytes(url, timeout=12)
        if stype == "hn_algolia":
            items = _parse_hn_algolia(raw, src)
        elif stype == "reddit":
            if "json" in ctype or raw.lstrip().startswith(b"{"):
                items = _parse_reddit_json(raw, src)
            else:
                items = _parse_xml_feed(raw, src)
        elif stype == "json" or ("json" in ctype and raw.lstrip().startswith((b"{", b"["))):
            items = _parse_json_feed(raw, src)
        else:
            items = _parse_xml_feed(raw, src)
        return {
            "status": {"id": src["id"], "name": src["name"], "ok": True, "count": len(items), "error": None},
            "items": items,
        }
    except urllib.error.HTTPError as e:
        # Automatic fallback for Reddit JSON -> old.reddit RSS
        if "reddit.com" in url.lower() and e.code in (403, 404, 429):
            m = re.search(r"reddit\.com/r/([A-Za-z0-9_]+)", url, re.I)
            if m:
                sub = m.group(1)
                for fb in (f"https://www.reddit.com/r/{sub}/.rss", f"https://old.reddit.com/r/{sub}/top/.rss?t=day"):
                    if fb == url:
                        continue
                    try:
                        raw2, _, _ = _fetch_bytes(fb, timeout=10)
                        items2 = _parse_xml_feed(raw2, src)
                        return {
                            "status": {"id": src["id"], "name": src["name"], "ok": True, "count": len(items2), "error": None},
                            "items": items2,
                        }
                    except Exception:
                        pass
        return {
            "status": {
                "id": src["id"],
                "name": src["name"],
                "ok": False,
                "count": 0,
                "error": "Blocked by Reddit (HTTP 403)" if ("reddit.com" in url.lower() and e.code == 403) else f"HTTP {e.code}",
            },
            "items": [],
        }
    except Exception as e:
        msg = str(e).strip() or e.__class__.__name__
        return {
            "status": {"id": src["id"], "name": src["name"], "ok": False, "count": 0, "error": msg[:140]},
            "items": [],
        }


def _discover_feed(raw_input):
    """Smart resolver: accepts website URL, RSS/Atom/JSON URL, r/subreddit, or arxiv:cat."""
    s = str(raw_input or "").strip()
    if not s:
        raise api.ApiError(400, "Enter a website URL, feed link, r/subreddit, or arxiv:category.")

    # Shorthand: r/Subreddit or reddit.com/r/Subreddit
    m_sub = re.match(r"^(?:https?://(?:www\.|old\.)?reddit\.com/)?r/([A-Za-z0-9_]+)/?", s, re.I)
    if m_sub and not s.endswith((".rss", ".json")):
        sub = m_sub.group(1)
        return {
            "name": f"r/{sub}",
            "url": f"https://www.reddit.com/r/{sub}/top.json?t=day&limit=15",
            "type": "reddit",
            "topic": "Community",
        }

    # Shorthand: arxiv:cs.AI or arxiv:cs.CL+cs.AI
    m_ax = re.match(r"^arxiv:([A-Za-z0-9._+-]+)$", s, re.I)
    if m_ax:
        cats = [c.strip() for c in re.split(r"[+,]", m_ax.group(1)) if c.strip()]
        q = "+OR+".join(f"cat:{c}" for c in cats)
        return {
            "name": f"arXiv {' + '.join(cats)}",
            "url": f"https://export.arxiv.org/api/query?search_query={q}&sortBy=submittedDate&sortOrder=descending&max_results=15",
            "type": "rss",
            "topic": "Research",
        }

    if not re.match(r"^https?://", s, re.I):
        s = "https://" + s

    parsed = urllib.parse.urlsplit(s)
    if not parsed.netloc:
        raise api.ApiError(400, "Invalid URL.")
    host_label = parsed.netloc.replace("www.", "")

    if "hn.algolia.com" in parsed.netloc.lower():
        return {"name": "Hacker News", "url": s, "type": "hn_algolia", "topic": "Community"}

    try:
        raw, ctype, final_url = _fetch_bytes(s, timeout=10)
    except Exception as e:
        return {"name": host_label, "url": s, "type": "rss", "topic": "General", "warning": f"Added without probe ({e})"}

    head = raw[:1200].decode("utf-8", "replace").lstrip()
    if "json" in ctype or head.startswith(("{", "[")):
        stype = "reddit" if "reddit.com" in final_url.lower() else "json"
        return {"name": host_label, "url": final_url, "type": stype, "topic": "General"}
    if any(tok in head[:400].lower() for tok in ("<rss", "<feed", "<rdf:rdf")):
        title = host_label
        try:
            root = ET.fromstring(raw.decode("utf-8", "replace").lstrip("\ufeff"))
            if _local_tag(root.tag) == "feed":
                title = _strip_html(_child_text(root, "title"), 60) or host_label
            else:
                ch = next((c for c in root if _local_tag(c.tag) == "channel"), None)
                if ch is not None:
                    title = _strip_html(_child_text(ch, "title"), 60) or host_label
        except ET.ParseError:
            pass
        return {"name": title, "url": final_url, "type": "rss", "topic": "General"}

    # HTML page: look for <link rel="alternate" type="application/rss+xml|atom+xml">
    page_txt = raw[:150000].decode("utf-8", "replace")
    for m in FEED_LINK_RE.finditer(page_txt):
        tag = m.group(0)
        attrs = {k.lower(): v for k, v in ATTR_RE.findall(tag)}
        ftype = (attrs.get("type") or "").lower()
        href = attrs.get("href") or ""
        if href and any(x in ftype for x in ("rss", "atom", "xml", "json")):
            feed_url = urllib.parse.urljoin(final_url, html.unescape(href))
            title = _strip_html(attrs.get("title") or "", 60) or host_label
            stype = "json" if "json" in ftype else "rss"
            return {"name": title, "url": feed_url, "type": stype, "topic": "General"}

    raise api.ApiError(404, f"No RSS/Atom/JSON feed found on {host_label}. Paste the direct feed URL instead.")


def _sync_item_flags(items, saved_ids, read_set, summaries):
    out = []
    for it in items:
        copy = dict(it)
        if "topic" not in copy:
            copy["topic"] = copy.get("category") or "General"
        iid = copy.get("id")
        copy["saved"] = iid in saved_ids
        copy["read"] = iid in read_set
        if iid in summaries and isinstance(summaries[iid], dict):
            copy["summary"] = summaries[iid]
        out.append(copy)
    return out


def _pick_balanced_for_briefing(items, limit=24):
    """Select up to `limit` freshest stories evenly distributed across sources."""
    by_source = {}
    for it in items:
        src = it.get("source") or "Feed"
        by_source.setdefault(src, []).append(it)
    for lst in by_source.values():
        lst.sort(key=lambda x: x.get("published") or "", reverse=True)

    picked = []
    sources = sorted(by_source.keys(), key=lambda s: by_source[s][0].get("published") or "", reverse=True)
    idx = 0
    while len(picked) < limit and sources:
        next_sources = []
        for s in sources:
            lst = by_source[s]
            if idx < len(lst):
                picked.append(lst[idx])
                if len(picked) >= limit:
                    break
                if idx + 1 < len(lst):
                    next_sources.append(s)
        sources = next_sources
        idx += 1
    return picked


def _pick_model(requested):
    req = str(requested or "").strip()
    if req:
        return req
    try:
        status, data = api.ollama_json("GET", "/api/tags", timeout=5)
    except OSError:
        raise api.ApiError(502, api.unreachable_msg())
    if status != 200 or not isinstance(data, dict):
        raise api.ApiError(502, "Could not list Ollama models. Check that Ollama is running.")
    for m in data.get("models") or []:
        name = (m.get("name") or m.get("model") or "").strip()
        if name and not EMBED_RE.search(name):
            return name
    raise api.ApiError(400, "No chat model available in Ollama. Pull a model first.")


def _call_ollama_chat(model, system_prompt, user_prompt, timeout=180):
    payload = {
        "model": model,
        "stream": False,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "options": {"temperature": 0.35},
    }
    try:
        status, data = api.ollama_json("POST", "/api/chat", payload, timeout=timeout)
    except OSError:
        raise api.ApiError(502, api.unreachable_msg())
    if status != 200 or not isinstance(data, dict):
        err = (data or {}).get("error") if isinstance(data, dict) else "Ollama request failed."
        raise api.ApiError(502, str(err or f"Ollama returned HTTP {status}."))
    msg = (data.get("message") or {}).get("content") or ""
    if hasattr(api, "THINK_RE") and api.THINK_RE:
        msg = api.THINK_RE.sub("", msg)
    text = msg.strip()
    if not text:
        raise api.ApiError(502, "Ollama returned an empty response.")
    return text


def _clean_source_entry(raw, idx=0):
    if not isinstance(raw, dict):
        return None
    url = str(raw.get("url") or "").strip()
    if not url or not (url.startswith("http://") or url.startswith("https://")):
        return None
    name = api.clean_str(raw.get("name"), 80).strip() or urllib.parse.urlsplit(url).netloc or f"Feed {idx + 1}"
    sid = re.sub(r"[^a-z0-9-]+", "-", str(raw.get("id") or name).lower()).strip("-")[:32] or f"feed-{idx + 1}"
    stype = str(raw.get("type") or "rss").lower()
    if stype not in ("rss", "hn_algolia", "json", "reddit"):
        stype = "rss"
    topic = api.clean_str(raw.get("topic") or raw.get("category") or "General", 30).strip() or "General"
    raw_kws = raw.get("keywords")
    if isinstance(raw_kws, str):
        kws = [k.strip() for k in raw_kws.split(",") if k.strip()][:30]
    elif isinstance(raw_kws, list):
        kws = [api.clean_str(k, 40).strip() for k in raw_kws if str(k or "").strip()][:30]
    else:
        kws = []
    return {
        "id": sid,
        "name": name,
        "url": url[:500],
        "type": stype,
        "topic": topic,
        "keywords": kws,
        "enabled": bool(raw.get("enabled", True)),
    }


def _export_opml(sources):
    opml = ET.Element("opml", {"version": "2.0"})
    head = ET.SubElement(opml, "head")
    ET.SubElement(head, "title").text = "L1øıd Radar Feeds"
    ET.SubElement(head, "dateCreated").text = _now_iso()
    body = ET.SubElement(opml, "body")
    by_topic = {}
    for s in sources:
        by_topic.setdefault(s.get("topic") or "General", []).append(s)
    for topic, group in by_topic.items():
        folder = ET.SubElement(body, "outline", {"text": topic, "title": topic})
        for s in group:
            ET.SubElement(folder, "outline", {
                "type": "rss",
                "text": s["name"],
                "title": s["name"],
                "xmlUrl": s["url"],
            })
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(opml, encoding="unicode")


def _parse_opml(xml_text):
    root = ET.fromstring(str(xml_text or "").lstrip("\ufeff"))
    found = []

    def walk(node, topic="General"):
        for ch in node:
            if _local_tag(ch.tag) != "outline":
                walk(ch, topic)
                continue
            url = (ch.attrib.get("xmlUrl") or ch.attrib.get("xmlurl") or "").strip()
            label = (ch.attrib.get("title") or ch.attrib.get("text") or "").strip()
            if url:
                found.append({
                    "name": label or urllib.parse.urlsplit(url).netloc,
                    "url": url,
                    "type": "reddit" if "reddit.com" in url.lower() else ("hn_algolia" if "hn.algolia.com" in url.lower() else "rss"),
                    "topic": topic or "General",
                    "keywords": [],
                    "enabled": True,
                })
            else:
                walk(ch, label or topic)

    walk(root)
    return found


def setup(host_api):
    global api
    api = host_api

    def _today_payload(date_str):
        sources = _load_sources()
        cache = _load_cache(date_str)
        saved_items = _load_saved()
        saved_ids = {x.get("id") for x in saved_items if isinstance(x, dict) and x.get("id")}
        read_ids = _load_read_ids()
        read_set = set(read_ids)
        summaries = _load_summaries()
        items = _sync_item_flags(cache["items"], saved_ids, read_set, summaries)
        saved_synced = _sync_item_flags(saved_items, saved_ids, read_set, summaries)
        return {
            "date": date_str,
            "today": _today_str(),
            "available_dates": _available_dates(),
            "updated_at": cache["updated_at"],
            "items": items,
            "saved_ids": sorted(saved_ids),
            "saved_items": saved_synced,
            "read_ids": read_ids,
            "sources": sources,
            "sources_status": cache["sources_status"],
            "digest": _load_digest(date_str),
            "prefs": _load_prefs(),
            "has_projects": hasattr(api, "project_ingest"),
            "has_folio": "extra_folio" in sys.modules,
            "packs": [{"id": p["id"], "name": p["name"], "description": p["description"], "count": len(p["sources"])} for p in STARTER_PACKS],
        }

    # Ctrl+K global search integration
    def _search_radar(uid, low):
        out = []
        seen = set()
        for src_items, kind in ((_load_saved(), "Radar · Saved"), (_load_cache(_today_str())["items"], "Radar")):
            for it in src_items:
                iid = it.get("id")
                if not iid or iid in seen:
                    continue
                hay = f"{it.get('title', '')} {it.get('snippet', '')} {it.get('source', '')} {it.get('topic', '')}".lower()
                if low in hay:
                    seen.add(iid)
                    out.append({
                        "kind": kind,
                        "title": (it.get("title") or "")[:90],
                        "snippet": f"{it.get('source', '')} · {it.get('topic', '')}",
                        "hash": "#/x/radar",
                        "icon": "rss",
                    })
                    if len(out) >= 6:
                        return out
        return out

    if hasattr(api, "add_search_provider"):
        api.add_search_provider(_search_radar)

    @api.route("GET", "/api/x/radar")
    def api_radar_root(h):
        h.send_json(_today_payload(_clean_date(h.query.get("date"))))

    @api.route("GET", "/api/x/radar/today")
    def api_radar_today(h):
        h.send_json(_today_payload(_clean_date(h.query.get("date"))))

    @api.route("POST", "/api/x/radar/refresh")
    def api_radar_refresh(h):
        _ = h.read_json()
        sources = [s for s in _load_sources() if s.get("enabled", True)]
        if not sources:
            raise api.ApiError(400, "No enabled sources yet. Pick a starter pack or add a feed in Sources.")

        date_str = _today_str()
        existing = _load_cache(date_str)
        by_id = {}
        # Only retain items from currently enabled sources so removed feeds disappear cleanly
        active_names = {s["name"] for s in sources}
        for it in existing["items"]:
            if isinstance(it, dict) and it.get("id") and it.get("source") in active_names:
                by_id[it["id"]] = dict(it)
        before_count = len(by_id)

        statuses = []
        workers = max(1, min(6, len(sources), (os.cpu_count() or 2) // 2 + 2))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(_fetch_source, src): src for src in sources}
            for fut in as_completed(futs):
                res = fut.result()
                statuses.append(res["status"])
                for it in res["items"]:
                    iid = it["id"]
                    if iid not in by_id:
                        by_id[iid] = it
                    else:
                        if not by_id[iid].get("snippet") and it.get("snippet"):
                            by_id[iid]["snippet"] = it["snippet"]
                        by_id[iid]["topic"] = it.get("topic") or by_id[iid].get("topic")

        order_map = {s["id"]: i for i, s in enumerate(sources)}
        statuses.sort(key=lambda x: order_map.get(x["id"], 999))

        merged = sorted(by_id.values(), key=lambda x: x.get("published") or "", reverse=True)[:MAX_CACHE_ITEMS]
        updated_at = _now_iso()
        _write_cache(date_str, {
            "date": date_str,
            "updated_at": updated_at,
            "items": merged,
            "sources_status": statuses,
        })

        payload = _today_payload(date_str)
        payload["new_count"] = max(0, len(by_id) - before_count)
        h.send_json(payload)

    @api.route("POST", "/api/x/radar/digest")
    def api_radar_digest(h):
        b = h.read_json()
        date_str = _clean_date(b.get("date"))
        prefs = _load_prefs()
        focus = api.clean_str(b.get("focus") if "focus" in b else prefs["focus"], 240).strip()
        cache = _load_cache(date_str)
        if not cache["items"]:
            raise api.ApiError(400, "No cached stories for this date. Click Refresh first.")

        items = _pick_balanced_for_briefing(cache["items"], limit=24)
        model = _pick_model(b.get("model") or prefs["model"])
        _save_prefs({"focus": focus, "model": model})

        lines = []
        for idx, it in enumerate(items, 1):
            lines.append(
                f"{idx}. [{it.get('topic', 'General')} | {it.get('source', '')}] "
                f"{it.get('title', '')}\n   URL: {it.get('url', '')}\n   Snippet: {it.get('snippet', '')}"
            )
        feed_block = "\n".join(lines)
        focus_line = f"\nUser focus / priority: {focus}\n" if focus else ""

        sys_prompt = (
            "You are a sharp, low-noise news editor. Write a crisp daily briefing in Markdown "
            "in English using only the provided stories. Never invent facts or links."
        )
        user_prompt = (
            f"Date: {date_str}{focus_line}\n"
            "Create a concise daily briefing in English with these exact three Markdown sections:\n"
            "## Top 3 Today\n"
            "## Notable Releases & Updates\n"
            "## Worth Exploring\n\n"
            "Keep every bullet crisp (1-2 sentences), avoid repeating the same story across sections, "
            "and include Markdown links [Title](URL) where helpful.\n\n"
            f"Stories:\n{feed_block}"
        )

        markdown = _call_ollama_chat(model, sys_prompt, user_prompt, timeout=240)
        digest_obj = {
            "date": date_str,
            "model": model,
            "focus": focus,
            "generated_at": _now_iso(),
            "markdown": markdown,
            "item_count": len(items),
        }
        _write_digest(date_str, digest_obj)
        h.send_json({"digest": digest_obj})

    @api.route("POST", "/api/x/radar/summarize")
    def api_radar_summarize(h):
        b = h.read_json()
        iid = api.clean_str(b.get("id"), 64).strip()
        title = api.clean_str(b.get("title"), 300).strip()
        url = api.clean_str(b.get("url"), 600).strip()
        snippet = api.clean_str(b.get("snippet"), 1400).strip()
        if not title:
            raise api.ApiError(400, "Article title is required.")
        prefs = _load_prefs()
        model = _pick_model(b.get("model") or prefs["model"])

        # Try fetching the full article text safely for a real deep summary
        article_text = ""
        used_full = False
        if url and hasattr(api, "read_url_text"):
            try:
                fetched = api.read_url_text(url)
                txt = (fetched or {}).get("text") or ""
                if len(txt) > 180:
                    article_text = txt[:5500]
                    used_full = True
            except Exception:
                pass

        context = article_text or snippet or "(no excerpt available)"
        sys_prompt = (
            "Summarize the article in English in exactly 3 crisp bullet points, "
            "plus one final line '**Why it matters:** ...'. No preamble."
        )
        user_prompt = f"Title: {title}\nURL: {url}\nText:\n{context}"

        summary = _call_ollama_chat(model, sys_prompt, user_prompt, timeout=150)
        entry = {"model": model, "summary": summary, "full_article": used_full, "at": _now_iso()}
        if iid:
            _save_summary(iid, entry)
        h.send_json({"id": iid, **entry})

    @api.route("POST", "/api/x/radar/save")
    def api_radar_save(h):
        b = h.read_json()
        iid = api.clean_str(b.get("id"), 64).strip()
        date_str = _clean_date(b.get("date"))
        if not iid:
            raise api.ApiError(400, "Article id is required.")

        saved_items = _load_saved()
        idx = next((i for i, x in enumerate(saved_items) if x.get("id") == iid), None)

        if idx is not None:
            saved_items.pop(idx)
            is_saved = False
        else:
            item = b.get("item") if isinstance(b.get("item"), dict) else None
            if not item:
                cache = _load_cache(date_str)
                item = next((x for x in cache["items"] if x.get("id") == iid), None)
            if not item:
                raise api.ApiError(404, "Article not found to bookmark.")
            saved_items.insert(0, {
                "id": iid,
                "title": api.clean_str(item.get("title"), 300),
                "url": api.clean_str(item.get("url"), 600),
                "source": api.clean_str(item.get("source"), 80),
                "topic": api.clean_str(item.get("topic") or item.get("category") or "General", 30),
                "published": str(item.get("published") or _now_iso()),
                "snippet": api.clean_str(item.get("snippet"), 400),
                "saved": True,
                "saved_at": _now_iso(),
            })
            is_saved = True

        _write_saved(saved_items)
        saved_ids = sorted(x.get("id") for x in saved_items if x.get("id"))
        h.send_json({"id": iid, "saved": is_saved, "saved_ids": saved_ids, "saved_items": saved_items})

    @api.route("POST", "/api/x/radar/read")
    def api_radar_read(h):
        b = h.read_json()
        ids = b.get("ids") if isinstance(b.get("ids"), list) else ([b.get("id")] if b.get("id") else [])
        unread = bool(b.get("unread"))
        cur = _load_read_ids()
        cur_set = set(cur)
        for raw_id in ids:
            sid = api.clean_str(raw_id, 64).strip()
            if not sid:
                continue
            if unread:
                cur_set.discard(sid)
            elif sid not in cur_set:
                cur.append(sid)
                cur_set.add(sid)
        if unread:
            cur = [x for x in cur if x in cur_set]
        _write_read_ids(cur)
        h.send_json({"read_ids": cur})

    @api.route("POST", "/api/x/radar/prefs")
    def api_radar_prefs(h):
        b = h.read_json()
        h.send_json({"prefs": _save_prefs(b if isinstance(b, dict) else {})})

    @api.route("GET", "/api/x/radar/sources")
    def api_radar_sources_get(h):
        h.send_json({
            "sources": _load_sources(),
            "packs": [{"id": p["id"], "name": p["name"], "description": p["description"], "count": len(p["sources"])} for p in STARTER_PACKS],
        })

    @api.route("POST", "/api/x/radar/sources")
    def api_radar_sources_set(h):
        b = h.read_json()

        # Apply a starter pack (append or replace)
        pack_id = str(b.get("pack") or "").strip().lower()
        if pack_id:
            pack = next((p for p in STARTER_PACKS if p["id"] == pack_id), None)
            if not pack:
                raise api.ApiError(404, "Starter pack not found.")
            existing = [] if b.get("replace") else _load_sources()
            seen_urls = {_normalize_url(x.get("url")) for x in existing}
            seen_ids = {x.get("id") for x in existing}
            merged = list(existing)
            for s in pack["sources"]:
                if _normalize_url(s["url"]) in seen_urls:
                    continue
                item = dict(s)
                base_id = item["id"]
                n = 2
                while item["id"] in seen_ids:
                    item["id"] = f"{base_id}-{n}"
                    n += 1
                seen_ids.add(item["id"])
                seen_urls.add(_normalize_url(item["url"]))
                merged.append(item)
            _save_sources(merged)
            return h.send_json({"sources": merged})

        raw_list = b.get("sources")
        if not isinstance(raw_list, list):
            raise api.ApiError(400, "Expected a 'sources' list.")

        cleaned = []
        seen = set()
        for idx, entry in enumerate(raw_list[:60]):
            item = _clean_source_entry(entry, idx)
            if not item:
                continue
            base_id = item["id"]
            n = 2
            while item["id"] in seen:
                item["id"] = f"{base_id}-{n}"
                n += 1
            seen.add(item["id"])
            cleaned.append(item)

        _save_sources(cleaned)
        h.send_json({"sources": cleaned})

    @api.route("POST", "/api/x/radar/discover")
    def api_radar_discover(h):
        b = h.read_json()
        res = _discover_feed(b.get("input") or b.get("url"))
        h.send_json({"feed": res})

    @api.route("GET", "/api/x/radar/opml")
    def api_radar_opml_export(h):
        xml_str = _export_opml(_load_sources())
        h.send_bytes(200, xml_str.encode("utf-8"), "application/xml; charset=utf-8", {"X-Filename": "radar-feeds.opml"})

    @api.route("POST", "/api/x/radar/opml")
    def api_radar_opml_import(h):
        b = h.read_json()
        xml_text = str(b.get("xml") or "").strip()
        if not xml_text:
            raise api.ApiError(400, "Empty OPML file.")
        try:
            incoming = _parse_opml(xml_text)
        except ET.ParseError:
            raise api.ApiError(400, "Invalid OPML/XML file.")
        if not incoming:
            raise api.ApiError(400, "No feed URLs found in that OPML file.")
        existing = _load_sources()
        seen_urls = {_normalize_url(x.get("url")) for x in existing}
        seen_ids = {x.get("id") for x in existing}
        added = 0
        for idx, raw in enumerate(incoming):
            item = _clean_source_entry(raw, len(existing) + idx)
            if not item or _normalize_url(item["url"]) in seen_urls:
                continue
            base_id = item["id"]
            n = 2
            while item["id"] in seen_ids:
                item["id"] = f"{base_id}-{n}"
                n += 1
            seen_ids.add(item["id"])
            seen_urls.add(_normalize_url(item["url"]))
            existing.append(item)
            added += 1
        _save_sources(existing[:60])
        h.send_json({"sources": existing[:60], "added": added})

    def _format_radar_doc(kind, b):
        date_str = _clean_date(b.get("date"))
        if kind == "digest":
            dig = _load_digest(date_str)
            if not dig or not (dig.get("markdown") or "").strip():
                raise api.ApiError(404, "No daily briefing for this date yet.")
            title = f"Radar Briefing {date_str}"
            meta = f"Generated: {dig.get('generated_at') or date_str}"
            if dig.get("model"):
                meta += f" · Model: {dig['model']}"
            body = f"# {title}\n\n{meta}\n\n{dig['markdown'].strip()}\n"
            return f"radar-briefing-{date_str}.md", title, body, False

        iid = api.clean_str(b.get("id"), 64).strip()
        item = b.get("item") if isinstance(b.get("item"), dict) else None
        if not item and iid:
            cache = _load_cache(date_str)
            item = next((x for x in cache["items"] if x.get("id") == iid), None)
            if not item:
                item = next((x for x in _load_saved() if x.get("id") == iid), None)
        if not item:
            raise api.ApiError(404, "Article not found.")
        title = api.clean_str(item.get("title"), 240).strip() or "Radar Article"
        url = api.clean_str(item.get("url"), 600).strip()
        source = api.clean_str(item.get("source"), 80).strip() or "Feed"
        topic = api.clean_str(item.get("topic") or item.get("category") or "General", 40).strip()
        pub = str(item.get("published") or "")
        snippet = api.clean_str(item.get("snippet"), 1200).strip()
        sum_entry = _load_summaries().get(iid) if iid else None

        article_text = ""
        used_full = False
        if b.get("fetch_full", True) and url and hasattr(api, "read_url_text"):
            try:
                fetched = api.read_url_text(url)
                txt = (fetched or {}).get("text") or ""
                if len(txt) > 180:
                    article_text = txt[:25000]
                    used_full = True
            except Exception:
                pass

        parts = [f"# {title}\n"]
        meta_bits = [f"Source: {source}", f"Topic: {topic}"]
        if pub:
            meta_bits.append(f"Published: {pub}")
        parts.append(" · ".join(meta_bits) + "\n")
        if url:
            parts.append(f"URL: {url}\n")
        if isinstance(sum_entry, dict) and (sum_entry.get("summary") or "").strip():
            parts.append("## Summary\n\n" + sum_entry["summary"].strip() + "\n")
        if article_text:
            parts.append("## Article\n\n" + article_text + "\n")
        elif snippet:
            parts.append("## Excerpt\n\n" + snippet + "\n")

        slug = re.sub(r"[^\w.\- ()]+", "_", title).strip(" ._")[:64] or "radar-article"
        return f"{slug}.md", title, "\n".join(parts), used_full

    @api.route("POST", "/api/x/radar/to-project")
    def api_radar_to_project(h):
        b = h.read_json()
        if not hasattr(api, "project_ingest"):
            raise api.ApiError(409, "Projects is not available.")
        kind = "digest" if b.get("kind") == "digest" else "item"
        filename, _title, body, used_full = _format_radar_doc(kind, b)
        folder_id = api.clean_str(b.get("folder_id"), 40).strip()
        new_project = api.clean_str(b.get("new_project"), 60).strip()
        created_folder = None
        if new_project and not folder_id:
            folder_id = api.new_id()
            style_obj = {"emoji": "📡", "color": None}
            api.db().execute(
                "INSERT INTO folders(id,user_id,name,collapsed,created,style) VALUES(?,?,?,?,?,?)",
                (folder_id, h.user["id"], new_project, 0, api.now(), json.dumps(style_obj)),
            )
            folder_name = new_project
            created_folder = {"id": folder_id, "name": new_project, "collapsed": False, "color": None, "emoji": "📡"}
        else:
            row = api.db().execute("SELECT id, name FROM folders WHERE id=? AND user_id=?", (folder_id, h.user["id"])).fetchone()
            if not row:
                raise api.ApiError(404, "That project does not exist.")
            folder_name = row["name"]
        res = api.project_ingest(folder_id, filename, body)
        h.send_json({
            "ok": True,
            "folder_id": folder_id,
            "folder_name": folder_name,
            "created_folder": created_folder,
            "file": res["name"],
            "chars": res["chars"],
            "full_article": used_full,
        })

    @api.route("POST", "/api/x/radar/to-notebook")
    def api_radar_to_notebook(h):
        b = h.read_json()
        ef = sys.modules.get("extra_folio")
        if ef is None or not hasattr(ef, "add_chapter_to_book"):
            raise api.ApiError(409, "Notebooks (Folio) is not installed.")
        kind = "digest" if b.get("kind") == "digest" else "item"
        _filename, title, body, used_full = _format_radar_doc(kind, b)
        book_id = api.clean_str(b.get("book_id"), 40).strip()
        new_notebook = api.clean_str(b.get("new_notebook"), 120).strip()
        if not book_id and not new_notebook:
            new_notebook = "Radar Notes"
        bid, btitle, cid = ef.add_chapter_to_book(
            h.user["id"], book_id, title, body, new_title=new_notebook or None,
        )
        h.send_json({
            "ok": True,
            "book_id": bid,
            "book_title": btitle,
            "chapter_id": cid,
            "chapter_title": title,
            "full_article": used_full,
        })
