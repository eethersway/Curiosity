let saves = [];
let activeTopic = null;

const list = document.getElementById("list");
const topicsEl = document.getElementById("topics");
const q = document.getElementById("q");

document.getElementById("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
q.addEventListener("input", render);

function matches(s, term) {
  if (!term) return true;
  const hay = [
    s.highlight,
    s.pageTitle,
    s.url,
    ...(s.topics || []),
    ...(s.questions || [])
  ].join(" ").toLowerCase();
  return term.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}

function render() {
  const term = q.value.trim();
  const filtered = saves.filter(
    s => matches(s, term) && (!activeTopic || (s.topics || []).includes(activeTopic))
  );
  list.innerHTML = "";
  if (!filtered.length) {
    list.innerHTML = `<div class="empty">${
      saves.length
        ? "No highlights match."
        : "No highlights saved yet.<br/>Select text on any page and hit <b>✦ Ask</b> or <b>Save</b>."
    }</div>`;
    return;
  }
  for (const s of filtered) {
    const card = document.createElement("div");
    card.className = "card";

    const date = document.createElement("span");
    date.className = "date";
    date.textContent = (s.date || "").slice(0, 10);
    card.appendChild(date);

    const hl = document.createElement("div");
    hl.className = "hl";
    hl.textContent = (s.kind === "image" ? "🖼 " : "") + s.highlight;
    card.appendChild(hl);

    for (const question of (s.questions || []).slice(0, 2)) {
      const qd = document.createElement("div");
      qd.className = "q";
      qd.textContent = `Q: ${question}`;
      card.appendChild(qd);
    }

    if (s.topics && s.topics.length) {
      const tp = document.createElement("div");
      tp.className = "tp";
      for (const t of s.topics) {
        const chip = document.createElement("span");
        chip.textContent = t;
        tp.appendChild(chip);
      }
      card.appendChild(tp);
    }

    const src = document.createElement("div");
    src.className = "src";
    const a = document.createElement("a");
    a.href = s.url;
    a.target = "_blank";
    a.textContent = s.pageTitle || s.url;
    src.appendChild(a);
    card.appendChild(src);

    list.appendChild(card);
  }
}

function renderTopics(known) {
  const counts = {};
  for (const s of saves) for (const t of s.topics || []) counts[t] = (counts[t] || 0) + 1;
  const sorted = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 12);
  topicsEl.innerHTML = "";
  for (const t of sorted) {
    const b = document.createElement("button");
    b.className = "chip" + (activeTopic === t ? " on" : "");
    b.textContent = `${t} (${counts[t]})`;
    b.addEventListener("click", () => {
      activeTopic = activeTopic === t ? null : t;
      renderTopics(known);
      render();
    });
    topicsEl.appendChild(b);
  }
}

chrome.storage.local.get({ recentSaves: [], knownTopics: [] }, data => {
  saves = data.recentSaves || [];
  renderTopics(data.knownTopics || []);
  render();
});
