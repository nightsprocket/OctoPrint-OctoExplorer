/*
 * OctoExplorer: command palette (spec 5.7). Fuzzy search over actions,
 * files and folders. Prefixes: ">" actions only, "#738" project folder,
 * "/" path jump. Enter runs or jumps, Ctrl+Enter opens in a new tab.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths;

    function Palette(ex) {
        this.ex = ex;
        this.entry = null;
    }

    Palette.prototype.open = function (initial) {
        var self = this;
        var ex = this.ex;
        if (this.entry) return;
        var ctx = ex.context();
        var input = h("input.oe-palette-input", {type: "text", placeholder: t("Type a command, file or folder…   > actions   # project   / path"), spellcheck: "false", autofocus: true, value: initial || ""});
        var list = h("div.oe-palette-list", {role: "listbox"});
        var items = [];
        var cursor = 0;
        var token = 0;

        function setCursor(i) {
            if (items[cursor]) items[cursor].el.classList.remove("selected");
            cursor = Math.max(0, Math.min(items.length - 1, i));
            if (items[cursor]) {
                items[cursor].el.classList.add("selected");
                items[cursor].el.scrollIntoView({block: "nearest"});
            }
        }

        function render(results) {
            util.clear(list);
            items = [];
            var group = null;
            results.slice(0, 80).forEach(function (r) {
                if (r.group !== group) {
                    group = r.group;
                    list.appendChild(h("div.oe-palette-group", group));
                }
                var el = h("div.oe-palette-item" + (r.disabled ? ".disabled" : ""), {role: "option"},
                    h("span.oe-palette-icon", util.icon(r.icon || "circle")),
                    h("span.oe-palette-label", r.label),
                    r.detail ? h("span.oe-palette-detail", r.detail) : null,
                    r.keys ? h("span.oe-palette-keys", r.keys) : null);
                var idx = items.length;
                el.addEventListener("mousemove", function () {
                    if (cursor !== idx) setCursor(idx);
                });
                el.addEventListener("click", function (e) {
                    choose(idx, e.ctrlKey);
                });
                items.push({el: el, result: r});
                list.appendChild(el);
            });
            if (!items.length) list.appendChild(h("div.oe-palette-empty", t("No matches")));
            setCursor(0);
        }

        function actionResults(q) {
            return ex.actions.actions.filter(function (a) {
                return !a.passive && (!a.visible || a.visible(ctx));
            }).map(function (a) {
                var score = util.fuzzy(q, a.label + " " + a.category);
                if (score === null) return null;
                var keys = ex.actions.keysFor(a);
                return {group: t("Actions"), label: a.label, icon: a.icon || "bolt", detail: a.category, score: score,
                    keys: keys.length ? keys.map(OE.shortcuts.pretty).slice(0, 2).join(", ") : a.hint || "",
                    disabled: !ex.actions.enabled(a, ctx), run: function () {
                        ex.actions.run(a, ex.context());
                    }};
            }).filter(Boolean).sort(function (a, b) {
                return (a.disabled - b.disabled) || b.score - a.score;
            });
        }

        function entryResult(e, group) {
            return {group: group, label: e.name || P.basename(e.path) || "/", icon: e.type === "folder" ? "folder" : "file-code",
                detail: "/" + P.parent(e.path) + (e.code ? "  #" + e.code : ""),
                run: function (newTab) {
                    ex.revealPath(e.path, null, {newTab: newTab, type: e.type});
                }};
        }

        function staticResults(q) {
            var out = [];
            var layouts = ex.core.userGet("layouts", {}) || {};
            Object.keys(layouts).forEach(function (name) {
                if (util.fuzzy(q, "layout " + name) === null) return;
                out.push({group: t("Saved layouts"), label: name, icon: "columns", detail: t("Switch layout"), run: function () {
                    ex.applyLayout(layouts[name], name);
                }});
            });
            (ex.core.userGet("recent_folders", []) || []).forEach(function (path) {
                if (util.fuzzy(q, path) === null) return;
                out.push({group: t("Recent"), label: P.basename(path) || "/", icon: "history", detail: "/" + P.parent(path), run: function (newTab) {
                    ex.revealPath(path, null, {newTab: newTab, type: "folder"});
                }});
            });
            (ex.core.userGet("recent_files", []) || []).forEach(function (path) {
                if (util.fuzzy(q, path) === null) return;
                out.push({group: t("Recent"), label: P.basename(path), icon: "file-code", detail: "/" + P.parent(path), run: function () {
                    ex.revealPath(path, null, {type: "file"});
                }});
            });
            return out.slice(0, 12);
        }

        var update = util.debounce(function () {
            var raw = input.value;
            var my = ++token;
            if (raw.charAt(0) === ">") {
                render(actionResults(raw.slice(1).trim()));
                return;
            }
            if (raw.charAt(0) === "#") {
                var code = raw.slice(1).trim();
                var codes = (ex.core.state.codes || []).filter(function (c) {
                    return !code || util.fuzzy(code, c.code) !== null;
                }).map(function (c) {
                    return {group: t("Project folders"), label: "#" + c.code, icon: "hashtag", detail: "/" + c.path, run: function (newTab) {
                        ex.revealPath(c.path, null, {newTab: newTab, type: "folder"});
                    }};
                });
                render(codes);
                return;
            }
            if (raw.charAt(0) === "/") {
                var path = P.normalize(raw);
                var parent = raw.slice(-1) === "/" ? path : P.parent(path);
                var prefix = raw.slice(-1) === "/" ? "" : P.basename(path).toLowerCase();
                ex.core.load(parent).then(function (rec) {
                    if (my !== token) return;
                    var res = [{group: t("Go to"), label: "/" + path, icon: "arrow-right", run: function (newTab) {
                        ex.revealPath(path, null, {newTab: newTab});
                    }}];
                    rec.entries.filter(function (e) {
                        return !prefix || e.name.toLowerCase().indexOf(prefix) === 0;
                    }).sort(function (a, b) {
                        return (a.type === b.type ? 0 : a.type === "folder" ? -1 : 1) || util.naturalCompare(a.name, b.name);
                    }).slice(0, 50).forEach(function (e) {
                        res.push(entryResult(e, "/" + parent));
                    });
                    render(res);
                });
                return;
            }
            var q = raw.trim();
            var base = actionResults(q).slice(0, q ? 8 : 12).concat(staticResults(q));
            render(base);
            if (q.length >= 2) {
                OE.api.search(q, {}, 40).then(function (res) {
                    if (my !== token) return;
                    render(base.concat((res.results || []).map(function (e) {
                        return entryResult(e, res.ready === false ? t("Files and folders (indexing…)") : t("Files and folders"));
                    })));
                }).catch(function () {});
            }
        }, 60);

        function choose(idx, newTab) {
            var item = items[idx];
            if (!item || item.result.disabled) return;
            self.close();
            item.result.run(newTab);
        }

        input.addEventListener("input", update);
        input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor(cursor + 1);
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor(cursor - 1);
            } else if (e.key === "PageDown") {
                e.preventDefault();
                setCursor(cursor + 8);
            } else if (e.key === "PageUp") {
                e.preventDefault();
                setCursor(cursor - 8);
            } else if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                choose(cursor, e.ctrlKey);
            }
        });

        this.entry = ex.dialogs.open({
            className: "oe-palette",
            title: t("Command palette"),
            width: 620,
            body: h("div", input, list)
        });
        this.entry.promise.then(function () {
            self.entry = null;
        });
        update();
    };

    Palette.prototype.close = function () {
        if (this.entry) this.entry.close(null);
        this.entry = null;
    };

    OE.Palette = Palette;
})(window.OctoExplorer);
