import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRESET_RULES } from "../src/shared/defaults.js";
import {
  expandFolderTemplate,
  extractBasename,
  extractExtension,
  matchExtension,
  matchFilenamePattern,
  matchMimeType,
  normalizeExtensions,
  resolveDownloadRoute,
  sanitizeFolderPath,
  validateRegex,
} from "../src/shared/matcher.js";

describe("matcher helpers", () => {
  it("normalizes extensions from comma/space strings and arrays", () => {
    assert.deepEqual(normalizeExtensions(".PDF, .png  tar.gz; PNG"), [
      "pdf",
      "png",
      "tar.gz",
    ]);
    assert.deepEqual(normalizeExtensions([".JPG", "jpg", "  .webp "]), [
      "jpg",
      "webp",
    ]);
  });

  it("extracts basenames from Chromium relative paths, Firefox absolute paths, and URLs", () => {
    assert.equal(extractBasename("report.pdf"), "report.pdf");
    assert.equal(extractBasename("/home/user/Downloads/photo.png"), "photo.png");
    assert.equal(extractBasename("C:\\Users\\Alice\\Downloads\\setup.exe"), "setup.exe");
    assert.equal(
      extractBasename("", "https://example.com/files/my%20doc.pdf?token=123"),
      "my doc.pdf"
    );
  });

  it("extracts simple and compound extensions while ignoring dotfiles", () => {
    assert.equal(extractExtension("archive.tar.gz"), "tar.gz");
    assert.equal(extractExtension("bundle.MIN.JS"), "min.js");
    assert.equal(extractExtension("photo.JPEG"), "jpeg");
    assert.equal(extractExtension(".gitignore"), "");
    assert.equal(extractExtension("README"), "");
  });

  it("sanitizes folder paths against traversal and invalid characters", () => {
    assert.equal(sanitizeFolderPath("/../../etc/passwd"), "etc/passwd");
    assert.equal(sanitizeFolderPath("  Work\\2026//Reports:Final?  "), "Work/2026/ReportsFinal");
    assert.equal(sanitizeFolderPath("..."), "");
  });

  it("expands dynamic folder tokens deterministically", () => {
    const fixedDate = new Date(2026, 10, 28); // 2026-11-28
    assert.equal(
      expandFolderTemplate("Archive/{year}/{month}/{day}/{ext}/{rule}", {
        extension: "tar.gz",
        ruleName: "Backups",
        date: fixedDate,
      }),
      "Archive/2026/11/28/tar.gz/Backups"
    );
  });
});

describe("rule matching criteria", () => {
  it("matches compound and simple extensions accurately", () => {
    assert.equal(matchExtension("backup.tar.gz", ["gz", "tar.gz"]).extension, "tar.gz");
    assert.equal(matchExtension("notes.pdf", ["pdf"]).matched, true);
    assert.equal(matchExtension("mypdf", ["pdf"]).matched, false);
    assert.equal(matchExtension(".pdf", ["pdf"]).matched, false);
  });

  it("matches exact and wildcard MIME types", () => {
    assert.equal(matchMimeType("image/webp; charset=utf-8", ["image/*"]).matched, true);
    assert.equal(matchMimeType("application/pdf", ["application/pdf"]).matched, true);
    assert.equal(matchMimeType("text/html", ["image/*"]).matched, false);
  });

  it("matches filename keywords, globs, and regex patterns", () => {
    assert.equal(matchFilenamePattern("2026-Invoice-04.pdf", "invoice", "keyword", false).matched, true);
    assert.equal(matchFilenamePattern("2026-Invoice-04.pdf", "invoice", "keyword", true).matched, false);
    assert.equal(matchFilenamePattern("report_2026_Q4.csv", "report_*_Q?.csv", "keyword", false).matched, true);
    assert.equal(matchFilenamePattern("INV-2026-991.pdf", "^INV-\\d{4}-\\d+", "regex", true).matched, true);
    assert.equal(matchFilenamePattern("bad.pdf", "[unclosed", "regex", false).matched, false);
    assert.equal(validateRegex("[unclosed").valid, false);
    assert.equal(validateRegex("^INV-\\d+$").valid, true);
  });
});

describe("resolveDownloadRoute", () => {
  it("routes files using preset rules in priority order", () => {
    const imgRoute = resolveDownloadRoute(
      { filename: "avatar.png", mime: "application/octet-stream" },
      PRESET_RULES,
      { enabled: true, conflictAction: "uniquify" }
    );
    assert.equal(imgRoute.matched, true);
    assert.equal(imgRoute.targetFilename, "Images/avatar.png");
    assert.equal(imgRoute.rule.id, "preset-images");

    const mimeOnlyRoute = resolveDownloadRoute(
      { filename: "download", mime: "application/pdf" },
      PRESET_RULES,
      { enabled: true }
    );
    assert.equal(mimeOnlyRoute.matched, true);
    assert.equal(mimeOnlyRoute.targetFilename, "Documents/download");
  });

  it("supports AND (matchMode: 'all') for combining extension + filename keyword", () => {
    const rules = [
      {
        id: "invoices",
        name: "Invoices",
        enabled: true,
        folder: "Documents/Invoices/{year}",
        matchMode: "all",
        extensions: ["pdf"],
        mimeTypes: [],
        filenamePattern: "invoice, receipt",
        filenameMatchType: "keyword",
        caseSensitive: false,
        conflictAction: "overwrite",
      },
      ...PRESET_RULES,
    ];

    const fixedDate = new Date(2026, 4, 15);
    const invoicePdf = resolveDownloadRoute(
      { filename: "april-invoice.pdf", mime: "application/pdf" },
      rules,
      { enabled: true, conflictAction: "uniquify" },
      fixedDate
    );
    assert.equal(invoicePdf.targetFilename, "Documents/Invoices/2026/april-invoice.pdf");
    assert.equal(invoicePdf.conflictAction, "overwrite");

    // Non-invoice PDF should fall through to general Documents rule
    const regularPdf = resolveDownloadRoute(
      { filename: "manual.pdf", mime: "application/pdf" },
      rules,
      { enabled: true, conflictAction: "uniquify" },
      fixedDate
    );
    assert.equal(regularPdf.targetFilename, "Documents/manual.pdf");
    assert.equal(regularPdf.conflictAction, "uniquify");
  });

  it("respects disabled rules, global pause, and optional fallback folder", () => {
    const paused = resolveDownloadRoute(
      { filename: "photo.jpg" },
      PRESET_RULES,
      { enabled: false }
    );
    assert.equal(paused.matched, false);
    assert.equal(paused.targetFilename, null);

    const fallback = resolveDownloadRoute(
      { filename: "mystery.xyz", mime: "application/octet-stream" },
      PRESET_RULES,
      { enabled: true, fallbackFolder: "Misc/{ext}" }
    );
    assert.equal(fallback.matched, true);
    assert.equal(fallback.usedFallback, true);
    assert.equal(fallback.targetFilename, "Misc/xyz/mystery.xyz");
  });
});
