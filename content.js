// Curiosity — content script
// Shows a floating "Ask" button on text selection, opens a shadow-DOM chat
// panel anchored to the highlight, and relays chat/save to the background.
// Chat responses stream in over a long-lived port. When revisiting a page
// with saved highlights, a small badge lets you jump back to them.

(() => {
  if (window.__curiosityLoaded) return;
  window.__curiosityLoaded = true;

  let host = null; // shadow host for everything we render
  let shadow = null;
  let fab = null; // floating action button near selection
  let panel = null; // chat panel
  let ctx = null; // { highlight, url, title }
  let messages = []; // [{role, content}]
  let model = "";
  let busy = false;
  let activeStream = null; // { stop } while a response is streaming
  let recentSaves = []; // previous highlights, for linking
  let revisitBadge = null; // "✦ N highlights here" pill
  let revisitList = null; // dropdown listing past highlights on this page

  // ------------------------------------------------------------- messaging
  // After the extension is updated/reloaded, content scripts in already-open
  // tabs are orphaned: every chrome.runtime call throws "Extension context
  // invalidated". Without guards that manifests as a silent, permanent
  // "thinking…" hang. Route everything through safeSend so it surfaces as a
  // clear, actionable error instead.
  const ORPHAN_HINT =
    "Curiosity was updated or reloaded — refresh this page to reconnect it.";

  function friendlyRuntimeError(e) {
    const s = (e && e.message) || String(e || "");
    return /invalidated|Extension context|Receiving end does not exist/i.test(s) ? ORPHAN_HINT : s;
  }

  // cb(response, errorMessageOrNull) — always called exactly once.
  function safeSend(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, res => {
        const le = chrome.runtime.lastError;
        cb(res, le ? friendlyRuntimeError(le) : null);
      });
    } catch (e) {
      cb(null, friendlyRuntimeError(e));
    }
  }

  // ------------------------------------------------------------------ setup
  function ensureShadow() {
    if (shadow) return;
    host = document.createElement("div");
    host.id = "curiosity-host";
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647;";
    // Sites with global hotkeys (X/Twitter, Gmail, GitHub…) see key events as
    // targeting this host element (shadow retargeting). Marking it contenteditable
    // makes their "is the user typing in a field?" checks pass, so single-key
    // shortcuts like N don't fire while typing in our panel. Children explicitly
    // opt out below, so nothing actually becomes editable.
    host.setAttribute("contenteditable", "true");
    document.documentElement.appendChild(host);
    shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    shadow.appendChild(style);
  }

  const CSS = `
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .fab {
      position: fixed; display: flex; gap: 0; border-radius: 8px; overflow: hidden;
      box-shadow: 0 4px 16px rgba(0,0,0,.25); background: #1e1e2e; cursor: pointer;
    }
    .fab button {
      border: 0; background: #1e1e2e; color: #f5f5f7; font-size: 12.5px; font-weight: 600;
      padding: 7px 12px; cursor: pointer; white-space: nowrap;
    }
    .fab button:hover { background: #34344a; }
    .fab button + button { border-left: 1px solid #34344a; }
    .panel {
      position: fixed; top: 16px; right: 16px; width: 400px; max-width: calc(100vw - 32px);
      height: min(620px, calc(100vh - 32px)); display: flex; flex-direction: column;
      background: #fff; border-radius: 12px; box-shadow: 0 8px 40px rgba(0,0,0,.3);
      overflow: hidden; color: #1a1a1a;
    }
    .hdr {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 14px; background: #1e1e2e; color: #fff; flex: 0 0 auto;
    }
    .hdr .title { font-size: 13px; font-weight: 700; }
    .hdr .model { font-size: 11px; opacity: .65; margin-top: 2px; }
    .hdr .close { background: none; border: 0; color: #fff; font-size: 18px; cursor: pointer; opacity: .7; padding: 2px 6px; }
    .hdr .close:hover { opacity: 1; }
    .quote {
      flex: 0 0 auto; margin: 10px 14px 0; padding: 8px 10px; font-size: 12px; line-height: 1.45;
      background: #fff8e1; border-left: 3px solid #f0b429; border-radius: 4px;
      max-height: 84px; overflow-y: auto; color: #4a3f1d;
    }
    .quote.imgq {
      display: flex; gap: 9px; align-items: center; background: #f5f2ff;
      border-left-color: #7c5cff; color: #3d3564; max-height: 100px;
    }
    .quote.imgq img {
      max-height: 78px; max-width: 120px; object-fit: contain; border-radius: 4px;
      background: #fff; flex: 0 0 auto;
    }
    .quote.imgq .cap {
      font-size: 11px; overflow: hidden; display: -webkit-box;
      -webkit-line-clamp: 4; -webkit-box-orient: vertical;
    }
    .msgs { flex: 1 1 auto; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
    .msg { font-size: 13px; line-height: 1.5; white-space: pre-wrap; word-wrap: break-word; max-width: 92%; padding: 8px 11px; border-radius: 10px; }
    .msg.user { align-self: flex-end; background: #1e1e2e; color: #fff; }
    .msg.assistant { align-self: flex-start; background: #f1f1f4; color: #1a1a1a; position: relative; }
    .msg.err { align-self: stretch; background: #fdecea; color: #b3261e; font-size: 12px; }
    .msg.info { align-self: stretch; background: #e8f4ee; color: #1a6b45; font-size: 12px; }
    .thinking { align-self: flex-start; font-size: 12px; color: #888; padding: 4px 2px; }
    /* rendered markdown inside assistant messages */
    .mdc > * + * { margin-top: 8px; }
    .mdc p { margin: 0; }
    .mdc ul, .mdc ol { padding-left: 18px; white-space: normal; }
    .mdc li { margin-top: 3px; }
    .mdc li:first-child { margin-top: 0; }
    .mdc .mdh { font-weight: 700; }
    .mdc code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px; background: #e4e4ea; border-radius: 4px; padding: 1px 4px;
    }
    .mdc pre {
      background: #26263a; color: #e8e8f0; border-radius: 6px; padding: 8px 10px;
      overflow-x: auto; white-space: pre;
    }
    .mdc pre code { background: none; color: inherit; padding: 0; font-size: 11.5px; }
    .mdc blockquote { border-left: 3px solid #c9c9d4; padding-left: 9px; color: #555; }
    .mdc a { color: #6a4de6; text-decoration: none; }
    .mdc a:hover { text-decoration: underline; }
    .copyBtn {
      position: absolute; top: 4px; right: 4px; border: 0; border-radius: 5px;
      background: rgba(255,255,255,.9); color: #666; font-size: 10px; font-weight: 600;
      padding: 2px 7px; cursor: pointer; opacity: 0; transition: opacity .12s;
      box-shadow: 0 1px 3px rgba(0,0,0,.18);
    }
    .msg.assistant:hover .copyBtn { opacity: 1; }
    .copyBtn:hover { color: #1e1e2e; }
    .ftr { flex: 0 0 auto; border-top: 1px solid #e8e8ec; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
    .row { display: flex; gap: 8px; }
    textarea {
      flex: 1; resize: none; border: 1px solid #d5d5dc; border-radius: 8px; padding: 8px 10px;
      font-size: 13px; line-height: 1.4; height: 60px; outline: none; background: #fff; color: #1a1a1a;
    }
    textarea:focus { border-color: #1e1e2e; }
    .btn { border: 0; border-radius: 8px; font-size: 12.5px; font-weight: 600; padding: 8px 12px; cursor: pointer; }
    .btn.primary { background: #1e1e2e; color: #fff; }
    .btn.primary:hover { background: #34344a; }
    .btn.primary.stop { background: #b3261e; }
    .btn.primary.stop:hover { background: #d33a30; }
    .btn.save { background: #7c5cff; color: #fff; }
    .btn.save:hover { background: #6a4de6; }
    .btn:disabled { opacity: .5; cursor: default; }
    .hint { font-size: 10.5px; color: #999; }
    .meta { border-top: 1px solid #e8e8ec; padding: 8px 12px 0; flex: 0 0 auto; }
    .meta label { font-size: 11px; font-weight: 700; color: #666; display: block; margin-bottom: 3px; }
    .topicRow { display: flex; gap: 6px; margin-bottom: 6px; }
    .topicRow input {
      flex: 1; border: 1px solid #d5d5dc; border-radius: 7px; padding: 6px 9px; font-size: 12px;
      outline: none; background: #fff; color: #1a1a1a;
    }
    .topicRow input:focus { border-color: #1e1e2e; }
    .btn.mini { padding: 6px 9px; font-size: 11.5px; background: #ececf2; color: #333; }
    .btn.mini:hover { background: #e0e0ea; }
    details.link { margin-bottom: 4px; }
    details.link summary {
      font-size: 11px; font-weight: 700; color: #666; cursor: pointer; user-select: none; list-style: none;
    }
    details.link summary::before { content: "▸ "; }
    details.link[open] summary::before { content: "▾ "; }
    .linkList { max-height: 110px; overflow-y: auto; margin-top: 5px; display: flex; flex-direction: column; gap: 3px; }
    .linkItem { display: flex; align-items: flex-start; gap: 6px; font-size: 11.5px; color: #333; line-height: 1.35; }
    .linkItem input { margin-top: 2px; flex: 0 0 auto; }
    .linkItem .lt { overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .linkItem .ls { color: #999; font-size: 10.5px; }
    /* "past highlights on this page" badge + list */
    .revisit {
      position: fixed; right: 14px; bottom: 14px; display: flex; align-items: center; gap: 4px;
      background: #1e1e2e; color: #f5f5f7; border-radius: 20px; padding: 6px 6px 6px 12px;
      font-size: 11.5px; font-weight: 600; box-shadow: 0 4px 16px rgba(0,0,0,.25); cursor: pointer;
    }
    .revisit:hover { background: #34344a; }
    .revisit .x { background: none; border: 0; color: #fff; opacity: .55; cursor: pointer; font-size: 12px; padding: 0 6px; }
    .revisit .x:hover { opacity: 1; }
    .rlist {
      position: fixed; right: 14px; bottom: 52px; width: 320px; max-width: calc(100vw - 28px);
      max-height: 340px; overflow-y: auto; background: #fff; border-radius: 10px;
      box-shadow: 0 8px 40px rgba(0,0,0,.3); padding: 8px; display: flex;
      flex-direction: column; gap: 6px; color: #1a1a1a;
    }
    .rlist .rhdr { font-size: 10.5px; font-weight: 700; color: #999; padding: 2px 3px; text-transform: uppercase; letter-spacing: .04em; }
    .rcard { border: 1px solid #e6e6ec; border-radius: 8px; padding: 7px 9px; cursor: pointer; }
    .rcard:hover { border-color: #7c5cff; background: #faf8ff; }
    .rcard .rt { font-size: 11.5px; line-height: 1.35; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .rcard .rm { margin-top: 3px; font-size: 10px; color: #999; }
    .rcard .rm.warn { color: #b3261e; }
    .rflash { position: fixed; background: rgba(240,180,41,.4); border-radius: 3px; pointer-events: none; transition: opacity .9s ease; }
  `;

  // ------------------------------------------------------ markdown renderer
  // Minimal, safe renderer: everything is built with createElement/textContent,
  // so model output can never inject HTML. Supports **bold**, *italic*,
  // \`code\`, [links](https://…), # headings, -/1. lists, > quotes, \`\`\` fences.
  function mdInline(el, text) {
    const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) el.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) {
        const c = document.createElement("code");
        c.textContent = m[1].slice(1, -1);
        el.appendChild(c);
      } else if (m[2]) {
        const b = document.createElement("strong");
        mdInline(b, m[2].slice(2, -2));
        el.appendChild(b);
      } else if (m[3]) {
        const i = document.createElement("em");
        mdInline(i, m[3].slice(1, -1));
        el.appendChild(i);
      } else if (m[4]) {
        const a = document.createElement("a");
        a.href = m[6];
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = m[5];
        el.appendChild(a);
      }
      last = re.lastIndex;
    }
    if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
  }

  function renderMarkdown(text) {
    const frag = document.createDocumentFragment();
    const lines = String(text).split("\n");
    const isFence = l => /^\s*```/.test(l);
    const isHead = l => /^\s*#{1,6}\s+/.test(l);
    const isBullet = l => /^\s*[-*•]\s+/.test(l);
    const isNum = l => /^\s*\d+[.)]\s+/.test(l);
    const isQuote = l => /^\s*>\s?/.test(l);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (isFence(line)) {
        const buf = [];
        i++;
        while (i < lines.length && !isFence(lines[i])) { buf.push(lines[i]); i++; }
        i++; // closing fence (or end of input)
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = buf.join("\n");
        pre.appendChild(code);
        frag.appendChild(pre);
      } else if (isHead(line)) {
        const d = document.createElement("div");
        d.className = "mdh";
        mdInline(d, line.replace(/^\s*#{1,6}\s+/, ""));
        frag.appendChild(d);
        i++;
      } else if (isBullet(line) || isNum(line)) {
        const ordered = isNum(line);
        const listEl = document.createElement(ordered ? "ol" : "ul");
        while (i < lines.length && (ordered ? isNum(lines[i]) : isBullet(lines[i]))) {
          const li = document.createElement("li");
          mdInline(li, lines[i].replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/, ""));
          listEl.appendChild(li);
          i++;
        }
        frag.appendChild(listEl);
      } else if (isQuote(line)) {
        const bq = document.createElement("blockquote");
        const buf = [];
        while (i < lines.length && isQuote(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        mdInline(bq, buf.join("\n"));
        frag.appendChild(bq);
      } else if (!line.trim()) {
        i++;
      } else {
        const buf = [];
        while (
          i < lines.length && lines[i].trim() &&
          !isFence(lines[i]) && !isHead(lines[i]) && !isBullet(lines[i]) && !isNum(lines[i]) && !isQuote(lines[i])
        ) { buf.push(lines[i]); i++; }
        const p = document.createElement("p");
        mdInline(p, buf.join("\n"));
        frag.appendChild(p);
      }
    }
    return frag;
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  function copyText(text, btn) {
    const done = ok => {
      if (!btn) return;
      btn.textContent = ok ? "✓ Copied" : "✗ Failed";
      setTimeout(() => { btn.textContent = "Copy"; }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => done(fallbackCopy(text)));
    } else {
      done(fallbackCopy(text));
    }
  }

  // ------------------------------------------------------- floating button
  function removeFab() {
    if (fab) { fab.remove(); fab = null; }
  }

  function showFab(rect, text) {
    ensureShadow();
    removeFab();
    fab = document.createElement("div");
    fab.className = "fab";
    fab.setAttribute("contenteditable", "false");

    const ask = document.createElement("button");
    ask.textContent = "✦ Ask";
    ask.addEventListener("mousedown", e => {
      e.preventDefault(); e.stopPropagation();
      openPanel(text);
    });

    const quickSave = document.createElement("button");
    quickSave.textContent = "Save";
    quickSave.title = "Save highlight to Obsidian without chatting";
    quickSave.addEventListener("mousedown", e => {
      e.preventDefault(); e.stopPropagation();
      openPanel(text);
      doSave();
    });

    fab.appendChild(ask);
    fab.appendChild(quickSave);
    shadow.appendChild(fab);

    const top = Math.max(8, rect.top - 40);
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 60), window.innerWidth - 140);
    fab.style.top = `${top}px`;
    fab.style.left = `${left}px`;
  }

  document.addEventListener("mouseup", () => {
    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : "";
      if (!text || text.length < 8) { removeFab(); return; }
      if (panel) return; // panel already open; don't fight it
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { removeFab(); return; }
      showFab(rect, text);
    }, 10);
  });

  document.addEventListener("mousedown", () => removeFab());
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") { removeFab(); closeRevisitList(); closePanel(); }
  });

  // ---------------------------------------------------------------- panel
  function openPanel(text, opts) {
    ensureShadow();
    removeFab();
    closePanel();

    ctx = {
      highlight: text,
      url: location.href,
      title: document.title || location.hostname,
      imageSrc: (opts && opts.imageSrc) || null,
      image: null // filled in by prepareImage for image mode
    };
    messages = [];

    panel = document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("contenteditable", "false");
    panel.innerHTML = `
      <div class="hdr">
        <div>
          <div class="title">Curiosity</div>
          <div class="model" data-model>…</div>
        </div>
        <button class="close" data-close title="Close (Esc)">✕</button>
      </div>
      <div class="quote"></div>
      <div class="msgs" data-msgs></div>
      <div class="meta">
        <div class="topicRow">
          <input type="text" data-topics placeholder="Topics (comma-separated) — blank = auto-suggest on save" />
          <button class="btn mini" data-suggest title="Ask the LLM to suggest topics">Suggest</button>
        </div>
        <details class="link">
          <summary>Link to previous highlights</summary>
          <div class="linkList" data-links></div>
        </details>
      </div>
      <div class="ftr">
        <div class="row">
          <textarea data-input placeholder="Ask about this highlight… (Enter to send, Shift+Enter for newline)"></textarea>
        </div>
        <div class="row">
          <button class="btn primary" data-send>Send</button>
          <button class="btn save" data-save>Save to Obsidian</button>
          <span class="hint" style="align-self:center;margin-left:auto">saved with source URL + topics</span>
        </div>
      </div>
    `;
    if (ctx.imageSrc) {
      const q = panel.querySelector(".quote");
      q.classList.add("imgq");
      const im = document.createElement("img");
      im.src = ctx.imageSrc;
      im.alt = "";
      q.appendChild(im);
      const cap = document.createElement("div");
      cap.className = "cap";
      cap.textContent = text || "Image";
      q.appendChild(cap);
    } else {
      panel.querySelector(".quote").textContent = text;
    }
    panel.querySelector("[data-close]").addEventListener("click", closePanel);
    panel.querySelector("[data-send]").addEventListener("click", doSend);
    panel.querySelector("[data-save]").addEventListener("click", doSave);
    panel.querySelector("[data-suggest]").addEventListener("click", doSuggestTopics);
    const input = panel.querySelector("[data-input]");
    input.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); doSend(); }
      e.stopPropagation();
    });
    panel.querySelector("[data-topics]").addEventListener("keydown", e => e.stopPropagation());

    // Contain ALL keyboard and pointer events inside the panel so host-page
    // hotkey handlers (X/Twitter's N, J, K…; Gmail; GitHub) never see them.
    for (const type of ["keydown", "keypress", "keyup"]) {
      panel.addEventListener(type, e => {
        if (type === "keydown" && e.key === "Escape") closePanel();
        e.stopPropagation();
      });
    }
    for (const type of ["mousedown", "mouseup", "click", "pointerdown", "pointerup"]) {
      panel.addEventListener(type, e => e.stopPropagation());
    }

    shadow.appendChild(panel);
    input.focus();
    // Some sites steal focus back right after our panel opens — take it again.
    setTimeout(() => { if (panel) input.focus(); }, 60);

    safeSend({ type: "getProvider" }, (res, err) => {
      if (!panel) return;
      if (err) { addMsg("err", err); return; }
      if (res && res.ok) {
        model = res.model;
        const el = panel.querySelector("[data-model]");
        if (el) el.textContent = `${res.provider} · ${res.model}`;
      }
    });

    // Populate the "link to previous highlights" picker from the local cache.
    safeSend({ type: "getRecent" }, (res, err) => {
      if (err || !res || !res.ok || !panel) return;
      recentSaves = res.recentSaves || [];
      const list = panel.querySelector("[data-links]");
      if (!recentSaves.length) {
        list.innerHTML = '<span class="ls">No saved highlights yet.</span>';
        return;
      }
      for (const s of recentSaves.slice(0, 15)) {
        const item = document.createElement("label");
        item.className = "linkItem";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = s.noteName;
        const txt = document.createElement("span");
        txt.className = "lt";
        txt.textContent = s.highlight;
        const src = document.createElement("div");
        src.className = "ls";
        src.textContent = s.pageTitle || s.url;
        const wrap = document.createElement("div");
        wrap.appendChild(txt);
        wrap.appendChild(src);
        item.appendChild(cb);
        item.appendChild(wrap);
        list.appendChild(item);
      }
    });

    // Image mode: fetch + encode the image in the background before the
    // first question can be sent, so the model actually sees it.
    if (ctx.imageSrc) {
      input.placeholder = "Ask about this image… (Enter to send, Shift+Enter for newline)";
      const sendBtn = panel.querySelector("[data-send]");
      const saveBtn = panel.querySelector("[data-save]");
      const hint = panel.querySelector(".hint");
      sendBtn.disabled = true;
      saveBtn.disabled = true;
      hint.textContent = "preparing image…";
      safeSend({ type: "prepareImage", src: ctx.imageSrc }, (res, err) => {
        if (!panel) return;
        sendBtn.disabled = false;
        saveBtn.disabled = false;
        hint.textContent = "saved with source URL + topics";
        if (err) { addMsg("err", err); return; }
        if (!res || !res.ok) {
          addMsg(
            "err",
            `Couldn't load the image data (${res ? res.error : "no response"}). ` +
            "You can still chat and save — the note will link to the image instead of embedding it, " +
            "and the model won't see the image itself."
          );
          return;
        }
        ctx.image = res.image; // { b64, mime, bytes }
      });
    }
  }

  function openImagePanel(src) {
    const img = findImgBySrc(src);
    const alt = (img && (img.alt || img.title || "").trim()) || "";
    openPanel(alt || document.title || "Image", { imageSrc: src });
  }

  function getTopicsInput() {
    if (!panel) return [];
    return panel
      .querySelector("[data-topics]")
      .value.split(",")
      .map(t => t.trim())
      .filter(Boolean);
  }

  function getSelectedRelated() {
    if (!panel) return [];
    return Array.from(panel.querySelectorAll("[data-links] input:checked")).map(cb => cb.value);
  }

  function doSuggestTopics() {
    if (!panel || busy) return;
    const btn = panel.querySelector("[data-suggest]");
    btn.disabled = true;
    btn.textContent = "…";
    safeSend({ type: "suggestTopics", ctx, messages }, (res, err) => {
      if (!panel) return;
      btn.disabled = false;
      btn.textContent = "Suggest";
      if (err) { addMsg("err", err); return; }
      if (!res || !res.ok) { addMsg("err", res ? res.error : "No response."); return; }
      const field = panel.querySelector("[data-topics]");
      const existing = getTopicsInput();
      const merged = Array.from(new Set([...existing, ...res.topics]));
      field.value = merged.join(", ");
    });
  }

  function closePanel() {
    if (activeStream) activeStream.stop();
    if (panel) { panel.remove(); panel = null; }
    busy = false;
  }

  function addMsg(cls, text) {
    if (!panel) return null;
    const msgs = panel.querySelector("[data-msgs]");
    const div = document.createElement("div");
    div.className = `msg ${cls}`;
    div.textContent = text;
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    return div;
  }

  // A streaming assistant message: markdown re-rendered on each delta,
  // with a copy button attached once the answer is complete.
  function addAssistantMsg() {
    const msgs = panel.querySelector("[data-msgs]");
    const div = document.createElement("div");
    div.className = "msg assistant";
    const mdc = document.createElement("div");
    mdc.className = "mdc";
    div.appendChild(mdc);
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    let raw = "";
    return {
      set(text) {
        raw = text;
        // Only auto-scroll if the user hasn't scrolled up to read.
        const nearBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
        mdc.replaceChildren(renderMarkdown(text));
        if (nearBottom) msgs.scrollTop = msgs.scrollHeight;
      },
      finalize() {
        const btn = document.createElement("button");
        btn.className = "copyBtn";
        btn.textContent = "Copy";
        btn.setAttribute("contenteditable", "false");
        btn.addEventListener("click", () => copyText(raw, btn));
        div.appendChild(btn);
      },
      remove() {
        div.remove();
      }
    };
  }

  function setThinking(on) {
    if (!panel) return;
    const msgs = panel.querySelector("[data-msgs]");
    const existing = msgs.querySelector(".thinking");
    if (on && !existing) {
      const t = document.createElement("div");
      t.className = "thinking";
      t.textContent = "thinking…";
      msgs.appendChild(t);
      msgs.scrollTop = msgs.scrollHeight;
    } else if (!on && existing) {
      existing.remove();
    }
  }

  function doSend() {
    if (!panel) return;
    // While streaming, the Send button doubles as Stop.
    if (busy) {
      if (activeStream) activeStream.stop();
      return;
    }
    const input = panel.querySelector("[data-input]");
    const q = input.value.trim();
    if (!q) return;
    input.value = "";
    busy = true;
    messages.push({ role: "user", content: q });
    addMsg("user", q);
    setThinking(true);

    const sendBtn = panel.querySelector("[data-send]");
    sendBtn.textContent = "Stop";
    sendBtn.classList.add("stop");

    let acc = "";
    let am = null;
    let finished = false;
    let port = null;
    let watchdog = null;

    // If nothing arrives for 60s (no delta, no done, no error), bail out with
    // a real error instead of hanging on "thinking…" forever.
    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        finish(
          acc
            ? null
            : "No response after 60 seconds. Check your API key and network in Settings, then try again. " +
              "If this keeps happening right after an extension update, refresh this page."
        );
      }, 60000);
    };

    const finish = errText => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      activeStream = null;
      busy = false;
      if (panel) {
        setThinking(false);
        sendBtn.textContent = "Send";
        sendBtn.classList.remove("stop");
      }
      if (acc) {
        // Keep whatever streamed in — even a partial answer is context.
        messages.push({ role: "assistant", content: acc });
        if (am && panel) am.finalize();
      } else {
        if (am) am.remove();
        messages.pop(); // let the user retry the same question
        if (panel) input.value = q;
      }
      if (errText && panel) addMsg("err", errText);
      try { if (port) port.disconnect(); } catch (e) { /* already gone */ }
    };

    try {
      port = chrome.runtime.connect({ name: "hs-chat" });
    } catch (e) {
      finish(friendlyRuntimeError(e));
      return;
    }
    activeStream = { stop: () => finish(null) };
    armWatchdog();

    port.onMessage.addListener(res => {
      if (finished || !panel) return;
      if (res.type === "delta") {
        armWatchdog();
        if (!acc) { setThinking(false); am = addAssistantMsg(); }
        acc += res.text;
        am.set(acc);
      } else if (res.type === "done") {
        finish(null);
      } else if (res.type === "error") {
        finish(res.error || "Unknown error.");
      }
    });
    port.onDisconnect.addListener(() => {
      finish(acc ? null : "Lost connection to the extension background. Try again.");
    });
    try {
      port.postMessage({ ctx, messages });
    } catch (e) {
      finish(friendlyRuntimeError(e));
    }
  }

  function doSave() {
    if (!panel || busy) return;
    busy = true;
    const btn = panel.querySelector("[data-save]");
    btn.disabled = true;
    btn.textContent = "Saving…";

    safeSend(
      { type: "save", ctx, messages, model, topics: getTopicsInput(), related: getSelectedRelated() },
      (res, err) => {
        busy = false;
        if (!panel) return;
        btn.disabled = false;
        btn.textContent = "Save to Obsidian";
        if (err) { addMsg("err", err); return; }
        if (!res) {
          addMsg("err", "No response from extension background. Try reloading the page.");
          return;
        }
        if (!res.ok) { addMsg("err", res.error); return; }
        const topics = res.topics && res.topics.length ? ` Topics: ${res.topics.join(", ")}.` : "";
        addMsg("info", `Saved to "${res.folder}" in your vault.${topics}`);
        refreshRevisitBadge();
      }
    );
  }

  // ----------------------------------------- past highlights on this page
  function closeRevisitList() {
    if (revisitList) { revisitList.remove(); revisitList = null; }
  }

  function removeRevisitBadge() {
    closeRevisitList();
    if (revisitBadge) { revisitBadge.remove(); revisitBadge = null; }
  }

  function showRevisitBadge(saves) {
    ensureShadow();
    removeRevisitBadge();
    if (!saves.length) return;

    revisitBadge = document.createElement("div");
    revisitBadge.className = "revisit";
    revisitBadge.setAttribute("contenteditable", "false");
    revisitBadge.title = "Highlights you saved on this page";

    const label = document.createElement("span");
    label.textContent = `✦ ${saves.length} highlight${saves.length === 1 ? "" : "s"} here`;
    revisitBadge.appendChild(label);

    const x = document.createElement("button");
    x.className = "x";
    x.textContent = "✕";
    x.title = "Hide";
    x.addEventListener("click", e => {
      e.stopPropagation();
      removeRevisitBadge();
    });
    revisitBadge.appendChild(x);

    revisitBadge.addEventListener("mousedown", e => e.stopPropagation());
    revisitBadge.addEventListener("click", e => {
      e.stopPropagation();
      if (revisitList) { closeRevisitList(); return; }
      openRevisitList(saves);
    });

    shadow.appendChild(revisitBadge);
  }

  function openRevisitList(saves) {
    closeRevisitList();
    revisitList = document.createElement("div");
    revisitList.className = "rlist";
    revisitList.setAttribute("contenteditable", "false");
    revisitList.addEventListener("mousedown", e => e.stopPropagation());

    const hdr = document.createElement("div");
    hdr.className = "rhdr";
    hdr.textContent = "Saved on this page";
    revisitList.appendChild(hdr);

    for (const s of saves.slice(0, 20)) {
      const card = document.createElement("div");
      card.className = "rcard";
      const rt = document.createElement("div");
      rt.className = "rt";
      rt.textContent = (s.kind === "image" ? "🖼 " : "") + s.highlight;
      const rm = document.createElement("div");
      rm.className = "rm";
      const bits = [(s.date || "").slice(0, 10)];
      if (s.kind === "image") bits.push("image");
      if (s.topics && s.topics.length) bits.push(s.topics.slice(0, 3).join(", "));
      rm.textContent = bits.filter(Boolean).join(" · ");
      card.appendChild(rt);
      card.appendChild(rm);
      card.addEventListener("click", e => {
        e.stopPropagation();
        const found = s.imageSrc ? locateImage(s.imageSrc) : locateHighlight(s.highlight);
        if (!found) {
          rm.textContent = "Couldn't find this passage on the page anymore.";
          rm.className = "rm warn";
          setTimeout(() => {
            rm.textContent = bits.filter(Boolean).join(" · ");
            rm.className = "rm";
          }, 2500);
        }
      });
      revisitList.appendChild(card);
    }
    shadow.appendChild(revisitList);
  }

  function absUrl(u) {
    try { return new URL(u, location.href).href; } catch (e) { return u; }
  }

  function findImgBySrc(src) {
    const target = absUrl(src);
    for (const img of document.images) {
      if (absUrl(img.currentSrc || img.src) === target) return img;
    }
    return null;
  }

  // Scroll to a previously-saved image and flash it.
  function locateImage(src) {
    const img = findImgBySrc(src);
    if (!img) return false;
    img.scrollIntoView({ block: "center" });
    try {
      const range = document.createRange();
      range.selectNode(img);
      flashRange(range);
    } catch (e) { /* still scrolled — good enough */ }
    return true;
  }

  // Find saved text in the live DOM (whitespace-insensitive, spans element
  // boundaries), scroll to it, and flash a temporary overlay on it.
  function locateHighlight(text) {
    const candidates = String(text).split("\n").map(s => s.trim()).filter(s => s.length >= 12);
    const needleRaw = (candidates.sort((a, b) => b.length - a.length)[0] || String(text).trim()).slice(0, 120);
    const needle = needleRaw.replace(/\s+/g, " ").toLowerCase();
    if (needle.length < 8 || !document.body) return false;

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    // Concatenate all text, remembering where each node starts.
    const nodes = [];
    let concat = "";
    let node;
    while ((node = walker.nextNode())) {
      nodes.push({ node, start: concat.length });
      concat += node.nodeValue.toLowerCase();
    }
    if (!nodes.length) return false;

    // Whitespace-normalize the page text but keep a map back to raw offsets,
    // so soft-wrapped source HTML still matches the saved selection text.
    let norm = "";
    const map = [];
    for (let i = 0; i < concat.length; i++) {
      const ch = concat[i];
      if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r" || ch === " ") {
        if (norm.endsWith(" ")) continue;
        norm += " ";
        map.push(i);
      } else {
        norm += ch;
        map.push(i);
      }
    }

    const j = norm.indexOf(needle);
    if (j === -1) return false;
    const startRaw = map[j];
    const endRaw = map[j + needle.length - 1] + 1;

    // Binary search: which node contains a given raw offset?
    const nodeAt = pos => {
      let lo = 0, hi = nodes.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (nodes[mid].start <= pos) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      return ans;
    };

    try {
      const si = nodeAt(startRaw);
      const ei = nodeAt(endRaw - 1);
      const range = document.createRange();
      range.setStart(nodes[si].node, startRaw - nodes[si].start);
      range.setEnd(nodes[ei].node, endRaw - 1 - nodes[ei].start + 1);
      const anchorEl = nodes[si].node.parentElement;
      if (anchorEl) anchorEl.scrollIntoView({ block: "center" });
      flashRange(range);
      return true;
    } catch (e) {
      return false;
    }
  }

  function flashRange(range) {
    ensureShadow();
    // Wait a beat for scrollIntoView to settle before measuring.
    setTimeout(() => {
      const rects = Array.from(range.getClientRects()).slice(0, 12);
      const boxes = [];
      for (const r of rects) {
        if (!r.width && !r.height) continue;
        const b = document.createElement("div");
        b.className = "rflash";
        b.style.top = `${r.top - 2}px`;
        b.style.left = `${r.left - 2}px`;
        b.style.width = `${r.width + 4}px`;
        b.style.height = `${r.height + 4}px`;
        shadow.appendChild(b);
        boxes.push(b);
      }
      setTimeout(() => boxes.forEach(b => { b.style.opacity = "0"; }), 900);
      setTimeout(() => boxes.forEach(b => b.remove()), 1900);
    }, 90);
  }

  function refreshRevisitBadge() {
    try {
      chrome.runtime.sendMessage({ type: "getPageSaves", url: location.href }, res => {
        if (chrome.runtime.lastError || !res || !res.ok) return;
        if (res.saves && res.saves.length) showRevisitBadge(res.saves);
      });
    } catch (e) { /* extension context gone (e.g. after update) */ }
  }

  if (document.readyState === "complete") {
    setTimeout(refreshRevisitBadge, 800);
  } else {
    window.addEventListener("load", () => setTimeout(refreshRevisitBadge, 800));
  }

  // Background → content: context-menu "Ask about this image"
  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === "openImagePanel" && msg.src) openImagePanel(msg.src);
  });
})();
