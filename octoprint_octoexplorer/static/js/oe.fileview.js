/*
 * OctoExplorer: FileView. Virtualized details and grid views (only visible
 * rows exist in the DOM), Explorer-style selection, rubber band,
 * type-to-select, rename in place, sortable/resizable/reorderable columns.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths,
        fmt = OE.fmt;

    var OVERSCAN = 8;

    // ~~ column registry (public: other plugins may push columns, spec 15)
    function currency() {
        var ex = OE.instance;
        return ex ? ex.core.setting("metadata.currency", "EUR") : "EUR";
    }
    OE.columns = [
        {id: "name", label: t("Name"), width: 280, min: 120, value: function (e) { return e.name; }},
        {id: "size", label: t("Size"), width: 80, align: "right", value: function (e) { return e.type === "folder" ? null : e.size; },
            text: function (e) { return e.type === "folder" ? "" : fmt.bytes(e.size); }},
        {id: "date", label: t("Date modified"), width: 130, value: function (e) { return e.date; }, text: function (e) { return fmt.date(e.date); }},
        {id: "type", label: t("Type"), width: 70, value: function (e) { return e.type === "folder" ? "" : (e.ext || "").replace(".", "").toUpperCase(); },
            text: function (e) { return e.type === "folder" ? t("Folder") : (e.ext || "").replace(".", "").toUpperCase(); }},
        {id: "time", label: t("Print time"), width: 80, align: "right", value: function (e) { return e.time; },
            text: function (e) { return fmt.duration(e.time); },
            title: function (e) { return e.time_source ? t("Source:") + " " + e.time_source : ""; }},
        {id: "filament", label: t("Filament"), width: 80, align: "right", value: function (e) { return e.filament_g; },
            text: function (e) { return fmt.grams(e.filament_g); },
            title: function (e) { return [fmt.grams(e.filament_g), fmt.meters(e.filament_mm), fmt.mm3(e.filament_cm3)].filter(Boolean).join(" · "); }},
        {id: "cost", label: t("Cost"), width: 70, align: "right", value: function (e) { return e.cost; },
            text: function (e) { return fmt.money(e.cost, currency()); },
            title: function (e) { return e.cost_source ? t("Source:") + " " + e.cost_source : ""; }},
        {id: "dims", label: t("Dimensions"), width: 120, defaultHidden: true,
            value: function (e) { return e.dims ? (e.dims.w || 0) * (e.dims.d || 0) * (e.dims.h || 0) : null; },
            text: function (e) { return e.dims ? [e.dims.w, e.dims.d, e.dims.h].map(function (v) { return v === null || v === undefined ? "?" : Math.round(v); }).join(" × ") + " mm" : ""; }},
        {id: "last_printed", label: t("Last printed"), width: 100, value: function (e) { return e.prints ? e.prints.last : null; },
            text: function (e) { return e.prints ? fmt.relative(e.prints.last) : ""; },
            title: function (e) { return e.prints ? fmt.date(e.prints.last) : ""; }},
        {id: "prints", label: t("Prints"), width: 70, align: "right", value: function (e) { return e.prints ? e.prints.count : null; },
            render: function (e) {
                if (!e.prints) return "";
                return h("span", {title: e.prints.success + " " + t("ok") + ", " + e.prints.failure + " " + t("failed")},
                    String(e.prints.count) + " ", util.icon(e.prints.last_success ? "check" : "times", e.prints.last_success ? "oe-ok" : "oe-bad"));
            }},
        {id: "layer", label: t("Layer height"), width: 70, align: "right", defaultHidden: true, value: function (e) { return e.layer_height; },
            text: function (e) { return e.layer_height ? e.layer_height + " mm" : ""; }},
        {id: "code", label: t("Project code"), width: 80, value: function (e) { return e.code || null; },
            render: function (e) { return e.code ? h("span.oe-badge", "#" + e.code) : ""; }},
        {id: "folder", label: t("Folder"), width: 180, contexts: ["search"], value: function (e) { return e.folder !== undefined ? e.folder : P.parent(e.path); },
            text: function (e) { return "/" + (e.folder !== undefined ? e.folder : P.parent(e.path)); }},
        {id: "original", label: t("Original location"), width: 220, contexts: ["trash"], value: function (e) { return e.original_path; },
            text: function (e) { return "/" + P.parent(e.original_path || ""); }},
        {id: "deleted", label: t("Deleted"), width: 130, contexts: ["trash"], value: function (e) { return e.deleted_at; },
            text: function (e) { return fmt.date(e.deleted_at); }},
        {id: "days_left", label: t("Days left"), width: 70, align: "right", contexts: ["trash"], value: function (e) { return e.days_left; },
            text: function (e) { return e.days_left === undefined ? "" : String(e.days_left); }}
    ];
    // keep columns another plugin registered before this file loaded; later
    // pushes to OE.registry.columns land in the same array
    (OE.registry.columns || []).forEach(function (col) {
        if (col && col.id && !OE.columns.some(function (c) { return c.id === col.id; })) OE.columns.push(col);
    });
    OE.registry.columns = OE.columns;

    OE.columnById = function (id) {
        for (var i = 0; i < OE.columns.length; i++) if (OE.columns[i].id === id) return OE.columns[i];
        return null;
    };

    /* Visible columns for a tab kind, honouring the user's order/widths. */
    OE.visibleColumns = function (kind, config) {
        var trashIds = ["name", "original", "deleted", "days_left", "size"];
        if (kind === "trash") return trashIds.map(OE.columnById).map(function (c) {
            return {col: c, width: c.width};
        });
        var cols = [];
        var seen = {};
        (config || []).forEach(function (cfg) {
            var col = OE.columnById(cfg.id);
            if (!col || seen[col.id] || (col.contexts && col.contexts.indexOf(kind) < 0)) return;
            seen[col.id] = true;
            if (cfg.visible === false) return;
            cols.push({col: col, width: cfg.width || col.width});
        });
        OE.columns.forEach(function (col) {
            if (seen[col.id]) return;
            if (col.contexts && col.contexts.indexOf(kind) < 0) return;
            if (col.defaultHidden || (col.contexts && kind !== "search" && kind !== "trash")) return;
            cols.push({col: col, width: col.width});
        });
        if (kind === "search" && !cols.some(function (c) { return c.col.id === "folder"; })) {
            var folderCol = OE.columnById("folder");
            cols.splice(1, 0, {col: folderCol, width: folderCol.width});
        }
        if (!cols.length || cols[0].col.id !== "name") {
            cols = cols.filter(function (c) { return c.col.id !== "name"; });
            cols.unshift({col: OE.columnById("name"), width: OE.columnById("name").width});
        }
        return cols;
    };

    /* Comparator from a sort spec [{key, dir}] with folders first and natural order. */
    OE.makeComparator = function (sort, foldersFirst) {
        sort = sort && sort.length ? sort : [{key: "name", dir: 1}];
        return function (a, b) {
            if (foldersFirst && a.type !== b.type) return a.type === "folder" ? -1 : 1;
            for (var i = 0; i < sort.length; i++) {
                var col = OE.columnById(sort[i].key);
                if (!col) continue;
                var va = col.value(a),
                    vb = col.value(b);
                var cmp;
                if (va === null || va === undefined || va === "") cmp = vb === null || vb === undefined || vb === "" ? 0 : 1;
                else if (vb === null || vb === undefined || vb === "") cmp = -1;
                else if (typeof va === "number" && typeof vb === "number") cmp = (va - vb) * sort[i].dir;
                else cmp = util.naturalCompare(va, vb) * sort[i].dir;
                if (cmp) return cmp;
            }
            return util.naturalCompare(a.name, b.name);
        };
    };

    // ~~ FileView
    function FileView(pane) {
        this.pane = pane;
        this.ex = pane.ex;
        this.entries = [];
        this.index = {}; // path -> idx
        this.rowEls = {};
        this.renaming = null;
        this.typeBuffer = "";
        this.el = h("div.oe-view", {tabindex: "0", role: "grid", "aria-multiselectable": "true"});
        this.header = h("div.oe-header", {role: "row"});
        this.scroll = h("div.oe-scroll", {"data-oe-drop": "pane", "data-oe-pane": pane.id});
        this.canvas = h("div.oe-canvas");
        this.empty = h("div.oe-empty");
        this.band = h("div.oe-band", {style: {display: "none"}});
        this.scroll.appendChild(this.canvas);
        this.scroll.appendChild(this.band);
        this.el.appendChild(this.header);
        this.el.appendChild(this.scroll);
        this.el.appendChild(this.empty);
        this._schedule = this._schedule.bind(this);
        this._bind();
    }

    FileView.prototype.tab = function () {
        return this.pane.activeTab;
    };

    FileView.prototype.mode = function () {
        var tab = this.tab();
        return tab && tab.view === "grid" ? "grid" : "details";
    };

    FileView.prototype.rowHeight = function () {
        return this.ex.core.userGet("density", "compact") === "comfortable" ? 36 : 28; // keep in step with --oe-row-h
    };

    FileView.prototype.tileSize = function () {
        return Math.max(64, Math.min(320, this.ex.core.userGet("thumb_size", 120)));
    };

    FileView.prototype.setEntries = function (entries) {
        this.entries = entries;
        this.index = {};
        for (var i = 0; i < entries.length; i++) this.index[entries[i].path] = i;
        var tab = this.tab();
        if (tab) {
            // drop selection entries that no longer exist
            var self = this;
            Array.from(tab.selection).forEach(function (path) {
                if (!(path in self.index)) tab.selection.delete(path);
            });
            if (tab.focusPath && !(tab.focusPath in this.index)) tab.focusPath = entries.length ? null : null;
        }
        this.render();
    };

    FileView.prototype.selected = function () {
        var tab = this.tab();
        if (!tab) return [];
        var self = this;
        return this.entries.filter(function (e) {
            return tab.selection.has(e.path);
        }).concat(Array.from(tab.selection).filter(function (p) {
            return !(p in self.index);
        }).map(function () {
            return null;
        }).filter(Boolean));
    };

    FileView.prototype.focused = function () {
        var tab = this.tab();
        if (!tab || !tab.focusPath) return null;
        var idx = this.index[tab.focusPath];
        return idx === undefined ? null : this.entries[idx];
    };

    // ~~ rendering
    FileView.prototype.render = function () {
        var mode = this.mode();
        this.el.classList.toggle("oe-mode-grid", mode === "grid");
        this.el.classList.toggle("oe-mode-details", mode === "details");
        this._renderHeader();
        this.rowEls = {};
        util.clear(this.canvas);
        this._lastRange = null;
        var tab = this.tab();
        var folder = tab && tab.kind === "folder" ? this.ex.core.folder(tab.path) : null;
        var message = "";
        if (tab && tab.loading) message = t("Loading…");
        else if (folder && folder.missing) message = t("This folder no longer exists.");
        else if (!this.entries.length) {
            if (tab && tab.filter) message = t("No items match the filter.");
            else if (tab && tab.kind === "trash") message = t("The trash is empty.");
            else if (tab && tab.kind === "search") message = tab.searchReady === false ? t("Building the search index…") : t("No results.");
            else message = t("This folder is empty. Drop files here to upload.");
        }
        this.empty.textContent = message;
        this.empty.style.display = message ? "" : "none";
        this._layout();
        this._renderRows(true);
    };

    FileView.prototype._layout = function () {
        var mode = this.mode();
        if (mode === "grid") {
            var size = this.tileSize();
            var width = this.scroll.clientWidth || 600;
            // padding 2x6 + name margin 6 + two name lines + one meta line (see .oe-tile in the CSS)
            this.tileW = size + 20;
            this.tileH = size + 74;
            this.cols = Math.max(1, Math.floor((width - 8) / this.tileW));
            var rows = Math.ceil(this.entries.length / this.cols);
            this.canvas.style.height = rows * this.tileH + 8 + "px";
            this.canvas.style.width = "";
        } else {
            this.canvas.style.height = this.entries.length * this.rowHeight() + "px";
            this.canvas.style.width = this.totalWidth + "px";
        }
    };

    FileView.prototype._renderHeader = function () {
        var self = this;
        util.clear(this.header);
        if (this.mode() === "grid") {
            this.header.style.display = "none";
            return;
        }
        this.header.style.display = "";
        var tab = this.tab();
        this.columns = OE.visibleColumns(tab ? tab.kind : "folder", this.ex.core.userGet("columns", null));
        var sort = (tab && tab.sort) || [];
        var total = 0;
        this.columns.forEach(function (c, idx) {
            total += c.width;
            var sortIdx = -1;
            for (var i = 0; i < sort.length; i++) if (sort[i].key === c.col.id) sortIdx = i;
            var arrow = sortIdx >= 0 ? util.icon(sort[sortIdx].dir > 0 ? "caret-up" : "caret-down") : null;
            var cell = h("div.oe-hcell" + (c.col.align === "right" ? ".right" : ""), {
                role: "columnheader", draggable: "true", style: {width: c.width + "px"}, title: t("Click to sort, Shift+click to add a secondary sort")
            }, h("span.oe-hlabel", c.col.label), arrow, sortIdx > 0 ? h("sup", String(sortIdx + 1)) : null);
            var grip = h("span.oe-hgrip");
            cell.appendChild(grip);
            cell.addEventListener("click", function (e) {
                if (e.target === grip) return;
                self.pane.sortBy(c.col.id, e.shiftKey);
            });
            cell.addEventListener("contextmenu", function (e) {
                e.preventDefault();
                self.ex.chooseColumns(self.pane, e.clientX, e.clientY);
            });
            grip.addEventListener("mousedown", function (e) {
                e.preventDefault();
                e.stopPropagation();
                self._resizeColumn(c, cell, e);
            });
            cell.addEventListener("dragstart", function (e) {
                e.dataTransfer.setData("application/x-oe-col", c.col.id);
                e.dataTransfer.effectAllowed = "move";
            });
            cell.addEventListener("dragover", function (e) {
                if (Array.prototype.indexOf.call(e.dataTransfer.types, "application/x-oe-col") >= 0) {
                    e.preventDefault();
                    cell.classList.add("oe-col-drop");
                }
            });
            cell.addEventListener("dragleave", function () {
                cell.classList.remove("oe-col-drop");
            });
            cell.addEventListener("drop", function (e) {
                var id = e.dataTransfer.getData("application/x-oe-col");
                cell.classList.remove("oe-col-drop");
                if (id && id !== c.col.id) {
                    e.preventDefault();
                    self.ex.moveColumn(id, c.col.id);
                }
            });
            self.header.appendChild(cell);
        });
        this.totalWidth = total;
        this.header.appendChild(h("div.oe-hcell.oe-hfill"));
    };

    FileView.prototype._resizeColumn = function (c, cell, e) {
        var self = this;
        var startX = e.clientX,
            startW = c.width;
        var min = c.col.min || 40;
        function move(ev) {
            c.width = Math.max(min, startW + ev.clientX - startX);
            cell.style.width = c.width + "px";
            var idx = self.columns.indexOf(c);
            Object.keys(self.rowEls).forEach(function (k) {
                var cellEl = self.rowEls[k].children[idx];
                if (cellEl) cellEl.style.width = c.width + "px";
            });
        }
        function up() {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", up);
            self.ex.setColumnWidth(c.col.id, c.width);
        }
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
    };

    FileView.prototype._schedule = function () {
        var self = this;
        if (this._raf) return;
        this._raf = requestAnimationFrame(function () {
            self._raf = null;
            self._renderRows(false);
        });
    };

    FileView.prototype._range = function () {
        var top = this.scroll.scrollTop;
        var height = this.scroll.clientHeight || 400;
        if (this.mode() === "grid") {
            var firstRow = Math.max(0, Math.floor(top / this.tileH) - 2);
            var lastRow = Math.ceil((top + height) / this.tileH) + 2;
            return [firstRow * this.cols, Math.min(this.entries.length, lastRow * this.cols)];
        }
        var rh = this.rowHeight();
        return [Math.max(0, Math.floor(top / rh) - OVERSCAN), Math.min(this.entries.length, Math.ceil((top + height) / rh) + OVERSCAN)];
    };

    FileView.prototype._renderRows = function (force) {
        var range = this._range();
        if (!force && this._lastRange && this._lastRange[0] === range[0] && this._lastRange[1] === range[1]) return;
        this._lastRange = range;
        var keep = {};
        for (var i = range[0]; i < range[1]; i++) {
            var entry = this.entries[i];
            keep[entry.path] = true;
            var el = this.rowEls[entry.path];
            if (!el || force) {
                if (el) el.remove();
                el = this.mode() === "grid" ? this._tile(entry, i) : this._row(entry, i);
                this.rowEls[entry.path] = el;
                this.canvas.appendChild(el);
            } else {
                this._position(el, i);
            }
            this.ex.core.requestMeta(entry);
        }
        var self = this;
        Object.keys(this.rowEls).forEach(function (path) {
            if (!keep[path]) {
                self.rowEls[path].remove();
                delete self.rowEls[path];
            }
        });
    };

    FileView.prototype._position = function (el, i) {
        if (this.mode() === "grid") {
            el.style.transform = "translate(" + ((i % this.cols) * this.tileW + 4) + "px," + (Math.floor(i / this.cols) * this.tileH + 4) + "px)";
        } else {
            el.style.transform = "translateY(" + i * this.rowHeight() + "px)";
        }
    };

    FileView.prototype._stateClasses = function (el, entry) {
        var tab = this.tab();
        el.classList.toggle("selected", !!(tab && tab.selection.has(entry.path)));
        el.classList.toggle("focused", !!(tab && tab.focusPath === entry.path));
        el.classList.toggle("cut", this.ex.clipboard.isCut(entry.path));
        el.classList.toggle("protected", this.ex.core.isProtected(entry.path, entry.type));
        el.classList.toggle("is-new", !!this.ex.core.isNew(entry.path));
        el.classList.toggle("open-elsewhere", entry.type === "folder" && this.ex.isOpenSomewhere(entry.path));
    };

    FileView.prototype._icon = function (entry) {
        if (entry.type === "folder") return util.icon(entry.code ? "folder" : "folder", "oe-ico-folder");
        if (/\.(gcode|gco|g)$/i.test(entry.name)) return util.icon("file-code", "oe-ico-gcode");
        if (/\.stl$/i.test(entry.name)) return util.icon("cube", "oe-ico-stl");
        return util.icon("file", "oe-ico-file");
    };

    FileView.prototype._badges = function (entry) {
        var out = [];
        if (entry.active) out.push(h("span.oe-badge.oe-badge-print", {title: t("Currently printing")}, util.icon("print")));
        else if (entry.contains_active) out.push(h("span.oe-badge.oe-badge-print", {title: t("Contains the file that is printing")}, util.icon("lock")));
        if (entry.type === "folder" && entry.code) out.push(h("span.oe-badge", {title: t("Project code")}, "#" + entry.code));
        if (entry.pending_route) out.push(h("span.oe-badge.oe-badge-route", {title: t("Will move to project %(c)s after the print", {c: entry.pending_route})}, util.icon("share"), " #" + entry.pending_route));
        if (this.ex.isFavorite(entry.path)) out.push(h("span.oe-fav-star", util.icon("star")));
        return out;
    };

    FileView.prototype._decorate = function (el, entry, i) {
        el.dataset.path = entry.path;
        el.dataset.index = i;
        var tab = this.tab();
        if (tab && tab.kind !== "trash") el.setAttribute("draggable", "true");
        if (entry.type === "folder" && tab && tab.kind !== "trash") {
            el.setAttribute("data-oe-drop", "folder");
            el.setAttribute("data-oe-path", entry.path);
            el.setAttribute("data-oe-pane", this.pane.id);
        }
        this._stateClasses(el, entry);
        this._position(el, i);
    };

    FileView.prototype._row = function (entry, i) {
        var el = h("div.oe-row", {role: "row", style: {height: this.rowHeight() + "px", width: this.totalWidth + "px"}});
        var self = this;
        this.columns.forEach(function (c) {
            var col = c.col;
            var cell;
            if (col.id === "name") {
                var label = entry.display || entry.name;
                cell = h("div.oe-cell.oe-cell-name", {role: "gridcell", title: entry.path ? "/" + entry.path : entry.name},
                    self._icon(entry), h("span.oe-name", label), self._badges(entry));
            } else {
                var content = col.render ? col.render(entry) : col.text ? col.text(entry) : col.value(entry);
                cell = h("div.oe-cell" + (col.align === "right" ? ".right" : ""), {role: "gridcell", title: col.title ? col.title(entry) : null}, content === null || content === undefined ? "" : content);
            }
            cell.style.width = c.width + "px";
            el.appendChild(cell);
        });
        this._decorate(el, entry, i);
        return el;
    };

    FileView.prototype._tile = function (entry, i) {
        var size = this.tileSize();
        var thumb;
        if (entry.thumb) {
            thumb = h("img.oe-thumb", {src: OE.api.absolute(entry.thumb), alt: "", loading: "lazy", draggable: "false", style: {maxWidth: size + "px", maxHeight: size + "px"}});
            thumb.addEventListener("error", function () {
                thumb.replaceWith(h("div.oe-thumb-icon", {style: {fontSize: size / 2.5 + "px"}}, util.icon("file-code")));
            });
        } else {
            thumb = h("div.oe-thumb-icon", {style: {fontSize: size / 2.5 + "px"}}, this._icon(entry));
        }
        var meta = entry.type === "folder" ? (entry.code ? "#" + entry.code : t("Folder")) : [fmt.duration(entry.time), fmt.grams(entry.filament_g)].filter(Boolean).join(" · ") || fmt.bytes(entry.size);
        var el = h("div.oe-tile", {role: "gridcell", style: {width: this.tileW - 8 + "px", height: this.tileH - 8 + "px"}, title: "/" + entry.path},
            h("div.oe-tile-thumb", {style: {height: size + "px"}}, thumb),
            h("div.oe-tile-name", this._badges(entry), entry.display || entry.name),
            h("div.oe-tile-meta", meta));
        this._decorate(el, entry, i);
        return el;
    };

    FileView.prototype.refreshStates = function () {
        var self = this;
        Object.keys(this.rowEls).forEach(function (path) {
            var idx = self.index[path];
            if (idx !== undefined) self._stateClasses(self.rowEls[path], self.entries[idx]);
        });
        this.pane.updateStatus();
    };

    FileView.prototype.scrollTo = function (path) {
        var idx = this.index[path];
        if (idx === undefined) return;
        var top, bottom;
        if (this.mode() === "grid") {
            top = Math.floor(idx / this.cols) * this.tileH;
            bottom = top + this.tileH;
        } else {
            top = idx * this.rowHeight();
            bottom = top + this.rowHeight();
        }
        if (top < this.scroll.scrollTop) this.scroll.scrollTop = top;
        else if (bottom > this.scroll.scrollTop + this.scroll.clientHeight) this.scroll.scrollTop = bottom - this.scroll.clientHeight;
    };

    // ~~ selection
    FileView.prototype.select = function (paths, opts) {
        opts = opts || {};
        var tab = this.tab();
        if (!tab) return;
        if (!opts.add) tab.selection.clear();
        paths.forEach(function (p) {
            tab.selection.add(p);
        });
        if (opts.focus !== undefined) tab.focusPath = opts.focus;
        else if (paths.length) tab.focusPath = paths[paths.length - 1];
        if (opts.anchor !== false && paths.length) tab.anchor = opts.anchor || paths[0];
        this.refreshStates();
        this.pane.onSelection();
    };

    FileView.prototype.selectAll = function () {
        this.select(this.entries.map(function (e) {
            return e.path;
        }), {focus: this.tab().focusPath, anchor: false});
    };

    FileView.prototype.invertSelection = function () {
        var tab = this.tab();
        var inverted = this.entries.filter(function (e) {
            return !tab.selection.has(e.path);
        }).map(function (e) {
            return e.path;
        });
        this.select(inverted, {focus: tab.focusPath, anchor: false});
    };

    FileView.prototype.clearSelection = function () {
        var tab = this.tab();
        if (!tab || !tab.selection.size) return false;
        tab.selection.clear();
        this.refreshStates();
        this.pane.onSelection();
        return true;
    };

    FileView.prototype._rangePaths = function (fromPath, toPath) {
        var a = this.index[fromPath],
            b = this.index[toPath];
        if (a === undefined) a = b;
        if (b === undefined) return [];
        var lo = Math.min(a, b),
            hi = Math.max(a, b);
        return this.entries.slice(lo, hi + 1).map(function (e) {
            return e.path;
        });
    };

    FileView.prototype.moveFocus = function (delta, e) {
        var tab = this.tab();
        if (!this.entries.length) return;
        var cur = tab.focusPath && tab.focusPath in this.index ? this.index[tab.focusPath] : -1;
        var next;
        if (delta === "home") next = 0;
        else if (delta === "end") next = this.entries.length - 1;
        else next = Math.max(0, Math.min(this.entries.length - 1, (cur < 0 ? (delta > 0 ? -1 : this.entries.length) : cur) + delta));
        var path = this.entries[next].path;
        if (e && e.shiftKey) {
            var anchor = tab.anchor || (cur >= 0 ? this.entries[cur].path : path);
            this.select(this._rangePaths(anchor, path), {focus: path, anchor: anchor, add: e.ctrlKey});
        } else if (e && e.ctrlKey) {
            tab.focusPath = path;
            this.refreshStates();
            this.pane.onSelection();
        } else {
            this.select([path], {focus: path});
        }
        this.scrollTo(path);
    };

    FileView.prototype._pageSize = function () {
        if (this.mode() === "grid") return this.cols * Math.max(1, Math.floor(this.scroll.clientHeight / this.tileH));
        return Math.max(1, Math.floor(this.scroll.clientHeight / this.rowHeight()) - 1);
    };

    FileView.prototype._rowFromEvent = function (e) {
        var el = util.closest(e.target, ".oe-row, .oe-tile", this.canvas);
        if (!el) return null;
        var idx = this.index[el.dataset.path];
        return idx === undefined ? null : {el: el, entry: this.entries[idx], index: idx};
    };

    // ~~ events
    FileView.prototype._bind = function () {
        var self = this;
        this.scroll.addEventListener("scroll", function () {
            self._schedule();
            if (self.tab()) self.tab().scrollTop = self.scroll.scrollTop;
            self.header.scrollLeft = self.scroll.scrollLeft;
        });
        if (window.ResizeObserver) {
            new ResizeObserver(util.throttle(function () {
                if (self.mode() === "grid") {
                    var cols = self.cols;
                    self._layout();
                    if (cols !== self.cols) self._renderRows(true);
                    else self._schedule();
                } else self._schedule();
            }, 100)).observe(this.scroll);
        }

        this.canvas.addEventListener("mousedown", function (e) {
            self.ex.setActivePane(self.pane);
            if (e.button !== 0) return;
            var hit = self._rowFromEvent(e);
            if (!hit) return;
            var tab = self.tab();
            var path = hit.entry.path;
            self._pendingCollapse = null;
            if (e.shiftKey) {
                self.select(self._rangePaths(tab.anchor || path, path), {focus: path, anchor: tab.anchor || path, add: e.ctrlKey});
            } else if (e.ctrlKey || e.metaKey) {
                self._pendingToggle = path; // toggle on click so Ctrl+drag of a selection still works
            } else if (!tab.selection.has(path)) {
                self.select([path], {focus: path});
            } else {
                self._pendingCollapse = path;
                tab.focusPath = path;
            }
            self.el.focus({preventScroll: true});
        });

        this.canvas.addEventListener("click", function (e) {
            var hit = self._rowFromEvent(e);
            if (!hit) return;
            var tab = self.tab();
            if (self._pendingToggle === hit.entry.path) {
                if (tab.selection.has(hit.entry.path)) tab.selection.delete(hit.entry.path);
                else tab.selection.add(hit.entry.path);
                tab.focusPath = hit.entry.path;
                tab.anchor = hit.entry.path;
                self.refreshStates();
                self.pane.onSelection();
            } else if (self._pendingCollapse === hit.entry.path && tab.selection.size > 1) {
                self.select([hit.entry.path], {focus: hit.entry.path});
            }
            self._pendingToggle = self._pendingCollapse = null;
        });

        this.canvas.addEventListener("dblclick", function (e) {
            var hit = self._rowFromEvent(e);
            if (hit) self.ex.open(hit.entry, {pane: self.pane});
        });

        this.canvas.addEventListener("auxclick", function (e) {
            if (e.button !== 1) return;
            var hit = self._rowFromEvent(e);
            if (hit && hit.entry.type === "folder") {
                e.preventDefault();
                self.pane.newTab(hit.entry.path, {background: true});
            }
        });
        this.canvas.addEventListener("mousedown", function (e) {
            if (e.button === 1) e.preventDefault(); // no autoscroll cursor on middle click
        });

        // right button: pointer drag engine, or context menu on a plain click
        this.scroll.addEventListener("pointerdown", function (e) {
            if (e.button !== 2) return;
            self.ex.setActivePane(self.pane);
            var hit = self._rowFromEvent(e);
            if (!hit || (self.tab() && self.tab().kind === "trash")) return;
            self.ex.dnd.pointerDown(e, function () {
                var tab = self.tab();
                if (!tab.selection.has(hit.entry.path)) self.select([hit.entry.path], {focus: hit.entry.path});
                return self.selected();
            }, self.pane);
        });

        this.scroll.addEventListener("contextmenu", function (e) {
            e.preventDefault();
            self.ex.setActivePane(self.pane);
            var hit = self._rowFromEvent(e);
            var tab = self.tab();
            if (hit) {
                if (!tab.selection.has(hit.entry.path)) self.select([hit.entry.path], {focus: hit.entry.path});
                else tab.focusPath = hit.entry.path;
            } else {
                self.clearSelection();
                tab.focusPath = null;
            }
            self.ex.contextMenu(e.clientX, e.clientY, self.pane, !!hit);
        });

        // native drag (left button)
        this.canvas.addEventListener("dragstart", function (e) {
            var hit = self._rowFromEvent(e);
            if (!hit) return;
            var tab = self.tab();
            if (!tab.selection.has(hit.entry.path)) self.select([hit.entry.path], {focus: hit.entry.path});
            self._pendingCollapse = self._pendingToggle = null;
            self.ex.dnd.startNative(e, self.selected(), self.pane);
        });
        this.canvas.addEventListener("dragend", function () {
            self.ex.dnd.endNative();
        });

        // rubber band in empty space
        this.scroll.addEventListener("mousedown", function (e) {
            if (e.button !== 0 || self._rowFromEvent(e) || e.target === self.scroll && e.offsetX > self.scroll.clientWidth) return;
            if (e.target.closest && e.target.closest(".oe-rename")) return;
            self.ex.setActivePane(self.pane);
            self.el.focus({preventScroll: true});
            self._startBand(e);
        });

        // Ctrl + wheel resizes thumbnails
        this.scroll.addEventListener("wheel", function (e) {
            if (!e.ctrlKey) return;
            e.preventDefault();
            var size = self.tileSize() + (e.deltaY < 0 ? 16 : -16);
            self.ex.core.userSet("thumb_size", Math.max(64, Math.min(320, size)));
            if (self.mode() === "details") self.pane.setView("grid");
            else self.render();
        }, {passive: false});

        this.el.addEventListener("keydown", function (e) {
            self._onKey(e);
        });
        this.el.addEventListener("focus", function () {
            self.ex.setActivePane(self.pane);
        });
    };

    FileView.prototype._startBand = function (e) {
        var self = this;
        var tab = this.tab();
        var rect = this.scroll.getBoundingClientRect();
        var startX = e.clientX - rect.left + this.scroll.scrollLeft;
        var startY = e.clientY - rect.top + this.scroll.scrollTop;
        var base = e.ctrlKey ? new Set(tab.selection) : new Set();
        var moved = false;
        function move(ev) {
            var x = ev.clientX - rect.left + self.scroll.scrollLeft;
            var y = ev.clientY - rect.top + self.scroll.scrollTop;
            if (!moved && Math.abs(x - startX) < 4 && Math.abs(y - startY) < 4) return;
            moved = true;
            var x1 = Math.min(x, startX),
                y1 = Math.min(y, startY),
                x2 = Math.max(x, startX),
                y2 = Math.max(y, startY);
            Object.assign(self.band.style, {display: "", left: x1 + "px", top: y1 + "px", width: x2 - x1 + "px", height: y2 - y1 + "px"});
            var picked = self._pathsInRect(x1, y1, x2, y2);
            tab.selection = new Set(base);
            picked.forEach(function (p) {
                if (base.has(p) && ev.ctrlKey) tab.selection.delete(p);
                else tab.selection.add(p);
            });
            if (picked.length) tab.focusPath = picked[picked.length - 1];
            self.refreshStates();
            // auto-scroll while banding
            if (ev.clientY > rect.bottom - 20) self.scroll.scrollTop += 20;
            else if (ev.clientY < rect.top + 20) self.scroll.scrollTop -= 20;
        }
        function up() {
            document.removeEventListener("mousemove", move);
            document.removeEventListener("mouseup", up);
            self.band.style.display = "none";
            if (!moved && !e.ctrlKey) self.clearSelection();
            self.pane.onSelection();
        }
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
    };

    FileView.prototype._pathsInRect = function (x1, y1, x2, y2) {
        var out = [];
        if (this.mode() === "grid") {
            for (var i = 0; i < this.entries.length; i++) {
                var tx = (i % this.cols) * this.tileW + 4,
                    ty = Math.floor(i / this.cols) * this.tileH + 4;
                if (tx < x2 && tx + this.tileW - 8 > x1 && ty < y2 && ty + this.tileH - 8 > y1) out.push(this.entries[i].path);
            }
            return out;
        }
        if (x1 > this.totalWidth) return out;
        var rh = this.rowHeight();
        var first = Math.max(0, Math.floor(y1 / rh)),
            last = Math.min(this.entries.length - 1, Math.floor(y2 / rh));
        for (var j = first; j <= last; j++) out.push(this.entries[j].path);
        return out;
    };

    FileView.prototype._onKey = function (e) {
        if (this.renaming) return;
        var grid = this.mode() === "grid";
        var handled = true;
        switch (e.key) {
            case "ArrowDown":
                if (e.altKey) return;
                this.moveFocus(grid ? this.cols : 1, e);
                break;
            case "ArrowUp":
                if (e.altKey) return;
                this.moveFocus(grid ? -this.cols : -1, e);
                break;
            case "ArrowLeft":
                if (!grid || e.altKey) return;
                this.moveFocus(-1, e);
                break;
            case "ArrowRight":
                if (!grid || e.altKey) return;
                this.moveFocus(1, e);
                break;
            case "Home":
                if (e.altKey) return;
                this.moveFocus("home", e);
                break;
            case "End":
                this.moveFocus("end", e);
                break;
            case "PageDown":
                this.moveFocus(this._pageSize(), e);
                break;
            case "PageUp":
                this.moveFocus(-this._pageSize(), e);
                break;
            case " ":
                var tab = this.tab();
                if (!tab.focusPath) {
                    handled = false;
                    break;
                }
                if (e.ctrlKey) {
                    if (tab.selection.has(tab.focusPath)) tab.selection.delete(tab.focusPath);
                    else tab.selection.add(tab.focusPath);
                    this.refreshStates();
                    this.pane.onSelection();
                } else if (!tab.selection.has(tab.focusPath)) this.select([tab.focusPath]);
                break;
            default:
                handled = false;
        }
        if (!handled && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && e.key !== " ") {
            this._typeSelect(e.key);
            handled = true;
        }
        if (handled) {
            e.preventDefault();
            e.stopPropagation();
        }
    };

    FileView.prototype._typeSelect = function (ch) {
        var self = this;
        clearTimeout(this._typeTimer);
        this.typeBuffer += ch.toLowerCase();
        this._typeTimer = setTimeout(function () {
            self.typeBuffer = "";
        }, 900);
        var tab = this.tab();
        var start = tab.focusPath && tab.focusPath in this.index ? this.index[tab.focusPath] : -1;
        var buf = this.typeBuffer;
        var repeat = buf.length > 1 && buf.split("").every(function (c) {
            return c === buf[0];
        });
        var needle = repeat ? buf[0] : buf;
        var n = this.entries.length;
        for (var k = 0; k < n; k++) {
            var i = (start + (buf.length === 1 || repeat ? 1 : 0) + k) % n;
            if (i < 0) i += n;
            if ((this.entries[i].display || this.entries[i].name).toLowerCase().indexOf(needle) === 0) {
                this.select([this.entries[i].path]);
                this.scrollTo(this.entries[i].path);
                return;
            }
        }
    };

    // ~~ rename in place
    FileView.prototype.beginRename = function (entry) {
        var self = this;
        if (!entry) return;
        this.scrollTo(entry.path);
        this._renderRows(true);
        var row = this.rowEls[entry.path];
        if (!row) return;
        var nameEl = row.querySelector(".oe-name, .oe-tile-name");
        if (!nameEl) return;
        var input = h("input.oe-rename", {type: "text", value: entry.name, spellcheck: "false"});
        this.renaming = {entry: entry, input: input};
        nameEl.style.visibility = "hidden";
        var rect = nameEl.getBoundingClientRect();
        var host = this.scroll.getBoundingClientRect();
        Object.assign(input.style, {
            left: rect.left - host.left + this.scroll.scrollLeft - 2 + "px",
            top: rect.top - host.top + this.scroll.scrollTop - 2 + "px",
            width: Math.max(160, rect.width + 40) + "px"
        });
        this.scroll.appendChild(input);
        input.focus();
        var stem = entry.type === "folder" ? entry.name.length : P.splitExt(entry.name)[0].length;
        input.setSelectionRange(0, stem);
        var done = false;
        function finish(commit) {
            if (done) return;
            done = true;
            var value = input.value.trim();
            input.remove();
            nameEl.style.visibility = "";
            self.renaming = null;
            self.el.focus({preventScroll: true});
            if (commit && value && value !== entry.name) self.ex.renameEntry(entry, value, self.pane);
        }
        input.addEventListener("keydown", function (e) {
            e.stopPropagation();
            if (e.key === "Enter") {
                e.preventDefault();
                finish(true);
            } else if (e.key === "Escape") {
                e.preventDefault();
                finish(false);
            }
        });
        input.addEventListener("blur", function () {
            finish(true);
        });
        input.addEventListener("mousedown", function (e) {
            e.stopPropagation();
        });
    };

    FileView.prototype.cancelRename = function () {
        if (!this.renaming) return false;
        this.renaming.input.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
        return true;
    };

    OE.FileView = FileView;
})(window.OctoExplorer);
