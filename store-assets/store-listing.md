# Curiosity — Chrome Web Store listing copy

Paste-ready text for every field in the developer dashboard.

## Basics

| Field | Value |
|---|---|
| **Name** | Curiosity |
| **Short description** (132 chars max) | Highlight any page or image, ask AI about it, and save the exchange to Obsidian as linked knowledge-graph notes. |
| **Category** | Productivity → Workflow & Planning |
| **Language** | English |

## Detailed description

```
Curiosity turns reading into research. Highlight anything on any page — or right-click any image — and a small ✦ button appears. Ask your AI model about it right there, then save the highlight, source link, and full conversation to your Obsidian vault as a beautifully structured note.

WHY PEOPLE USE IT
• Ask while you read — no tab-switching, no copy-paste. The highlight, page title, and URL are preloaded as context.
• Answers stream in live, with markdown formatting and a copy button.
• Works on images too: charts, diagrams, and screenshots. Your vision-capable model actually sees them.
• Every save becomes a permanent, linked note: the quote, the source, your Q&A, and topics as real [[wikilinks]].
• Topic hub notes are created automatically, so Obsidian's graph view clusters your research — everything you've saved about a subject grows into one visible cluster.
• Revisit a page you've highlighted before and a badge offers to jump you back to each passage.
• Find anything again from the toolbar popup: search your highlights, questions, topics, and sources.

BRING YOUR OWN AI — OR RUN IT FULLY LOCAL
Choose Claude (Anthropic), OpenAI, or Ollama for a 100% local, private setup. You use your own API key; there is no account, no subscription, and no middleman server.

LOCAL-FIRST BY DESIGN
Your notes live in your Obsidian vault on your machine. Your API keys stay in Chrome's local storage. The only network traffic is the direct call to the AI provider you chose. No analytics, no tracking, no developer servers.

REQUIREMENTS
• Obsidian with the free "Local REST API" community plugin (setup takes ~2 minutes; guided in settings)
• An Anthropic or OpenAI API key, or a local Ollama install

Built for researchers, analysts, students, and anyone who reads seriously and wants their reading to compound into a knowledge base.
```

## Single purpose statement (review form)

```
Curiosity has one purpose: let the user highlight content on a web page, ask an AI model about it, and save the highlight and conversation as a note to their local Obsidian vault.
```

## Permission justifications (review form)

**storage** — Stores the user's own API keys, provider settings, and a local cache of recent saves that powers the popup search and the "past highlights on this page" badge. Nothing is transmitted to the developer.

**contextMenus** — Adds a single right-click menu item on images: "✦ Ask Curiosity about this image."

**activeTab** — Supports interaction with the page the user is actively using the extension on.

**Host permission `<all_urls>` + content script on all sites** — The core feature is highlighting text on ANY page the user reads, which requires the selection button and chat panel to be injectable everywhere. `<all_urls>` host access is additionally required so the background worker can fetch an image the user explicitly right-clicks (images are commonly served from CDNs on other origins). Page content is only ever read when the user actively selects text or invokes the image menu — never in the background.

**Host permissions for api.anthropic.com / api.openai.com / localhost** — Direct calls to the AI provider the user configured with their own key, and to the Obsidian Local REST API plugin on 127.0.0.1 to write notes.

**Remote code** — None. All code is packaged in the extension; no external scripts are loaded or evaluated.

## Privacy tab (data usage certification)

- **Website content**: YES, collected — the text/image the user explicitly highlights is sent to the AI provider the user configured, solely to answer their question. Not collected by the developer.
- **Authentication information**: YES, handled — the user's own API keys, stored locally in `chrome.storage.local`, transmitted only to the corresponding API to authenticate the user's own requests.
- Everything else (location, web history, user activity, personal communications, financial info, health info, personally identifiable info): **NO.**
- Certify: data is NOT sold; NOT used for purposes unrelated to the single purpose; NOT used for creditworthiness or lending.

## Assets checklist

| Asset | File | Requirement |
|---|---|---|
| Store icon | `icon512.png` (dashboard scales it) or `icons/icon128.png` | 128×128 required |
| Screenshot 1 | `screenshot-1-ask.png` | 1280×800 ✓ |
| Screenshot 2 | `screenshot-2-saved.png` | 1280×800 ✓ |
| Screenshot 3 | `screenshot-3-image.png` | 1280×800 ✓ |
| Screenshot 4 | `screenshot-4-settings.png` | 1280×800 ✓ |
| Small promo tile (optional) | `promo-tile-440x280.png` | 440×280 ✓ |
| Privacy policy URL | host `privacy-policy.html` (see SUBMISSION.md) | required |
