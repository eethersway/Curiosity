# Contributing to Curiosity

Thanks for your interest! Curiosity is a deliberately small, dependency-free
Chrome extension — plain JavaScript, no build step, no framework. Please keep
it that way in PRs unless there's a very strong reason not to.

## Getting a dev environment running

1. Clone the repo.
2. Open Chrome → `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the repo folder.
3. Follow the setup in [README.md](README.md#setup) (LLM provider + Obsidian Local REST API).
4. After editing code: click ↻ on the extension card, then **refresh any tab** you're testing on (already-open tabs keep the old content script — the extension will tell you this if you forget).

Tip: for cheap, keyless testing, use the **Ollama** provider — or point the
Ollama URL at any local mock that speaks `POST /api/chat` NDJSON.

## Code layout

| File | What it is |
|---|---|
| `manifest.json` | MV3 manifest |
| `background.js` | Service worker: LLM calls (streaming SSE/NDJSON), topic extraction, image fetch/encode, Obsidian REST writes, context menu |
| `content.js` | Content script: selection button, shadow-DOM chat panel, markdown renderer, revisit badge, jump-to-highlight |
| `popup.html` / `popup.js` | Toolbar popup: search across saved highlights |
| `options.html` / `options.js` | Settings page |

## Ground rules

- **No remote code.** Everything ships in the package (Chrome Web Store requirement).
- **No innerHTML with untrusted content.** Model output is rendered through the safe DOM-building markdown renderer in `content.js` — extend that; never shortcut it.
- **Local-first is the product.** PRs that add telemetry, accounts, or developer-run servers won't be merged.
- All UI in the content script must stay inside the closed shadow root, and keyboard/pointer events must not leak to the host page (see the event containment in `openPanel`).

## Testing

There's no committed test harness yet (the extension was validated with a
CDP-based end-to-end rig driving the real extension in headless Chromium
against mock Ollama/Obsidian servers). A good first contribution would be
committing such a rig under `test/`. Until then: manually verify the flows
you touched — text ask/stream/stop/save, image ask/save, revisit badge,
popup search — and note what you tested in the PR description.

## PRs

Keep them focused. One feature or fix per PR, with a before/after description
and a screenshot or GIF for anything visual. Bump the version in
`manifest.json` only when asked — releases are cut by the maintainer.
