import {
  detectRoutingEngine,
  getBrowserApi,
  showDownloadInFolder,
} from "../shared/browser-api.js";
import {
  expandFolderTemplate,
  normalizeExtensions,
  normalizeMimeTypes,
  normalizeRule,
  resolveDownloadRoute,
  validateRegex,
} from "../shared/matcher.js";
import {
  buildExportPayload,
  clearHistory,
  initializeStorage,
  loadHistory,
  mergeImportedRules,
  parseImportPayload,
  resetToDefaults,
  saveRules,
  saveSettings,
} from "../shared/storage.js";

const api = getBrowserApi();

let state = {
  settings: {
    enabled: true,
    conflictAction: "uniquify",
    fallbackFolder: "",
    recordHistory: true,
    maxHistoryItems: 200,
  },
  rules: [],
  history: [],
  ruleFilter: "",
  historyFilter: "",
  historyStatus: "all",
  dragIndex: null,
};

const els = {
  globalEnabledToggle: document.getElementById("globalEnabledToggle"),
  globalToggleLabel: document.getElementById("globalToggleLabel"),
  addRuleBtn: document.getElementById("addRuleBtn"),
  emptyAddRuleBtn: document.getElementById("emptyAddRuleBtn"),
  tabs: Array.from(document.querySelectorAll(".tab")),
  panels: {
    rules: document.getElementById("panel-rules"),
    history: document.getElementById("panel-history"),
    settings: document.getElementById("panel-settings"),
  },
  tabRuleCount: document.getElementById("tabRuleCount"),
  tabHistoryCount: document.getElementById("tabHistoryCount"),

  // Tester
  testFilename: document.getElementById("testFilename"),
  testMime: document.getElementById("testMime"),
  testerResult: document.getElementById("testerResult"),

  // Rules
  ruleSearchInput: document.getElementById("ruleSearchInput"),
  rulesList: document.getElementById("rulesList"),
  emptyRules: document.getElementById("emptyRules"),

  // History
  historySearchInput: document.getElementById("historySearchInput"),
  historyStatusFilter: document.getElementById("historyStatusFilter"),
  historyBody: document.getElementById("historyBody"),
  emptyHistory: document.getElementById("emptyHistory"),
  exportHistoryBtn: document.getElementById("exportHistoryBtn"),
  clearHistoryBtn: document.getElementById("clearHistoryBtn"),

  // Settings & Backup
  settingsForm: document.getElementById("settingsForm"),
  settingConflictAction: document.getElementById("settingConflictAction"),
  settingFallbackFolder: document.getElementById("settingFallbackFolder"),
  settingRecordHistory: document.getElementById("settingRecordHistory"),
  settingMaxHistory: document.getElementById("settingMaxHistory"),
  exportJsonBtn: document.getElementById("exportJsonBtn"),
  importJsonBtn: document.getElementById("importJsonBtn"),
  importFileInput: document.getElementById("importFileInput"),
  importIncludeSettings: document.getElementById("importIncludeSettings"),
  resetDefaultsBtn: document.getElementById("resetDefaultsBtn"),
  engineInfoText: document.getElementById("engineInfoText"),

  // Modal
  ruleDialog: document.getElementById("ruleDialog"),
  ruleDialogTitle: document.getElementById("ruleDialogTitle"),
  ruleForm: document.getElementById("ruleForm"),
  closeDialogBtn: document.getElementById("closeDialogBtn"),
  cancelDialogBtn: document.getElementById("cancelDialogBtn"),
  ruleId: document.getElementById("ruleId"),
  ruleName: document.getElementById("ruleName"),
  ruleFolder: document.getElementById("ruleFolder"),
  folderPreview: document.getElementById("folderPreview"),
  ruleExtensions: document.getElementById("ruleExtensions"),
  ruleMimeTypes: document.getElementById("ruleMimeTypes"),
  ruleFilenamePattern: document.getElementById("ruleFilenamePattern"),
  ruleFilenameMatchType: document.getElementById("ruleFilenameMatchType"),
  regexValidationMsg: document.getElementById("regexValidationMsg"),
  ruleMatchMode: document.getElementById("ruleMatchMode"),
  ruleConflictAction: document.getElementById("ruleConflictAction"),
  ruleCaseSensitive: document.getElementById("ruleCaseSensitive"),
  ruleEnabled: document.getElementById("ruleEnabled"),
  ruleFormError: document.getElementById("ruleFormError"),

  toast: document.getElementById("toast"),
};

