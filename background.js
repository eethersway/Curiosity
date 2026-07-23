// Curiosity — background service worker
// Handles: LLM chat calls (Anthropic / OpenAI / Ollama) with streaming,
// topic extraction, and writing notes to Obsidian via the Local REST API
// community plugin.

const DEFAULTS = {
  provider: "anthropic",
  anthropicKey: "",
  anthropicModel: "claude-sonnet-4-5",
  openaiKey: "",
  openaiModel: "gpt-4o",
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "llama3.1",
  obsidianUrl: "http://127.0.0.1:27123",
  obsidianKey: "",
  vaultFolder: "Highlights",
  createTopicStubs: true
};

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

// ---------------------------------------------------------------------------
// LLM providers
// ---------------------------------------------------------------------------

function systemPrompt(ctx) {
  if (ctx.imageSrc || ctx.image) {
    return [
      "You are a research assistant embedded in a browser extension. The user has",
      "selected an image on a web page (attached to their first message) and wants",
      "to understand it more deeply — what it shows, its context and background,",
      "any data, mechanisms, or claims it depicts, and connections to adjacent",
      "topics. Be substantive and precise. Prefer concrete facts, numbers, and",
      "named entities over generalities. If the image is a chart or diagram,",
      "read its actual values and structure carefully.",
      "",
      `Page title: ${ctx.title}`,
      `Page URL: ${ctx.url}`,
      `Image URL: ${ctx.imageSrc || "(inline)"}`,
      ctx.highlight ? `Image alt/context text: ${ctx.highlight}` : ""
    ].join("\n");
  }
  return [
    "You are a research assistant embedded in a browser extension. The user has",
    "highlighted a passage on a web page and wants to understand it more deeply —",
    "context, background, mechanisms, market implications, and connections to",
    "adjacent topics. Be substantive and precise. Prefer concrete facts, numbers,",
    "and named entities over generalities. If the user's question goes beyond the",
    "highlight, use the highlight as the anchor and expand outward.",
    "",
    `Page title: ${ctx.title}`,
    `Page URL: ${ctx.url}`,
    "",
    "Highlighted passage:",
    '"""',
    ctx.highlight,
    '"""'
  ].join("\n");
}

// Attach the selected image (if any) to the first user message, in each
// provider's own format. Text-only chats pass through unchanged.
function anthropicMessages(ctx, messages) {
  let attached = false;
  return messages.map(m => {
    if (!attached && m.role === "user" && ctx.image && ctx.image.b64) {
      attached = true;
      return {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: ctx.image.mime, data: ctx.image.b64 } },
          { type: "text", text: m.content }
        ]
      };
    }
    return { role: m.role, content: m.content };
  });
}

function openaiMessages(ctx, messages) {
  let attached = false;
  return messages.map(m => {
    if (!attached && m.role === "user" && ctx.image && ctx.image.b64) {
      attached = true;
      return {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: `data:${ctx.image.mime};base64,${ctx.image.b64}` } },
          { type: "text", text: m.content }
        ]
      };
    }
    return { role: m.role, content: m.content };
  });
}

function ollamaMessages(ctx, messages) {
  let attached = false;
  return messages.map(m => {
    if (!attached && m.role === "user" && ctx.image && ctx.image.b64) {
      attached = true;
      return { role: "user", content: m.content, images: [ctx.image.b64] };
    }
    return { role: m.role, content: m.content };
  });
}

async function callAnthropic(settings, sys, messages, ctx) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": settings.anthropicKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: settings.anthropicModel,
      max_tokens: 2048,
      system: sys,
      messages: anthropicMessages(ctx || {}, messages)
    })
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return data.content.map(b => b.text || "").join("");
}

