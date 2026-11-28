/**
 * Pure rule-matching and destination path builder for Custom Downloads.
 * Zero browser API dependencies so it can be tested directly in Node.
 */

const COMPOUND_EXTENSIONS = [
  "tar.gz",
  "tar.bz2",
  "tar.xz",
  "tar.zst",
  "tar.lz",
  "tar.lzma",
  "d.ts",
  "user.js",
  "min.js",
  "min.css",
];

const VALID_CONFLICT_ACTIONS = new Set(["uniquify", "overwrite", "prompt"]);
const VALID_RULE_CONFLICT_ACTIONS = new Set(["inherit", "uniquify", "overwrite", "prompt"]);
const VALID_MATCH_MODES = new Set(["any", "all"]);
const VALID_FILENAME_MATCH_TYPES = new Set(["keyword", "regex"]);

/**
 * Normalize a list of file extensions from an array or comma/space-separated string.
 * Strips leading dots, trims whitespace, lowercases, and deduplicates.
 */
export function normalizeExtensions(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,;]+/)
      : [];

  const seen = new Set();
  const normalized = [];

  for (const raw of rawList) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/^\.+/, "").toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
  }
  return normalized;
}

/**
 * Normalize a list of MIME type patterns from an array or comma/newline-separated string.
 */
export function normalizeMimeTypes(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\n,;]+/)
      : [];

  const seen = new Set();
  const normalized = [];

  for (const raw of rawList) {
    if (typeof raw !== "string") continue;
    // Strip MIME parameters like "; charset=utf-8"
    const cleaned = raw.split(";")[0].trim().toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
  }
  return normalized;
}

/**
 * Extract the basename from either a relative path (Chromium) or absolute path (Firefox/Windows/Linux).
 */
export function extractBasename(filepath = "", fallbackUrl = "") {
  if (typeof filepath === "string" && filepath.trim()) {
    const normalized = filepath.replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  if (typeof fallbackUrl === "string" && fallbackUrl.trim()) {
    try {
      const urlObj = new URL(fallbackUrl);
      const parts = urlObj.pathname.split("/").filter(Boolean);
      if (parts.length > 0) {
        return decodeURIComponent(parts[parts.length - 1]);
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return "";
}

/**
 * Extract the best file extension for a basename (lowercase, without leading dot).
 * Recognizes common compound extensions like `tar.gz`.
 */
export function extractExtension(filename = "") {
  const base = extractBasename(filename);
  if (!base) return "";

  const lower = base.toLowerCase();
  // Ignore dotfiles with no subsequent extension (e.g. ".gitignore")
  const lastDot = lower.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === lower.length - 1) {
    return "";
  }

  for (const compound of COMPOUND_EXTENSIONS) {
    if (lower.endsWith("." + compound) && lower.length > compound.length + 1) {
      return compound;
    }
  }

  return lower.slice(lastDot + 1);
}

/**
 * Sanitize a single folder segment so it is safe across Linux, macOS, and Windows.
 */
export function sanitizeSegment(segment) {
  if (typeof segment !== "string") return "";
  // Remove control chars, invalid Windows/Unix path chars, and leading/trailing dots/spaces
  const cleaned = segment
    .replace(/[\x00-\x1f<>:"|?*]/g, "")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "";
  }
  return cleaned;
}

/**
 * Sanitize a relative subfolder path.
 * Never allows leading slashes, `..` traversal, backslashes, or empty segments.
 */
export function sanitizeFolderPath(rawFolder = "") {
  if (typeof rawFolder !== "string") return "";
  const segments = rawFolder
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => sanitizeSegment(seg))
    .filter(Boolean);
  return segments.join("/");
}

/**
 * Expand supported template tokens in a destination folder path:
 * {ext}, {year}, {month}, {day}, {rule}
 */
export function expandFolderTemplate(folderTemplate, context = {}) {
  if (typeof folderTemplate !== "string" || !folderTemplate.trim()) return "";

  const now = context.date instanceof Date ? context.date : new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const ext = context.extension || "other";
  const ruleName = sanitizeSegment(context.ruleName || "Custom") || "Custom";

  const expanded = folderTemplate
    .replace(/\{ext\}/gi, ext)
    .replace(/\{year\}/gi, year)
    .replace(/\{month\}/gi, month)
    .replace(/\{day\}/gi, day)
    .replace(/\{rule\}/gi, ruleName);

  return sanitizeFolderPath(expanded);
}

/**
 * Validate a regex pattern string and return { valid, error }.
 */
export function validateRegex(pattern, caseSensitive = false) {
  if (!pattern) return { valid: true, error: null };
  try {
    new RegExp(pattern, caseSensitive ? "" : "i");
    return { valid: true, error: null };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : "Invalid regex" };
  }
}

/**
 * Match a basename against a rule's normalized extension list.
 * Supports both simple extensions (e.g. `pdf`) and multi-part extensions (e.g. `tar.gz`).
 */
export function matchExtension(basename, extensions) {
  if (!basename || !Array.isArray(extensions) || extensions.length === 0) {
    return { matched: false, detail: null };
  }

  const lower = basename.toLowerCase();
  // Prefer longer extension matches first (e.g. "tar.gz" over "gz")
  const sorted = [...extensions].sort((a, b) => b.length - a.length);

  for (const ext of sorted) {
    const suffix = "." + ext;
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return { matched: true, detail: `.${ext}`, extension: ext };
    }
  }

  return { matched: false, detail: null };
}

/**
 * Match a MIME type against a list of MIME patterns.
 * Supports exact matches (`application/pdf`) and glob wildcards (`image/*`, `application/vnd.*`).
 */
export function matchMimeType(mime, mimePatterns) {
  if (!mime || !Array.isArray(mimePatterns) || mimePatterns.length === 0) {
    return { matched: false, detail: null };
  }

  const cleanMime = String(mime).split(";")[0].trim().toLowerCase();
  if (!cleanMime) return { matched: false, detail: null };

  for (const pattern of mimePatterns) {
    if (pattern === cleanMime) {
      return { matched: true, detail: pattern };
    }
    if (pattern.includes("*")) {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*");
      const re = new RegExp(`^${escaped}$`, "i");
      if (re.test(cleanMime)) {
        return { matched: true, detail: pattern };
      }
    }
  }

  return { matched: false, detail: null };
}

/**
 * Match a basename against a keyword (substring or simple `*`/`?` glob) or regular expression.
 */
export function matchFilenamePattern(
  basename,
  pattern,
  matchType = "keyword",
  caseSensitive = false
) {
  if (!basename || typeof pattern !== "string" || !pattern.trim()) {
    return { matched: false, detail: null };
  }

  const trimmed = pattern.trim();

  if (matchType === "regex") {
    try {
      const re = new RegExp(trimmed, caseSensitive ? "" : "i");
      if (re.test(basename)) {
        return { matched: true, detail: `/${trimmed}/` };
      }
    } catch {
      return { matched: false, detail: null };
    }
    return { matched: false, detail: null };
  }

  // Keyword mode: supports comma-separated keywords and optional `*` / `?` wildcards
  const keywords = trimmed
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  for (const kw of keywords) {
    if (kw.includes("*") || kw.includes("?")) {
      const escaped = kw
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".");
      const re = new RegExp(escaped, caseSensitive ? "" : "i");
      if (re.test(basename)) {
        return { matched: true, detail: `"${kw}"` };
      }
    } else {
      const haystack = caseSensitive ? basename : basename.toLowerCase();
      const needle = caseSensitive ? kw : kw.toLowerCase();
      if (haystack.includes(needle)) {
        return { matched: true, detail: `"${kw}"` };
      }
    }
  }

  return { matched: false, detail: null };
}

