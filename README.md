# L1øıd

A calm, private, zero-dependency local web UI for [Ollama](https://ollama.com).

Pure Python standard library backend (`l1oid/`) + vanilla ES-module frontend (`web/`). No `pip install`, no Node build step, no telemetry — runs anywhere Python 3.8+ is installed (**Linux, macOS, Windows**).

![L1øıd Dark](web/guide/chat.webp)

## Highlights

- **Zero dependencies & cross-platform** — Runs directly with `python3 server.py` (or `python server.py` on Windows). Everything lives locally in `./data/`.
- **Clean workspace** — **Projects** (shared instructions + local RAG with `[1]` citations) and **Models** (custom reusable assistants, Ollama management, and side-by-side **Compare**) are always at hand.
- **L1øıd Modes** — Switch smoothly between **Fast · Deep · Cloud** routing, or pick any installed Ollama model or assistant directly.
- **Built-in default tools**:
  - **Today** — Daily task list, later backlog, quick notes, and `/remind` alerts.
  - **Radar** — Stdlib-only RSS/Atom feed reader with auto-discovery, OPML import/export, deep article summaries, and AI daily briefings.
  - **Privacy Shield** — Redacts emails, API keys, phone numbers, IBANs, tax IDs, paths, and custom terms locally before sending requests to cloud providers, then restores them automatically in the streamed reply.
- **14 optional Community Tools** — Single-file `.l1oid-tool` bundles inside `community-tools/` (`Notebooks`, `Books`, `Transcribe`, `Voice`, `Documents`, `Flows`, `Forge`, `Knobs`, `Lab`, `Focus Timer`, `Prompt Vault`, `Markdown Pad`, `Reel`, `Vinyl`).
- **20 curated themes** — **10 dark + 10 light**, with **L1øıd Dark** and **L1øıd Light** as the defaults, plus a 3-color custom theme builder.
- **LAN & backups** — Optional `--lan` mode with password-protected accounts, HTTPS self-signed certs, and scheduled encrypted account backups.

![L1øıd Light](web/guide/chat-light.webp)

## Quick Start

Requires **Python 3.8+** and [Ollama](https://ollama.com) (local or reachable on your network).

```sh
git clone https://github.com/AlbertoCasellato/L1oid.git
cd L1oid
```

### Linux / macOS
```sh
python3 server.py
# or: ./start.sh
```

### Windows
```bat
python server.py
:: or double-click start.bat
```

Your browser opens automatically at `http://localhost:4747`.

### Common Flags
```sh
python3 server.py --lan            # Reachable from phones/PCs on your network (password accounts only)
python3 server.py --port 8080      # Custom port (or set L1OID_PORT)
python3 server.py --no-browser     # Do not auto-open the browser
python3 server.py --help           # All options
```

## Installing Community Tools

L1øıd keeps its core minimal. Optional cross-platform tools live in `community-tools/` as single-file JSON `.l1oid-tool` bundles:

- **Pure JS/CSS tools** (`Focus Timer`, `Prompt Vault`, `Markdown Pad`): install directly from **Settings → Workspace → Tools & extensions**.
- **Tools with a Python backend** (`Notebooks`, `Books`, `Transcribe`, `Voice`, `Documents`, `Flows`, `Forge`, `Knobs`, `Lab`, `Reel`, `Vinyl`):
  ```sh
  # Linux / macOS
  python3 cli.py install community-tools/<name>.l1oid-tool

  # Windows
  python cli.py install community-tools/<name>.l1oid-tool
  ```
  You can also drop any `.l1oid-tool` file into `data/tools/` and restart L1øıd.

## Architecture

```text
server.py           Slim entry point
l1oid/              Zero-dependency Python stdlib package
  config.py         Constants, CalVer version, OS helpers, route registry
  db.py             SQLite schema (l1oid.db), auth hashing, file storage & GC
  ollama.py         Ollama HTTP client, pooling, capabilities, warm-up
  cloud.py          Optional cloud providers & encrypted vault storage
  personas.py       Assistants, message formatting, prompt composition
  http.py           HTTP/1.1 handler, static server, themes, PDF, SSRF-safe reader
  extras.py         Built-in extras loader & .l1oid-tool bundle manager
  chat.py           Streaming generation, auto-router, local tools, export/import
  routes.py         Core REST API routes
  runtime.py        TLS helper, LAN binding, CLI startup
web/                Vanilla ES-module frontend + curated guide & screenshots
extras/             Built-in sections & default tools (projects, compare, today, radar, shield)
community-tools/    14 optional cross-platform .l1oid-tool bundles + registry.json
themes/             18 theme JSON files (+ built-in l1oid-dark & l1oid-light)
starter-models/     7 starter assistant presets
tests/              End-to-end & unit test suite (FakeOllama, zero external deps)
```

## Running Tests

```sh
python3 -m unittest discover -s tests -v
```

## License

[MIT](LICENSE) — see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for bundled fonts, KaTeX, and dataset attributions.
