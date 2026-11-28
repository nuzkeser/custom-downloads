#!/usr/bin/env node
/**
 * Zero-dependency cross-browser build script for Custom Downloads.
 * Produces ready-to-load packages in:
 *   - dist/chromium/   (+ dist/custom-downloads-chromium.zip if `zip` is available)
 *   - dist/firefox/    (+ dist/custom-downloads-firefox.xpi  if `zip` is available)
 *
 * For Firefox MV3, bundles the background entrypoint into a classic synchronous IIFE
 * (no `"type": "module"`) so Firefox's event page reliably wakes up on `downloads.onCreated`
 * and `downloads.onChanged` even after going idle ("Stopped").
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const MANIFESTS_DIR = path.join(ROOT, "manifests");
const DIST_DIR = path.join(ROOT, "dist");

const FIREFOX_BG_MODULES = [
  "shared/browser-api.js",
  "shared/defaults.js",
  "shared/matcher.js",
  "shared/storage.js",
  "background/router.js",
  "background/service-worker.js",
];

const TARGETS = [
  {
    name: "chromium",
    manifest: path.join(MANIFESTS_DIR, "manifest.chromium.json"),
    archive: "custom-downloads-chromium.zip",
    bundleClassicBackground: false,
  },
  {
    name: "firefox",
    manifest: path.join(MANIFESTS_DIR, "manifest.firefox.json"),
    archive: "custom-downloads-firefox.xpi",
    bundleClassicBackground: true,
  },
];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Strip static ES module `import ... from "...";` and leading `export ` keywords
 * so the background script runs as a synchronous classic script in Firefox MV3.
 */
function stripModuleSyntax(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "");
}

function buildFirefoxClassicBackground(outDir) {
  const parts = [
    "// Auto-generated classic synchronous background bundle for Firefox MV3 event-page wakeups.",
    "(() => {",
    '  "use strict";',
  ];

  for (const relPath of FIREFOX_BG_MODULES) {
    const absPath = path.join(SRC_DIR, relPath);
    const raw = fs.readFileSync(absPath, "utf8");
    parts.push(`\n  // --- ${relPath} ---`);
    parts.push(stripModuleSyntax(raw));
  }

  parts.push("})();\n");

  const bundlePath = path.join(outDir, "background", "service-worker.js");
  fs.writeFileSync(bundlePath, parts.join("\n"), "utf8");
}

function tryZip(sourceDir, outFile) {
  try {
    if (fs.existsSync(outFile)) fs.rmSync(outFile);
    execFileSync("zip", ["-rq", outFile, "."], { cwd: sourceDir });
    return true;
  } catch {
    return false;
  }
}

function build() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  for (const target of TARGETS) {
    const outDir = path.join(DIST_DIR, target.name);
    copyDir(SRC_DIR, outDir);

    if (target.bundleClassicBackground) {
      buildFirefoxClassicBackground(outDir);
    }

    const manifestRaw = fs.readFileSync(target.manifest, "utf8");
    const parsed = JSON.parse(manifestRaw);
    fs.writeFileSync(
      path.join(outDir, "manifest.json"),
      JSON.stringify(parsed, null, 2) + "\n"
    );

    const archivePath = path.join(DIST_DIR, target.archive);
    const zipped = tryZip(outDir, archivePath);
    console.log(
      `Built ${target.name}: ${path.relative(ROOT, outDir)}` +
        (zipped ? ` (+ ${path.relative(ROOT, archivePath)})` : "")
    );
  }
}

build();
