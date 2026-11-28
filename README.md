# Custom Downloads Extension

A lightweight, cross-browser extension for **Chromium** (Chrome, Edge, Brave, Opera, Vivaldi, Arc) and **Firefox** that automatically routes downloaded files into custom subfolders inside your browser's default **Downloads** folder.

## Features

- **Flexible Routing Rules**: Match by **file extension** (including compound extensions like `.tar.gz`), **MIME type** (including wildcards like `image/*`), and **filename keywords/globs or regular expressions**.
- **AND / OR Logic**: Match **ANY** condition in a rule (default) or require **ALL** filled conditions (e.g., `.pdf` AND filename contains `invoice`).
- **Sensible Presets Included**: Preconfigured rules for Images, Documents & PDFs, Archives, Audio, Video, Installers & Packages, Code & Data, and Fonts.
- **Dynamic Subfolder Tokens**: Organize folders with `{ext}`, `{year}`, `{month}`, `{day}`, and `{rule}` (e.g., `Documents/Invoices/{year}/{month}`).
- **Priority Ordering & Live Rule Tester**: Reorder rules by drag-and-drop or arrow buttons (first matching enabled rule wins) and test any filename or MIME type live.
- **Popup Quick Controls**: Pause/resume routing globally, quick-add an extension rule, and view or reveal recent routed downloads.
- **Download History Log**: Searchable history of routed downloads with one-click "Show in Folder" and JSON export.
- **JSON Import & Export**: Back up your rules and settings or sync them between Chromium and Firefox (supports Replace or Merge import).

## Project Structure

```text
├── manifests/
│   ├── manifest.chromium.json   # MV3 service worker manifest
│   └── manifest.firefox.json    # MV3 background scripts + gecko settings
├── scripts/
│   ├── build.mjs                # Packages dist/chromium & dist/firefox
│   └── generate-icons.py        # Generates PNG icons
├── src/
│   ├── shared/                  # Cross-browser API, presets, rule engine, storage
│   ├── background/              # Chromium & Firefox download routing handlers
│   ├── popup/                   # Toolbar popup UI
│   ├── options/                 # Full rules, tester, history & backup UI
│   └── assets/icons/            # SVG & PNG icons
└── tests/                       # Node built-in test suite
```

## Build & Test

```bash
# Regenerate PNG icons (already included)
npm run icons

# Build dist/chromium and dist/firefox (plus .zip / .xpi archives)
npm run build

# Run unit tests
npm test
```

## Installing Locally

### Chrome / Edge / Brave / Vivaldi / Opera (Chromium)

1. Run `npm run build` (creates `dist/chromium/`).
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `dist/chromium` folder.

### Firefox

1. Run `npm run build` (creates `dist/firefox/` and `dist/custom-downloads-firefox.xpi`).
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.
   *(For permanent installation outside Firefox Developer Edition / Nightly, sign the `.xpi` via Mozilla AMO.)*

## Browser Notes

- **Subfolders only**: Browser security policies restrict extensions to saving inside subfolders of your configured default **Downloads** folder.
- **Chromium vs. Firefox**:
  - Chromium uses `chrome.downloads.onDeterminingFilename`, which routes all downloads seamlessly before writing to disk.
  - Firefox does not implement `downloads.onDeterminingFilename`, so the Firefox engine intercepts HTTP/HTTPS downloads in `downloads.onCreated`, safely re-initiates them into the target subfolder, and cancels the duplicate only after the routed download starts. Tab-generated `blob:`/`data:` downloads stay in the default Downloads folder in Firefox.