/**
 * Normalize and sanitize a single rule object (used on load, save, and JSON import).
 */
export function normalizeRule(rawRule, index = 0) {
  const id =
    typeof rawRule?.id === "string" && rawRule.id.trim()
      ? rawRule.id.trim()
      : `rule-${Date.now()}-${index}`;

  const name =
    typeof rawRule?.name === "string" && rawRule.name.trim()
      ? rawRule.name.trim()
      : `Rule ${index + 1}`;

  const folder = typeof rawRule?.folder === "string" ? rawRule.folder.trim() : "";

  const matchMode = VALID_MATCH_MODES.has(rawRule?.matchMode)
    ? rawRule.matchMode
    : "any";

  const filenameMatchType = VALID_FILENAME_MATCH_TYPES.has(
    rawRule?.filenameMatchType
  )
    ? rawRule.filenameMatchType
    : "keyword";

  const conflictAction = VALID_RULE_CONFLICT_ACTIONS.has(rawRule?.conflictAction)
    ? rawRule.conflictAction
    : "inherit";

  return {
    id,
    name,
    enabled: rawRule?.enabled !== false,
    folder,
    matchMode,
    extensions: normalizeExtensions(rawRule?.extensions),
    mimeTypes: normalizeMimeTypes(rawRule?.mimeTypes),
    filenamePattern:
      typeof rawRule?.filenamePattern === "string"
        ? rawRule.filenamePattern.trim()
        : "",
    filenameMatchType,
    caseSensitive: Boolean(rawRule?.caseSensitive),
    conflictAction,
  };
}

/**
 * Normalize global settings object.
 */