let toastTimer = null;

function showToast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, 3000);
}

function downloadJsonFile(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function switchTab(tabName) {
  const valid = ["rules", "history", "settings"].includes(tabName) ? tabName : "rules";
  for (const tabBtn of els.tabs) {
    const isActive = tabBtn.dataset.tab === valid;
    tabBtn.classList.toggle("active", isActive);
    tabBtn.setAttribute("aria-selected", String(isActive));
  }
  for (const [key, panel] of Object.entries(els.panels)) {
    panel.classList.toggle("active", key === valid);
  }
  if (window.location.hash !== `#${valid}`) {
    window.history.replaceState(null, "", `#${valid}`);
  }
}

function renderGlobalHeader() {
  els.globalEnabledToggle.checked = state.settings.enabled;
  els.globalToggleLabel.textContent = state.settings.enabled
    ? "Routing Active"
    : "Routing Paused";
  els.tabRuleCount.textContent = String(state.rules.length);
  els.tabHistoryCount.textContent = String(state.history.length);
}

function renderTester() {
  const filename = els.testFilename.value.trim();
  const mime = els.testMime.value.trim();

  if (!filename && !mime) {
    els.testerResult.className = "tester-result muted";
    els.testerResult.textContent = "Type a filename or MIME type above to test your rules.";
    return;
  }

  const testSettings = { ...state.settings, enabled: true };
  const route = resolveDownloadRoute(
    { filename: filename || "untitled", mime },
    state.rules,
    testSettings
  );

  els.testerResult.replaceChildren();

  if (route.matched && route.targetFilename) {
    els.testerResult.className = "tester-result matched";
    const strong = document.createElement("strong");
    strong.textContent = route.rule
      ? `Matched "${route.rule.name}"`
      : "Matched Fallback Folder";

    const pathSpan = document.createElement("span");
    pathSpan.className = "tester-path";
    pathSpan.textContent = `Downloads/${route.targetFilename}`;

    const reasonText = route.reasons.length ? ` (${route.reasons.join(" + ")})` : "";
    const pausedNote = !state.settings.enabled ? " — Note: global routing is currently paused." : "";

    els.testerResult.append(
      strong,
      document.createTextNode(`${reasonText} → `),
      pathSpan,
      document.createTextNode(` [${route.conflictAction}]${pausedNote}`)
    );
  } else {
    els.testerResult.className = "tester-result unmatched";
    els.testerResult.textContent = `No rule matched — file will save to default Downloads/${filename || "untitled"}.`;
  }
}

function createChip(text, extraClass = "") {
  const span = document.createElement("span");
  span.className = `chip ${extraClass}`.trim();
  span.textContent = text;
  return span;
}

function renderRules() {
  els.rulesList.replaceChildren();
  const query = state.ruleFilter.trim().toLowerCase();

  const indexed = state.rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => {
      if (!query) return true;
      const hay = [
        rule.name,
        rule.folder,
        rule.extensions.join(" "),
        rule.mimeTypes.join(" "),
        rule.filenamePattern,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(query);
    });

  if (indexed.length === 0) {
    els.emptyRules.classList.remove("hidden");
    return;
  }
  els.emptyRules.classList.add("hidden");

  const allowDrag = !query;

  for (const { rule, index } of indexed) {
    const card = document.createElement("div");
    card.className = `rule-card${rule.enabled ? "" : " disabled"}`;
    card.draggable = allowDrag;
    card.dataset.index = String(index);

    if (allowDrag) {
      card.addEventListener("dragstart", (e) => {
        state.dragIndex = index;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        state.dragIndex = null;
        card.classList.remove("dragging");
        els.rulesList.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over"));
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (state.dragIndex !== null && state.dragIndex !== index) {
          card.classList.add("drag-over");
        }
      });
      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over");
      });
      card.addEventListener("drop", async (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        if (state.dragIndex === null || state.dragIndex === index) return;
        await reorderRule(state.dragIndex, index);
      });
    }

    const handle = document.createElement("div");
    handle.className = "drag-handle";
    handle.textContent = "⋮⋮";
    handle.title = allowDrag ? "Drag to reorder priority" : "Clear filter to drag-reorder";

    const main = document.createElement("div");
    main.className = "rule-main";

    const header = document.createElement("div");
    header.className = "rule-header";

    const title = document.createElement("span");
    title.className = "rule-title";
    title.textContent = rule.name;

    const folderBadge = document.createElement("span");
    folderBadge.className = "folder-badge";
    folderBadge.textContent = `Downloads/${rule.folder || "(root)"}/`;

    const modeBadge = document.createElement("span");
    modeBadge.className = "mode-badge";
    modeBadge.textContent = rule.matchMode === "all" ? "Match ALL" : "Match ANY";

    header.append(title, folderBadge, modeBadge);

    if (rule.conflictAction !== "inherit") {
      const conflictBadge = document.createElement("span");
      conflictBadge.className = "mode-badge";
      conflictBadge.textContent = rule.conflictAction;
      header.append(conflictBadge);
    }

    const chips = document.createElement("div");
    chips.className = "rule-chips";

    const maxExtPreview = 10;
    rule.extensions.slice(0, maxExtPreview).forEach((ext) => {
      chips.append(createChip(`.${ext}`));
    });
    if (rule.extensions.length > maxExtPreview) {
      chips.append(createChip(`+${rule.extensions.length - maxExtPreview} more`));
    }

    rule.mimeTypes.forEach((mime) => {
      chips.append(createChip(`mime:${mime}`, "chip-mime"));
    });

    if (rule.filenamePattern) {
      const label =
        rule.filenameMatchType === "regex"
          ? `regex:/${rule.filenamePattern}/${rule.caseSensitive ? "" : "i"}`
          : `name:"${rule.filenamePattern}"`;
      chips.append(createChip(label, "chip-pattern"));
    }

    main.append(header, chips);

    const actions = document.createElement("div");
    actions.className = "rule-actions";

    // Enable switch
    const toggleLabel = document.createElement("label");
    toggleLabel.className = "switch small";
    toggleLabel.title = rule.enabled ? "Disable rule" : "Enable rule";
    const toggleInput = document.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.checked = rule.enabled;
    toggleInput.addEventListener("change", async () => {
      state.rules[index].enabled = toggleInput.checked;
      state.rules = await saveRules(state.rules, api);
      renderRules();
      renderTester();
    });
    const slider = document.createElement("span");
    slider.className = "slider";
    toggleLabel.append(toggleInput, slider);

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "icon-btn";
    upBtn.textContent = "↑";
    upBtn.title = "Move higher priority";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => reorderRule(index, index - 1));

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "icon-btn";
    downBtn.textContent = "↓";
    downBtn.title = "Move lower priority";
    downBtn.disabled = index === state.rules.length - 1;
    downBtn.addEventListener("click", () => reorderRule(index, index + 1));

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-secondary btn-xs";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openRuleDialog(rule));

    const dupBtn = document.createElement("button");
    dupBtn.type = "button";
    dupBtn.className = "icon-btn";
    dupBtn.textContent = "⧉";
    dupBtn.title = "Duplicate rule";
    dupBtn.addEventListener("click", async () => {
      const copy = normalizeRule({
        ...rule,
        id: `rule-${Date.now()}`,
        name: `${rule.name} (Copy)`,
      });
      const next = [...state.rules];
      next.splice(index + 1, 0, copy);
      state.rules = await saveRules(next, api);
      renderAll();
      showToast(`Duplicated "${rule.name}"`);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "icon-btn danger";
    delBtn.textContent = "✕";
    delBtn.title = "Delete rule";
    delBtn.addEventListener("click", async () => {
      if (!window.confirm(`Delete rule "${rule.name}"?`)) return;
      state.rules = await saveRules(
        state.rules.filter((r) => r.id !== rule.id),
        api
      );
      renderAll();
      showToast(`Deleted "${rule.name}"`);
    });

    actions.append(toggleLabel, upBtn, downBtn, editBtn, dupBtn, delBtn);
    card.append(handle, main, actions);
    els.rulesList.append(card);
  }
}

