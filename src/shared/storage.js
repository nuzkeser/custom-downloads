/**
 * Storage layer for settings, rules, history, and JSON import/export.
 */

import { getBrowserApi, storageGet, storageSet } from "./browser-api.js";
import { SCHEMA_VERSION, cloneDefaults } from "./defaults.js";
import { normalizeRule, normalizeSettings } from "./matcher.js";

export const STORAGE_KEYS = {
  SCHEMA_VERSION: "schemaVersion",
  SETTINGS: "settings",
  RULES: "rules",
  HISTORY: "history",
};

/**
 * Initialize storage with preset defaults on first install (does not overwrite existing user data).
 */
export async function initializeStorage(api = getBrowserApi()) {
  const existing = await storageGet(
    [STORAGE_KEYS.SETTINGS, STORAGE_KEYS.RULES, STORAGE_KEYS.HISTORY],
    api
  );
  const defaults = cloneDefaults();
  const updates = {};

  if (!existing.settings) {
    updates.settings = defaults.settings;
  }
  if (!Array.isArray(existing.rules)) {
    updates.rules = defaults.rules;
  }
  if (!Array.isArray(existing.history)) {
    updates.history = [];
  }
  updates.schemaVersion = SCHEMA_VERSION;

  if (Object.keys(updates).length > 1 || !existing.settings || !Array.isArray(existing.rules)) {
    await storageSet(updates, api);
  }

  return loadConfig(api);
}

/**
 * Load normalized settings and rules from storage.
 */
export async function loadConfig(api = getBrowserApi()) {
  const data = await storageGet([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.RULES], api);
  const defaults = cloneDefaults();

  const settings = data.settings
    ? normalizeSettings(data.settings)
    : defaults.settings;

  const rules = Array.isArray(data.rules)
    ? data.rules.map((r, i) => normalizeRule(r, i))
    : defaults.rules;

  return { settings, rules };
}

export async function saveSettings(settings, api = getBrowserApi()) {
  const normalized = normalizeSettings(settings);
  await storageSet({ [STORAGE_KEYS.SETTINGS]: normalized }, api);
  return normalized;
}

export async function saveRules(rules, api = getBrowserApi()) {
  const normalized = Array.isArray(rules)
    ? rules.map((r, i) => normalizeRule(r, i))
    : [];
  await storageSet({ [STORAGE_KEYS.RULES]: normalized }, api);
  return normalized;
}

export async function resetToDefaults(api = getBrowserApi()) {
  const defaults = cloneDefaults();
  await storageSet(
    {
      [STORAGE_KEYS.SCHEMA_VERSION]: SCHEMA_VERSION,
      [STORAGE_KEYS.SETTINGS]: defaults.settings,
      [STORAGE_KEYS.RULES]: defaults.rules,
    },
    api
  );
  return { settings: defaults.settings, rules: defaults.rules };
}

export async function loadHistory(api = getBrowserApi()) {
  const data = await storageGet([STORAGE_KEYS.HISTORY], api);
  return Array.isArray(data.history) ? data.history : [];
}

export async function appendHistoryEntry(entry, maxItems = 200, api = getBrowserApi()) {
  const current = await loadHistory(api);
  const record = {
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    downloadId: typeof entry.downloadId === "number" ? entry.downloadId : null,
    originalFilename: entry.originalFilename || "",
    targetFilename: entry.targetFilename || "",
    folder: entry.folder || "",
    ruleId: entry.ruleId || null,
    ruleName: entry.ruleName || (entry.usedFallback ? "Fallback Folder" : "Default"),
    reasons: Array.isArray(entry.reasons) ? entry.reasons : [],
    mime: entry.mime || "",
    url: entry.url || "",
    status: entry.status || "routed", // "routed" | "skipped" | "error"
    note: entry.note || "",
  };

  const next = [record, ...current].slice(0, Math.max(10, maxItems));
  await storageSet({ [STORAGE_KEYS.HISTORY]: next }, api);
  return record;
}

export async function clearHistory(api = getBrowserApi()) {
  await storageSet({ [STORAGE_KEYS.HISTORY]: [] }, api);
}

/**
 * Serialize current rules and settings into a portable JSON export payload.
 */
export function buildExportPayload({ rules, settings }) {
  return {
    app: "Custom Downloads",
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    settings: normalizeSettings(settings),
    rules: Array.isArray(rules) ? rules.map((r, i) => normalizeRule(r, i)) : [],
  };
}

/**
 * Parse and validate an imported JSON string or object.
 * Supports full export payloads ({ rules, settings }) or bare rule arrays ([...]).
 */
export function parseImportPayload(rawInput) {
  let parsed;
  if (typeof rawInput === "string") {
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      throw new Error(`Invalid JSON: ${err.message}`);
    }
  } else if (rawInput && typeof rawInput === "object") {
    parsed = rawInput;
  } else {
    throw new Error("Import data must be a JSON string or object.");
  }

  let rawRules;
  let rawSettings = null;

  if (Array.isArray(parsed)) {
    rawRules = parsed;
  } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.rules)) {
    rawRules = parsed.rules;
    if (parsed.settings && typeof parsed.settings === "object") {
      rawSettings = parsed.settings;
    }
  } else {
    throw new Error('JSON must contain a "rules" array (or be an array of rules).');
  }

  const seenIds = new Set();
  const rules = rawRules.map((raw, idx) => {
    const rule = normalizeRule(raw, idx);
    while (seenIds.has(rule.id)) {
      rule.id = `${rule.id}-${idx + 1}`;
    }
    seenIds.add(rule.id);
    return rule;
  });

  return {
    rules,
    settings: rawSettings ? normalizeSettings(rawSettings) : null,
  };
}

/**
 * Merge imported rules into existing rules (avoids duplicate IDs by generating fresh IDs on collision).
 */
export function mergeImportedRules(existingRules, importedRules) {
  const existingIds = new Set(existingRules.map((r) => r.id));
  const additions = importedRules.map((rule, idx) => {
    let nextId = rule.id;
    let suffix = 1;
    while (existingIds.has(nextId)) {
      nextId = `${rule.id}-imported-${suffix++}`;
    }
    existingIds.add(nextId);
    return normalizeRule({ ...rule, id: nextId }, existingRules.length + idx);
  });
  return [...existingRules, ...additions];
}
