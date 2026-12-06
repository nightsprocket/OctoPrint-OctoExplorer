/*
 * OctoExplorer: details/preview pane (spec 5.4) and bulk bar (spec 5.8),
 * plus selection aggregates (spec 10.4).
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths,
        fmt = OE.fmt;

    /* Σ over files; files without data are excluded and counted. */
    OE.aggregateEntries = function (entries) {
        var agg = {count: entries.length, files: 0, folders: 0, size: 0, time: 0, filament_g: 0, filament_mm: 0, cost: 0, withData: 0, gcode: 0};
        entries.forEach(function (e) {
            if (e.type === "folder") {
                agg.folders++;
                return;
            }
            agg.files++;
            agg.size += e.size || 0;
            if (/\.(gcode|gco|g)$/i.test(e.name)) agg.gcode++;
            if (e.time !== undefined || e.filament_g !== undefined || e.cost !== undefined) agg.withData++;
            agg.time += e.time || 0;
            agg.filament_g += e.filament_g || 0;
            agg.filament_mm += e.filament_mm || 0;
            agg.cost += e.cost || 0;
        });
        return agg;
    };

    OE.aggregateText = function (agg, currency, short) {
        var parts = [];
        if (agg.time) parts.push(fmt.duration(agg.time));
        if (agg.filament_g) parts.push(fmt.grams(agg.filament_g));
        if (agg.cost) parts.push(fmt.money(agg.cost, currency));
        if (!parts.length) return "";
        var base = agg.gcode || agg.files;
        var of = agg.withData < base ? " " + t("for %(a)s of %(b)s files", {a: agg.withData, b: base}) : "";
        return "Σ " + parts.join(" · ") + (short ? "" : of);
    };

    function kv(label, value, title) {
        if (value === null || value === undefined || value === "") return null;
        return h("div.oe-kv", h("span.oe-k", label), h("span.oe-v", {title: title || null}, value));
    }

    function Preview(ex) {
        this.ex = ex;
        this.el = h("div.oe-preview.oe-scroll", {"aria-label": t("Details")});
        this._token = 0;
        this.render = util.debounce(this._render.bind(this), 80);
    }

    Preview.prototype.visible = function () {
        return !!(this.ex.core.userGet("preview", {}) || {}).visible;
    };

    Preview.prototype._render = function () {
        if (!this.visible()) return;
        var ex = this.ex;
        var pane = ex.activePane();
        if (!pane) return;
        var tab = pane.activeTab;
        var sel = pane.view.selected();
        var token = ++this._token;
        util.clear(this.el);
        if (tab && tab.kind === "trash") {
            this._trash(sel);
            return;
        }
        if (sel.length === 1 && sel[0].type === "file") this._file(sel[0], token);
        else if (sel.length === 1) this._folder(sel[0].path, sel[0], token);
        else if (sel.length > 1) this._multi(sel, token);
        else if (tab && tab.kind === "folder") this._folder(tab.path, null, token);
        else this.el.appendChild(h("div.oe-preview-empty", t("Select a file to see its details.")));
    };

    Preview.prototype._actions = function (entry) {
        var ex = this.ex;
        var ctx = ex.context();
        var ids = entry.type === "file" ? ["load", "print", "download", "slice", "last_print", "rename", "delete"] : ["open", "set_code", "rename", "delete"];
        var bar = h("div.oe-preview-actions");
        ids.forEach(function (id) {
            var action = ex.actions.get(id);
            if (!action || (action.visible && !action.visible(ctx))) return;
            var enabled = ex.actions.enabled(action, ctx);
            var keys = ex.actions.keysFor(action);
            bar.appendChild(h("button.btn.btn-small" + (id === "print" ? ".btn-primary" : id === "delete" ? ".btn-danger" : ""), {
                type: "button", disabled: enabled ? null : true,
                title: action.label + (keys.length ? " (" + OE.shortcuts.pretty(keys[0]) + ")" : "") + (id === "print" && !enabled && ex.core.printer().active ? " — " + t("printer is busy") : ""),
                onclick: function () {
                    ex.actions.run(action, ex.context());
                }
            }, action.icon ? util.icon(action.icon) : null, " " + action.label.replace("…", "")));
        });
        return bar;
    };

    Preview.prototype._file = function (entry, token) {
        var self = this;
        var ex = this.ex;
        var cur = ex.core.setting("metadata.currency", "EUR");
        var thumbBox = h("div.oe-preview-thumb");
        var noThumb = function () {
            // G-code without an embedded preview: explain how to turn it on in the slicer.
            thumbBox.classList.add("oe-no-thumb");
            util.clear(thumbBox);
            thumbBox.appendChild(util.icon("file-code"));
            thumbBox.appendChild(h("button.oe-thumb-help-btn", {type: "button", onclick: function () {
                ex.thumbnailHelp();
            }}, util.icon("image"), " " + t("No thumbnail. How do I add one?")));
        };
        if (entry.thumb) {
            var img = h("img", {src: OE.api.absolute(entry.thumb), alt: ""});
            img.addEventListener("error", noThumb);
            thumbBox.appendChild(img);
        } else if (/\.(gcode|gco|g)$/i.test(entry.name)) noThumb();
        else thumbBox.appendChild(util.icon(/\.stl$/i.test(entry.name) ? "cube" : "file-code"));
        var history = h("div.oe-preview-history");
        this.el.appendChild(h("div",
            thumbBox,
            h("div.oe-preview-title", {title: entry.name}, entry.display || entry.name),
            entry.active ? h("div.oe-preview-note", util.icon("print"), " " + t("Currently printing: move, rename and delete are blocked")) : null,
            entry.pending_route ? h("div.oe-preview-note", util.icon("share"), " " + t("Will move to project #%(c)s after the print", {c: entry.pending_route})) : null,
            this._actions(entry),
            h("div.oe-kvs",
                kv(t("Folder"), "/" + P.parent(entry.path)),
                kv(t("Size"), fmt.bytes(entry.size)),
                kv(t("Modified"), fmt.date(entry.date)),
                kv(t("Print time"), fmt.duration(entry.time), entry.time_source),
                kv(t("Filament"), [fmt.grams(entry.filament_g), fmt.meters(entry.filament_mm), fmt.mm3(entry.filament_cm3)].filter(Boolean).join(" · ")),
                kv(t("Cost"), fmt.money(entry.cost, cur), entry.cost_source ? t("Source:") + " " + entry.cost_source : null),
                kv(t("Dimensions"), entry.dims ? [entry.dims.w, entry.dims.d, entry.dims.h].map(function (v) { return v === null || v === undefined ? "?" : v.toFixed(1); }).join(" × ") + " mm" : null),
                kv(t("Layer height"), entry.layer_height ? entry.layer_height + " mm" : null),
                kv(t("Material"), entry.filament_type),
                kv(t("Printer"), entry.printer_model),
                kv(t("Prints"), entry.prints ? entry.prints.count + " (" + entry.prints.success + " " + t("ok") + ", " + entry.prints.failure + " " + t("failed") + ")" : t("Never printed"))),
            history));
        if (entry.prints && entry.prints.count) {
            OE.api.properties(entry.path).then(function (props) {
                if (token !== self._token) return;
                history.appendChild(h("div.oe-preview-sub", t("Print history")));
                (props.history || []).slice(0, 8).forEach(function (item) {
                    var ts = typeof item.timestamp === "number" ? item.timestamp : Date.parse(item.timestamp) / 1000;
                    history.appendChild(h("div.oe-history-row", util.icon(item.success ? "check" : "times", item.success ? "oe-ok" : "oe-bad"), " ",
                        fmt.date(ts), item.printTime ? " · " + fmt.duration(item.printTime) : ""));
                });
            }).catch(function () {});
        }
    };

    Preview.prototype._folder = function (path, entry, token) {
        var self = this;
        var ex = this.ex;
        var cur = ex.core.setting("metadata.currency", "EUR");
        var code = entry ? entry.code : (ex.core.folder(path) || {}).code;
        var totals = h("div.oe-kvs", h("div.muted", t("Calculating…")));
        this.el.appendChild(h("div",
            h("div.oe-preview-thumb", util.icon(path ? "folder-open" : "home")),
            h("div.oe-preview-title", path ? P.basename(path) : t("Uploads")),
            code ? h("div", h("span.oe-badge", "#" + code)) : null,
            entry ? this._actions(entry) : null,
            totals));
        OE.api.aggregate([path]).then(function (res) {
            if (token !== self._token) return;
            var tot = (res.totals || {})[P.normalize(path)];
            util.clear(totals);
            if (!tot) {
                totals.appendChild(h("div.muted", t("Totals unavailable")));
                return;
            }
            util.append(totals, [
                kv(t("Contains"), tot.files + " " + t("files") + ", " + tot.folders + " " + t("folders")),
                kv(t("Total size"), fmt.bytes(tot.size)),
                kv(t("Σ print time"), fmt.duration(tot.time)),
                kv(t("Σ filament"), [fmt.grams(tot.filament_g), fmt.meters(tot.filament_mm)].filter(Boolean).join(" · ")),
                kv(t("Σ cost"), tot.cost ? fmt.money(tot.cost, cur) : null),
                tot.with_data < tot.gcode ? h("div.muted", t("Totals for %(a)s of %(b)s G-code files (others not analysed yet)", {a: tot.with_data, b: tot.gcode})) : null
            ]);
        }).catch(function () {
            util.clear(totals);
        });
    };

    Preview.prototype._multi = function (sel) {
        var cur = this.ex.core.setting("metadata.currency", "EUR");
        var agg = OE.aggregateEntries(sel);
        this.el.appendChild(h("div",
            h("div.oe-preview-thumb", util.icon("copy")),
            h("div.oe-preview-title", sel.length + " " + t("items selected")),
            h("div.oe-kvs",
                kv(t("Files / folders"), agg.files + " / " + agg.folders),
                kv(t("Total size"), fmt.bytes(agg.size) + (agg.folders ? " (" + t("files only") + ")" : "")),
                kv(t("Σ print time"), fmt.duration(agg.time)),
                kv(t("Σ filament"), [fmt.grams(agg.filament_g), fmt.meters(agg.filament_mm)].filter(Boolean).join(" · ")),
                kv(t("Σ cost"), agg.cost ? fmt.money(agg.cost, cur) : null),
                agg.withData < agg.gcode ? h("div.muted", t("Σ for %(a)s of %(b)s files", {a: agg.withData, b: agg.gcode})) : null)));
    };

    Preview.prototype._trash = function (sel) {
        if (!sel.length) {
            var s = this.ex.core.trashSummary;
            this.el.appendChild(h("div", h("div.oe-preview-thumb", util.icon("trash-alt")), h("div.oe-preview-title", t("Trash")),
                h("div.oe-kvs", kv(t("Items"), String(s.count || 0)), kv(t("Size"), fmt.bytes(s.size || 0) + (s.max_bytes ? " / " + fmt.bytes(s.max_bytes) : "")),
                    kv(t("Kept for"), (s.retention_days || 30) + " " + t("days")))));
            return;
        }
        var e = sel[0];
        this.el.appendChild(h("div", h("div.oe-preview-thumb", util.icon(e.type === "folder" ? "folder" : "file")),
            h("div.oe-preview-title", sel.length > 1 ? sel.length + " " + t("items") : e.name),
            sel.length === 1 ? h("div.oe-kvs", kv(t("Original location"), "/" + e.original_path), kv(t("Deleted"), fmt.date(e.deleted_at)),
                kv(t("Days left"), String(e.days_left)), kv(t("Size"), fmt.bytes(e.size)), e.type === "folder" ? kv(t("Files"), String(e.count)) : null) : null,
            this._trashActions()));
    };

    Preview.prototype._trashActions = function () {
        var ex = this.ex;
        var bar = h("div.oe-preview-actions");
        ["restore", "restore_to", "delete_permanent"].forEach(function (id) {
            var a = ex.actions.get(id);
            bar.appendChild(h("button.btn.btn-small" + (id === "delete_permanent" ? ".btn-danger" : ""), {type: "button", onclick: function () {
                ex.actions.run(a, ex.context());
            }}, util.icon(a.icon), " " + a.label.replace("…", "")));
        });
        return bar;
    };

    OE.Preview = Preview;

    // ~~ bulk bar (per pane)
    function BulkBar(pane) {
        this.pane = pane;
        this.ex = pane.ex;
        this.el = h("div.oe-bulkbar", {style: {display: "none"}});
    }

    BulkBar.prototype.update = function () {
        var ex = this.ex;
        var sel = this.pane.view.selected();
        var tab = this.pane.activeTab;
        if (sel.length < 2) {
            this.el.style.display = "none";
            return;
        }
        this.el.style.display = "";
        util.clear(this.el);
        var agg = OE.aggregateEntries(sel);
        var cur = ex.core.setting("metadata.currency", "EUR");
        this.el.appendChild(h("span.oe-bulk-count", sel.length + " " + t("selected")));
        this.el.appendChild(h("span.oe-bulk-sum", [fmt.bytes(agg.size), OE.aggregateText(agg, cur, true)].filter(Boolean).join(" · ")));
        var ids = tab && tab.kind === "trash" ? ["restore", "restore_to", "delete_permanent"] : ["move_to", "copy_to", "delete", "batch_rename", "download_zip"];
        var ctx = ex.context();
        ids.forEach(function (id) {
            var a = ex.actions.get(id);
            var keys = ex.actions.keysFor(a);
            ex.actions.enabled(a, ctx);
            this.el.appendChild(h("button.btn.btn-mini", {type: "button", disabled: ex.actions.enabled(a, ctx) ? null : true,
                title: a.label + (keys.length ? " (" + OE.shortcuts.pretty(keys[0]) + ")" : ""), onclick: function () {
                    ex.actions.run(a, ex.context());
                }}, util.icon(a.icon), " " + a.label.replace("…", "")));
        }, this);
        var self = this;
        this.el.appendChild(h("button.btn.btn-mini", {type: "button", title: t("Clear selection") + " (Esc)", onclick: function () {
            self.pane.view.clearSelection();
        }}, util.icon("times"), " " + t("Clear")));
    };

    OE.BulkBar = BulkBar;
})(window.OctoExplorer);
