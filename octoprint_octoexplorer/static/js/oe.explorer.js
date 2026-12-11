/*
 * OctoExplorer: Explorer root component. Wires the modules together and
 * implements every user-facing operation (actions call into here).
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths,
        fmt = OE.fmt;

    function Explorer(vms) {
        this.vms = vms;
        this.core = new OE.Core(vms);
        this.actions = new OE.ActionRegistry();
        this.root = h("div.oe-root.oe-theme", {role: "application", "aria-label": t("File explorer")});
        this.recentTargets = [];
        this.trashEntries = null;
        this._activePane = null;
        this._missing = {};
        this.saveLayout = util.debounce(this._saveLayout.bind(this), 800);
    }

    Explorer.prototype.init = function () {
        var self = this;
        return this.core.init().then(function () {
            self._build();
            return self;
        });
    };

    Explorer.prototype._build = function () {
        var self = this;
        this.dialogs = new OE.Dialogs(this);
        this.clipboard = new OE.Clipboard(this);
        this.undo = new OE.UndoManager(this);
        this.transfers = new OE.TransferManager(this);
        this.dnd = new OE.DragEngine(this);
        this.palette = new OE.Palette(this);
        this.overlay = new OE.Overlay(this);
        this.tree = new OE.Tree(this);
        this.preview = new OE.Preview(this);
        this.layout = new OE.Layout(this);

        OE.defaultActions(this).forEach(function (a) {
            self.actions.register(a);
        });
        (OE.registry.actions || []).forEach(function (a) {
            self.actions.register(a); // actions contributed by other plugins
        });
        this.actions.overrides = this.core.userGet("shortcut_overrides", {}) || {};

        this.toolbar = this._buildToolbar();
        this.treeBox = h("div.oe-sidebar", this.tree.el, h("div.oe-resizer.oe-resizer-tree"));
        this.previewBox = h("div.oe-preview-box", h("div.oe-resizer.oe-resizer-preview"), this.preview.el);
        this.body = h("div.oe-body", this.treeBox, this.layout.el, this.previewBox);
        this.statusBar = new OE.StatusBar(this);
        this.banners = h("div.oe-banners");
        this.root.appendChild(this.toolbar);
        this.root.appendChild(this.body);
        this.root.appendChild(this.statusBar.el);
        this.root.appendChild(this.banners);

        this.layout.init(this.core.userGet("layout", null));
        this._activePane = this.layout.panes[0];
        this.layout.panes.forEach(function (p) {
            p.show();
        });
        this.setActivePane(this._activePane);
        this.tree.render();
        this._applyPanels();

        this.shortcuts = new OE.ShortcutManager(this);
        this.shortcuts.attach(this.root);
        this.dnd.attach(this.root);
        this.dnd.attach(this.dialogs.layer);
        this._bindResizers();
        this._bindDockResizer();
        this._applyMode();
        this._observeSize();

        this.core.on("stale", function () {
            self._reloadVisible();
        });
        this.core.on("meta", function () {
            self.layout.panes.forEach(function (p) {
                if (p.activeTab && p.activeTab.kind === "folder") p.refreshView(true);
            });
            self.preview.render();
        });
        this.clipboard.on("change", function () {
            self.layout.panes.forEach(function (p) {
                p.view.refreshStates();
            });
        });
        OE.instance = this;
        this.syncTheme();
    };

    // ~~ DOM structure
    Explorer.prototype._buildToolbar = function () {
        var self = this;
        var btn = function (actionId, extra) {
            var a = self.actions.get(actionId);
            var keys = self.actions.keysFor(a);
            var el = h("button.oe-tb-btn", {type: "button", title: a.label + (keys.length ? " (" + OE.shortcuts.pretty(keys[0]) + ")" : ""), "aria-label": a.label, onclick: function () {
                self.actions.run(a, self.context());
            }}, util.icon((extra && extra.icon) || a.icon || "circle"), extra && extra.text ? h("span.oe-tb-text", extra.text) : null);
            el.dataset.action = actionId;
            return el;
        };
        var uploadBtn = h("button.oe-tb-btn", {type: "button", title: t("Upload"), onclick: function () {
            var r = uploadBtn.getBoundingClientRect();
            var ctx = self.context();
            self.dialogs.menu(r.left, r.bottom + 2, [
                {label: t("Upload files…"), icon: "file-upload", disabled: !self.actions.enabled("upload", ctx), run: function () { self.actions.run("upload", self.context()); }},
                {label: t("Upload a folder…"), icon: "folder-open", disabled: !self.actions.enabled("upload_folder", ctx), run: function () { self.actions.run("upload_folder", self.context()); }}
            ]);
        }}, util.icon("upload"), h("span.oe-tb-text", t("Upload")));
        this.overlayBtn = btn("overlay");
        var power = h("label.oe-power", {title: t("Turn the explorer off and use the original Files panel")},
            h("input", {type: "checkbox", checked: true, onchange: function () {
                self.setEnabled(false);
            }}), h("span.oe-power-slider"));
        return h("div.oe-toolbar",
            btn("toggle_tree"), btn("toggle_split"), btn("toggle_preview"),
            h("span.oe-tb-sep"),
            btn("new_folder"), uploadBtn,
            h("span.oe-tb-sep"),
            btn("undo"), btn("redo"),
            h("span.oe-tb-sep"),
            btn("search_all"), btn("palette"),
            h("span.oe-tb-spacer"),
            this.transfers.createBar(),
            btn("activity"), btn("shortcuts"), this.overlayBtn, power);
    };

    Explorer.prototype._applyPanels = function () {
        var tree = this.core.userGet("tree", {}) || {};
        var preview = this.core.userGet("preview", {}) || {};
        this.root.classList.toggle("oe-tree-hidden", tree.visible === false);
        this.root.classList.toggle("oe-preview-hidden", !preview.visible);
        this.treeBox.style.width = (tree.width || 220) + "px";
        this.previewBox.style.width = (preview.width || 300) + "px";
        this.root.classList.toggle("oe-comfortable", this.core.userGet("density", "compact") === "comfortable");
        if (preview.visible) this.preview.render();
        this.syncToolbarState();
    };

    /* Toggle buttons in the toolbar show whether their panel is on. */
    Explorer.prototype.syncToolbarState = function () {
        if (!this.toolbar) return;
        var tree = this.core.userGet("tree", {}) || {};
        var preview = this.core.userGet("preview", {}) || {};
        var state = {
            toggle_tree: tree.visible !== false,
            toggle_preview: !!preview.visible,
            toggle_split: !!(this.layout && this.layout.panes.length > 1)
        };
        Object.keys(state).forEach(function (id) {
            var el = this.toolbar.querySelector('[data-action="' + id + '"]');
            if (el) el.setAttribute("aria-pressed", state[id] ? "true" : "false");
        }, this);
    };

    Explorer.prototype._bindResizers = function () {
        var self = this;
        var drag = function (handle, box, key, invert) {
            handle.addEventListener("mousedown", function (e) {
                e.preventDefault();
                var startX = e.clientX,
                    startW = box.getBoundingClientRect().width;
                function move(ev) {
                    var w = startW + (invert ? startX - ev.clientX : ev.clientX - startX);
                    box.style.width = Math.max(140, Math.min(600, w)) + "px";
                }
                function up() {
                    document.removeEventListener("mousemove", move);
                    document.removeEventListener("mouseup", up);
                    var data = Object.assign({}, self.core.userGet(key, {}) || {});
                    data.width = Math.round(box.getBoundingClientRect().width);
                    self.core.userSet(key, data);
                }
                document.addEventListener("mousemove", move);
                document.addEventListener("mouseup", up);
            });
        };
        drag(this.treeBox.querySelector(".oe-resizer"), this.treeBox, "tree", false);
        drag(this.previewBox.querySelector(".oe-resizer"), this.previewBox, "preview", true);
    };

    // Dock-mode adaptivity (spec 5.1): compact / medium / wide by container width.
    Explorer.prototype._observeSize = function () {
        var self = this;
        if (!window.ResizeObserver) return;
        this._ro = new ResizeObserver(util.throttle(function () {
            var w = self.root.clientWidth;
            if (!w) return;
            var overlay = self.overlay.isOpen();
            self.root.classList.toggle("oe-compact", !overlay && w < 520);
            self.root.classList.toggle("oe-medium", !overlay && w >= 520 && w < 900);
            self.root.classList.toggle("oe-wide", overlay || w >= 900);
            self._applyMode();
        }, 100));
        this._ro.observe(this.root);
    };

    /*
     * Docked (not full screen): the preview pane and split view are hidden, not
     * turned off. Their saved state is left alone, so full screen opens with
     * whatever was used there last.
     */
    Explorer.prototype._applyMode = function () {
        var docked = !this.overlay.isOpen();
        this.root.classList.toggle("oe-docked", docked);
        this.root.classList.toggle("oe-single-pane", docked && this.layout.panes.length > 1);
        this.root.style.height = docked && this._dockHeight() ? this._dockHeight() + "px" : "";
    };

    Explorer.prototype._dockHeight = function () {
        var hgt = parseInt(this.core.userGet("dock_height", 0), 10);
        return hgt >= 320 ? hgt : 0;
    };

    /* Drag the bottom edge of the docked explorer; the height is saved per user (server side). */
    Explorer.prototype._bindDockResizer = function () {
        var self = this;
        var handle = h("div.oe-dock-resizer", {title: t("Drag to resize. Double-click to reset."), "aria-hidden": "true"});
        this.root.appendChild(handle);
        handle.addEventListener("pointerdown", function (e) {
            if (e.button !== 0) return;
            e.preventDefault();
            var startY = e.clientY, startH = self.root.getBoundingClientRect().height;
            handle.setPointerCapture(e.pointerId);
            self.root.classList.add("oe-resizing");
            function move(ev) {
                self.root.style.height = Math.round(Math.max(320, Math.min(2400, startH + ev.clientY - startY))) + "px";
            }
            function up() {
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", up);
                handle.removeEventListener("pointercancel", up);
                self.root.classList.remove("oe-resizing");
                self.core.userSet("dock_height", Math.round(self.root.getBoundingClientRect().height));
            }
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", up);
            handle.addEventListener("pointercancel", up);
        });
        handle.addEventListener("dblclick", function () {
            self.core.userSet("dock_height", 0);
            self._applyMode();
        });
    };

    Explorer.prototype.canSplit = function () {
        return this.overlay.isOpen();
    };

    /*
     * Palette from the theme's background, text and link colours. Every level
     * gets a minimum contrast ratio against the background (WCAG formula), so
     * dark themes with greyish text stay as readable as the default light one.
     */
    Explorer.CONTRAST = {
        fg: 13, muted: 7, subtle: 4.6, accent: 4.5,
        border: 1.4, borderStrong: 1.9,
        surface: 1.06, surface2: 1.13, surface3: 1.22, selectedInactive: 1.2,
        hover: 1.1, pressed: 1.18
    };
    Explorer.themePalette = function (bgCss, fgCss, accentCss) {
        var u = OE.util, c = Explorer.CONTRAST;
        var bg = u.parseRgb(bgCss) || [255, 255, 255];
        var fg = u.ensureContrast(u.parseRgb(fgCss) || [31, 35, 40], bg, c.fg);
        var accent = u.ensureContrast(u.parseRgb(accentCss) || [10, 124, 216], bg, c.accent);
        var level = function (ratio) { return u.rgbCss(u.mixToContrast(fg, bg, ratio)); };
        // translucent overlays (hover/pressed sit on top of row backgrounds)
        var alpha = function (ratio) {
            var mixed = u.mixToContrast(fg, bg, ratio);
            var d = Math.abs(fg[0] - bg[0]) + Math.abs(fg[1] - bg[1]) + Math.abs(fg[2] - bg[2]);
            var share = d ? (Math.abs(mixed[0] - bg[0]) + Math.abs(mixed[1] - bg[1]) + Math.abs(mixed[2] - bg[2])) / d : 0.05;
            return "rgba(" + fg.join(", ") + ", " + share.toFixed(3) + ")";
        };
        return {
            "--oe-bg": u.rgbCss(bg),
            "--oe-fg": u.rgbCss(fg),
            "--oe-accent": u.rgbCss(accent),
            "--oe-on-accent": u.readableOn(u.rgbCss(accent)),
            "--oe-muted": level(c.muted),
            "--oe-subtle": level(c.subtle),
            "--oe-border": level(c.border),
            "--oe-border-strong": level(c.borderStrong),
            "--oe-surface": level(c.surface),
            "--oe-surface-2": level(c.surface2),
            "--oe-surface-3": level(c.surface3),
            "--oe-selected-inactive": level(c.selectedInactive),
            "--oe-hover": alpha(c.hover),
            "--oe-pressed": alpha(c.pressed)
        };
    };

    Explorer.prototype.syncTheme = function () {
        // Inherit OctoPrint's (or a UI Customizer theme's) colours: no hard-coded palette.
        try {
            var body = getComputedStyle(document.body);
            var link = document.createElement("a");
            link.href = "#";
            link.style.display = "none";
            document.body.appendChild(link);
            var accent = getComputedStyle(link).color;
            link.remove();
            var bg = body.backgroundColor;
            if (!bg || bg === "rgba(0, 0, 0, 0)" || bg === "transparent") bg = "rgb(255, 255, 255)";
            accent = accent || body.color;
            // Stock OctoPrint uses Bootstrap 2's Helvetica/Arial stack; keep our modern
            // system font then, but follow a theme that picked its own font.
            var font = body.fontFamily || "";
            var stockFont = /^\s*"?Helvetica Neue"?\s*,\s*Helvetica\s*,\s*Arial/i.test(font) || !font;
            var vars = Explorer.themePalette(bg, body.color, accent);
            var targets = [this.root, this.dialogs.layer];
            targets.forEach(function (el) {
                Object.keys(vars).forEach(function (k) { el.style.setProperty(k, vars[k]); });
                if (stockFont) el.style.removeProperty("--oe-font");
                else el.style.setProperty("--oe-font", font);
            });
        } catch (e) {
            /* defaults from CSS apply */
        }
    };

    // ~~ scope helpers
    Explorer.prototype.contains = function (el) {
        return !!el && (this.root.contains(el) || (this.dialogs && this.dialogs.layer.contains(el)));
    };
    Explorer.prototype.visible = function () {
        return this.root.isConnected && (this.overlay.isOpen() || this.root.offsetParent !== null);
    };
    Explorer.prototype.bannerHost = function () {
        return this.banners;
    };
    Explorer.prototype.status = function (text) {
        if (this.statusBar) this.statusBar.flash(text);
        var pane = this.activePane();
        if (pane && !this.overlay.isOpen()) {
            pane.statusLine.textContent = text;
            clearTimeout(this._statusTimer);
            this._statusTimer = setTimeout(function () {
                pane.updateStatus();
            }, 3000);
        }
    };

    Explorer.prototype.activePane = function () {
        return this._activePane;
    };
    Explorer.prototype.setActivePane = function (pane) {
        if (!pane) return;
        var changed = this._activePane !== pane;
        this._activePane = pane;
        this.layout.panes.forEach(function (p) {
            p.el.classList.toggle("oe-pane-active", p === pane);
        });
        if (changed) {
            this.tree.scheduleRender();
            this.preview.render();
            this.onSelection(pane);
        }
    };

    Explorer.prototype.context = function () {
        var pane = this.activePane();
        var tab = pane && pane.activeTab;
        var sel = pane ? pane.view.selected() : [];
        var focus = pane ? pane.view.focused() : null;
        if (focus && sel.length && !sel.some(function (e) { return e.path === focus.path; })) focus = sel[sel.length - 1];
        if (!focus && sel.length === 1) focus = sel[0];
        return {ex: this, pane: pane, tab: tab, sel: sel, focus: focus,
            contextFolder: tab && tab.kind === "folder" ? tab.path : null, printer: this.core.printer()};
    };

    /* Layered Esc: innermost thing first, then selection, then the overlay. */
    Explorer.prototype.escape = function () {
        if (this.dnd.cancel()) return true;
        if (this.dialogs.closeTop()) return true;
        var pane = this.activePane();
        if (pane && pane.view.cancelRename()) return true;
        if (this.clipboard.mode === "cut" && this.clipboard.clear()) return true;
        if (pane && pane.view.clearSelection()) return true;
        if (this.root.classList.contains("oe-tree-open")) {
            this.root.classList.remove("oe-tree-open");
            return true;
        }
        if (this.overlay.isOpen()) {
            this.overlay.close();
            return true;
        }
        return false;
    };

    // ~~ navigation helpers
    Explorer.prototype.isOpenSomewhere = function (path) {
        return this.layout.panes.some(function (p) {
            return p.tabs.some(function (tab) {
                return tab.kind === "folder" && tab.path === path;
            });
        });
    };
    Explorer.prototype.knownMissing = function (path) {
        var rec = this.core.folder(path);
        return !!(rec && rec.missing);
    };

    Explorer.prototype.open = function (entry, opts) {
        opts = opts || {};
        var pane = opts.pane || this.activePane();
        if (!entry) return;
        if (entry.type === "folder") return pane.navigate(entry.path);
        if (pane.activeTab.kind === "search" || pane.activeTab.kind === "trash") return this.revealPath(entry.path, pane, {type: "file"});
        if (/\.(gcode|gco|g)$/i.test(entry.name)) return this.load(entry, false);
        return this.properties(entry);
    };

    Explorer.prototype.openInOtherPane = function (pane, path) {
        if (this.layout.panes.length < 2) {
            this.layout.toggleSplit();
            if (this.layout.panes.length < 2) return;
        }
        var other = this.layout.otherPane(pane);
        this.setActivePane(other);
        other.navigate(path);
    };

    /* Navigate to a path: folders open, files open their folder and get selected. */
    Explorer.prototype.revealPath = function (path, pane, opts) {
        var self = this;
        opts = opts || {};
        pane = pane || this.activePane();
        path = P.normalize(path);
        var go = function (type) {
            if (opts.newTab) {
                var tab = pane.newTab(type === "folder" ? path : P.parent(path));
                if (tab && type === "file") pane.navigate(P.parent(path), {focus: path});
                return;
            }
            if (type === "folder") pane.navigate(path);
            else pane.navigate(P.parent(path), {focus: path});
        };
        if (opts.type) return go(opts.type);
        return this.core.load(path).then(function (rec) {
            if (!rec.missing) return go("folder");
            var parent = P.parent(path);
            return self.core.load(parent).then(function (prec) {
                var found = prec.entries.some(function (e) {
                    return e.path === path;
                });
                if (found) go("file");
                else OE.notify(t("Not found:") + " /" + path, "warning");
            });
        });
    };

    /*
     * After an upload, select the new files so shortcuts work on them right
     * away. Only in a pane that already shows their folder (the active pane
     * first): an upload never navigates anywhere by itself. Focus moves to
     * the list unless the user is typing somewhere or a dialog is open.
     */
    Explorer.prototype.selectUploaded = function (paths) {
        var self = this;
        var byFolder = {};
        paths.forEach(function (p) {
            p = P.normalize(p);
            var parent = P.parent(p);
            (byFolder[parent] = byFolder[parent] || []).push(p);
        });
        var folder = Object.keys(byFolder).sort(function (a, b) {
            return byFolder[b].length - byFolder[a].length;
        })[0];
        var shows = function (p) {
            return p.activeTab && p.activeTab.kind === "folder" && p.activeTab.path === folder;
        };
        var active = this.activePane();
        var pane = active && shows(active) ? active : this.layout.panes.filter(shows)[0];
        if (!pane) return Promise.resolve(false);
        return this.core.load(folder, true).then(function () {
            if (!shows(pane) || self.layout.panes.indexOf(pane) < 0) return false;
            pane.refreshView(true);
            var present = byFolder[folder].filter(function (p) {
                return p in pane.view.index;
            });
            if (!present.length) return false;
            pane.view.select(present);
            pane.view.scrollTo(present[present.length - 1]);
            var el = document.activeElement;
            var typing = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
            var dialogOpen = self.dialogs.layer.querySelector(".oe-panel, .oe-menu") || document.querySelector(".modal.in");
            if (!typing && !dialogOpen) {
                self.setActivePane(pane);
                try {
                    pane.view.el.focus({preventScroll: true});
                } catch (e) { /* ignore */ }
            }
            return true;
        }).catch(function () {
            return false;
        });
    };

    Explorer.prototype.addRecentFolder = function (path) {
        var list = (this.core.userGet("recent_folders", []) || []).filter(function (p) {
            return p !== path;
        });
        list.unshift(path);
        this.core.userSet("recent_folders", list.slice(0, 20));
    };
    Explorer.prototype.addRecentFile = function (path) {
        var list = (this.core.userGet("recent_files", []) || []).filter(function (p) {
            return p !== path;
        });
        list.unshift(path);
        this.core.userSet("recent_files", list.slice(0, 20));
        this.tree.scheduleRender();
    };

    Explorer.prototype.onNavigate = function (pane) {
        this.tree.scheduleRender();
        if (pane === this.activePane()) this.preview.render();
        this.saveLayout();
    };

    Explorer.prototype.onSelection = function (pane) {
        if (pane !== this.activePane()) return;
        this.preview.render();
        var sel = pane.view.selected();
        if (this.statusBar) {
            var agg = OE.aggregateEntries(sel);
            this.statusBar.setSelection(sel.length ? sel.length + " " + t("selected") + (agg.size ? " · " + fmt.bytes(agg.size) : "") + (OE.aggregateText(agg, this.core.setting("metadata.currency", "EUR"), true) ? " · " + OE.aggregateText(agg, this.core.setting("metadata.currency", "EUR"), true) : "") : "");
        }
    };

    Explorer.prototype.onModeChange = function (mode) {
        this.root.classList.toggle("oe-mode-overlay", mode === "overlay");
        this._applyMode();
        util.clear(this.overlayBtn);
        this.overlayBtn.appendChild(util.icon(mode === "overlay" ? "compress" : "expand"));
        this.overlayBtn.title = (mode === "overlay" ? t("Leave full screen") : t("Full screen")) + " (F11)";
        var self = this;
        setTimeout(function () {
            self.layout.panes.forEach(function (p) {
                p.view.render();
            });
        }, 0);
    };

    // ~~ refresh
    Explorer.prototype.refresh = function () {
        this.core.invalidateAll();
        this.trashEntries = null;
        var pane = this.activePane();
        return pane ? pane.load(true) : Promise.resolve();
    };

    Explorer.prototype.afterChange = function () {
        this.core.invalidateAll();
        this.trashEntries = null;
        this.loadTrashSummary();
    };

    Explorer.prototype._reloadVisible = function () {
        var self = this;
        this.layout.panes.forEach(function (p) {
            var tab = p.activeTab;
            if (!tab) return;
            if (tab.kind === "folder") {
                var rec = self.core.folder(tab.path);
                if (!rec || rec.stale) p.load();
            } else if (tab.kind === "trash") p.load(true);
        });
        // refresh expanded tree folders lazily
        Object.keys(this.core.folders).forEach(function (path) {
            var rec = self.core.folders[path];
            if (rec.stale && self.tree.expanded.has(path)) self.core.load(path).then(function () {
                self.tree.scheduleRender();
            }).catch(function () {});
        });
        this.tree.scheduleRender();
    };

    // ~~ trash
    Explorer.prototype.loadTrash = function (force) {
        var self = this;
        if (this.trashEntries && !force) return Promise.resolve(this.trashEntries);
        return OE.api.trashList().then(function (res) {
            self.core.trashSummary = res.summary || self.core.trashSummary;
            self.trashEntries = (res.items || []).map(function (item) {
                return {path: "trash:" + item.id, trash_id: item.id, name: item.name, type: item.type, size: item.size, date: item.deleted_at,
                    deleted_at: item.deleted_at, original_path: item.original_path, days_left: item.days_left, count: item.count, user: item.user};
            });
            self.tree.scheduleRender();
            return self.trashEntries;
        });
    };
    Explorer.prototype.loadTrashSummary = function () {
        var self = this;
        return OE.api.state().then(function (state) {
            self.core.state = Object.assign(self.core.state || {}, state, {user: self.core.user});
            self.core.trashSummary = state.trash || self.core.trashSummary;
            self.tree.scheduleRender();
        }).catch(function () {});
    };

    Explorer.prototype.restore = function (entries, target) {
        var self = this;
        var ids = entries.map(function (e) {
            return e.trash_id;
        }).filter(Boolean);
        if (!ids.length) return Promise.resolve();
        return OE.api.trashRestore(ids, target).then(function (res) {
            self.undo.push(res);
            var failed = res.results.filter(function (r) {
                return r.status !== "done";
            });
            if (failed.length) OE.notify(failed.map(function (f) { return util.escape(f.reason); }).join("<br>"), "warning");
            self.afterChange();
        });
    };
    Explorer.prototype.restoreTo = function (entries) {
        var self = this;
        return this.dialogs.folderPicker({title: t("Restore to…"), proceed: t("Restore here")}).then(function (folder) {
            if (folder === null) return;
            return self.restore(entries, folder);
        });
    };
    Explorer.prototype.purgeTrashItems = function (entries) {
        var self = this;
        var ids = entries.map(function (e) { return e.trash_id; }).filter(Boolean);
        if (!ids.length) return Promise.resolve();
        var confirm = this.core.setting("safety.confirm_permanent_delete", true)
            ? this.dialogs.confirm(t("Delete permanently?"), t("Permanently delete %(n)s item(s) from the trash? This cannot be undone.", {n: ids.length}), {proceed: t("Delete permanently"), danger: true})
            : Promise.resolve(true);
        return confirm.then(function (ok) {
            if (!ok) return;
            return OE.api.trashDelete(ids).then(function (res) {
                self.core.trashSummary = res.summary || self.core.trashSummary;
                self.trashEntries = null;
                self.afterChange();
                self.status(t("Permanently deleted %(n)s item(s)", {n: ids.length}));
            });
        });
    };
    Explorer.prototype.emptyTrash = function () {
        var self = this;
        var s = this.core.trashSummary;
        var confirm = this.core.setting("safety.confirm_empty_trash", true)
            ? this.dialogs.confirm(t("Empty trash?"), t("Permanently delete all %(n)s item(s) (%(s)s) in the trash? This cannot be undone.", {n: s.count || 0, s: fmt.bytes(s.size || 0)}), {proceed: t("Empty trash"), danger: true})
            : Promise.resolve(true);
        return confirm.then(function (ok) {
            if (!ok) return;
            return OE.api.trashEmpty().then(function (res) {
                self.core.trashSummary = res.summary;
                self.trashEntries = null;
                self.afterChange();
                self.status(t("Trash emptied"));
            });
        });
    };

    // ~~ operations
    Explorer.prototype.resolveConflicts = function (plan, op) {
        var conflicts = (plan.items || []).filter(function (i) {
            return i.status === "conflict";
        });
        if (!conflicts.length) return Promise.resolve({default: "skip", items: {}});
        var policy = this.core.setting("conflict.default", "ask");
        if (policy !== "ask") return Promise.resolve({default: policy, items: {}});
        return this.dialogs.conflicts(plan.items, op);
    };

    Explorer.prototype._reportSkipped = function (results, verb) {
        var skipped = (results || []).filter(function (r) {
            return r.status !== "done" && r.reason && r.reason !== "skipped (name conflict)" && r.reason !== "already in this folder";
        });
        if (!skipped.length) return;
        OE.notify(skipped.slice(0, 8).map(function (r) {
            return util.escape(t("Skipped") + " '" + P.basename(r.src) + "': " + r.reason);
        }).join("<br>") + (skipped.length > 8 ? "<br>…" : ""), skipped.some(function (r) { return r.status === "error"; }) ? "error" : "warning");
    };

    /* Move or copy entries into folder: plan, resolve conflicts, execute. */
    Explorer.prototype.transfer = function (entries, folder, op) {
        var self = this;
        folder = P.normalize(folder);
        var items = entries.map(function (e) {
            return e.path;
        });
        if (!items.length) return Promise.resolve();
        this._rememberTarget(folder);
        var work = OE.api.plan(op, items, folder).then(function (plan) {
            return self.resolveConflicts(plan, op).then(function (decisions) {
                if (!decisions) return null;
                return OE.api.execute(op, items, folder, decisions);
            });
        }).then(function (res) {
            if (!res) return;
            self.undo.push(res);
            self._reportSkipped(res.results);
            self.afterChange();
            // keep the moved items selected in panes showing the target
            var moved = res.results.filter(function (r) { return r.status === "done"; }).map(function (r) { return r.dst; });
            moved.forEach(function (p) { self.core.markNew(p); });
            return res;
        });
        return this.transfers.track((op === "copy" ? t("Copying") : t("Moving")) + " " + items.length + " " + t("items"), work, items.length);
    };

    Explorer.prototype._rememberTarget = function (folder) {
        this.recentTargets = [folder].concat(this.recentTargets.filter(function (f) {
            return f !== folder;
        })).slice(0, 10);
    };

    Explorer.prototype.drop = function (sources, target, effect) {
        if (target.kind === "trash") return this.trash(sources);
        if (target.kind === "favorites") {
            var self = this;
            sources.filter(function (s) { return s.type === "folder"; }).forEach(function (s) {
                self.toggleFavorite(s.path, true);
            });
            return;
        }
        return this.transfer(sources, target.path, effect === "copy" ? "copy" : "move");
    };

    Explorer.prototype.paste = function (pane, folder) {
        var self = this;
        folder = folder !== null && folder !== undefined ? folder : pane.currentFolder();
        if (folder === null) return Promise.resolve();
        var items = this.clipboard.items.slice();
        var mode = this.clipboard.mode;
        return this.transfer(items, folder, mode === "cut" ? "move" : "copy").then(function (res) {
            if (res && mode === "cut") self.clipboard.clear();
        });
    };

    Explorer.prototype.pickAndTransfer = function (entries, op) {
        var self = this;
        var core = this.core;
        return this.dialogs.folderPicker({
            title: op === "move" ? t("Move %(n)s item(s) to…", {n: entries.length}) : t("Copy %(n)s item(s) to…", {n: entries.length}),
            proceed: op === "move" ? t("Move here") : t("Copy here"),
            start: this.recentTargets[0] || "",
            isDisabled: function (path) {
                return entries.every(function (e) {
                    if (e.type === "folder" && P.isSameOrDescendant(path, e.path)) return true;
                    if (op === "move" && (P.parent(e.path) === path || core.isProtected(e.path, e.type))) return true;
                    return false;
                });
            }
        }).then(function (folder) {
            if (folder === null) return;
            return self.transfer(entries, folder, op);
        });
    };

    Explorer.prototype.toOtherPane = function (ctx, op) {
        var other = this.layout.otherPane(ctx.pane);
        if (!other) return;
        var folder = other.currentFolder();
        if (folder === null) {
            OE.notify(t("The other pane is not showing a folder."), "info");
            return;
        }
        return this.transfer(ctx.sel, folder, op);
    };

    Explorer.prototype.trash = function (entries) {
        var self = this;
        var core = this.core;
        if (!core.setting("trash.enabled", true)) return this.deletePermanent(entries); // trash turned off
        var allowed = entries.filter(function (e) {
            return !core.isProtected(e.path, e.type);
        });
        var blocked = entries.length - allowed.length;
        if (!allowed.length) {
            OE.notify(t("Skipped: currently printing"), "warning");
            return Promise.resolve();
        }
        var pane = this.activePane();
        var next = pane ? this._neighbour(pane, allowed) : null;
        return OE.api.execute("trash", allowed.map(function (e) { return e.path; }), null, {default: "skip"}).then(function (res) {
            self.undo.push(res, {detail: blocked ? " (" + blocked + " " + t("skipped: printing") + ")" : null});
            self._reportSkipped(res.results);
            if (pane && next) pane.activeTab.focusPath = next;
            self.afterChange();
        });
    };

    // keep keyboard flow after delete: focus the next item
    Explorer.prototype._neighbour = function (pane, removed) {
        var gone = {};
        removed.forEach(function (e) { gone[e.path] = true; });
        var entries = pane.view.entries;
        var idx = pane.view.index[removed[removed.length - 1].path];
        for (var i = idx + 1; i < entries.length; i++) if (!gone[entries[i].path]) return entries[i].path;
        for (var j = idx - 1; j >= 0; j--) if (!gone[entries[j].path]) return entries[j].path;
        return null;
    };

    Explorer.prototype.deletePermanent = function (entries) {
        var self = this;
        var core = this.core;
        var allowed = entries.filter(function (e) {
            return !core.isProtected(e.path, e.type);
        });
        if (!allowed.length) return Promise.resolve();
        var what = allowed.length === 1 ? "'" + allowed[0].name + "'" : allowed.length + " " + t("items");
        var confirm = this.core.setting("safety.confirm_permanent_delete", true)
            ? this.dialogs.confirm(t("Delete permanently?"), t("Permanently delete %(w)s? This skips the trash and cannot be undone.", {w: what}), {proceed: t("Delete permanently"), danger: true})
            : Promise.resolve(true);
        return confirm.then(function (ok) {
            if (!ok) return;
            return OE.api.execute("delete", allowed.map(function (e) { return e.path; }), null, {default: "skip"}).then(function (res) {
                self.undo.push(res);
                self._reportSkipped(res.results);
                self.afterChange();
            });
        });
    };

    Explorer.prototype.renameEntry = function (entry, name, pane, decision) {
        var self = this;
        return OE.api.rename(entry.path, name, decision).then(function (res) {
            var r = res.results && res.results[0];
            if (r && r.status === "skipped" && r.reason === "skipped (name conflict)" && !decision) {
                return OE.api.plan("rename", [entry.path], null, {new_name: name}).then(function (plan) {
                    return self.dialogs.conflicts(plan.items, "rename").then(function (d) {
                        if (!d) return;
                        return self.renameEntry(entry, name, pane, d.items[entry.path] || d.default);
                    });
                });
            }
            if (r && r.status !== "done") {
                OE.notify(t("Could not rename:") + " " + (r.reason || r.status), "warning");
                return;
            }
            self.undo.push(res);
            if (r && P.basename(r.dst) !== name) self.status(t("Saved as") + " '" + P.basename(r.dst) + "'");
            if (pane && r) pane.activeTab.focusPath = r.dst;
            self.afterChange();
        }).catch(function (err) {
            OE.notify(t("Could not rename:") + " " + err.message, "error");
        });
    };

    Explorer.prototype.batchRename = function (entries) {
        var self = this;
        var mode = h("select", h("option", {value: "replace"}, t("Find and replace")), h("option", {value: "template"}, t("Template with numbers")));
        var find = h("input", {type: "text", placeholder: t("Find")});
        var replace = h("input", {type: "text", placeholder: t("Replace with")});
        var regex = h("input", {type: "checkbox"});
        var template = h("input", {type: "text", value: "{name} {n}", title: "{name} {n} {ext}"});
        var start = h("input.input-mini", {type: "number", value: "1", min: "0"});
        var pad = h("input.input-mini", {type: "number", value: "2", min: "1", max: "6"});
        var preview = h("div.oe-batch-preview");
        var replaceRow = h("div.oe-batch-row", find, replace, h("label.checkbox.inline", regex, " " + t("Regex")));
        var templateRow = h("div.oe-batch-row", {style: {display: "none"}}, template, t("start"), start, t("digits"), pad,
            h("div.oe-help", t("{name} = old name without extension, {n} = number, {ext} = extension. The extension is kept unless you use {ext}.")));
        var compute = function () {
            var out = [];
            var n = parseInt(start.value || "1", 10);
            var digits = parseInt(pad.value || "1", 10);
            entries.forEach(function (e, i) {
                var parts = e.type === "folder" ? [e.name, ""] : P.splitExt(e.name);
                var stem = parts[0],
                    ext = parts[1];
                var name = e.name;
                try {
                    if (mode.value === "replace") {
                        if (find.value) {
                            var re = regex.checked ? new RegExp(find.value, "g") : new RegExp(find.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
                            name = stem.replace(re, replace.value) + ext;
                        }
                    } else {
                        var num = String(n + i);
                        while (num.length < digits) num = "0" + num;
                        var tpl = template.value || "{name}";
                        name = tpl.replace(/\{name\}/g, stem).replace(/\{n\}/g, num).replace(/\{ext\}/g, ext.replace(".", ""));
                        if (tpl.indexOf("{ext}") < 0) name += ext;
                    }
                } catch (err) {
                    name = e.name;
                }
                out.push({entry: e, name: name.trim()});
            });
            return out;
        };
        var render = function () {
            replaceRow.style.display = mode.value === "replace" ? "" : "none";
            templateRow.style.display = mode.value === "template" ? "" : "none";
            util.clear(preview);
            compute().slice(0, 200).forEach(function (r) {
                preview.appendChild(h("div.oe-batch-item" + (r.name !== r.entry.name ? ".changed" : ""), h("span", r.entry.name), util.icon("arrow-right"), h("span", r.name)));
            });
        };
        [mode, find, replace, regex, template, start, pad].forEach(function (el) {
            el.addEventListener("input", render);
            el.addEventListener("change", render);
        });
        render();
        return this.dialogs.open({
            title: t("Batch rename %(n)s items", {n: entries.length}),
            width: 600,
            body: h("div.oe-batch", mode, replaceRow, templateRow, preview),
            buttons: [{label: t("Cancel"), value: null}, {label: t("Rename"), primary: true, onClick: function () {
                return compute();
            }}]
        }).promise.then(function (result) {
            if (!result) return;
            var items = result.filter(function (r) {
                return r.name && r.name !== r.entry.name;
            }).map(function (r) {
                return {path: r.entry.path, new_name: r.name};
            });
            if (!items.length) return;
            return OE.api.execute("rename", items, null, {default: "skip"}).then(function (res) {
                self.undo.push(res);
                self._reportSkipped(res.results);
                self.afterChange();
            });
        });
    };

    Explorer.prototype.newFolder = function (pane) {
        var self = this;
        var folder = pane.currentFolder();
        if (folder === null) return Promise.resolve();
        var rec = this.core.folder(folder);
        var names = {};
        ((rec && rec.entries) || []).forEach(function (e) {
            names[e.name.toLowerCase()] = true;
        });
        var name = t("New folder");
        var n = 2;
        while (names[name.toLowerCase()]) name = t("New folder") + " (" + n++ + ")";
        return OE.api.mkdir(folder, name).then(function (res) {
            self.undo.push(res, {silent: true});
            pane.activeTab.focusPath = res.path;
            pane.activeTab.selection = new Set([res.path]);
            self.core.invalidate(folder);
            return pane.load(true).then(function () {
                var entry = self.core.findEntry(res.path);
                if (entry) pane.view.beginRename(entry);
            });
        });
    };

    Explorer.prototype.load = function (entry, print) {
        var self = this;
        var confirm = print && this.core.setting("safety.confirm_print", false)
            ? this.dialogs.confirm(t("Start print?"), t("Start printing '%(n)s' now?", {n: entry.name}), {proceed: t("Print")})
            : Promise.resolve(true);
        return confirm.then(function (ok) {
            if (!ok) return;
            if (print && !self.core.printer().canStartPrint) {
                OE.notify(t("The printer is not ready to print."), "warning");
                return;
            }
            return OE.api.select(entry.path, print).then(function () {
                self.addRecentFile(entry.path);
                self.status(print ? t("Printing") + " " + entry.name : t("Loaded") + " " + entry.name);
            });
        });
    };

    Explorer.prototype.download = function (entries) {
        if (entries.length === 1 && entries[0].type === "file") return this.transfers.download(entries[0].path, entries[0].name, entries[0].size);
        return this.downloadZip(entries);
    };
    Explorer.prototype.downloadZip = function (entries) {
        return this.transfers.downloadZip(entries.map(function (e) {
            return e.path;
        }));
    };

    Explorer.prototype.slice = function (entry) {
        var slicing = this.vms.slicing;
        if (slicing && slicing.show) {
            slicing.show(OE.storage, entry.path, true, P.parent(entry.path));
            return;
        }
        return OE.api.slice(entry.path);
    };

    Explorer.prototype.setCode = function (folder) {
        var self = this;
        var current = null;
        (this.core.state.codes || []).forEach(function (c) {
            if (c.path === folder) current = c.code;
        });
        return this.dialogs.prompt(t("Project code for") + " /" + folder, t("Code (letters, digits, _ and -). Leave empty to remove."), current || "", {
            validate: function (v) {
                if (!v) return null;
                return /^[A-Za-z0-9_-]{1,32}$/.test(v) ? null : t("Only letters, digits, _ and - (up to 32)");
            },
            help: t("Uploads named like CODE|Name.gcode will be stored here as Name.gcode.")
        }).then(function (code) {
            if (code === null || code === undefined) return;
            var apply = function (steal) {
                return OE.api.setCode(folder, code, steal).then(function (res) {
                    if (!res.ok && res.conflict) {
                        return self.dialogs.confirm(t("Code already in use"), t("Code %(c)s is assigned to /%(p)s. Move it to /%(f)s?", {c: code, p: res.conflict, f: folder}), {proceed: t("Move code")}).then(function (ok) {
                            if (ok) return apply(true);
                        });
                    }
                    self.core.state.codes = res.codes || self.core.state.codes;
                    self.core.invalidate(P.parent(folder));
                    self.core.invalidate(folder);
                    self.status(code ? t("Project code set:") + " #" + code : t("Project code removed"));
                });
            };
            return apply(false);
        });
    };

    // ~~ properties
    Explorer.prototype.properties = function (entry, section) {
        var self = this;
        var cur = this.core.setting("metadata.currency", "EUR");
        return OE.api.properties(entry.path).then(function (props) {
            var rows = [];
            var kv = function (k, v) {
                if (v === null || v === undefined || v === "") return;
                rows.push(h("tr", h("th", k), h("td", v)));
            };
            kv(t("Name"), props.name || "/");
            kv(t("Location"), "/" + P.parent(props.path || ""));
            kv(t("Type"), props.type === "folder" ? t("Folder") : (props.ext || "").replace(".", "").toUpperCase() + " " + t("file"));
            kv(t("Size"), props.type === "folder" && props.totals ? fmt.bytes(props.totals.size) : fmt.bytes(props.size) + " (" + (props.size || 0).toLocaleString() + " bytes)");
            kv(t("Modified"), fmt.date(props.date));
            if (props.type === "folder") {
                kv(t("Project code"), props.code ? "#" + props.code : null);
                if (props.totals) {
                    kv(t("Contains"), props.totals.files + " " + t("files") + ", " + props.totals.folders + " " + t("folders"));
                    kv(t("Σ print time"), fmt.duration(props.totals.time));
                    kv(t("Σ filament"), fmt.grams(props.totals.filament_g));
                    kv(t("Σ cost"), props.totals.cost ? fmt.money(props.totals.cost, cur) : null);
                }
            } else {
                kv(t("Print time"), fmt.duration(props.time) + (props.time_source ? " (" + props.time_source + ")" : ""));
                kv(t("Filament"), [fmt.grams(props.filament_g), fmt.meters(props.filament_mm), fmt.mm3(props.filament_cm3)].filter(Boolean).join(" · "));
                kv(t("Cost"), props.cost !== undefined ? fmt.money(props.cost, cur) + (props.cost_source ? " (" + props.cost_source + ")" : "") : null);
                kv(t("Dimensions"), props.dims ? [props.dims.w, props.dims.d, props.dims.h].map(function (v) { return v === null || v === undefined ? "?" : v.toFixed(1); }).join(" × ") + " mm" : null);
                kv(t("Layer height"), props.layer_height ? props.layer_height + " mm" : null);
                kv(t("Material"), props.filament_type);
                kv(t("Slicer"), props.slicer);
                kv(t("Uploaded by"), props.user);
            }
            var history = null;
            if (props.history && props.history.length) {
                history = h("div", h("h5", {id: "oe-props-history"}, t("Print history")), h("table.table.table-condensed",
                    h("tbody", props.history.map(function (item) {
                        var ts = typeof item.timestamp === "number" ? item.timestamp : Date.parse(item.timestamp) / 1000;
                        return h("tr", h("td", util.icon(item.success ? "check" : "times", item.success ? "oe-ok" : "oe-bad")), h("td", fmt.date(ts)),
                            h("td", item.printTime ? fmt.duration(item.printTime) : ""), h("td.muted", item.printerProfile || ""));
                    }))));
            } else if (props.type === "file") history = h("p.muted", t("Never printed."));
            var entryDialog = self.dialogs.open({
                title: t("Properties"),
                width: 520,
                body: h("div.oe-props", props.thumb ? h("img.oe-props-thumb", {src: OE.api.absolute(props.thumb), alt: ""}) : null,
                    h("table.table.table-condensed.oe-props-table", h("tbody", rows)), history),
                buttons: [{label: t("Close"), value: null, primary: true}]
            });
            if (section === "history") setTimeout(function () {
                var el = entryDialog.dialog.querySelector("#oe-props-history");
                if (el) el.scrollIntoView();
            }, 50);
        });
    };

    // ~~ thumbnail help: how to make each slicer embed a preview image
    Explorer.SLICER_THUMB_HELP = [
        {id: "prusa", name: "PrusaSlicer", steps: [
            t("Switch to **Expert** mode (top right)."),
            t("Open **Printer Settings → General → Firmware**."),
            t("Set **G-code thumbnails** to `16x16/PNG, 300x300/PNG`"),
            t("Save the printer preset, then slice again.")
        ]},
        {id: "orca", name: "OrcaSlicer", steps: [
            t("Click the **edit** (pencil) icon next to your printer."),
            t("Under **Basic information**, find **G-code thumbnails** (turn on **Advanced** if you don't see it)."),
            t("Set it to `300x300/PNG`"),
            t("Save the printer preset, then slice again.")
        ]},
        {id: "super", name: "SuperSlicer", steps: [
            t("Switch to **Expert** mode."),
            t("Open **Printer Settings → General → Thumbnails**."),
            t("Add a size such as `300x300` and set the format to **PNG**."),
            t("Save the printer preset, then slice again.")
        ]},
        {id: "cura", name: "Cura", steps: [
            t("Open **Extensions → Post Processing → Modify G-Code**."),
            t("Click **Add a script** and choose **Create Thumbnail**."),
            t("Set width and height to `300`, then close the window."),
            t("Slice again. The script stays on for this printer.")
        ]},
        {id: "other", name: t("Other"), steps: [
            t("Look for a setting called **G-code thumbnails**, **Embed preview** or similar in the printer settings."),
            t("OctoExplorer reads thumbnails in the PrusaSlicer format: `; thumbnail begin` blocks containing **PNG**, **JPG** or **QOI** images."),
            t("Slicers that only save previews as separate files, or in their own project format, can't be shown.")
        ]}
    ];

    /* "Text with **bold** and `code`" -> nodes. Code is click-to-copy. */
    function richText(text) {
        return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map(function (part) {
            if (part.slice(0, 2) === "**") return h("b", part.slice(2, -2));
            if (part[0] === "`") {
                var value = part.slice(1, -1);
                var code = h("code.oe-copy-code", {title: t("Click to copy"), tabindex: "0", onclick: function () {
                    if (navigator.clipboard) navigator.clipboard.writeText(value).then(function () {
                        code.classList.add("oe-copied");
                        setTimeout(function () { code.classList.remove("oe-copied"); }, 1200);
                    }).catch(function () {});
                }}, value);
                return code;
            }
            return part;
        });
    }

    Explorer.prototype.thumbnailHelp = function () {
        var self = this;
        var slicers = Explorer.SLICER_THUMB_HELP;
        var current = this.core.userGet("thumb_help_slicer", "prusa");
        if (!slicers.some(function (s) { return s.id === current; })) current = "prusa";
        var tabs = h("div.oe-seg", {role: "tablist"});
        var steps = h("ol.oe-steps");
        function show(id) {
            current = id;
            Array.prototype.forEach.call(tabs.children, function (b) {
                b.setAttribute("aria-selected", b.dataset.id === id ? "true" : "false");
            });
            var slicer = slicers.filter(function (s) { return s.id === id; })[0];
            util.clear(steps);
            slicer.steps.forEach(function (s) { steps.appendChild(h("li", richText(s))); });
        }
        slicers.forEach(function (s) {
            tabs.appendChild(h("button", {type: "button", role: "tab", dataset: {id: s.id}, onclick: function () {
                show(s.id);
                self.core.userSet("thumb_help_slicer", s.id);
            }}, s.name));
        });
        show(current);
        this.dialogs.open({
            title: t("Add thumbnails to your prints"),
            width: 520,
            className: "oe-thumb-help",
            body: h("div",
                h("p.oe-help-lead", t("The preview image is made by your slicer and stored inside the G-code. Most slicers can do this, but it is often off by default. Pick your slicer:")),
                tabs, steps,
                h("p.oe-help-note", util.icon("info-circle"), " ",
                    t("Files you already uploaded stay without a picture until you slice them again."))),
            buttons: [{label: t("Got it"), value: null, primary: true}]
        });
    };

    // ~~ favorites
    Explorer.prototype.isFavorite = function (path) {
        return (this.core.userGet("favorites", []) || []).indexOf(path) >= 0;
    };
    Explorer.prototype.toggleFavorite = function (path, force) {
        var favs = (this.core.userGet("favorites", []) || []).slice();
        var idx = favs.indexOf(path);
        var add = force === undefined ? idx < 0 : force;
        if (add && idx < 0) favs.push(path);
        if (!add && idx >= 0) favs.splice(idx, 1);
        this.core.userSet("favorites", favs);
        this.tree.render();
        this.layout.panes.forEach(function (p) {
            p.view.render();
        });
        this.status(add ? t("Added to favorites:") + " /" + path : t("Removed from favorites:") + " /" + path);
    };
    Explorer.prototype.reorderFavorite = function (moved, before) {
        var favs = (this.core.userGet("favorites", []) || []).filter(function (p) {
            return p !== moved;
        });
        var idx = favs.indexOf(before);
        favs.splice(idx < 0 ? favs.length : idx, 0, moved);
        this.core.userSet("favorites", favs);
        this.tree.render();
    };

    // ~~ view preferences
    Explorer.prototype.togglePreview = function () {
        var preview = Object.assign({}, this.core.userGet("preview", {}) || {});
        preview.visible = !preview.visible;
        this.core.userSet("preview", preview);
        this._applyPanels();
    };
    Explorer.prototype.toggleTree = function () {
        if (this.root.classList.contains("oe-compact")) {
            this.root.classList.toggle("oe-tree-open");
            return;
        }
        var tree = Object.assign({}, this.core.userGet("tree", {}) || {});
        tree.visible = tree.visible === false;
        this.core.userSet("tree", tree);
        this._applyPanels();
    };
    Explorer.prototype.toggleDensity = function () {
        this.core.userSet("density", this.core.userGet("density", "compact") === "compact" ? "comfortable" : "compact");
        this._applyPanels();
        this.layout.panes.forEach(function (p) { p.view.render(); });
    };
    Explorer.prototype.toggleFoldersFirst = function () {
        this.core.userSet("folders_first", !this.core.userGet("folders_first", true));
        this.layout.panes.forEach(function (p) { p.refreshView(true); });
    };
    Explorer.prototype.toggleOverlay = function () {
        this.overlay.toggle();
    };

    Explorer.prototype._columnConfig = function () {
        var config = this.core.userGet("columns", null);
        if (config && config.length) return config.map(function (c) { return Object.assign({}, c); });
        return OE.columns.filter(function (c) { return !c.contexts; }).map(function (c) {
            return {id: c.id, visible: !c.defaultHidden, width: c.width};
        });
    };
    Explorer.prototype._saveColumns = function (config) {
        this.core.userSet("columns", config);
        this.layout.panes.forEach(function (p) { p.view.render(); });
    };
    Explorer.prototype.setColumnWidth = function (id, width) {
        var config = this._columnConfig();
        var c = config.find(function (x) { return x.id === id; });
        if (c) c.width = width;
        else config.push({id: id, visible: true, width: width});
        this.core.userSet("columns", config);
    };
    Explorer.prototype.moveColumn = function (id, beforeId) {
        var config = this._columnConfig();
        var item = config.find(function (x) { return x.id === id; }) || {id: id, visible: true};
        config = config.filter(function (x) { return x.id !== id; });
        var idx = config.findIndex(function (x) { return x.id === beforeId; });
        config.splice(idx < 0 ? config.length : idx, 0, item);
        this._saveColumns(config);
    };
    Explorer.prototype.chooseColumns = function (pane, x, y) {
        var self = this;
        var config = this._columnConfig();
        var items = OE.columns.filter(function (c) { return !c.contexts && c.id !== "name"; }).map(function (col) {
            var cfg = config.find(function (c) { return c.id === col.id; });
            var visible = cfg ? cfg.visible !== false : !col.defaultHidden;
            return {label: col.label, checked: visible, run: function () {
                var conf = self._columnConfig();
                var entry = conf.find(function (c) { return c.id === col.id; });
                if (entry) entry.visible = !visible;
                else conf.push({id: col.id, visible: !visible, width: col.width});
                self._saveColumns(conf);
            }};
        });
        items.push({separator: true});
        items.push({label: t("Reset columns"), icon: "undo", run: function () {
            self.core.userSet("columns", null);
            self.layout.panes.forEach(function (p) { p.view.render(); });
        }});
        if (x === undefined) {
            var r = pane.view.header.getBoundingClientRect();
            x = r.left + 20;
            y = r.bottom;
        }
        this.dialogs.menu(x, y, items);
    };

    // ~~ layouts
    Explorer.prototype._saveLayout = function () {
        if (!this.layout || !this.layout.root) return;
        this.core.userSet("layout", this.layout.serialize());
    };
    Explorer.prototype.saveLayoutAs = function () {
        var self = this;
        return this.dialogs.prompt(t("Save layout"), t("Name (e.g. Project work, Archive cleanup)"), "").then(function (name) {
            if (!name) return;
            var layouts = Object.assign({}, self.core.userGet("layouts", {}) || {});
            layouts[name] = self.layout.serialize();
            self.core.userSet("layouts", layouts);
            self.status(t("Layout saved:") + " " + name);
        });
    };
    Explorer.prototype.applyLayout = function (data, name) {
        var self = this;
        this.layout.panes = [];
        this.layout.init(data);
        this._activePane = this.layout.panes[0];
        this.layout.panes.forEach(function (p) { p.show(); });
        this.setActivePane(this._activePane);
        this.saveLayout();
        if (name) this.status(t("Layout:") + " " + name);
        self.tree.render();
    };

    // ~~ menus
    Explorer.prototype._menuItem = function (id, ctx, overrides) {
        var a = this.actions.get(id);
        if (!a || (a.visible && !a.visible(ctx))) return null;
        var self = this;
        var keys = this.actions.keysFor(a);
        return Object.assign({label: a.label, icon: a.icon, keys: keys.length ? OE.shortcuts.pretty(keys[0]) : a.hint || "",
            disabled: !this.actions.enabled(a, ctx), run: function () {
                self.actions.run(a, ctx);
            }}, overrides || {});
    };

    Explorer.prototype.contextMenu = function (x, y, pane, onItem) {
        var self = this;
        var ctx = this.context();
        var tab = pane.activeTab;
        var m = function (id, o) { return self._menuItem(id, ctx, o); };
        var items;
        if (tab.kind === "trash") {
            items = onItem ? [m("restore"), m("restore_to"), {separator: true}, m("delete_permanent", {label: t("Delete permanently")}), {separator: true}, m("empty_trash")]
                : [m("empty_trash"), m("refresh")];
        } else if (onItem) {
            var f = ctx.focus;
            var isFolder = f && f.type === "folder";
            items = [
                isFolder ? m("open", {label: t("Open")}) : null,
                isFolder ? m("open_new_tab") : null,
                isFolder ? m("open_other_pane") : null,
                tab.kind === "search" ? {label: t("Open file location"), icon: "folder-open", run: function () { self.revealPath(f.path, pane, {type: f.type}); }} : null,
                {separator: true},
                !isFolder ? m("load") : null,
                !isFolder ? m("print") : null,
                m("download"),
                ctx.sel.length > 1 || isFolder ? m("download_zip") : null,
                !isFolder ? m("slice") : null,
                !isFolder ? m("last_print") : null,
                {separator: true},
                m("cut"), m("copy"), isFolder ? m("paste", {label: t("Paste into folder"), run: function () { self.paste(pane, f.path); },
                    disabled: self.clipboard.isEmpty()}) : null,
                {separator: true},
                m("move_to"), m("copy_to"),
                {separator: true},
                m("rename"), m("delete"), m("delete_permanent"),
                {separator: true},
                isFolder ? m("set_code") : null,
                isFolder ? {label: this.isFavorite(f.path) ? t("Remove from favorites") : t("Add to favorites"), icon: "star", run: function () { self.toggleFavorite(f.path); }} : null,
                m("properties")
            ];
        } else {
            items = [
                m("paste"), {separator: true},
                m("new_folder"), m("upload"), m("upload_folder"), {separator: true},
                m("select_all"), m("refresh"), {separator: true},
                {label: t("View"), icon: "eye", disabled: true},
                m("view_details", {checked: pane.view.mode() === "details"}), m("view_grid", {checked: pane.view.mode() === "grid"}),
                m("columns"), {separator: true},
                tab.kind === "folder" ? m("set_code") : null,
                tab.kind === "folder" ? m("favorite", {label: this.isFavorite(tab.path) ? t("Remove from favorites") : t("Add to favorites")}) : null,
                m("properties")
            ];
        }
        this.dialogs.menu(x, y, items.filter(Boolean));
    };

    Explorer.prototype.folderContextMenu = function (x, y, path) {
        var self = this;
        var pane = this.activePane();
        var entry = this.core.findEntry(path) || {path: path, type: "folder", name: P.basename(path) || "/"};
        var protectedFolder = this.core.isProtected(path, "folder");
        this.dialogs.menu(x, y, [
            {label: t("Open"), icon: "folder-open", run: function () { pane.navigate(path); }},
            {label: t("Open in new tab"), icon: "plus", run: function () { pane.newTab(path); }},
            {label: t("Open in other pane"), icon: "columns", run: function () { self.openInOtherPane(pane, path); }},
            {separator: true},
            {label: t("Paste into folder"), icon: "paste", disabled: this.clipboard.isEmpty(), run: function () { self.paste(pane, path); }},
            {label: t("New folder"), icon: "folder-plus", run: function () {
                pane.navigate(path);
                setTimeout(function () { self.newFolder(pane); }, 200);
            }},
            {separator: true},
            {label: t("Rename"), icon: "i-cursor", disabled: !path || protectedFolder, run: function () {
                self.dialogs.prompt(t("Rename"), t("New name"), entry.name, {selectStem: false}).then(function (name) {
                    if (name && name !== entry.name) self.renameEntry(entry, name, null);
                });
            }},
            {label: t("Delete (to trash)"), icon: "trash-alt", disabled: !path || protectedFolder, run: function () { self.trash([entry]); }},
            {separator: true},
            {label: t("Set project code…"), icon: "hashtag", disabled: !path || !this.core.can("manage"), run: function () { self.setCode(path); }},
            {label: this.isFavorite(path) ? t("Remove from favorites") : t("Add to favorites"), icon: "star", run: function () { self.toggleFavorite(path); }},
            {label: t("Properties"), icon: "info-circle", run: function () { self.properties(entry); }}
        ]);
    };

    Explorer.prototype.paneMenu = function (pane, x, y) {
        var self = this;
        var ctx = this.context();
        var m = function (id, o) { return self._menuItem(id, ctx, o); };
        var layouts = this.core.userGet("layouts", {}) || {};
        var items = [
            m("view_details", {checked: pane.view.mode() === "details"}), m("view_grid", {checked: pane.view.mode() === "grid"}),
            m("density", {checked: this.core.userGet("density", "compact") === "comfortable"}),
            m("folders_first", {checked: this.core.userGet("folders_first", true)}),
            m("columns"), {separator: true},
            m("toggle_split"), m("split_orientation"), m("swap_panes"), {separator: true},
            m("open_trash"), m("search_all"), m("refresh"), {separator: true},
            m("save_layout")
        ];
        Object.keys(layouts).forEach(function (name) {
            items.push({label: t("Layout:") + " " + name, icon: "columns", run: function () { self.applyLayout(layouts[name], name); }});
        });
        if (Object.keys(layouts).length) items.push({label: t("Delete a saved layout…"), icon: "trash", run: function () { self.deleteLayout(); }});
        items.push({separator: true}, m("turn_off"));
        this.dialogs.menu(x, y, items);
    };

    Explorer.prototype.deleteLayout = function () {
        var self = this;
        var layouts = Object.assign({}, this.core.userGet("layouts", {}) || {});
        var names = Object.keys(layouts);
        var r = this.root.getBoundingClientRect();
        this.dialogs.menu(r.left + 40, r.top + 60, names.map(function (name) {
            return {label: name, icon: "trash", run: function () {
                delete layouts[name];
                self.core.userSet("layouts", layouts);
            }};
        }));
    };

    Explorer.prototype.tabMenu = function (pane, tab, x, y) {
        var self = this;
        var other = this.layout.otherPane(pane);
        this.dialogs.menu(x, y, [
            {label: t("New tab"), icon: "plus", run: function () { pane.newTab(tab.path); }},
            {label: t("Duplicate tab"), icon: "clone", run: function () { pane.duplicateTab(tab); }},
            {label: tab.pinned ? t("Unpin tab") : t("Pin tab"), icon: "thumbtack", run: function () { pane.togglePin(tab); }},
            {label: t("Move to other pane"), icon: "columns", disabled: !other, run: function () { other.adoptTab(tab, pane, null); }},
            {separator: true},
            {label: t("Close tab"), icon: "times", disabled: pane.tabs.length < 2 || tab.pinned, run: function () { pane.closeTab(tab); }},
            {label: t("Close other tabs"), disabled: pane.tabs.length < 2, run: function () {
                pane.tabs.slice().forEach(function (x) { if (x !== tab && !x.pinned) pane.closeTab(x); });
            }},
            {label: t("Reopen closed tab"), icon: "undo", disabled: !pane.closed.length, run: function () { pane.reopenTab(); }}
        ]);
    };

    // ~~ shortcuts popup (Shift+/): only what is possible right now
    Explorer.prototype.showShortcuts = function (ctx) {
        var self = this;
        ctx = ctx || this.context();
        var showAll = h("input", {type: "checkbox"});
        var search = h("input.input-block-level", {type: "search", placeholder: t("Search shortcuts"), autofocus: true});
        var list = h("div.oe-shortcuts");
        var render = function () {
            util.clear(list);
            var q = search.value.trim();
            var groups = {};
            var order = [];
            self.actions.actions.forEach(function (a) {
                var keys = self.actions.keysFor(a);
                if (!keys.length && !a.hint) return;
                if (a.visible && !a.visible(ctx)) return;
                var enabled = a.passive || self.actions.enabled(a, ctx);
                if (!enabled && !showAll.checked) return;
                if (q && util.fuzzy(q, a.label + " " + keys.join(" ")) === null) return;
                if (!groups[a.category]) {
                    groups[a.category] = [];
                    order.push(a.category);
                }
                groups[a.category].push({a: a, keys: keys, enabled: enabled});
            });
            order.forEach(function (cat) {
                list.appendChild(h("div.oe-shortcut-group", cat));
                groups[cat].forEach(function (item) {
                    var reserved = item.a.reservedKeys || [];
                    list.appendChild(h("div.oe-shortcut" + (item.enabled ? "" : ".disabled"),
                        h("span.oe-shortcut-label", item.a.label),
                        h("span.oe-shortcut-keys", item.keys.map(function (k) {
                            return h("kbd" + (reserved.indexOf(k) >= 0 ? ".oe-reserved" : ""), {title: reserved.indexOf(k) >= 0 ? t("The browser may keep this key for itself") : null}, OE.shortcuts.pretty(k));
                        }), item.a.hint ? h("span.muted", item.a.hint) : null)));
                });
            });
            if (!order.length) list.appendChild(h("div.muted", t("No shortcuts match.")));
        };
        search.addEventListener("input", render);
        showAll.addEventListener("change", render);
        render();
        var entry = this.dialogs.open({
            title: t("Keyboard shortcuts"),
            className: "oe-shortcuts-dialog",
            width: 640,
            body: h("div", h("div.oe-shortcuts-tools", search, h("label.checkbox", showAll, " " + t("Show all (dimmed when not possible now)"))), list)
        });
        entry.dialog.addEventListener("keydown", function (e) {
            if ((e.key === "?" || e.key === "F1") && e.target !== search) {
                e.preventDefault();
                entry.close(null);
            }
        });
        return entry.promise;
    };

    // ~~ activity panel (journal)
    Explorer.prototype.showActivity = function () {
        var self = this;
        var list = h("div.oe-activity", h("div.muted", t("Loading…")));
        var panel = this.dialogs.panel({title: t("Activity"), className: "oe-activity-panel", body: list});
        var load = function () {
            OE.api.journal(60).then(function (res) {
                util.clear(list);
                if (!res.ops.length) list.appendChild(h("div.muted", t("Nothing yet.")));
                res.ops.forEach(function (op) {
                    list.appendChild(h("div.oe-activity-item" + (op.undone ? ".undone" : ""),
                        h("div.oe-activity-label", op.label || op.kind),
                        h("div.oe-activity-meta", fmt.relative(op.ts) + (op.user ? " · " + op.user : "") + (op.undone ? " · " + t("undone") : "")),
                        op.undoable && !op.undone ? h("button.btn.btn-mini", {type: "button", onclick: function () {
                            self.undo.undoById(op.id, op.label).then(load).catch(function (err) {
                                OE.notify(err.message, "error");
                            });
                        }}, util.icon("undo"), " " + t("Undo")) : null));
                });
            });
        };
        load();
        return panel;
    };

    // ~~ enable / disable and mounting
    Explorer.prototype.setEnabled = function (on) {
        if (OE.toggle) OE.toggle.setEnabled(on);
    };
    Explorer.prototype.dock = function () {
        if (OE.toggle) OE.toggle.mount();
    };

    // ~~ OctoPrint events and plugin messages
    Explorer.prototype.handleEvent = function (name, payload) {
        payload = payload || {};
        var core = this.core;
        var storage = payload.storage || payload.origin || payload.target;
        if (storage && storage !== OE.storage && storage !== "local") return;
        switch (name) {
            case "FileAdded":
            case "FolderAdded":
                core.markNew(payload.path);
                core.invalidate(P.parent(payload.path));
                break;
            case "FileRemoved":
                core.invalidate(P.parent(payload.path));
                break;
            case "FolderRemoved":
                core.invalidate(P.parent(payload.path));
                core.invalidate(payload.path, {recursive: true});
                break;
            case "FileMoved":
            case "FolderMoved":
                core.invalidate(P.parent(payload.source_path || ""));
                core.invalidate(P.parent(payload.destination_path || ""));
                break;
            case "MetadataAnalysisFinished":
            case "MetadataStatisticsUpdated":
                core.invalidate(P.parent(payload.path || ""));
                break;
            case "UpdatedFiles":
                break;
            default:
                // print state changes alter the protected set
                this.layout.panes.forEach(function (p) {
                    p.view.refreshStates();
                });
                core.invalidateAll();
        }
    };

    Explorer.prototype.handlePluginMessage = function (data) {
        var self = this;
        if (!data) return;
        switch (data.type) {
            case "changed":
                if (data.trash) this.core.trashSummary = data.trash;
                this.tree.scheduleRender();
                break;
            case "trash_changed":
                this.core.trashSummary = data.summary || this.core.trashSummary;
                this.trashEntries = null;
                this._reloadVisible();
                break;
            case "codes_changed":
                this.core.state.codes = data.codes;
                break;
            case "routed":
                this.core.markNew(data.path);
                this.core.invalidate(P.parent(data.path));
                OE.notify(t("Uploaded to project #%(c)s:", {c: data.code}) + " <code>/" + util.escape(data.path) + "</code>" +
                    (data.printing ? "<br>" + t("Printing from its project folder.") : ""), "success", {title: t("Project routing")});
                break;
            case "route_deferred":
                this.core.invalidate(P.parent(data.path));
                OE.notify(t("Printing now; will move to project #%(c)s when the print ends.", {c: data.code}), "info", {title: t("Project routing")});
                break;
            case "routing_unknown_code":
                var hint = data.suggestions && data.suggestions.length ? "<br>" + t("Did you mean:") + " " + data.suggestions.map(function (s) { return "#" + util.escape(s); }).join(", ") : "";
                OE.notify(t("No project folder for code %(c)s. The upload was stored unchanged. Assign the code to a folder via its context menu → Set project code.", {c: util.escape(data.code)}) + hint, "warning", {title: t("Project routing"), hide: false});
                break;
            case "notice":
                OE.notify(util.escape(data.text), data.level || "info");
                break;
            case "scan":
                if (data.state && !data.state.running) self.core.invalidateAll();
                break;
        }
    };

    Explorer.prototype.destroy = function () {
        this.core.flushUser();
        if (this.overlay && this.overlay.isOpen()) this.overlay.close();
        if (this.shortcuts) this.shortcuts.destroy();
        if (this.dnd) this.dnd.destroy();
        if (this.statusBar) this.statusBar.destroy();
        if (this.dialogs) this.dialogs.destroy();
        if (this._ro) this._ro.disconnect();
        this.root.remove();
        if (OE.instance === this) OE.instance = null;
    };

    OE.Explorer = Explorer;
})(window.OctoExplorer);
