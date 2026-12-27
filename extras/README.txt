Built-in sections and default tools for L1øıd.

  projects/   Projects (fixed): folders of chats with shared instructions and local RAG file citations.
  compare/    Compare (fixed tab in Models): send the same prompt to several models side by side or blind.
  today/      Today: daily task list, later items, notes, and reminders.
  radar/      Radar: calm daily feed reader with auto-discovery, OPML, deep summaries, and AI briefings.
  shield/     Privacy Shield: redact sensitive data locally before sending to cloud models, then restore it.

Optional cross-platform tools live in ../community-tools/ as single-file `.l1oid-tool` bundles:
  - Pure JS/CSS tools can be installed directly from Settings > Workspace > Tools & extensions.
  - Tools with Python backends can be installed via:
      python3 cli.py install community-tools/<name>.l1oid-tool
    (or `python cli.py install community-tools/<name>.l1oid-tool` on Windows)
    or by copying the `.l1oid-tool` file into `data/tools/` and restarting L1øıd.
