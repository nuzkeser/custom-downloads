import {
  detectRoutingEngine,
  getBrowserApi,
  openOptionsPage,
  showDownloadInFolder,
} from "../shared/browser-api.js";
import { normalizeExtensions, normalizeRule, sanitizeFolderPath } from "../shared/matcher.js";
import {
  initializeStorage,
  loadHistory,
  saveRules,
  saveSettings,
} from "../shared/storage.js";

const api = getBrowserApi();

const els = {
  globalToggle: document.getElementById("globalToggle"),
  statusSubtitle: document.getElementById("statusSubtitle"),
  activeRulesCount: document.getElementById("activeRulesCount"),
  routedCount: document.getElementById("routedCount"),
  openOptionsBtn: document.getElementById("openOptionsBtn"),
  viewHistoryBtn: document.getElementById("viewHistoryBtn"),
  toggleQuickAddBtn: document.getElementById("toggleQuickAddBtn"),
  quickAddForm: document.getElementById("quickAddForm"),
  quickExt: document.getElementById("quickExt"),
  quickFolder: document.getElementById("quickFolder"),
  quickAddFeedback: document.getElementById("quickAddFeedback"),
  recentList: document.getElementById("recentList"),
  emptyRecent: document.getElementById("emptyRecent"),
  engineBadge: document.getElementById("engineBadge"),
};

let currentConfig = { settings: { enabled: true }, rules: [] };
let currentHistory = [];

function formatRelativeTime(iso) {
  if (!iso) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function renderStatus() {
  const { settings, rules } = currentConfig;
  els.globalToggle.checked = settings.enabled;
  els.statusSubtitle.textContent = settings.enabled
    ? "Automatic routing active"
    : "Paused — using default folder";
  els.statusSubtitle.classList.toggle("paused", !settings.enabled);
  els.activeRulesCount.textContent = String(rules.filter((r) => r.enabled).length);
  els.routedCount.textContent = String(
    currentHistory.filter((h) => h.status === "routed").length
  );

  const engine = detectRoutingEngine(api);
  els.engineBadge.textContent =
    engine === "chromium-native"
      ? "Engine: Chromium Native"
      : engine === "firefox-redownload"
        ? "Engine: Firefox WebExtensions"
        : "Engine: Preview Mode";
}

function renderRecent() {
  els.recentList.replaceChildren();
  const recent = currentHistory.slice(0, 6);

  if (recent.length === 0) {
    els.emptyRecent.classList.remove("hidden");
    return;
  }

  els.emptyRecent.classList.add("hidden");
  for (const item of recent) {
    const li = document.createElement("li");
    li.className = "recent-item";

    const main = document.createElement("div");
    main.className = "recent-main";

    const nameEl = document.createElement("div");
    nameEl.className = "recent-filename";
    nameEl.textContent = item.originalFilename || "(unnamed file)";
    nameEl.title = item.targetFilename || item.originalFilename;

    const meta = document.createElement("div");
    meta.className = "recent-meta";

    const dot = document.createElement("span");
    dot.className = `status-dot ${item.status || "routed"}`;
    dot.title = item.note || item.status;

    const folderTag = document.createElement("span");
    folderTag.className = "folder-tag";
    folderTag.textContent = item.folder ? `${item.folder}/` : "Downloads/";
    folderTag.title = `Downloads/${item.targetFilename}`;

    const timeEl = document.createElement("span");
    timeEl.textContent = formatRelativeTime(item.timestamp);

    meta.append(dot, folderTag, timeEl);
    main.append(nameEl, meta);
    li.append(main);

    if (typeof item.downloadId === "number") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "reveal-btn";
      btn.textContent = "Show";
      btn.title = "Reveal file in folder";
      btn.addEventListener("click", () => showDownloadInFolder(item.downloadId, api));
      li.append(btn);
    }

    els.recentList.append(li);
  }
}

async function refresh() {
  currentConfig = await initializeStorage(api);
  currentHistory = await loadHistory(api);
  renderStatus();
  renderRecent();
}

function openOptionsToTab(tab) {
  if (api?.tabs?.create && api?.runtime?.getURL) {
    const url = api.runtime.getURL(`options/options.html#${tab}`);
    api.tabs.create({ url });
  } else {
    openOptionsPage(api);
  }
  window.close();
}

els.globalToggle.addEventListener("change", async () => {
  currentConfig.settings.enabled = els.globalToggle.checked;
  currentConfig.settings = await saveSettings(currentConfig.settings, api);
  renderStatus();
});

els.openOptionsBtn.addEventListener("click", () => openOptionsToTab("rules"));
els.viewHistoryBtn.addEventListener("click", () => openOptionsToTab("history"));

els.toggleQuickAddBtn.addEventListener("click", () => {
  const isHidden = els.quickAddForm.classList.toggle("hidden");
  els.toggleQuickAddBtn.setAttribute("aria-expanded", String(!isHidden));
  if (!isHidden) {
    els.quickExt.focus();
  }
});

els.quickAddForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const extensions = normalizeExtensions(els.quickExt.value);
  const folder = sanitizeFolderPath(els.quickFolder.value);

  if (extensions.length === 0) {
    els.quickAddFeedback.textContent = "Enter at least one extension.";
    els.quickAddFeedback.classList.add("error");
    return;
  }
  if (!folder) {
    els.quickAddFeedback.textContent = "Enter a valid subfolder name.";
    els.quickAddFeedback.classList.add("error");
    return;
  }

  const newRule = normalizeRule({
    id: `rule-${Date.now()}`,
    name: `${folder} (${extensions.slice(0, 2).map((e) => `.${e}`).join(", ")})`,
    enabled: true,
    folder,
    matchMode: "any",
    extensions,
    mimeTypes: [],
    filenamePattern: "",
    filenameMatchType: "keyword",
    caseSensitive: false,
    conflictAction: "inherit",
  });

  // Prepend quick-added rule so it takes priority over broad presets
  currentConfig.rules = await saveRules([newRule, ...currentConfig.rules], api);
  els.quickExt.value = "";
  els.quickFolder.value = "";
  els.quickAddFeedback.textContent = `Added rule → Downloads/${folder}/`;
  els.quickAddFeedback.classList.remove("error");
  renderStatus();
});

refresh();