async function callOpenAI(settings, sys, messages, ctx) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${settings.openaiKey}`
    },
    body: JSON.stringify({
      model: settings.openaiModel,
      messages: [{ role: "system", content: sys }, ...openaiMessages(ctx || {}, messages)]
    })
  });
  if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return data.choices[0].message.content;
}

async function callOllama(settings, sys, messages, ctx) {
  const base = settings.ollamaUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: settings.ollamaModel,
      stream: false,
      messages: [{ role: "system", content: sys }, ...ollamaMessages(ctx || {}, messages)]
    })
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return data.message.content;
}

async function chat(ctx, messages) {
  const settings = await getSettings();
  const sys = systemPrompt(ctx);
  switch (settings.provider) {
    case "anthropic":
      if (!settings.anthropicKey) throw new Error("No Anthropic API key set. Open extension settings.");
      return { text: await callAnthropic(settings, sys, messages, ctx), model: settings.anthropicModel };
    case "openai":
      if (!settings.openaiKey) throw new Error("No OpenAI API key set. Open extension settings.");
      return { text: await callOpenAI(settings, sys, messages, ctx), model: settings.openaiModel };
    case "ollama":
      return { text: await callOllama(settings, sys, messages, ctx), model: settings.ollamaModel };
    default:
      throw new Error(`Unknown provider: ${settings.provider}`);
  }
}

// ---------------------------------------------------------------------------
// Streaming chat (used by the panel via a long-lived port)
// ---------------------------------------------------------------------------

// Read a fetch Response body line by line, calling onLine for each full line.
async function readLines(res, onLine) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop(); // keep the trailing partial line
    for (const line of lines) onLine(line);
  }
  if (buf.trim()) onLine(buf);
}

// Server-Sent Events: extract the payload of each `data:` line.
async function readSSE(res, onData) {
  await readLines(res, line => {
    const t = line.trim();
    if (t.startsWith("data:")) onData(t.slice(5).trim());
  });
}

async function streamAnthropic(settings, sys, messages, onDelta, signal, ctx) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": settings.anthropicKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: settings.anthropicModel,
      max_tokens: 2048,
      stream: true,
      system: sys,
      messages: anthropicMessages(ctx || {}, messages)
    })
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let streamError = null;
  await readSSE(res, data => {
    if (!data || data === "[DONE]") return;
    try {
      const ev = JSON.parse(data);
      if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta.text === "string") {
        onDelta(ev.delta.text);
      } else if (ev.type === "error") {
        streamError = (ev.error && ev.error.message) || "Stream error";
      }
    } catch (e) {
      /* ignore non-JSON keepalives */
    }
  });
  if (streamError) throw new Error(`Anthropic: ${streamError}`);
}

async function streamOpenAI(settings, sys, messages, onDelta, signal, ctx) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${settings.openaiKey}`
    },
    body: JSON.stringify({
      model: settings.openaiModel,
      stream: true,
      messages: [{ role: "system", content: sys }, ...openaiMessages(ctx || {}, messages)]
    })
  });
  if (!res.ok) throw new Error(`OpenAI API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await readSSE(res, data => {
    if (!data || data === "[DONE]") return;
    try {
      const ev = JSON.parse(data);
      const delta = ev.choices && ev.choices[0] && ev.choices[0].delta;
      if (delta && typeof delta.content === "string") onDelta(delta.content);
    } catch (e) {
      /* ignore */
    }
  });
}

async function streamOllama(settings, sys, messages, onDelta, signal, ctx) {
  const base = settings.ollamaUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: settings.ollamaModel,
      stream: true,
      messages: [{ role: "system", content: sys }, ...ollamaMessages(ctx || {}, messages)]
    })
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let streamError = null;
  await readLines(res, line => {
    const t = line.trim();
    if (!t) return;
    try {
      const ev = JSON.parse(t);
      if (ev.error) streamError = ev.error;
      else if (ev.message && typeof ev.message.content === "string") onDelta(ev.message.content);
    } catch (e) {
      /* ignore */
    }
  });
  if (streamError) throw new Error(`Ollama: ${streamError}`);
}

async function chatStream(ctx, messages, onDelta, signal) {
  const settings = await getSettings();
  const sys = systemPrompt(ctx);
  switch (settings.provider) {
    case "anthropic":
      if (!settings.anthropicKey) throw new Error("No Anthropic API key set. Open extension settings.");
      await streamAnthropic(settings, sys, messages, onDelta, signal, ctx);
      return settings.anthropicModel;
    case "openai":
      if (!settings.openaiKey) throw new Error("No OpenAI API key set. Open extension settings.");
      await streamOpenAI(settings, sys, messages, onDelta, signal, ctx);
      return settings.openaiModel;
    case "ollama":
      await streamOllama(settings, sys, messages, onDelta, signal, ctx);
      return settings.ollamaModel;
    default:
      throw new Error(`Unknown provider: ${settings.provider}`);
  }
}

// Long-lived port per chat turn: content script connects, sends {ctx, messages},
// and receives {type:"delta"|"done"|"error"} messages. Disconnect aborts the fetch.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "hs-chat") return;
  const controller = new AbortController();
  let disconnected = false;
  const post = msg => {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch (e) {
      disconnected = true;
      controller.abort();
    }
  };
  port.onDisconnect.addListener(() => {
    disconnected = true;
    controller.abort();
  });
  port.onMessage.addListener(async msg => {
    try {
      const model = await chatStream(
        msg.ctx,
        msg.messages,
        text => post({ type: "delta", text }),
        controller.signal
      );
      post({ type: "done", model });
    } catch (e) {
      if (e && e.name === "AbortError") return; // user stopped / closed panel
      post({ type: "error", error: (e && e.message) || String(e) });
    }
  });
});

// ---------------------------------------------------------------------------
// Image fetch + encode (for "Ask about this image")
// ---------------------------------------------------------------------------

function bufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const VISION_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_IMAGE_DIM = 1568; // Anthropic's sweet spot; also keeps payloads small
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

// Fetch an image (network URL or data: URL), downscale/re-encode if it's
// oversized or in a format vision APIs don't accept, return base64 + mime.
async function fetchImageAsBase64(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Image fetch failed (${res.status})`);
  const blob = await res.blob();
  if (blob.type && !blob.type.startsWith("image/")) {
    throw new Error(`Not an image (${blob.type})`);
  }

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (e) {
    /* some formats (e.g. certain SVGs) can't be decoded in a worker */
  }

  const needsConvert = !VISION_MIMES.includes(blob.type);
  const tooBig =
    blob.size > MAX_IMAGE_BYTES ||
    (bitmap && (bitmap.width > MAX_IMAGE_DIM || bitmap.height > MAX_IMAGE_DIM));

  if ((needsConvert || tooBig) && !bitmap) {
    throw new Error(`Unsupported or undecodable image type (${blob.type || "unknown"})`);
  }

  let outBlob = blob;
  let mime = blob.type;
  if (bitmap && (needsConvert || tooBig)) {
    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const c2d = canvas.getContext("2d");
    c2d.fillStyle = "#ffffff"; // JPEG has no alpha — flatten onto white
    c2d.fillRect(0, 0, w, h);
    c2d.drawImage(bitmap, 0, 0, w, h);
    outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.87 });
    mime = "image/jpeg";
  }
  if (bitmap) bitmap.close();

  const b64 = bufferToBase64(await outBlob.arrayBuffer());
  return { b64, mime, bytes: outBlob.size };
}

