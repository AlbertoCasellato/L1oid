# L1øıd

A **lightweight, private, zero-dependency** local web UI for [Ollama](https://ollama.com). It stays simple, runs smoothly on modest hardware, and gives you full control to change or expand it however you like.

![L1øıd Overview](web/guide/slide-overview.png)

|                                                                                              |                                                                                                       |                                                                                                        |
| :------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------: |
| [![Lightweight by design](web/guide/slide-lightweight.png)](web/guide/slide-lightweight.png) | [![Built-in tool calling and expandable tools](web/guide/slide-tools.png)](web/guide/slide-tools.png) | [![Open codebase you can reshape with AI](web/guide/slide-hackable.png)](web/guide/slide-hackable.png) |
|                                       **Lightweight**                                        |                                        **Tools & extensions**                                         |                                          **Editable with AI**                                          |

## What L1øıd offers

- **Cross-platform with zero dependencies:** Pure Python standard library (`l1oid/`) and vanilla ES modules (`web/`). No Docker, no `pip install`, no Node build step, and no telemetry. Everything stays inside a single local `./data/` folder on **Linux, macOS, and Windows**.
- **Super lightweight:** Fast startup and low memory usage, designed to run comfortably even on older or modest laptops.
- **Clean daily workspace:** Switch between **Fast, Deep, and Cloud** modes, or pick any local Ollama model or custom assistant. Organize context with **Projects** (shared instructions and local RAG with `[1]` citations), manage models in **Models**, and test replies side by side with **Compare**.
- **Three built-in tools:**
  - **Today:** A calm daily task list, later backlog, notes, and `/remind` alerts.
  - **Radar:** A lightweight RSS/Atom feed reader with auto-discovery, OPML import/export, deep summaries, and AI daily briefings.
  - **Privacy Shield:** Redacts sensitive details (emails, API keys, phone numbers, IBANs, tax IDs, paths, and custom terms) locally before optional cloud requests, then restores them in the reply.
- **Built-in tool calling:** Ships with simple local tools inside chat (`calculate`, `current_time`, and `read_url`), ready to be expanded with your own.
- **Use it from your smartphone:** Start with `--lan` to open L1øıd from your phone or another computer on your local network, protected with password accounts, optional self-signed HTTPS, and scheduled encrypted backups.
- **Optional tools:** Ready-made optional extensions are included for extra workflows such as reading, audio and voice, documents, research, and notes. Install only what you need to keep the core minimal.
- **20 curated themes:** 10 dark and 10 light themes (with **L1øıd Dark** and **L1øıd Light** as defaults), plus a 3-color custom theme builder.

## Expand it or make it your own

L1øıd is built so you are never stuck with someone else's design:

- **Create your own tools (`.l1oid-tool`):** Every extension is a single JSON file, with no zip archives or complex SDK. Describe the tool you want, paste [`web/guide/tool-brief.md`](web/guide/tool-brief.md) into any AI model, and import the generated file.
- **Edit the whole app with AI:** Because the codebase is small, readable, and has no build step, anyone can open this project folder in an AI coding assistant to fix bugs, tweak the interface, or add new features. Edit a file, refresh the browser, and you are done.

## Quick Start

Requires **Python 3.8+** and [Ollama](https://ollama.com) (local or reachable on your network).

```sh
git clone https://github.com/AlbertoCasellato/L1oid.git
cd L1oid
```

**Linux / macOS**
```sh
python3 server.py
# or: ./start.sh
```

**Windows**
```bat
python server.py
:: or double-click start.bat
```

Your browser opens automatically at `http://localhost:4747`.

```sh
python3 server.py --lan          # Reachable from your phone or other devices on your network
python3 server.py --port 8080    # Custom port (or set L1OID_PORT)
python3 server.py --no-browser   # Do not auto-open the browser
python3 server.py --help         # All options
```

## Installing Optional Tools

Optional tools live in `community-tools/` as single-file `.l1oid-tool` bundles:

- **Pure JS/CSS tools:** Install directly from **Settings → Workspace → Tools & extensions**.
- **Tools with a Python backend** (or copy any `.l1oid-tool` file into `data/tools/` and restart L1øıd):
  ```sh
  # Linux / macOS
  python3 cli.py install community-tools/<name>.l1oid-tool

  # Windows
  python cli.py install community-tools/<name>.l1oid-tool
  ```

## Project Layout

```text
server.py           Slim entry point
l1oid/              Zero-dependency Python stdlib package
web/                Vanilla ES modules (no build step), guide, and images
extras/             Built-in sections and default tools (projects, compare, today, radar, shield)
community-tools/    Optional .l1oid-tool bundles and registry.json
themes/             18 theme JSON files (+ built-in l1oid-dark and l1oid-light)
starter-models/     Starter assistant presets
tests/              End-to-end test suite (FakeOllama, zero external deps)
```

## Running Tests

```sh
python3 -m unittest discover -s tests -v
```

## License

[MIT](LICENSE). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for bundled fonts, KaTeX, and dataset attributions.
