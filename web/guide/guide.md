## Chatting

Start a conversation from **New chat** in the sidebar. Pick any local Ollama model, a custom Assistant, or a configured cloud provider — or choose **L1øıd Mode** (**Fast · Deep · Cloud**) to route each prompt automatically.

@@shot chat.webp | Chat view in L1øıd Dark with clean markdown rendering and sidebar navigation

Useful shortcuts inside the composer:
- **Files & images**: attach text, code, Markdown, PDFs, or images directly (or pick from your local `files/` folder).
- **Slash commands**: type `/` to open quick commands such as `/todo`, `/remind 18:00 review notes`, and `/clear`.
- **Reasoning & Zen**: toggle thinking mode for reasoning models, or press `Alt+Z` for distraction-free Zen mode.
- **Live search**: press `Ctrl+K` anywhere to jump between chats, projects, models, and Radar articles.

@@shot chat-light.webp | L1øıd Light theme — switch between 10 dark and 10 light themes at any time

## Projects

**Projects** sit permanently at the top of the sidebar. Group related chats under one roof with shared system instructions and local files. When you ask a question inside a project, L1øıd retrieves the most relevant passages locally and attaches numbered `[1]` citations so every answer stays grounded.

@@shot projects.webp | Projects workspace with shared instructions, local files, and linked chats

You can also target a single file by typing `@` followed by part of its name in the message box.

## Models

**Models** brings together your custom **Assistants**, your installed **Ollama** models, and **Compare** (side-by-side or blind testing with Elo scores).

@@shot models.webp | Models view showing reusable custom Assistants and installed Ollama models

- Create reusable assistants with a custom system prompt, optional opening message, few-shot examples, and generation parameters (`temperature`, `top_p`, `num_ctx`).
- Import starter assistants from `starter-models/` or export/share any assistant as a single `.json` file.
- Pull, inspect, benchmark, or remove Ollama models directly from the **Ollama** tab.

## Today

**Today** is a calm daily task list with a separate *Later* backlog, a scratchpad for notes, and timed reminders.

@@shot today.webp | Today view with daily tasks, later backlog, and quick notes

Add tasks or reminders from any chat with `/todo` and `/remind` (for example `/remind in 20 min stretch` or `/remind tomorrow 9:00 send update`). Reminders trigger in-app notices and desktop notifications when supported on your OS.

## Radar

**Radar** is a calm, stdlib-only RSS/Atom feed reader with auto-discovery, OPML import/export, saved reading list, deep article summaries, and AI-generated daily briefings.

@@shot radar.webp | Radar daily feed reader with source filters and AI daily briefing

- Add any website URL, Reddit feed, arXiv feed, or starter pack in **Sources**.
- Save standout stories directly to a **Project**, **Today**, or (if installed) a **Notebooks** study book.
- Generate a concise briefing across all your sources with one click.

## Privacy Shield

**Privacy Shield** protects your privacy when you use remote cloud models. Before a request leaves your computer, sensitive data (emails, phone numbers, API keys, IBANs, tax IDs, IP addresses, paths, and custom terms) is replaced locally with clean placeholders like `[EMAIL_1]` and restored seamlessly as the reply streams back.

@@shot shield.webp | Privacy Shield sandbox showing local redaction before anything reaches a cloud model

Use the built-in sandbox to test your rules offline with zero API calls.

## Community Tools

L1øıd keeps its core minimal and ships **14 optional cross-platform tools** inside `community-tools/` as single-file `.l1oid-tool` bundles:

- **Research & Writing**: `Notebooks` (`folio`), `Documents` (`docs`), `Books` (`books`), `Markdown Pad` (`scratchpad`), `Prompt Vault` (`snippets`)
- **Models & ML**: `Forge` (`forge`), `Knobs` (`knobs`), `Lab` (`lab`), `Flows` (`flows`)
- **Audio & Media**: `Voice` (`voice`), `Transcribe` (`transcribe`), `Reel` (`reel`), `Vinyl` (`vinyl`)
- **Focus**: `Focus Timer` (`pomodoro`)

Pure JS/CSS tools can be installed right from **Settings → Workspace → Tools & extensions**. Tools that include a Python backend (`server.py`) can be installed locally via:

```sh
# Linux / macOS
python3 cli.py install community-tools/<name>.l1oid-tool

# Windows
python cli.py install community-tools/<name>.l1oid-tool
```

Or drop any `.l1oid-tool` file into `data/tools/` and restart L1øıd.

## Themes & Settings

L1øıd ships with **10 dark** and **10 light** curated themes, with **L1øıd Dark** and **L1øıd Light** as the defaults.

- Create custom themes in **Settings → Look** from just three colors, or drop JSON files into `themes/`.
- Use **Spaces** to switch tool layouts and themes within the same account.
- Connect optional **Cloud models** (protected by Privacy Shield), configure **CPU threads**, and schedule encrypted **Backups**.
- All data stays inside `data/` next to `server.py`. Delete `data/` or run **Erase everything** to reset cleanly.