export function normalizeSettings(rawSettings = {}) {
  const conflictAction = VALID_CONFLICT_ACTIONS.has(rawSettings?.conflictAction)
    ? rawSettings.conflictAction
    : "uniquify";

  const maxHistoryItems = Number.isFinite(Number(rawSettings?.maxHistoryItems))
    ? Math.min(1000, Math.max(10, Math.floor(Number(rawSettings.maxHistoryItems))))
    : 200;

  return {
    enabled: rawSettings?.enabled !== false,
    conflictAction,
    fallbackFolder:
      typeof rawSettings?.fallbackFolder === "string"
        ? rawSettings.fallbackFolder.trim()
        : "",
    recordHistory: rawSettings?.recordHistory !== false,
    maxHistoryItems,
  };
}

/**
 * Evaluate a single rule against a download candidate.
 */
export function evaluateRule(rule, candidate) {
  if (!rule || !rule.enabled) return null;

  const hasExtensions = Array.isArray(rule.extensions) && rule.extensions.length > 0;
  const hasMimes = Array.isArray(rule.mimeTypes) && rule.mimeTypes.length > 0;
  const hasFilenamePattern =
    typeof rule.filenamePattern === "string" && rule.filenamePattern.trim().length > 0;

  // A rule with no active conditions never matches
  if (!hasExtensions && !hasMimes && !hasFilenamePattern) {
    return null;
  }

  const checks = [];

  if (hasExtensions) {
    const res = matchExtension(candidate.basename, rule.extensions);
    checks.push({ type: "extension", ...res });
  }
  if (hasMimes) {
    const res = matchMimeType(candidate.mime, rule.mimeTypes);
    checks.push({ type: "mime", ...res });
  }
  if (hasFilenamePattern) {
    const res = matchFilenamePattern(
      candidate.basename,
      rule.filenamePattern,
      rule.filenameMatchType,
      rule.caseSensitive
    );
    checks.push({ type: "filename", ...res });
  }

  const matchedChecks = checks.filter((c) => c.matched);
  const isMatch =
    rule.matchMode === "all"
      ? matchedChecks.length === checks.length
      : matchedChecks.length > 0;

  if (!isMatch) return null;

  const extMatch = matchedChecks.find((c) => c.type === "extension");
  const reasons = matchedChecks.map((c) => `${c.type}: ${c.detail}`);

  return {
    rule,
    matchedExtension: extMatch?.extension || extractExtension(candidate.basename),
    reasons,
  };
}

/**
 * Resolve the target download path and conflict action for a download item.
 *
 * @param {object} download - { filename, mime, url }
 * @param {Array} rules - ordered list of normalized rules
 * @param {object} settings - normalized settings
 * @param {Date} [date] - optional date override for deterministic testing
 * @returns {object} {
 *   matched: boolean,
 *   usedFallback: boolean,
 *   basename: string,
 *   folder: string,
 *   targetFilename: string | null,
 *   conflictAction: "uniquify" | "overwrite" | "prompt",
 *   rule: object | null,
 *   reasons: string[],
 * }
 */
export function resolveDownloadRoute(download, rules = [], settings = {}, date = new Date()) {
  const normSettings = normalizeSettings(settings);
  const basename = extractBasename(download?.filename, download?.url);
  const mime = typeof download?.mime === "string" ? download.mime : "";

  if (!normSettings.enabled || !basename) {
    return {
      matched: false,
      usedFallback: false,
      basename,
      folder: "",
      targetFilename: null,
      conflictAction: normSettings.conflictAction,
      rule: null,
      reasons: [],
    };
  }

  const candidate = { basename, mime, url: download?.url || "" };

  for (const rawRule of rules) {
    const rule = normalizeRule(rawRule);
    const evaluation = evaluateRule(rule, candidate);
    if (!evaluation) continue;

    const folder = expandFolderTemplate(rule.folder, {
      extension: evaluation.matchedExtension,
      ruleName: rule.name,
      date,
    });

    const conflictAction =
      rule.conflictAction !== "inherit"
        ? rule.conflictAction
        : normSettings.conflictAction;

    const targetFilename = folder ? `${folder}/${basename}` : basename;

    return {
      matched: true,
      usedFallback: false,
      basename,
      folder,
      targetFilename,
      conflictAction,
      rule,
      reasons: evaluation.reasons,
    };
  }

  // Optional fallback folder for unmatched downloads
  if (normSettings.fallbackFolder) {
    const fallbackExt = extractExtension(basename);
    const folder = expandFolderTemplate(normSettings.fallbackFolder, {
      extension: fallbackExt,
      ruleName: "Fallback",
      date,
    });
    if (folder) {
      return {
        matched: true,
        usedFallback: true,
        basename,
        folder,
        targetFilename: `${folder}/${basename}`,
        conflictAction: normSettings.conflictAction,
        rule: null,
        reasons: ["fallback folder"],
      };
    }
  }

  return {
    matched: false,
    usedFallback: false,
    basename,
    folder: "",
    targetFilename: null,
    conflictAction: normSettings.conflictAction,
    rule: null,
    reasons: [],
  };
}
