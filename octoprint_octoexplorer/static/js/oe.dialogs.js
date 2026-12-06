/*
 * OctoExplorer: dialogs, menus and pickers. They live in a floating layer on
 * <body> (so they work above the overlay) that counts as "inside" the
 * explorer for the shortcut scope.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths,
        fmt = OE.fmt;

    function Dialogs(ex) {
        this.ex = ex;
        this.stack = [];
        this.layer = h("div.oe-layer.oe-theme");
        (document.getElementById("octoexplorer_floating_host") || document.body).appendChild(this.layer);
    }

    Dialogs.prototype.destroy = function () {
        this.closeAll();
        this.layer.remove();
    };

    Dialogs.prototype.hasOpen = function () {
        return this.stack.length > 0;
    };
    Dialogs.prototype.topAllowsShortcuts = function () {
        var top = this.stack[this.stack.length - 1];
        return !!(top && top.allowShortcuts);
    };
    Dialogs.prototype.closeTop = function () {
        var top = this.stack[this.stack.length - 1];
        if (!top) return false;
        top.close(null);
        return true;
    };
    Dialogs.prototype.closeAll = function () {
        while (this.stack.length) this.stack[this.stack.length - 1].close(null);
    };

    Dialogs.prototype._push = function (entry) {
        var self = this;
        this.stack.push(entry);
        var previousFocus = document.activeElement;
        var close = entry.close;
        entry.close = function (value) {
            var idx = self.stack.indexOf(entry);
            if (idx < 0) return;
            self.stack.splice(idx, 1);
            entry.el.remove();
            if (close) close(value);
            if (previousFocus && previousFocus.focus && document.body.contains(previousFocus)) {
                try {
                    previousFocus.focus({preventScroll: true});
                } catch (e) {
                    /* ignore */
                }
            }
        };
        return entry;
    };

    /*
     * Generic modal. opts: title, body (Node), buttons [{label, value, primary,
     * danger, close(default true), onClick}], width, className.
     * Returns {el, close, promise}. Enter triggers the primary button.
     */
    Dialogs.prototype.open = function (opts) {
        var resolveFn;
        var promise = new Promise(function (resolve) {
            resolveFn = resolve;
        });
        var footer = h("div.oe-dialog-footer");
        var dialog = h(
            "div.oe-dialog" + (opts.className ? "." + opts.className : ""),
            {role: "dialog", "aria-modal": "true", "aria-label": opts.title || "", tabindex: "-1",
                style: {width: opts.width ? opts.width + "px" : null}},
            h("div.oe-dialog-header", h("span.oe-dialog-title", opts.title || ""),
                h("button.oe-icon-btn", {type: "button", title: t("Close"), "aria-label": t("Close"), onclick: function () {
                    entry.close(null);
                }}, util.icon("times"))),
            h("div.oe-dialog-body", opts.body || null),
            footer
        );
        var backdrop = h("div.oe-backdrop", dialog);
        backdrop.addEventListener("mousedown", function (e) {
            if (e.target === backdrop && opts.dismissable !== false) entry.close(null);
        });
        var entry = this._push({el: backdrop, allowShortcuts: false, close: function (value) {
            resolveFn(value);
        }});
        (opts.buttons || []).forEach(function (btn) {
            var el = h("button.btn" + (btn.primary ? ".btn-primary" : "") + (btn.danger ? ".btn-danger" : ""), {
                type: "button",
                text: btn.label,
                onclick: function () {
                    var value = btn.value;
                    if (btn.onClick) {
                        value = btn.onClick();
                        if (value === false) return; // validation failed, keep open
                    }
                    if (btn.close !== false) entry.close(value === undefined ? btn.value : value);
                }
            });
            if (btn.primary) entry.primary = el;
            footer.appendChild(el);
        });
        if (!opts.buttons || !opts.buttons.length) footer.remove();
        dialog.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                entry.close(null);
            } else if (e.key === "Enter" && entry.primary && !e.shiftKey && e.target.tagName !== "TEXTAREA" && e.target.tagName !== "BUTTON") {
                e.preventDefault();
                entry.primary.click();
            }
            e.stopPropagation();
        });
        this.layer.appendChild(backdrop);
        setTimeout(function () {
            var focusEl = dialog.querySelector("[autofocus]") || dialog.querySelector("input,select,textarea") || entry.primary || dialog;
            focusEl.focus();
            if (focusEl.select && opts.selectRange) focusEl.setSelectionRange(opts.selectRange[0], opts.selectRange[1]);
            else if (focusEl.select) focusEl.select();
        }, 0);
        entry.promise = promise;
        entry.dialog = dialog;
        return entry;
    };

    Dialogs.prototype.confirm = function (title, message, opts) {
        opts = opts || {};
        return this.open({
            title: title,
            body: h("p.oe-confirm-text", message),
            width: 420,
            buttons: [
                {label: opts.cancel || t("Cancel"), value: false},
                {label: opts.proceed || t("OK"), value: true, primary: true, danger: !!opts.danger}
            ]
        }).promise.then(function (value) {
            return value === true;
        });
    };

    Dialogs.prototype.prompt = function (title, label, value, opts) {
        opts = opts || {};
        var input = h("input.input-block-level", {type: "text", value: value || "", spellcheck: "false", autofocus: true});
        var error = h("div.oe-field-error");
        var body = h("div", h("label", label), input, error, opts.help ? h("div.oe-help", opts.help) : null);
        var range = null;
        if (opts.selectStem && value) {
            var stem = P.splitExt(value)[0];
            range = [0, stem.length];
        }
        return this.open({
            title: title,
            body: body,
            width: 440,
            selectRange: range,
            buttons: [
                {label: t("Cancel"), value: null},
                {label: opts.proceed || t("OK"), primary: true, onClick: function () {
                    var v = input.value.trim();
                    var problem = opts.validate ? opts.validate(v) : !v ? t("Please enter a name") : null;
                    if (problem) {
                        error.textContent = problem;
                        return false;
                    }
                    return v;
                }}
            ]
        }).promise;
    };

    /*
     * Windows-style conflict dialog: Replace / Skip / Keep both with a
     * comparison and "Apply to all". Resolves {default, items:{src: decision}}
     * or null when cancelled.
     */
    Dialogs.prototype.conflicts = function (items, opName) {
        var self = this;
        var conflicts = items.filter(function (i) {
            return i.status === "conflict";
        });
        var decisions = {};
        var idx = 0;
        return new Promise(function (resolve) {
            function next() {
                if (idx >= conflicts.length) {
                    resolve({default: "skip", items: decisions});
                    return;
                }
                var item = conflicts[idx];
                var remaining = conflicts.length - idx;
                var applyAll = h("input", {type: "checkbox"});
                var existing = item.existing || {};
                var incoming = item.incoming || {};
                var row = function (label, info) {
                    return h("div.oe-conflict-side", h("div.oe-conflict-label", label),
                        h("div", fmt.bytes(info.size)), h("div.muted", fmt.date(info.date)));
                };
                var body = h("div.oe-conflict",
                    h("p", t("The destination already has an item named"), " ", h("strong", P.basename(item.dst || item.src)), "."),
                    item.reason ? h("p.muted", item.reason) : null,
                    item.case_clash ? h("p.oe-warn", util.icon("exclamation-triangle"), " ", t("Note: names differ only by case from") + " '" + item.case_clash + "'. " + t("The Pi's file system is case-sensitive.")) : null,
                    h("div.oe-conflict-compare", row(t("Existing"), existing), row(opName === "upload" ? t("Uploading") : t("Incoming"), incoming)),
                    item.replace_blocked ? h("p.oe-warn", t("Replace is not possible:") + " " + item.replace_blocked) : null,
                    remaining > 1 ? h("label.checkbox", applyAll, " " + t("Do this for the remaining %(n)s conflicts", {n: remaining})) : null
                );
                var decide = function (decision) {
                    return function () {
                        if (applyAll.checked) {
                            for (var j = idx; j < conflicts.length; j++) {
                                var d = decision;
                                if (d === "replace" && conflicts[j].replace_blocked) d = "keep_both";
                                decisions[conflicts[j].src] = d;
                            }
                            idx = conflicts.length;
                        } else {
                            decisions[item.src] = decision;
                            idx++;
                        }
                        return decision;
                    };
                };
                var entry = self.open({
                    title: t("Name conflict") + (conflicts.length > 1 ? " (" + (idx + 1) + "/" + conflicts.length + ")" : ""),
                    body: body,
                    width: 480,
                    buttons: [
                        {label: t("Cancel"), value: "__cancel"},
                        {label: t("Skip"), onClick: decide("skip")},
                        {label: t("Keep both"), onClick: decide("keep_both"), primary: !!item.replace_blocked},
                        item.replace_blocked ? null : {label: t("Replace"), onClick: decide("replace"), primary: true}
                    ].filter(Boolean)
                });
                entry.promise.then(function (value) {
                    if (value === null || value === "__cancel") resolve(null);
                    else next();
                });
            }
            next();
        });
    };

    /*
     * Folder picker for "Move to…", "Copy to…", "Restore to…": type-ahead over
     * all folders (server search), favorites and recent targets on top, plus
     * a browsable list.
     */
    Dialogs.prototype.folderPicker = function (opts) {
        var self = this;
        opts = opts || {};
        var ex = this.ex;
        var selected = null;
        var input = h("input.input-block-level", {type: "search", placeholder: t("Type to find a folder…"), autofocus: true, spellcheck: "false"});
        var list = h("div.oe-picker-list", {role: "listbox", tabindex: "0"});
        var crumb = h("div.oe-picker-crumb");
        var browsePath = opts.start || "";
        var items = [];
        var cursor = -1;

        function render(groups) {
            util.clear(list);
            items = [];
            groups.forEach(function (group) {
                if (!group.items.length) return;
                list.appendChild(h("div.oe-picker-group", group.label));
                group.items.forEach(function (folder) {
                    var disabled = opts.isDisabled && opts.isDisabled(folder.path);
                    var row = h("div.oe-picker-item" + (disabled ? ".disabled" : ""), {role: "option", title: "/" + folder.path},
                        util.icon(folder.icon || "folder"), " ",
                        h("span.oe-picker-name", folder.label || P.basename(folder.path) || "/"),
                        h("span.oe-picker-path", "/" + P.parent(folder.path)),
                        folder.code ? h("span.oe-badge", "#" + folder.code) : null,
                        folder.browse ? h("button.oe-icon-btn.oe-picker-browse", {type: "button", title: t("Open"), onclick: function (e) {
                            e.stopPropagation();
                            browse(folder.path);
                        }}, util.icon("chevron-right")) : null);
                    var index = items.length;
                    row.addEventListener("click", function () {
                        if (disabled) return;
                        setCursor(index);
                    });
                    row.addEventListener("dblclick", function () {
                        if (disabled) return;
                        setCursor(index);
                        entry.primary.click();
                    });
                    items.push({row: row, folder: folder, disabled: disabled});
                    list.appendChild(row);
                });
            });
            setCursor(items.findIndex(function (i) {
                return !i.disabled;
            }));
        }

        function setCursor(i) {
            if (cursor >= 0 && items[cursor]) items[cursor].row.classList.remove("selected");
            cursor = i;
            if (i >= 0 && items[i]) {
                items[i].row.classList.add("selected");
                items[i].row.scrollIntoView({block: "nearest"});
                selected = items[i].folder.path;
            } else selected = null;
        }

        function browse(path) {
            browsePath = path;
            input.value = "";
            util.clear(crumb);
            crumb.appendChild(h("a", {href: "#", onclick: function (e) {
                e.preventDefault();
                browse("");
            }}, util.icon("home")));
            P.segments(path).forEach(function (seg) {
                crumb.appendChild(document.createTextNode(" / "));
                crumb.appendChild(h("a", {href: "#", text: seg.name, onclick: function (e) {
                    e.preventDefault();
                    browse(seg.path);
                }}));
            });
            ex.core.load(path).then(function (rec) {
                var folders = rec.entries.filter(function (e) {
                    return e.type === "folder";
                }).sort(function (a, b) {
                    return util.naturalCompare(a.name, b.name);
                });
                var groups = [];
                if (!path) {
                    groups.push({label: t("Favorites"), items: (ex.core.userGet("favorites", []) || []).map(function (f) {
                        return {path: f, icon: "star"};
                    })});
                    groups.push({label: t("Recent targets"), items: (ex.recentTargets || []).slice(0, 6).map(function (f) {
                        return {path: f, icon: "history"};
                    })});
                }
                groups.push({label: path ? "/" + path : t("Folders"), items: [{path: path, label: t("(this folder)"), icon: "folder-open"}].concat(folders.map(function (f) {
                    return {path: f.path, code: f.code, browse: true};
                }))});
                render(groups);
            });
        }

        var search = util.debounce(function () {
            var q = input.value.trim();
            if (!q) {
                browse(browsePath);
                return;
            }
            var code = q.charAt(0) === "#" ? q.slice(1) : null;
            OE.api.search(code ? "" : q, {type: "folder", code: code || undefined}, 50).then(function (res) {
                var results = (res.results || []).map(function (f) {
                    return {path: f.path, code: f.code, browse: true};
                });
                if (!code && "root".indexOf(q.toLowerCase()) === 0) results.unshift({path: "", label: "/", icon: "home"});
                render([{label: res.ready === false ? t("Indexing… results may be incomplete") : t("Matching folders"), items: results}]);
            });
        }, 120);

        input.addEventListener("input", search);
        input.addEventListener("keydown", function (e) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                var dir = e.key === "ArrowDown" ? 1 : -1;
                var i = cursor;
                do {
                    i += dir;
                } while (items[i] && items[i].disabled);
                if (items[i]) setCursor(i);
            } else if (e.key === "ArrowRight" && items[cursor] && items[cursor].folder.browse && !input.value) {
                e.preventDefault();
                browse(items[cursor].folder.path);
            } else if (e.key === "ArrowLeft" && !input.value && browsePath) {
                e.preventDefault();
                browse(P.parent(browsePath));
            }
        });

        var newFolderBtn = h("button.btn.btn-small", {type: "button", onclick: function () {
            self.prompt(t("New folder"), t("Name"), "").then(function (name) {
                if (!name) return;
                OE.api.mkdir(browsePath, name).then(function (res) {
                    ex.core.invalidate(browsePath);
                    browse(res.path);
                }).catch(function (err) {
                    OE.notify(err.message, "error");
                });
            });
        }}, util.icon("folder-plus"), " " + t("New folder"));

        var entry = this.open({
            title: opts.title || t("Choose a folder"),
            className: "oe-picker",
            width: 520,
            body: h("div", input, crumb, list, h("div.oe-picker-tools", newFolderBtn)),
            buttons: [
                {label: t("Cancel"), value: null},
                {label: opts.proceed || t("Select"), primary: true, onClick: function () {
                    if (selected === null) return false;
                    return selected;
                }}
            ]
        });
        browse(browsePath);
        return entry.promise.then(function (value) {
            return value === undefined ? null : value;
        });
    };

    /*
     * Context menu at (x, y). items: [{label, icon, keys, disabled, run,
     * separator, checked}]. Keyboard: arrows, Enter, Esc.
     */
    Dialogs.prototype.menu = function (x, y, items, opts) {
        opts = opts || {};
        var self = this;
        var menu = h("div.oe-menu", {role: "menu", tabindex: "-1"});
        var buttons = [];
        items.forEach(function (item) {
            if (item.separator) {
                if (menu.lastChild && !menu.lastChild.classList.contains("oe-menu-sep")) menu.appendChild(h("div.oe-menu-sep"));
                return;
            }
            var btn = h("button.oe-menu-item" + (item.disabled ? ".disabled" : ""), {type: "button", role: "menuitem", disabled: item.disabled ? true : null},
                h("span.oe-menu-icon", item.checked ? util.icon("check") : item.icon ? util.icon(item.icon) : null),
                h("span.oe-menu-label", item.label),
                item.keys ? h("span.oe-menu-keys", item.keys) : null);
            btn.addEventListener("click", function () {
                if (item.disabled) return;
                entry.close(null);
                if (item.run) item.run();
            });
            btn.addEventListener("mouseenter", function () {
                btn.focus({preventScroll: true});
            });
            buttons.push(btn);
            menu.appendChild(btn);
        });
        if (menu.lastChild && menu.lastChild.classList.contains("oe-menu-sep")) menu.lastChild.remove();
        var shield = h("div.oe-menu-shield", menu);
        shield.addEventListener("mousedown", function (e) {
            if (!menu.contains(e.target)) entry.close(null);
        });
        shield.addEventListener("contextmenu", function (e) {
            if (!menu.contains(e.target)) {
                e.preventDefault();
                entry.close(null);
            }
        });
        var entry = this._push({el: shield, allowShortcuts: false, close: function () {
            if (opts.onClose) opts.onClose();
        }});
        menu.addEventListener("keydown", function (e) {
            var enabled = buttons.filter(function (b) {
                return !b.disabled;
            });
            var idx = enabled.indexOf(document.activeElement);
            if (e.key === "ArrowDown") {
                e.preventDefault();
                (enabled[idx + 1] || enabled[0]).focus();
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                (enabled[idx - 1] || enabled[enabled.length - 1]).focus();
            } else if (e.key === "Escape") {
                e.preventDefault();
                entry.close(null);
            }
            e.stopPropagation();
        });
        this.layer.appendChild(shield);
        var rect = menu.getBoundingClientRect();
        var left = Math.min(x, window.innerWidth - rect.width - 4);
        var top = Math.min(y, window.innerHeight - rect.height - 4);
        menu.style.left = Math.max(4, left) + "px";
        menu.style.top = Math.max(4, top) + "px";
        var first = buttons.filter(function (b) {
            return !b.disabled;
        })[0];
        if (first) first.focus({preventScroll: true});
        return entry;
    };

    /* Non-modal floating panel (activity, transfers). */
    Dialogs.prototype.panel = function (opts) {
        var body = opts.body;
        var panel = h("div.oe-panel" + (opts.className ? "." + opts.className : ""), {role: "dialog"},
            h("div.oe-dialog-header", h("span.oe-dialog-title", opts.title || ""),
                h("button.oe-icon-btn", {type: "button", title: t("Close"), onclick: function () {
                    entry.close(null);
                }}, util.icon("times"))),
            h("div.oe-panel-body", body));
        var entry = this._push({el: panel, allowShortcuts: true, close: function () {
            if (opts.onClose) opts.onClose();
        }});
        this.layer.appendChild(panel);
        return entry;
    };

    OE.Dialogs = Dialogs;
})(window.OctoExplorer);