async function reorderRule(fromIndex, toIndex) {
  if (fromIndex === toIndex || toIndex < 0 || toIndex >= state.rules.length) return;
  const next = [...state.rules];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  state.rules = await saveRules(next, api);
  renderRules();
  renderTester();
}

function renderHistory() {
  els.historyBody.replaceChildren();
  const query = state.historyFilter.trim().toLowerCase();
  const statusFilter = state.historyStatus;

  const filtered = state.history.filter((entry) => {
    if (statusFilter !== "all" && entry.status !== statusFilter) return false;
    if (!query) return true;
    const hay = [
      entry.originalFilename,
      entry.targetFilename,
      entry.folder,
      entry.ruleName,
      entry.mime,
      entry.note,
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(query);
  });

  if (filtered.length === 0) {
    els.emptyHistory.classList.remove("hidden");
    return;
  }
  els.emptyHistory.classList.add("hidden");

  for (const item of filtered) {
    const tr = document.createElement("tr");

    const timeTd = document.createElement("td");
    timeTd.textContent = item.timestamp
      ? new Date(item.timestamp).toLocaleString()
      : "—";

    const fileTd = document.createElement("td");
    fileTd.className = "mono-cell";
    fileTd.textContent = item.originalFilename || "(unnamed)";
    if (item.mime) {
      const sub = document.createElement("span");
      sub.className = "reason-sub";
      sub.textContent = item.mime;
      fileTd.append(sub);
    }

    const destTd = document.createElement("td");
    destTd.className = "mono-cell";
    destTd.textContent = `Downloads/${item.targetFilename || item.originalFilename}`;

    const ruleTd = document.createElement("td");
    ruleTd.textContent = item.ruleName || "Default";
    if (item.reasons?.length) {
      const sub = document.createElement("span");
      sub.className = "reason-sub";
      sub.textContent = item.reasons.join(" · ");
      ruleTd.append(sub);
    }

    const statusTd = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = `status-pill ${item.status || "routed"}`;
    pill.textContent = item.status || "routed";
    statusTd.append(pill);
    if (item.note) {
      const noteSub = document.createElement("span");
      noteSub.className = "reason-sub";
      noteSub.textContent = item.note;
      statusTd.append(noteSub);
    }

    const actionTd = document.createElement("td");
    if (typeof item.downloadId === "number") {
      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "btn btn-secondary btn-xs";
      showBtn.textContent = "Show";
      showBtn.addEventListener("click", () => showDownloadInFolder(item.downloadId, api));
      actionTd.append(showBtn);
    } else {
      actionTd.textContent = "—";
    }

    tr.append(timeTd, fileTd, destTd, ruleTd, statusTd, actionTd);
    els.historyBody.append(tr);
  }
}

function renderSettings() {
  els.settingConflictAction.value = state.settings.conflictAction;
  els.settingFallbackFolder.value = state.settings.fallbackFolder;
  els.settingRecordHistory.checked = state.settings.recordHistory;
  els.settingMaxHistory.value = String(state.settings.maxHistoryItems);

  const engine = detectRoutingEngine(api);
  if (engine === "chromium-native") {
    els.engineInfoText.textContent =
      "Running in Chromium Native mode (downloads.onDeterminingFilename). All browser downloads — including authenticated and blob: downloads — are routed seamlessly before saving.";
  } else if (engine === "firefox-redownload") {
    els.engineInfoText.textContent =
      "Running in Firefox WebExtensions mode (downloads.onCreated re-routing). HTTP/HTTPS downloads are automatically routed to their target subfolders. Because Firefox does not implement downloads.onDeterminingFilename, tab-generated blob:/data: downloads stay in your default Downloads folder.";
  } else {
    els.engineInfoText.textContent =
      "Running outside a browser extension context (preview mode).";
  }
}

function renderAll() {
  renderGlobalHeader();
  renderRules();
  renderTester();
  renderHistory();
  renderSettings();
}

/* Modal editor logic */
function updateFolderPreview() {
  const expanded = expandFolderTemplate(els.ruleFolder.value, {
    extension: "pdf",
    ruleName: els.ruleName.value || "Rule",
  });
  els.folderPreview.textContent = expanded
    ? `Preview: Downloads/${expanded}/`
    : "Preview: Downloads/ (root)";
}

function updateRegexValidation() {
  if (els.ruleFilenameMatchType.value !== "regex") {
    els.regexValidationMsg.classList.add("hidden");
    return true;
  }
  const { valid, error } = validateRegex(
    els.ruleFilenamePattern.value.trim(),
    els.ruleCaseSensitive.checked
  );
  if (!valid) {
    els.regexValidationMsg.textContent = `Invalid regex: ${error}`;
    els.regexValidationMsg.classList.remove("hidden");
    return false;
  }
  els.regexValidationMsg.classList.add("hidden");
  return true;
}

function openRuleDialog(rule = null) {
  els.ruleFormError.classList.add("hidden");
  els.regexValidationMsg.classList.add("hidden");

  if (rule) {
    els.ruleDialogTitle.textContent = "Edit Rule";
    els.ruleId.value = rule.id;
    els.ruleName.value = rule.name;
    els.ruleFolder.value = rule.folder;
    els.ruleExtensions.value = rule.extensions.join(", ");
    els.ruleMimeTypes.value = rule.mimeTypes.join(", ");
    els.ruleFilenamePattern.value = rule.filenamePattern;
    els.ruleFilenameMatchType.value = rule.filenameMatchType;
    els.ruleMatchMode.value = rule.matchMode;
    els.ruleConflictAction.value = rule.conflictAction;
    els.ruleCaseSensitive.checked = rule.caseSensitive;
    els.ruleEnabled.checked = rule.enabled;
  } else {
    els.ruleDialogTitle.textContent = "New Rule";
    els.ruleId.value = "";
    els.ruleName.value = "";
    els.ruleFolder.value = "";
    els.ruleExtensions.value = "";
    els.ruleMimeTypes.value = "";
    els.ruleFilenamePattern.value = "";
    els.ruleFilenameMatchType.value = "keyword";
    els.ruleMatchMode.value = "any";
    els.ruleConflictAction.value = "inherit";
    els.ruleCaseSensitive.checked = false;
    els.ruleEnabled.checked = true;
  }

  updateFolderPreview();
  els.ruleDialog.showModal();
  els.ruleName.focus();
}

/* Event listeners */
els.tabs.forEach((tabBtn) => {
  tabBtn.addEventListener("click", () => switchTab(tabBtn.dataset.tab));
});

els.globalEnabledToggle.addEventListener("change", async () => {
  state.settings.enabled = els.globalEnabledToggle.checked;
  state.settings = await saveSettings(state.settings, api);
  renderGlobalHeader();
  renderTester();
  showToast(state.settings.enabled ? "Download routing enabled" : "Download routing paused");
});

els.addRuleBtn.addEventListener("click", () => openRuleDialog());
els.emptyAddRuleBtn.addEventListener("click", () => openRuleDialog());
els.closeDialogBtn.addEventListener("click", () => els.ruleDialog.close());
els.cancelDialogBtn.addEventListener("click", () => els.ruleDialog.close());

els.testFilename.addEventListener("input", renderTester);
els.testMime.addEventListener("input", renderTester);

els.ruleSearchInput.addEventListener("input", () => {
  state.ruleFilter = els.ruleSearchInput.value;
  renderRules();
});

els.historySearchInput.addEventListener("input", () => {
  state.historyFilter = els.historySearchInput.value;
  renderHistory();
});

els.historyStatusFilter.addEventListener("change", () => {
  state.historyStatus = els.historyStatusFilter.value;
  renderHistory();
});

document.querySelectorAll(".token-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const token = chip.dataset.token;
    const input = els.ruleFolder;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + token + input.value.slice(end);
    input.focus();
    input.setSelectionRange(start + token.length, start + token.length);
    updateFolderPreview();
  });
});

