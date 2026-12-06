<div align="center">

# OctoExplorer

**A fast, Explorer-style file manager for OctoPrint.**<br>
Tabs, split view, a folder tree, drag and drop, undo, a trash, and uploads that file themselves by project code.

[![Release](https://img.shields.io/github/v/release/nightsprocket/OctoPrint-OctoExplorer?label=release&color=0a7cd8)](https://github.com/nightsprocket/OctoPrint-OctoExplorer/releases/latest)
[![OctoPrint](https://img.shields.io/badge/OctoPrint-2.0%2B-13c100)](https://octoprint.org)
[![Python](https://img.shields.io/badge/python-3.9%2B-3776ab)](https://www.python.org)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-lightgrey)](LICENSE)
[![Made with AI](https://img.shields.io/badge/made%20with-AI-8a63d2)](#-made-with-ai)

<img src="docs/images/hero.png" alt="OctoExplorer in full-screen mode: folder tree, file list with print time, filament and cost, and a preview pane with a rendered thumbnail" width="100%">

</div>

> [!IMPORTANT]
> ### 🤖 Made with AI
> This plugin was built with the help of an AI coding assistant. I made it **for my own printer and my own workflow**, and I've tested the features I use day to day. It comes with an automated test suite, but I **can't guarantee** that everything works on every setup.
>
> In practice: it's a hobby project shared as-is. **Keep backups of files you care about**, and if something breaks, [open an issue](https://github.com/nightsprocket/OctoPrint-OctoExplorer/issues). If anything goes wrong at startup, the plugin steps aside and you get OctoPrint's normal Files panel back.

---

## 🎬 See it in action

<p align="center"><img src="docs/images/demo.gif" alt="Demo: opening full screen, browsing a client folder, grid view with thumbnails, a PrusaSlicer upload named 738|Fan shroud.gcode landing in the #738 folder, dragging a file between split panes, undo, and the command palette" width="100%"></p>
<p align="center"><sub>Full screen, grid view, a project-code upload from PrusaSlicer, drag between split panes, undo and the command palette. <a href="docs/images/demo.mp4">Sharper MP4 version</a>.</sub></p>

## ✨ Highlights

- **Feels like a real file manager.** Tabs, split view, a folder tree, breadcrumbs, details and grid views, and a preview pane with the slicer thumbnail (PNG, JPG or QOI). No thumbnail? It shows you how to turn them on in your slicer.
- **Drag and drop everything.** Move or copy between panes, tabs and folders. Drag files in from your desktop, folders included.
- **Undo, and a 30-day trash.** Ctrl+Z reverses moves, renames and deletes. Deleted files can be restored for 30 days.
- **Project codes route uploads.** Slice a file as `738|Bracket.gcode` and it lands in the folder tagged `#738`, ready to print.
- **Knows your prints.** Print time, filament, cost, material and printer are read from the G-code, with folder totals.
- **Keyboard first.** Ctrl+K command palette, Explorer-style shortcuts, and a cheat sheet on <kbd>Shift</kbd>+<kbd>/</kbd>.
- **Safe while printing.** The file that's printing, and every folder above it, can't be moved, renamed or deleted.
- **Fits in.** It follows your OctoPrint theme (light or dark), sits in the sidebar as a compact single pane (drag the bottom edge to resize), and expands to full screen with <kbd>F11</kbd>, where split view and the preview pane remember how you left them.

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/split-view.png" alt="Split view with a details list on the left and a thumbnail grid on the right"><br><sub><b>Split view.</b> Two folders side by side; drag between them.</sub></td>
    <td width="50%"><img src="docs/images/grid-view.png" alt="Grid view with large slicer thumbnails"><br><sub><b>Grid view.</b> Big slicer thumbnails; resize with Ctrl + mouse wheel.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/dark-theme.png" alt="OctoExplorer following a dark OctoPrint theme"><br><sub><b>Dark themes.</b> Colours follow your OctoPrint theme automatically.</sub></td>
    <td><img src="docs/images/command-palette.png" alt="Command palette searching for 'gear'"><br><sub><b>Command palette (Ctrl+K).</b> Every action, folder, file and project code.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/context-menu.png" alt="Right-click menu with load, print, download, cut, copy, rename and delete"><br><sub><b>Right-click menu.</b> With the shortcut for each action.</sub></td>
    <td><img src="docs/images/docked.png" alt="OctoExplorer docked in the OctoPrint sidebar in place of the Files panel"><br><sub><b>Docked.</b> Replaces the Files panel in the sidebar.</sub></td>
  </tr>
</table>

## 📦 Install

1. In OctoPrint, open **Settings → Plugin Manager → Get More…**
2. Paste this into **…from URL** and click **Install**:
   ```
   https://github.com/nightsprocket/OctoPrint-OctoExplorer/releases/latest/download/OctoPrint-OctoExplorer.zip
   ```
3. Restart OctoPrint when asked, then reload the page.

**Requirements:** OctoPrint 2.0 or newer (developed on 2.0.2) and Python 3.9 or newer. Current OctoPi images meet both. The Python version is shown at the bottom left of the OctoPrint page.

**Updates** arrive through OctoPrint's own **Software Update**: you get an "Update available" notice and a one-click update whenever a new release is published here.

**Don't like it?** Flip the switch in the explorer's toolbar to get OctoPrint's original Files panel back; a small button in the panel header turns it on again. Adding `?octoexplorer=off` to the address skips it for one page load. To remove it entirely, uninstall it from the Plugin Manager.

## 🏷️ Project codes (PrusaSlicer routing)

1. Right-click a folder → **Set project code…** and give it a code, for example `738`.
2. In PrusaSlicer, set the output filename format to something like `738|{input_filename_base}.gcode`.
3. Use **Upload** or **Upload and print**. The file is saved as `Benchy.gcode` in the `#738` folder, and printing starts from there.

Unknown codes leave the upload where it is and show a notification. Codes move with their folder when you move or rename it.

<details>
<summary><b>How routing works under the hood</b></summary>

- The plugin catches the upload request before OctoPrint saves it and rewrites the target folder and name. The file is written straight to the right place, so nothing is moved mid-print.
- Uploads that arrive another way (watched folders, other plugins) are moved right after they're saved. That move can be undone. If that file is already printing, the move waits until the print ends.
- OctoPrint strips `|` from stored file names but keeps it in the display name. OctoExplorer reads both, and also accepts `#`, `~` or `_` as the separator. Only codes that exist are matched, so `my_part.gcode` is never mistaken for code `my`.

</details>

## ⌨️ Keyboard shortcuts

Shortcuts only fire while the pointer is over the explorer (or you last clicked inside it), never while you're typing elsewhere. Press <kbd>Shift</kbd>+<kbd>/</kbd> for the full, searchable list.

<details>
<summary><b>Most-used shortcuts</b></summary>

| Keys | Action |
|---|---|
| Enter / Ctrl+Enter | Open folder or load file / load and print |
| Alt+← / Alt+→ / Alt+↑ / Backspace | Back / forward / up |
| Ctrl+L | Edit the path |
| Ctrl+F / Ctrl+Shift+F | Filter this folder / search everything |
| Ctrl+K | Command palette |
| Ctrl+X / C / V | Cut / copy / paste |
| Delete / Shift+Delete | To trash / delete permanently |
| F2 | Rename |
| F7 | New folder |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+\\ / F6 | Toggle split view / switch pane |
| Alt+Shift+T / W | New / close tab |
| Alt+P / Alt+T | Preview pane / folder tree |
| F11 | Full screen |

Letters match the physical key or the character it types, so shortcuts also work on AZERTY, QWERTZ and Dvorak layouts.

</details>

## ⚙️ Settings

Everything lives under **Settings → OctoExplorer**: trash retention and size, project codes, filament price per kg for cost estimates, confirmation options, and drag-and-drop behaviour. Your tabs, layouts, columns and favourites are saved per user and follow you between browsers.

<details>
<summary><b>All settings</b></summary>

| Section | Setting | Default | What it does |
|---|---|---|---|
| Trash | Trash enabled | on | Delete moves items to the trash. When off, Delete is permanent and asks first. |
| | Retention | 30 days | Items older than this are removed by a background sweeper. |
| | Maximum size | 2048 MB | The oldest items are removed first above this. |
| Routing | Enabled | on | Route uploads by project code. |
| | Separator | `\|` | Between the code and the name (1–5 characters). |
| | Apply to | all uploads | Or *API-key uploads only*, so slicers route but browser uploads don't. |
| | On name clash | keep both | Or *replace* (the old file goes to the trash; a printing file is never touched) or *skip*. |
| Metadata | Cost source | slicer, then price per kg | Where the cost comes from. |
| | Filament price | €25 / kg | Used when the slicer gives no cost. |
| | Background scan | on, paused while printing | Fills in details for existing files. |
| Safety | Confirm permanent delete / empty trash | on | The only confirmations, on purpose. |
| | Confirm before printing | off | |
| Drag & drop | Right-drag | copy | Or *move* or *menu*; Ctrl+right-drag opens a menu. |

</details>

## 🛠️ For developers

<details>
<summary><b>Running from source, tests and extension points</b></summary>

```bash
pip install -e ".[dev]"      # inside OctoPrint's virtualenv
python -m pytest -q          # 121 tests, no running OctoPrint needed
```

For UI work, set `devel.webassets.bundle: false` in OctoPrint's `config.yaml`. JS and CSS changes then load on a page reload; Python changes need a restart.

- **No build step.** Plain scripts under `static/js/` (`oe.*.js`) load in a fixed order; styling is one stylesheet driven by `--oe-*` CSS variables.
- **Only public OctoPrint APIs.** Storage access goes through one adapter (`storage.py`). Settings and per-user data carry schema versions with migrations.
- **Other plugins can add columns and actions:**
  ```js
  window.OctoExplorer = window.OctoExplorer || {};
  OctoExplorer.registry = OctoExplorer.registry || {columns: [], actions: []};
  OctoExplorer.registry.actions.push({
      id: "myplugin_send", label: "Send to farm", category: "Print and project", icon: "paper-plane",
      isEnabled: function (ctx) { return ctx.sel.length > 0; },
      run: function (ctx) { /* ... */ }
  });
  ```
- **HTTP API:** `POST /api/plugin/octoexplorer` with `{command, storage: "local", …}`. Every command checks OctoPrint's own file permissions.

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for what has been tested on a live OctoPrint and what hasn't.

</details>

## 📄 License

[AGPL-3.0](LICENSE), the same license as OctoPrint.

<div align="center"><sub>Not affiliated with or endorsed by the OctoPrint project.</sub></div>
