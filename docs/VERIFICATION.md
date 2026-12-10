# Phase 0 verification notes

These were checked against a live **OctoPrint 2.0.2** (Python 3.12, Windows, virtual printer) with the plugin installed editable, plus the automated test suite (121 tests).

## Confirmed on OctoPrint 2.0.2

| Question from the spec | Result |
|---|---|
| Does OctoPrint keep `\|` in uploaded names? | **No.** The sanitiser strips it, so `738\|Benchy.gcode` is stored as `738Benchy.gcode`. The **display name keeps the original** `738\|Benchy.gcode`. |
| Can a `before_request` hook change where an upload goes? | **Yes.** Rewriting the `path` and `filename` form values in `octoprint.server.api.before_request` is honoured by `/api/files/local`. The original upload name is available as the `file.name` form field. A `?path=` query value is overridden too. |
| "Upload" and "Upload and print" | **Both route.** With `print=true` the print starts from `Clients/Widget/…`, the routed location. No move happens during a print. |
| Keep-both / unknown code | `A.gcode` → `A (2).gcode`. An unknown code leaves the upload untouched and sends a notification. |
| Fallback (approach A/C) | Parsing the display name and then the stored name works. Only existing codes match. |
| Active-file guard | The printing file and every folder above it refuse move, rename and trash. Copy works. |
| `FileMoved` payload | Keys are `source_path` / `destination_path` (plus storage keys). |
| Embedded thumbnails | Served natively by the plugin's `/thumb` endpoint from the PrusaSlicer `; thumbnail begin` blocks. QOI blocks are converted to PNG (decoder checked against Pillow 13's QOI encoder). |
| Metadata parse | Matches the fixture header (2440.72 mm, 7.58 g, 5.88 cm³, cost 0.10, 1h 22m 3s, PETG, MK4S). |
| Trash, restore, undo, redo, ZIP | Work over the API and in the UI. A ZIP of a folder plus a file keeps the folder structure. |
| Project code follows a folder move | Yes. A copied folder does not take the code. |
| Admin detection | `loginState.isUser()` is **false for admins** in 2.0. The plugin checks the `FILES_LIST` permission instead. |
| Optional view-model dependencies | `OCTOPRINT_VIEWMODELS[].optional` works (used for `slicingViewModel`). |

UI checked in the browser at 1400×900:
- dock mount, full screen (F11), tree, breadcrumb, preview pane;
- context menu, inline rename, undo banner, Delete to trash with focus moving to the next item;
- shortcuts popup (Shift+/), palette with `#code` results;
- split view and drag between panes;
- trash view and restore;
- power switch persisted across reloads;
- settings page.

## Still to verify (needs real hardware or a person)

- **Real PrusaSlicer uploads.** The test fixture is hand-made to match the PrusaSlicer 2.9.2 header format (not a captured file), and a live PrusaSlicer → OctoPrint upload with `738|…` in the output name was simulated with curl using the same multipart form, not sent from PrusaSlicer itself.
- **Brave and other browsers' reserved keys.** Ctrl+T, Ctrl+W and Ctrl+Tab are marked reserved and have Alt+Shift alternatives. Check which other keys a given browser swallows.
- **UI Customizer and dark themes.** The palette is built from the computed theme colours with minimum contrast ratios (text 13:1, secondary 7:1, labels 4.6:1). Checked against the default theme and a dark theme with grey text; other themes not tried.
- **Raspberry Pi.** Check the Python version (≥ 3.9 is required) and the scan speed on SD cards. The scan pauses while printing by default.
- **Desktop drag in and out.** Browser automation cannot drag files from the OS. Drag-out uses Chrome's `DownloadURL`, which other browsers ignore (they offer the normal Download action instead).
- **Hardlink trash on other filesystems.** Where hardlinks are not possible (e.g. some FAT/exFAT USB sticks), the trash falls back to copy-then-delete. It is covered by a unit test but has not been tried on such a device.
- **OctoPrint 1.x.** Only public APIs are used, but nothing was run on 1.x.