els.ruleFolder.addEventListener("input", updateFolderPreview);
els.ruleName.addEventListener("input", updateFolderPreview);
els.ruleFilenamePattern.addEventListener("input", updateRegexValidation);
els.ruleFilenameMatchType.addEventListener("change", updateRegexValidation);
els.ruleCaseSensitive.addEventListener("change", updateRegexValidation);

els.ruleForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  els.ruleFormError.classList.add("hidden");

  const extensions = normalizeExtensions(els.ruleExtensions.value);
  const mimeTypes = normalizeMimeTypes(els.ruleMimeTypes.value);
  const filenamePattern = els.ruleFilenamePattern.value.trim();

  if (extensions.length === 0 && mimeTypes.length === 0 && !filenamePattern) {
    els.ruleFormError.textContent =
      "Please specify at least one condition (file extension, MIME type, or filename pattern).";
    els.ruleFormError.classList.remove("hidden");
    return;
  }

  if (!updateRegexValidation()) {
    return;
  }

  const folderPreview = expandFolderTemplate(els.ruleFolder.value, {
    extension: "ext",
    ruleName: els.ruleName.value,
  });
  if (!folderPreview) {
    els.ruleFormError.textContent = "Please enter a valid relative subfolder path.";
    els.ruleFormError.classList.remove("hidden");
    return;
  }

  const existingId = els.ruleId.value.trim();
  const nextRule = normalizeRule({
    id: existingId || `rule-${Date.now()}`,
    name: els.ruleName.value.trim(),
    folder: els.ruleFolder.value.trim(),
    extensions,
    mimeTypes,
    filenamePattern,
    filenameMatchType: els.ruleFilenameMatchType.value,
    matchMode: els.ruleMatchMode.value,
    conflictAction: els.ruleConflictAction.value,
    caseSensitive: els.ruleCaseSensitive.checked,
    enabled: els.ruleEnabled.checked,
  });

  if (existingId) {
    state.rules = state.rules.map((r) => (r.id === existingId ? nextRule : r));
  } else {
    state.rules = [nextRule, ...state.rules];
  }

  state.rules = await saveRules(state.rules, api);
  els.ruleDialog.close();
  renderAll();
  showToast(existingId ? `Updated "${nextRule.name}"` : `Created "${nextRule.name}"`);
});

