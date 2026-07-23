const FIELDS = [
  "provider",
  "anthropicKey", "anthropicModel",
  "openaiKey", "openaiModel",
  "ollamaUrl", "ollamaModel",
  "obsidianUrl", "obsidianKey", "vaultFolder"
];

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

const $ = id => document.getElementById(id);
const status = $("status");

function showProviderBlock() {
  const active = $("provider").value;
  document.querySelectorAll(".provider-block").forEach(el => {
    el.classList.toggle("active", el.dataset.provider === active);
  });
}

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  for (const f of FIELDS) $(f).value = s[f];
  $("createTopicStubs").checked = !!s.createTopicStubs;
  showProviderBlock();
}

async function save() {
  const s = {};
  for (const f of FIELDS) s[f] = $(f).value.trim();
  s.createTopicStubs = $("createTopicStubs").checked;
  await chrome.storage.local.set(s);
  status.className = "ok";
  status.textContent = "Saved.";
  setTimeout(() => (status.textContent = ""), 2500);
}

async function test() {
  await save();
  status.className = "";
  status.textContent = "Testing…";
  chrome.runtime.sendMessage({ type: "testObsidian" }, res => {
    if (res && res.ok) {
      status.className = "ok";
      status.textContent = "Connected to Obsidian ✓";
    } else {
      status.className = "err";
      status.textContent = `Failed: ${res ? res.error : "no response"}. Is Obsidian open with Local REST API enabled (HTTP server on)?`;
    }
  });
}

$("provider").addEventListener("change", showProviderBlock);
$("save").addEventListener("click", save);
$("test").addEventListener("click", test);
load();
