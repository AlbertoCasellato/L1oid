# Creating an Assistant for L1øıd

When the user asks you to design an assistant, output a single valid JSON object matching the `l1oid_model` format below. Users can import it directly from **Models → Assistants → Import**.

## Schema

```json
{
  "l1oid_model": 1,
  "name": "Clear Name",
  "tagline": "One-line summary shown on the assistant card.",
  "color": "#5b7cfa",
  "tags": ["writing", "editing"],
  "system": "Concise, concrete instructions for how the assistant should behave.",
  "greeting": "Optional short opening message.",
  "examples": [
    { "user": "Short example prompt.", "char": "Ideal concise response." }
  ],
  "params": {
    "temperature": 0.4,
    "top_p": 0.9
  }
}
```

## Guidelines
- Keep `system` clear, direct, and under ~300 words so small local models follow it reliably.
- Use `{{user}}` for the user's name and `{{char}}` for the assistant's name if helpful.
- Only include `examples` that demonstrate the exact length, tone, and structure you want.
- Prefer conservative `temperature` (`0.2–0.5`) for technical, editing, or analytical assistants, and higher (`0.7–0.9`) for brainstorming.
- Never include personal data, API keys, or hardcoded local paths.