els.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  state.settings = await saveSettings(
    {
      ...state.settings,
      conflictAction: els.settingConflictAction.value,
      fallbackFolder: els.settingFallbackFolder.value.trim(),
      recordHistory: els.settingRecordHistory.checked,
      maxHistoryItems: Number(els.settingMaxHistory.value) || 200,
    },
    api
  );
  renderAll();
  showToast("Settings saved");
});

els.exportJsonBtn.addEventListener("click", () => {
  const payload = buildExportPayload({
    rules: state.rules,
    settings: state.settings,
  });
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadJsonFile(`custom-downloads-backup-${dateStamp}.json`, payload);
  showToast("Exported rules & settings JSON");
});

els.exportHistoryBtn.addEventListener("click", () => {
  const dateStamp = new Date().toISOString().slice(0, 10);
  downloadJsonFile(`custom-downloads-history-${dateStamp}.json`, state.history);
  showToast("Exported download history JSON");
});

els.clearHistoryBtn.addEventListener("click", async () => {
  if (!window.confirm("Clear all recorded download history?")) return;
  await clearHistory(api);
  state.history = [];
  renderAll();
  showToast("History cleared");
});

els.importJsonBtn.addEventListener("click", () => {
  els.importFileInput.value = "";
  els.importFileInput.click();
});