// ---------------------------------------------------------------------------
// Context menu: right-click an image → ask about it
// ---------------------------------------------------------------------------

function setupContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      { id: "hs-ask-image", title: "✦ Ask Curiosity about this image", contexts: ["image"] },
      () => void chrome.runtime.lastError
    );
  });
}
chrome.runtime.onInstalled.addListener(setupContextMenu);
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(setupContextMenu);

if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== "hs-ask-image" || !info.srcUrl || !tab || tab.id == null) return;
    chrome.tabs.sendMessage(tab.id, { type: "openImagePanel", src: info.srcUrl }, () => {
      // Restricted page without our content script — nothing we can do there.
      void chrome.runtime.lastError;
    });
  });
}

// Ask the LLM for 2–5 short topic tags for the knowledge graph.
async function extractTopics(ctx, messages) {
  const settings = await getSettings();
  const prompt = [
    "Based on the highlighted passage and conversation below, return 2 to 5 short",
    "topic names suitable as knowledge-graph nodes (e.g. \"Oil Markets\",",
    "\"Brent Crude Pricing\", \"OPEC+\"). Title Case, no punctuation other than",
    "spaces, hyphens, or +. Return ONLY a JSON array of strings, nothing else.",
    "",
    `Highlight: ${ctx.highlight}`,
    "",
    "Conversation:",
    messages.map(m => `${m.role}: ${m.content}`).join("\n").slice(0, 6000)
  ].join("\n");
  try {
    const { text } = await chat(ctx, [{ role: "user", content: prompt }]);
    const match = text.match(/\[[\s\S]*?\]/);
    if (!match) return [];
    const topics = JSON.parse(match[0]);
    return topics
      .filter(t => typeof t === "string")
      .map(t => t.replace(/[\\/:*?"<>|#^[\]]/g, "").trim())
      .filter(t => t.length > 0 && t.length <= 60)
      .slice(0, 5);
  } catch (e) {
    console.warn("Topic extraction failed:", e);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Obsidian Local REST API
// ---------------------------------------------------------------------------

function sanitizeFilename(s) {
  return s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled";
}

async function obsidianRequest(settings, method, path, body, contentType) {
  const base = settings.obsidianUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${settings.obsidianKey}`,
      ...(contentType ? { "content-type": contentType } : {})
    },
    body
  });
  return res;
}

function buildNote(ctx, messages, topics, model, related, imageEmbed) {
  const now = new Date();
  const iso = now.toISOString();
  const esc = s => String(s).replace(/"/g, '\\"');
  const isImage = !!(ctx.imageSrc || ctx.image);
  const fm = [
    "---",
    `title: "${esc(sanitizeFilename(ctx.highlight.slice(0, 60)))}"`,
    `source: "${esc(ctx.url)}"`,
    `page: "${esc(ctx.title)}"`,
    `created: ${iso}`,
    `model: "${esc(model || "")}"`,
    `topics: [${topics.map(t => `"${esc(t)}"`).join(", ")}]`,
    `related: [${(related || []).map(r => `"[[${esc(r)}]]"`).join(", ")}]`,
    ...(isImage ? [`image: "${esc(imageEmbed || ctx.imageSrc || "")}"`] : []),
    isImage ? "type: image-highlight" : "type: highlight",
    "---"
  ].join("\n");

  // Image saves embed the attachment (or hot-link the source as a fallback);
  // text saves quote the highlighted passage.
  const quote = isImage
    ? (imageEmbed ? `> ![[${imageEmbed}]]` : `> ![](${ctx.imageSrc})`) +
      (ctx.highlight ? `\n> \n> *${ctx.highlight.split("\n").join(" ")}*` : "")
    : ctx.highlight
        .split("\n")
        .map(l => `> ${l}`)
        .join("\n");

  const convo = messages.length
    ? "\n## Conversation\n\n" +
      messages
        .map(m => (m.role === "user" ? `**Q:** ${m.content}` : `**A:** ${m.content}`))
        .join("\n\n")
    : "";

  const links = topics.length
    ? "\n## Topics\n\n" + topics.map(t => `[[${t}]]`).join(" · ")
    : "";

  const rel = related && related.length
    ? "\n## Related highlights\n\n" + related.map(r => `- [[${r}]]`).join("\n")
    : "";

  return [
    fm,
    "",
    "> [!quote] Highlight",
    quote,
    "",
    `— [${ctx.title || ctx.url}](${ctx.url})`,
    convo,
    links,
    rel,
    ""
  ].join("\n");
}

function cleanTopics(list) {
  return (list || [])
    .filter(t => typeof t === "string")
    .map(t => t.replace(/[\\/:*?"<>|#^[\]]/g, "").trim())
    .filter(t => t.length > 0 && t.length <= 60)
    .slice(0, 8);
}

async function saveToObsidian(ctx, messages, model, opts = {}) {
  const settings = await getSettings();
  if (!settings.obsidianKey) {
    throw new Error("No Obsidian Local REST API key set. Open extension settings.");
  }

  // Manual topics win; otherwise ask the LLM.
  let topics = cleanTopics(opts.topics);
  if (!topics.length) topics = await extractTopics(ctx, messages);
  const related = (opts.related || []).filter(r => typeof r === "string" && r.length);

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
  const base = sanitizeFilename(ctx.highlight.slice(0, 50));
  const folder = settings.vaultFolder.replace(/^\/+|\/+$/g, "");

  // Image saves: write the binary into <folder>/attachments/ first, so the
  // note can embed it with ![[...]]. Falls back to hot-linking the source URL.
  let imageEmbed = null;
  if (ctx.image && ctx.image.b64) {
    try {
      const ext =
        ctx.image.mime === "image/png" ? "png" :
        ctx.image.mime === "image/webp" ? "webp" :
        ctx.image.mime === "image/gif" ? "gif" : "jpg";
      const attName = `${base} (${stamp}).${ext}`;
      const attPath =
        "/vault/" +
        [...folder.split("/").filter(Boolean), "attachments", attName].map(encodeURIComponent).join("/");
      const attRes = await obsidianRequest(
        settings, "PUT", attPath, base64ToBytes(ctx.image.b64), ctx.image.mime
      );
      if (attRes.ok) {
        imageEmbed = [...folder.split("/").filter(Boolean), "attachments", attName].join("/");
      } else {
        console.warn("Attachment write failed:", attRes.status);
      }
    } catch (e) {
      console.warn("Attachment write failed:", e);
    }
  }

  const note = buildNote(ctx, messages, topics, model, related, imageEmbed);

  const filename = `${base} (${stamp}).md`;
  const noteName = filename.replace(/\.md$/, "");
  const path =
    "/vault/" +
    [...folder.split("/").filter(Boolean), filename].map(encodeURIComponent).join("/");

  const res = await obsidianRequest(settings, "PUT", path, note, "text/markdown");
  if (!res.ok) {
    throw new Error(`Obsidian save failed (${res.status}): ${(await res.text()).slice(0, 300)}. Is Obsidian running with the Local REST API plugin enabled?`);
  }

  // Optionally create topic stub notes so the graph has real nodes.
  if (settings.createTopicStubs) {
    for (const t of topics) {
      try {
        const tPath = `/vault/${encodeURIComponent(`${t}.md`)}`;
        const exists = await obsidianRequest(settings, "GET", tPath);
        if (exists.status === 404) {
          await obsidianRequest(
            settings,
            "PUT",
            tPath,
            `---\ntype: topic\n---\n\n# ${t}\n\nTopic hub created by Curiosity.\n`,
            "text/markdown"
          );
        }
      } catch (e) {
        console.warn("Topic stub failed:", t, e);
      }
    }
  }

  // Append an entry to the index note so everything is browsable in one place.
  try {
    const day = stamp.slice(0, 10);
    const entry = `- ${day} · [[${noteName}]] — ${topics.map(t => `[[${t}]]`).join(", ") || "no topics"} — [${(ctx.title || ctx.url).replace(/[[\]]/g, "")}](${ctx.url})\n`;
    const idxPath =
      "/vault/" +
      [...folder.split("/").filter(Boolean), "_Highlights Index.md"].map(encodeURIComponent).join("/");
    const idxRes = await obsidianRequest(settings, "POST", idxPath, entry, "text/markdown");
    if (!idxRes.ok) console.warn("Index append failed:", idxRes.status);
  } catch (e) {
    console.warn("Index update failed:", e);
  }

  // Cache recent saves + known topics locally (feeds the popup, link picker,
  // and the "past highlights on this page" badge).
  try {
    const { recentSaves = [], knownTopics = [] } = await chrome.storage.local.get({
      recentSaves: [],
      knownTopics: []
    });
    recentSaves.unshift({
      noteName,
      highlight: ctx.highlight.slice(0, 300),
      url: ctx.url,
      pageTitle: ctx.title,
      topics,
      date: new Date().toISOString(),
      questions: messages.filter(m => m.role === "user").map(m => m.content.slice(0, 120)),
      kind: ctx.imageSrc || ctx.image ? "image" : "text",
      imageSrc: ctx.imageSrc || null
    });
    const mergedTopics = Array.from(new Set([...knownTopics, ...topics])).slice(0, 300);
    await chrome.storage.local.set({
      recentSaves: recentSaves.slice(0, 100),
      knownTopics: mergedTopics
    });
  } catch (e) {
    console.warn("Recent-saves cache failed:", e);
  }

  return { topics, folder, noteName };
}

