# Changelog

## 0.1.5 (2026-12-11)

- Uploaded files are selected as soon as the upload finishes, so shortcuts (F2 to rename, Delete, Ctrl+C, Enter…) work on them right away. This happens in the pane that shows their folder, which also gets keyboard focus. An upload into a folder you are not looking at does not jump there.

## 0.1.4 (2026-12-10)

- Dragging files from your computer onto a folder now uploads into that folder. OctoPrint's own full-page "Upload" drop area used to cover the explorer and catch the drop, so everything landed in the root. It now stays out of the way over the explorer (full screen, docked, and both sides of split view) and still works on the rest of the page.

## 0.1.3 (2026-12-10)

- Much better contrast, especially in dark themes. Colours still follow your OctoPrint theme, but text, secondary text, labels and borders now have a guaranteed minimum contrast, so grey-on-black themes stay easy to read. The light theme gets slightly stronger secondary text too.

## 0.1.2 (2026-12-06)

- The project moved to the GitHub account **nightsprocket**. Update checks and links now use the new name, so updates keep working even if the old account name is taken by someone else.
- The divider between split panes is now clearly visible, with a grip in the middle.
- Dragging files no longer leaves text selected across the panes.
- README: added a demo video.

## 0.1.1 (2026-12-06)

- QOI thumbnails (PrusaSlicer's default for the MK4, XL, MINI and Core One) are now converted to PNG, so they show up in the browser.
- Files without a thumbnail show a "How do I add one?" button with step-by-step instructions for PrusaSlicer, OrcaSlicer, SuperSlicer and Cura. It's also in the command palette.
- Docked in the sidebar, the explorer is now single-pane without the preview pane. Full screen keeps its own layout, so split view and preview come back as you left them.
- The docked explorer is taller by default, and you can drag its bottom edge to resize it. The height is saved per user; double-click the edge to reset it.
- Fixed: files copied onto the Pi directly (Samba, SCP, USB) lost their thumbnail and details after any refresh, and were parsed again and again. OctoPrint 2.0.2 keeps no metadata entry for such files and silently drops plugin data for them, so OctoExplorer now stores it in its own data folder instead.

## 0.1.0 (2026-12-06)

First public release.

- Explorer-style Files panel: tabs, split view, folder tree, breadcrumbs, details and grid views, preview pane.
- Drag and drop between panes, tabs and folders, plus desktop drag in and out.
- Undo/redo, a 30-day trash with restore, and protection for the file that's printing.
- PrusaSlicer project-code routing (`738|Name.gcode` goes to the folder tagged `#738`).
- Print time, filament, cost, material and printer read from G-code, with folder totals.
- Command palette (Ctrl+K), keyboard shortcuts, and a shortcuts cheat sheet (Shift+/).
- Modern styling that follows light and dark OctoPrint themes.
- Updates through OctoPrint's Software Update.