els.importFileInput.addEventListener("change", async () => {
  const file = els.importFileInput.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const imported = parseImportPayload(text);
    const mode = document.querySelector('input[name="importMode"]:checked')?.value || "replace";

    if (mode === "merge") {
      state.rules = await saveRules(
        mergeImportedRules(state.rules, imported.rules),
        api
      );
    } else {
      state.rules = await saveRules(imported.rules, api);
    }

    if (els.importIncludeSettings.checked && imported.settings) {
      state.settings = await saveSettings(imported.settings, api);
    }

    renderAll();
    showToast(`Imported ${imported.rules.length} rule(s) (${mode})`);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Failed to import JSON", true);
  }
});

els.resetDefaultsBtn.addEventListener("click", async () => {
  if (!window.confirm("Reset all rules and settings back to preset defaults?")) return;
  const reset = await resetToDefaults(api);
  state.settings = reset.settings;
  state.rules = reset.rules;
  renderAll();
  showToast("Restored preset defaults");
});

// Live sync if popup or background updates storage
if (api?.storage?.onChanged) {
  api.storage.onChanged.addListener(async (_changes, areaName) => {
    if (areaName !== "local") return;
    const config = await initializeStorage(api);
    state.settings = config.settings;
    state.rules = config.rules;
    state.history = await loadHistory(api);
    renderAll();
  });
}

async function init() {
  const config = await initializeStorage(api);
  state.settings = config.settings;
  state.rules = config.rules;
  state.history = await loadHistory(api);
  renderAll();

  const hashTab = window.location.hash.replace(/^#/, "");
  if (hashTab) {
    switchTab(hashTab);
  }
}

init();