async function testObsidian() {
  const settings = await getSettings();
  const res = await obsidianRequest(settings, "GET", "/vault/");
  if (!res.ok) throw new Error(`Status ${res.status}`);
  return true;
}

// ---------------------------------------------------------------------------
// Page-revisit lookup
// ---------------------------------------------------------------------------

// Same page = same origin + path + query; ignore the #fragment and trailing slash.
function normalizeUrl(u) {
  try {
    const x = new URL(u);
    return (x.origin + x.pathname).replace(/\/+$/, "") + x.search;
  } catch (e) {
    return String(u || "").split("#")[0];
  }
}

async function getPageSaves(url) {
  const { recentSaves = [] } = await chrome.storage.local.get({ recentSaves: [] });
  const target = normalizeUrl(url);
  return recentSaves.filter(s => normalizeUrl(s.url) === target);
}

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "chat") {
        const result = await chat(msg.ctx, msg.messages);
        sendResponse({ ok: true, ...result });
      } else if (msg.type === "save") {
        const result = await saveToObsidian(msg.ctx, msg.messages || [], msg.model, {
          topics: msg.topics,
          related: msg.related
        });
        sendResponse({ ok: true, ...result });
      } else if (msg.type === "suggestTopics") {
        const topics = await extractTopics(msg.ctx, msg.messages || []);
        sendResponse({ ok: true, topics });
      } else if (msg.type === "getRecent") {
        const data = await chrome.storage.local.get({ recentSaves: [], knownTopics: [] });
        sendResponse({ ok: true, ...data });
      } else if (msg.type === "prepareImage") {
        const image = await fetchImageAsBase64(msg.src);
        sendResponse({ ok: true, image });
      } else if (msg.type === "getPageSaves") {
        const saves = await getPageSaves(msg.url);
        sendResponse({ ok: true, saves });
      } else if (msg.type === "testObsidian") {
        await testObsidian();
        sendResponse({ ok: true });
      } else if (msg.type === "getProvider") {
        const s = await getSettings();
        const model =
          s.provider === "anthropic" ? s.anthropicModel :
          s.provider === "openai" ? s.openaiModel : s.ollamaModel;
        sendResponse({ ok: true, provider: s.provider, model });
      } else {
        sendResponse({ ok: false, error: "Unknown message type" });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message || String(e) });
    }
  })();
  return true; // keep the message channel open for async response
});
