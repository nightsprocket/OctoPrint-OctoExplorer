/*
 * OctoExplorer: ActionRegistry. Every action has an id, label, category,
 * shortcut(s), isEnabled(ctx) and run(ctx). The same registry feeds the
 * shortcut manager, the shortcuts popup, the command palette, context menus
 * and toolbar buttons. Bindings are data (remappable via shortcut_overrides).
 */
(function (OE) {
    "use strict";

    var t = OE.t;

    function ActionRegistry() {
        this.actions = [];
        this.byId = {};
        this.overrides = {};
    }

    ActionRegistry.prototype.register = function (action) {
        action.keys = action.keys || [];
        action.category = action.category || "Other";
        if (this.byId[action.id]) {
            var idx = this.actions.indexOf(this.byId[action.id]);
            this.actions.splice(idx, 1);
        }
        this.actions.push(action);
        this.byId[action.id] = action;
        return action;
    };

    ActionRegistry.prototype.get = function (id) {
        return this.byId[id];
    };

    ActionRegistry.prototype.keysFor = function (action) {
        if (typeof action === "string") action = this.byId[action];
        if (!action) return [];
        if (this.overrides[action.id]) return this.overrides[action.id];
        return action.keys;
    };

    ActionRegistry.prototype.enabled = function (action, ctx) {
        if (typeof action === "string") action = this.byId[action];
        if (!action) return false;
        if (action.visible && !action.visible(ctx)) return false;
        try {
            return !action.isEnabled || !!action.isEnabled(ctx);
        } catch (e) {
            return false;
        }
    };

    ActionRegistry.prototype.run = function (id, ctx, extra) {
        var action = typeof id === "string" ? this.byId[id] : id;
        if (!action || !this.enabled(action, ctx) || action.passive) return false;
        try {
            var result = action.run(ctx, extra);
            if (result && result.catch) {
                result.catch(function (err) {
                    if (err && err.cancelled) return;
                    OE.notify((err && err.message) || String(err), "error");
                });
            }
        } catch (e) {
            OE.log.error("action " + action.id + " failed", e);
            OE.notify(e.message || String(e), "error");
        }
        return true;
    };

    OE.ActionRegistry = ActionRegistry;

    // ~~ helpers for predicates
    function hasSel(ctx) {
        return ctx.sel && ctx.sel.length > 0;
    }
    function oneSel(ctx) {
        return ctx.sel && ctx.sel.length === 1;
    }
    function folderView(ctx) {
        return ctx.tab && ctx.tab.kind === "folder";
    }
    function notTrash(ctx) {
        return !ctx.tab || ctx.tab.kind !== "trash";
    }
    function inTrash(ctx) {
        return ctx.tab && ctx.tab.kind === "trash";
    }
    function selUnprotected(ctx) {
        return hasSel(ctx) && ctx.sel.every(function (e) {
            return !ctx.ex.core.isProtected(e.path, e.type);
        });
    }
    function anyUnprotected(ctx) {
        return hasSel(ctx) && ctx.sel.some(function (e) {
            return !ctx.ex.core.isProtected(e.path, e.type);
        });
    }
    function focusFile(ctx) {
        var e = ctx.focus;
        return e && e.type === "file" && notTrash(ctx);
    }
    function machineCode(entry) {
        return entry && entry.type === "file" && /\.(gcode|gco|g)$/i.test(entry.name);
    }
    function can(ctx, perm) {
        return ctx.ex.core.can(perm);
    }

    /*
     * Default actions. Keys use "Ctrl+Shift+N" notation; matching is
     * layout-independent for character keys (see oe.shortcuts.js).
     * `reserved: true` marks keys the browser usually keeps for itself.
     */
    OE.defaultActions = function (ex) {
        return [
            // Navigation
            {id: "open", label: t("Open / load"), category: t("Navigation"), keys: ["Enter"], icon: "folder-open",
                isEnabled: function (c) { return !!c.focus && notTrash(c); },
                run: function (c) { return ex.open(c.focus); }},
            {id: "back", label: t("Back"), category: t("Navigation"), keys: ["Alt+Left", "Backspace"], icon: "arrow-left",
                isEnabled: function (c) { return c.tab && c.tab.canBack(); },
                run: function (c) { c.pane.back(); }},
            {id: "forward", label: t("Forward"), category: t("Navigation"), keys: ["Alt+Right"], icon: "arrow-right",
                isEnabled: function (c) { return c.tab && c.tab.canForward(); },
                run: function (c) { c.pane.forward(); }},
            {id: "up", label: t("Up one level"), category: t("Navigation"), keys: ["Alt+Up"], icon: "level-up-alt",
                isEnabled: function (c) { return c.tab && c.tab.kind === "folder" && !!c.tab.path; },
                run: function (c) { c.pane.up(); }},
            {id: "root", label: t("Go to root"), category: t("Navigation"), keys: ["Alt+Home"], icon: "home",
                run: function (c) { c.pane.navigate(""); }},
            {id: "focus_path", label: t("Edit path"), category: t("Navigation"), keys: ["Ctrl+L", "Alt+D", "F4"],
                run: function (c) { c.pane.breadcrumb.edit(); }},
            {id: "focus_filter", label: t("Filter this folder"), category: t("Navigation"), keys: ["Ctrl+F", "Ctrl+E", "F3"], icon: "filter",
                run: function (c) { c.pane.focusFilter(); }},
            {id: "refresh", label: t("Refresh"), category: t("Navigation"), keys: ["F5", "Ctrl+R"], icon: "sync",
                run: function (c) { return ex.refresh(); }},
            {id: "move_focus", label: t("Move focus"), category: t("Navigation"), passive: true,
                keys: ["Up", "Down", "Home", "End", "PageUp", "PageDown"], run: function () {}},
            {id: "tree_expand", label: t("Expand / collapse tree node"), category: t("Navigation"), passive: true,
                keys: ["Right", "Left"], run: function () {}},
            {id: "open_trash", label: t("Open the trash"), category: t("Navigation"), icon: "trash-alt",
                run: function (c) { c.pane.openTrash(); }},
            {id: "search_all", label: t("Search all folders"), category: t("Navigation"), keys: ["Ctrl+Shift+F"], icon: "search",
                run: function (c) { c.pane.openSearch(""); }},

            // Selection
            {id: "select_all", label: t("Select all"), category: t("Selection"), keys: ["Ctrl+A"],
                run: function (c) { c.pane.view.selectAll(); }},
            {id: "invert_selection", label: t("Invert selection"), category: t("Selection"), keys: ["NumpadMultiply"],
                run: function (c) { c.pane.view.invertSelection(); }},
            {id: "clear_selection", label: t("Clear selection"), category: t("Selection"), keys: ["Esc"], passive: true,
                run: function () {}},
            {id: "extend_selection", label: t("Extend / toggle selection"), category: t("Selection"), passive: true,
                keys: ["Shift+Up", "Shift+Down", "Ctrl+Space"], run: function () {}},

            // File operations
            {id: "cut", label: t("Cut"), category: t("File operations"), keys: ["Ctrl+X"], icon: "cut",
                isEnabled: function (c) { return folderView(c) && anyUnprotected(c) && can(c, "delete"); },
                run: function (c) { ex.clipboard.set(c.sel, "cut"); }},
            {id: "copy", label: t("Copy"), category: t("File operations"), keys: ["Ctrl+C"], icon: "copy",
                isEnabled: function (c) { return hasSel(c) && notTrash(c); },
                run: function (c) { ex.clipboard.set(c.sel, "copy"); }},
            {id: "paste", label: t("Paste"), category: t("File operations"), keys: ["Ctrl+V"], icon: "paste",
                isEnabled: function (c) { return folderView(c) && !ex.clipboard.isEmpty() && can(c, "upload"); },
                run: function (c) { return ex.paste(c.pane, c.contextFolder); }},
            {id: "delete", label: t("Delete (to trash)"), category: t("File operations"), keys: ["Delete"], icon: "trash-alt",
                isEnabled: function (c) { return hasSel(c) && anyUnprotected(c) && can(c, "delete"); },
                run: function (c) { return inTrash(c) ? ex.purgeTrashItems(c.sel) : ex.trash(c.sel); }},
            {id: "delete_permanent", label: t("Delete permanently"), category: t("File operations"), keys: ["Shift+Delete"], icon: "times-circle",
                isEnabled: function (c) { return hasSel(c) && anyUnprotected(c) && can(c, "delete"); },
                run: function (c) { return inTrash(c) ? ex.purgeTrashItems(c.sel) : ex.deletePermanent(c.sel); }},
            {id: "rename", label: t("Rename"), category: t("File operations"), keys: ["F2"], icon: "i-cursor",
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && selUnprotected(c) && can(c, "delete"); },
                run: function (c) { return c.sel.length > 1 ? ex.batchRename(c.sel) : c.pane.view.beginRename(c.sel[0]); }},
            {id: "batch_rename", label: t("Batch rename"), category: t("File operations"), icon: "list-ol",
                isEnabled: function (c) { return c.sel && c.sel.length > 1 && notTrash(c) && selUnprotected(c); },
                run: function (c) { return ex.batchRename(c.sel); }},
            {id: "new_folder", label: t("New folder"), category: t("File operations"), keys: ["Ctrl+Shift+N", "F7"], reservedKeys: ["Ctrl+Shift+N"], icon: "folder-plus",
                isEnabled: function (c) { return folderView(c) && can(c, "upload"); },
                run: function (c) { return ex.newFolder(c.pane); }},
            {id: "properties", label: t("Properties"), category: t("File operations"), keys: ["Alt+Enter"], icon: "info-circle",
                isEnabled: function (c) { return (!!c.focus || folderView(c)) && notTrash(c); },
                run: function (c) { return ex.properties(c.focus || {path: c.tab.path, type: "folder", name: OE.paths.basename(c.tab.path) || "/"}); }},
            {id: "undo", label: t("Undo"), category: t("File operations"), keys: ["Ctrl+Z"], icon: "undo",
                isEnabled: function () { return ex.undo.canUndo(); },
                run: function () { return ex.undo.undo(); }},
            {id: "redo", label: t("Redo"), category: t("File operations"), keys: ["Ctrl+Y", "Ctrl+Shift+Z"], icon: "redo",
                isEnabled: function () { return ex.undo.canRedo(); },
                run: function () { return ex.undo.redo(); }},
            {id: "move_to", label: t("Move to…"), category: t("File operations"), keys: ["Alt+M"], icon: "share",
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && anyUnprotected(c) && can(c, "delete"); },
                run: function (c) { return ex.pickAndTransfer(c.sel, "move"); }},
            {id: "copy_to", label: t("Copy to…"), category: t("File operations"), keys: ["Alt+C"], icon: "clone",
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && can(c, "upload"); },
                run: function (c) { return ex.pickAndTransfer(c.sel, "copy"); }},
            {id: "copy_other_pane", label: t("Copy to other pane"), category: t("File operations"), keys: ["Shift+F5"],
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && !!ex.layout.otherPane(c.pane); },
                run: function (c) { return ex.toOtherPane(c, "copy"); }},
            {id: "move_other_pane", label: t("Move to other pane"), category: t("File operations"), keys: ["Shift+F6"],
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && !!ex.layout.otherPane(c.pane) && anyUnprotected(c); },
                run: function (c) { return ex.toOtherPane(c, "move"); }},
            {id: "upload", label: t("Upload files…"), category: t("File operations"), icon: "upload",
                isEnabled: function (c) { return folderView(c) && can(c, "upload"); },
                run: function (c) { return ex.transfers.pickAndUpload(c.pane.currentFolder(), false); }},
            {id: "upload_folder", label: t("Upload a folder…"), category: t("File operations"), icon: "folder-open",
                isEnabled: function (c) { return folderView(c) && can(c, "upload"); },
                run: function (c) { return ex.transfers.pickAndUpload(c.pane.currentFolder(), true); }},
            {id: "activity", label: t("Activity and history"), category: t("File operations"), icon: "history",
                run: function () { return ex.showActivity(); }},

            // Trash
            {id: "restore", label: t("Restore"), category: t("Trash"), icon: "trash-restore",
                isEnabled: function (c) { return inTrash(c) && hasSel(c) && can(c, "upload"); },
                run: function (c) { return ex.restore(c.sel); }},
            {id: "restore_to", label: t("Restore to…"), category: t("Trash"), icon: "trash-restore-alt",
                isEnabled: function (c) { return inTrash(c) && hasSel(c) && can(c, "upload"); },
                run: function (c) { return ex.restoreTo(c.sel); }},
            {id: "empty_trash", label: t("Empty trash"), category: t("Trash"), icon: "dumpster",
                isEnabled: function (c) { return ex.core.trashSummary.count > 0 && can(c, "delete"); },
                run: function () { return ex.emptyTrash(); }},

            // Print and project
            {id: "load", label: t("Load (select for printing)"), category: t("Print and project"), icon: "file-import",
                isEnabled: function (c) { return focusFile(c) && machineCode(c.focus) && !ex.core.printer().active && can(c, "select"); },
                run: function (c) { return ex.load(c.focus, false); }},
            {id: "print", label: t("Load and print"), category: t("Print and project"), keys: ["Ctrl+Enter"], icon: "print",
                isEnabled: function (c) { return focusFile(c) && machineCode(c.focus) && ex.core.printer().canStartPrint && can(c, "print"); },
                run: function (c) { return ex.load(c.focus, true); }},
            {id: "download", label: t("Download"), category: t("Print and project"), keys: ["Ctrl+S"], icon: "download",
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && can(c, "download"); },
                run: function (c) { return ex.download(c.sel); }},
            {id: "download_zip", label: t("Download as ZIP"), category: t("Print and project"), icon: "file-archive",
                isEnabled: function (c) { return hasSel(c) && notTrash(c) && can(c, "download"); },
                run: function (c) { return ex.downloadZip(c.sel); }},
            {id: "slice", label: t("Slice…"), category: t("Print and project"), icon: "layer-group",
                visible: function () { return (ex.core.state.slicers || []).length > 0; },
                isEnabled: function (c) { return focusFile(c) && /\.stl$/i.test(c.focus.name) && can(c, "slice"); },
                run: function (c) { return ex.slice(c.focus); }},
            {id: "last_print", label: t("Show last print"), category: t("Print and project"), icon: "history",
                isEnabled: function (c) { return focusFile(c) && !!(c.focus.prints && c.focus.prints.count); },
                run: function (c) { return ex.properties(c.focus, "history"); }},
            {id: "set_code", label: t("Set project code…"), category: t("Print and project"), icon: "hashtag",
                isEnabled: function (c) { var f = c.focus || (folderView(c) && c.tab.path ? {type: "folder", path: c.tab.path} : null); return !!f && f.type === "folder" && notTrash(c) && can(c, "manage"); },
                run: function (c) { return ex.setCode(c.focus && c.focus.type === "folder" ? c.focus.path : c.tab.path); }},

            // Panes, tabs and view
            {id: "toggle_split", label: t("Toggle split view"), category: t("Panes, tabs and view"), keys: ["Ctrl+\\"], icon: "columns",
                isEnabled: function () { return ex.overlay.isOpen(); }, // docked view is single-pane; full screen keeps its own layout
                run: function () { ex.layout.toggleSplit(); }},
            {id: "split_orientation", label: t("Split horizontally / vertically"), category: t("Panes, tabs and view"), icon: "grip-lines",
                isEnabled: function () { return ex.layout.panes.length > 1; },
                run: function () { ex.layout.toggleOrientation(); }},
            {id: "switch_pane", label: t("Switch pane"), category: t("Panes, tabs and view"), keys: ["F6"],
                isEnabled: function () { return ex.layout.panes.length > 1; },
                run: function () { ex.layout.switchPane(); }},
            {id: "swap_panes", label: t("Swap panes"), category: t("Panes, tabs and view"), keys: ["Ctrl+U"],
                isEnabled: function () { return ex.layout.panes.length > 1; },
                run: function () { ex.layout.swapPanes(); }},
            {id: "new_tab", label: t("New tab"), category: t("Panes, tabs and view"), keys: ["Alt+Shift+T", "Ctrl+T"], reservedKeys: ["Ctrl+T"], icon: "plus",
                run: function (c) { c.pane.newTab(c.tab ? c.tab.path : ""); }},
            {id: "close_tab", label: t("Close tab"), category: t("Panes, tabs and view"), keys: ["Alt+Shift+W", "Ctrl+W"], reservedKeys: ["Ctrl+W"],
                isEnabled: function (c) { return c.pane.tabs.length > 1; },
                run: function (c) { c.pane.closeTab(c.tab); }},
            {id: "reopen_tab", label: t("Reopen closed tab"), category: t("Panes, tabs and view"), keys: ["Alt+Shift+R"],
                isEnabled: function (c) { return c.pane.closed.length > 0; },
                run: function (c) { c.pane.reopenTab(); }},
            {id: "duplicate_tab", label: t("Duplicate tab"), category: t("Panes, tabs and view"),
                run: function (c) { c.pane.duplicateTab(c.tab); }},
            {id: "pin_tab", label: t("Pin / unpin tab"), category: t("Panes, tabs and view"), icon: "thumbtack",
                run: function (c) { c.pane.togglePin(c.tab); }},
            {id: "next_tab", label: t("Next tab"), category: t("Panes, tabs and view"), keys: ["Alt+Shift+Right", "Ctrl+Tab"], reservedKeys: ["Ctrl+Tab"],
                isEnabled: function (c) { return c.pane.tabs.length > 1; },
                run: function (c) { c.pane.cycleTab(1); }},
            {id: "prev_tab", label: t("Previous tab"), category: t("Panes, tabs and view"), keys: ["Alt+Shift+Left", "Ctrl+Shift+Tab"], reservedKeys: ["Ctrl+Shift+Tab"],
                isEnabled: function (c) { return c.pane.tabs.length > 1; },
                run: function (c) { c.pane.cycleTab(-1); }},
            {id: "open_new_tab", label: t("Open in new tab"), category: t("Panes, tabs and view"), keys: ["Ctrl+Shift+Enter"], hint: t("Middle-click"),
                isEnabled: function (c) { return c.focus && c.focus.type === "folder"; },
                run: function (c) { c.pane.newTab(c.focus.path); }},
            {id: "open_other_pane", label: t("Open in other pane"), category: t("Panes, tabs and view"), keys: ["Shift+Enter"],
                isEnabled: function (c) { return c.focus && c.focus.type === "folder"; },
                run: function (c) { ex.openInOtherPane(c.pane, c.focus.path); }},
            {id: "toggle_preview", label: t("Preview / details pane"), category: t("Panes, tabs and view"), keys: ["Alt+P"], icon: "columns",
                isEnabled: function () { return ex.overlay.isOpen(); },
                run: function () { ex.togglePreview(); }},
            {id: "toggle_tree", label: t("Show / hide folder tree"), category: t("Panes, tabs and view"), keys: ["Alt+T"], icon: "sitemap",
                run: function () { ex.toggleTree(); }},
            {id: "view_details", label: t("Details view"), category: t("Panes, tabs and view"), keys: ["Ctrl+Shift+6"], icon: "list",
                run: function (c) { c.pane.setView("details"); }},
            {id: "view_grid", label: t("Grid view"), category: t("Panes, tabs and view"), keys: ["Ctrl+Shift+3"], icon: "th-large",
                run: function (c) { c.pane.setView("grid"); }},
            {id: "thumb_resize", label: t("Resize thumbnails"), category: t("Panes, tabs and view"), passive: true, keys: [], hint: t("Ctrl + mouse wheel"),
                run: function () {}},
            {id: "density", label: t("Toggle compact / comfortable rows"), category: t("Panes, tabs and view"), icon: "compress",
                run: function () { ex.toggleDensity(); }},
            {id: "folders_first", label: t("Folders first on / off"), category: t("Panes, tabs and view"),
                run: function () { ex.toggleFoldersFirst(); }},
            {id: "columns", label: t("Choose columns…"), category: t("Panes, tabs and view"), icon: "table",
                run: function (c) { return ex.chooseColumns(c.pane); }},
            {id: "overlay", label: t("Full screen on / off"), category: t("Panes, tabs and view"), keys: ["F11"], icon: "expand",
                run: function () { ex.toggleOverlay(); }},
            {id: "favorite", label: t("Add current folder to favorites"), category: t("Panes, tabs and view"), keys: ["Ctrl+D"], icon: "star",
                isEnabled: function (c) { return folderView(c); },
                run: function (c) { ex.toggleFavorite(c.focus && c.focus.type === "folder" ? c.focus.path : c.tab.path); }},
            {id: "palette", label: t("Command palette"), category: t("Panes, tabs and view"), keys: ["Ctrl+K"], global: true, icon: "terminal",
                run: function () { ex.palette.open(); }},
            {id: "shortcuts", label: t("Keyboard shortcuts"), category: t("Panes, tabs and view"), keys: ["?", "F1"], icon: "keyboard",
                run: function (c) { return ex.showShortcuts(c); }},
            {id: "thumb_help", label: t("How to add thumbnails…"), category: t("Panes, tabs and view"), icon: "image",
                run: function () { ex.thumbnailHelp(); }},
            {id: "save_layout", label: t("Save layout as…"), category: t("Panes, tabs and view"), icon: "save",
                run: function () { return ex.saveLayoutAs(); }},
            {id: "turn_off", label: t("Turn the explorer off (use the original Files panel)"), category: t("Panes, tabs and view"), icon: "power-off",
                run: function () { ex.setEnabled(false); }}
        ];
    };
})(window.OctoExplorer);
