/*
 * OctoExplorer: navigation components. Tree sidebar (Favorites, Recent,
 * Folders, Trash; shared by all panes) and the breadcrumb that turns into an
 * editable path box.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths;

    // ~~ Tree
    function Tree(ex) {
        this.ex = ex;
        var tree = ex.core.userGet("tree", {}) || {};
        this.expanded = new Set(tree.expanded || [""]);
        this.collapsedSections = new Set(tree.collapsed_sections || ["recent_files"]);
        this.el = h("div.oe-tree.oe-scroll", {role: "tree", tabindex: "0", "aria-label": t("Folders")});
        this.focusKey = null;
        this._render = util.debounce(this.render.bind(this), 50);
        this._bind();
    }

    Tree.prototype._persist = function () {
        var tree = Object.assign({}, this.ex.core.userGet("tree", {}) || {});
        tree.expanded = Array.from(this.expanded).slice(0, 200);
        tree.collapsed_sections = Array.from(this.collapsedSections);
        this.ex.core.userSet("tree", tree);
    };

    Tree.prototype.scheduleRender = function () {
        this._render();
    };

    Tree.prototype._section = function (key, label, icon, opts) {
        var self = this;
        opts = opts || {};
        var collapsed = this.collapsedSections.has(key);
        var head = h("div.oe-tree-section" + (collapsed ? ".collapsed" : ""), opts.drop ? {"data-oe-drop": opts.drop, "data-oe-path": ""} : null,
            h("button.oe-tree-toggle", {type: "button", tabindex: "-1", "aria-label": t("Toggle")}, util.icon(collapsed ? "chevron-right" : "chevron-down")),
            util.icon(icon), " ", h("span", label), opts.badge ? h("span.oe-count", opts.badge) : null);
        head.addEventListener("click", function (e) {
            if (opts.onClick && !util.closest(e.target, ".oe-tree-toggle", head)) {
                opts.onClick();
                return;
            }
            if (self.collapsedSections.has(key)) self.collapsedSections.delete(key);
            else self.collapsedSections.add(key);
            self._persist();
            self.render();
        });
        if (opts.onContext) head.addEventListener("contextmenu", function (e) {
            e.preventDefault();
            opts.onContext(e);
        });
        this.el.appendChild(head);
        return !collapsed;
    };

    Tree.prototype._node = function (opts) {
        var self = this;
        var ex = this.ex;
        var path = opts.path;
        var key = opts.key || "f:" + path;
        var activeTab = ex.activePane() && ex.activePane().activeTab;
        var isCurrent = activeTab && activeTab.kind === "folder" && activeTab.path === path && opts.kind !== "fav";
        var row = h("div.oe-tree-node" + (isCurrent ? ".current" : "") + (ex.isOpenSomewhere(path) ? ".open" : "") + (opts.stale ? ".stale" : "") + (key === this.focusKey ? ".focused" : ""), {
            role: "treeitem", "data-key": key, "data-path": path, title: opts.stale ? t("This folder no longer exists") : "/" + path,
            style: {paddingLeft: 6 + (opts.depth || 0) * 14 + "px"}, "aria-expanded": opts.expandable ? String(!!opts.expanded) : null
        });
        if (!opts.stale && opts.drop !== false) {
            row.setAttribute("data-oe-drop", "folder");
            row.setAttribute("data-oe-path", path);
        }
        if (opts.expandable) {
            var toggle = h("button.oe-tree-toggle", {type: "button", tabindex: "-1"}, util.icon(opts.expanded ? "chevron-down" : "chevron-right"));
            toggle.addEventListener("click", function (e) {
                e.stopPropagation();
                self.toggle(path);
            });
            row.appendChild(toggle);
        } else row.appendChild(h("span.oe-tree-spacer"));
        row.appendChild(util.icon(opts.icon || (opts.expanded ? "folder-open" : "folder"), "oe-ico-folder"));
        row.appendChild(h("span.oe-tree-label", opts.label !== undefined ? opts.label : P.basename(path) || "/"));
        if (opts.code) row.appendChild(h("span.oe-badge", "#" + opts.code));
        if (opts.removable) {
            row.appendChild(h("button.oe-icon-btn.oe-tree-remove", {type: "button", title: t("Remove"), onclick: function (e) {
                e.stopPropagation();
                opts.removable();
            }}, util.icon("times")));
        }
        if (opts.kind === "fav") {
            row.setAttribute("draggable", "true");
            row.addEventListener("dragstart", function (e) {
                e.dataTransfer.setData("application/x-oe-fav", path);
                e.dataTransfer.effectAllowed = "move";
            });
            row.addEventListener("dragover", function (e) {
                if (Array.prototype.indexOf.call(e.dataTransfer.types, "application/x-oe-fav") >= 0) {
                    e.preventDefault();
                    row.classList.add("oe-drop-ok");
                }
            });
            row.addEventListener("dragleave", function () {
                row.classList.remove("oe-drop-ok");
            });
            row.addEventListener("drop", function (e) {
                var moved = e.dataTransfer.getData("application/x-oe-fav");
                if (!moved) return;
                e.preventDefault();
                e.stopPropagation();
                ex.reorderFavorite(moved, path);
            });
        }
        row.addEventListener("click", function () {
            self.focusKey = key;
            if (opts.stale) return;
            ex.activePane().navigate(path);
        });
        row.addEventListener("auxclick", function (e) {
            if (e.button === 1 && !opts.stale) {
                e.preventDefault();
                ex.activePane().newTab(path, {background: true});
            }
        });
        row.addEventListener("contextmenu", function (e) {
            e.preventDefault();
            if (opts.stale) return;
            ex.folderContextMenu(e.clientX, e.clientY, path, opts.kind);
        });
        this.el.appendChild(row);
        this._rows.push({key: key, path: path, expandable: opts.expandable, expanded: opts.expanded, depth: opts.depth || 0, stale: opts.stale, el: row});
        return row;
    };

    Tree.prototype._folderBranch = function (path, depth) {
        var self = this;
        var record = this.ex.core.folder(path);
        if (!record || !record.loaded) {
            this.ex.core.load(path).then(function () {
                self.scheduleRender();
            }).catch(function () {});
            this.el.appendChild(h("div.oe-tree-loading", {style: {paddingLeft: 20 + depth * 14 + "px"}}, t("Loading…")));
            return;
        }
        var folders = record.entries.filter(function (e) {
            return e.type === "folder";
        }).sort(function (a, b) {
            return util.naturalCompare(a.name, b.name);
        });
        folders.forEach(function (f) {
            var expanded = self.expanded.has(f.path);
            self._node({path: f.path, depth: depth, expandable: true, expanded: expanded, code: f.code});
            if (expanded) self._folderBranch(f.path, depth + 1);
        });
    };

    Tree.prototype.render = function () {
        var self = this;
        var ex = this.ex;
        var scroll = this.el.scrollTop;
        util.clear(this.el);
        this._rows = [];

        var favs = ex.core.userGet("favorites", []) || [];
        if (this._section("favorites", t("Favorites"), "star", {drop: "favorites"})) {
            if (!favs.length) this.el.appendChild(h("div.oe-tree-hint", t("Drop folders here or press Ctrl+D")));
            favs.forEach(function (path) {
                var stale = ex.knownMissing(path);
                self._node({path: path, key: "fav:" + path, depth: 1, kind: "fav", icon: "star", label: P.basename(path) || "/", stale: stale,
                    removable: function () {
                        ex.toggleFavorite(path, false);
                    }});
            });
        }

        var recent = (ex.core.userGet("recent_folders", []) || []).slice(0, 10);
        if (recent.length && this._section("recent", t("Recent folders"), "history")) {
            recent.forEach(function (path) {
                self._node({path: path, key: "rec:" + path, depth: 1, kind: "recent", icon: "history", stale: ex.knownMissing(path)});
            });
        }
        var recentFiles = (ex.core.userGet("recent_files", []) || []).slice(0, 10);
        if (recentFiles.length && this._section("recent_files", t("Recent files"), "file-code")) {
            recentFiles.forEach(function (path) {
                var row = h("div.oe-tree-node.oe-tree-file", {style: {paddingLeft: "20px"}, title: "/" + path},
                    h("span.oe-tree-spacer"), util.icon("file-code", "oe-ico-gcode"), h("span.oe-tree-label", P.basename(path)));
                row.addEventListener("click", function () {
                    ex.revealPath(path);
                });
                self.el.appendChild(row);
            });
        }

        if (this._section("folders", t("Folders"), "hdd")) {
            var rootExpanded = this.expanded.has("");
            this._node({path: "", key: "f:", depth: 0, expandable: true, expanded: rootExpanded, label: t("Uploads"), icon: "home"});
            if (rootExpanded) this._folderBranch("", 1);
        }

        var count = ex.core.trashSummary.count || 0;
        var trashRow = h("div.oe-tree-section.oe-tree-trash" + (ex.activePane() && ex.activePane().activeTab && ex.activePane().activeTab.kind === "trash" ? ".current" : ""),
            {"data-oe-drop": "trash", "data-oe-path": "", title: t("Trash") + (ex.core.trashSummary.size ? " · " + OE.fmt.bytes(ex.core.trashSummary.size) : "")},
            h("span.oe-tree-spacer"), util.icon("trash-alt"), " ", h("span", t("Trash")), count ? h("span.oe-count", String(count)) : null);
        trashRow.addEventListener("click", function () {
            ex.activePane().openTrash();
        });
        trashRow.addEventListener("contextmenu", function (e) {
            e.preventDefault();
            ex.dialogs.menu(e.clientX, e.clientY, [
                {label: t("Open"), icon: "folder-open", run: function () { ex.activePane().openTrash(); }},
                {label: t("Empty trash"), icon: "dumpster", disabled: !count, run: function () { ex.emptyTrash(); }}
            ]);
        });
        this.el.appendChild(trashRow);
        this.el.scrollTop = scroll;
    };

    Tree.prototype.toggle = function (path) {
        if (this.expanded.has(path)) this.expanded.delete(path);
        else this.expanded.add(path);
        this._persist();
        this.render();
    };

    Tree.prototype.expand = function (path) {
        var changed = false;
        var self = this;
        [""].concat(P.segments(path).map(function (s) {
            return s.path;
        })).forEach(function (p) {
            if (!self.expanded.has(p)) {
                self.expanded.add(p);
                changed = true;
            }
        });
        if (changed) {
            this._persist();
            this.render();
        }
    };

    Tree.prototype._bind = function () {
        var self = this;
        this.el.addEventListener("keydown", function (e) {
            var rows = self._rows || [];
            if (!rows.length) return;
            var idx = rows.findIndex(function (r) {
                return r.key === self.focusKey;
            });
            var cur = rows[idx];
            var handled = true;
            if (e.key === "ArrowDown") self._focus(rows[Math.min(rows.length - 1, idx + 1)]);
            else if (e.key === "ArrowUp") self._focus(rows[Math.max(0, idx - 1)]);
            else if (e.key === "ArrowRight" && cur) {
                if (cur.expandable && !cur.expanded) self.toggle(cur.path);
                else self._focus(rows[idx + 1]);
            } else if (e.key === "ArrowLeft" && cur) {
                if (cur.expandable && cur.expanded) self.toggle(cur.path);
                else {
                    var parent = rows.slice(0, idx).reverse().find(function (r) {
                        return r.depth < cur.depth;
                    });
                    if (parent) self._focus(parent);
                }
            } else if (e.key === "Enter" && cur && !cur.stale) {
                self.ex.activePane().navigate(cur.path);
            } else handled = false;
            if (handled) {
                e.preventDefault();
                e.stopPropagation();
            }
        });
    };

    Tree.prototype._focus = function (row) {
        if (!row) return;
        (this._rows || []).forEach(function (r) {
            r.el.classList.remove("focused");
        });
        this.focusKey = row.key;
        var el = this.el.querySelector('[data-key="' + CSS.escape(row.key) + '"]');
        if (el) {
            el.classList.add("focused");
            el.scrollIntoView({block: "nearest"});
        }
    };

    OE.Tree = Tree;

    // ~~ Breadcrumb / path bar
    function Breadcrumb(pane) {
        this.pane = pane;
        this.ex = pane.ex;
        this.el = h("div.oe-crumbs");
        this.input = h("input.oe-path-input.oe-esc-passthrough", {type: "text", spellcheck: "false", style: {display: "none"}, "aria-label": t("Path")});
        this.trail = h("div.oe-crumb-trail");
        this.el.appendChild(this.trail);
        this.el.appendChild(this.input);
        this._bind();
    }

    Breadcrumb.prototype.render = function () {
        var self = this;
        var tab = this.pane.activeTab;
        util.clear(this.trail);
        if (!tab) return;
        if (tab.kind === "trash") {
            this.trail.appendChild(h("span.oe-crumb.static", util.icon("trash-alt"), " " + t("Trash")));
            return;
        }
        if (tab.kind === "search") {
            this.trail.appendChild(h("span.oe-crumb.static", util.icon("search"), " " + t("Search") + (tab.query ? ": " + tab.query : "")));
            return;
        }
        var segs = [{name: "", path: ""}].concat(P.segments(tab.path));
        segs.forEach(function (seg, i) {
            var btn = h("button.oe-crumb", {type: "button", "data-oe-drop": "folder", "data-oe-path": seg.path, "data-oe-pane": self.pane.id, title: "/" + seg.path},
                i === 0 ? util.icon("home") : seg.name);
            btn.addEventListener("click", function (e) {
                e.stopPropagation();
                self.pane.navigate(seg.path);
            });
            btn.addEventListener("auxclick", function (e) {
                if (e.button === 1) {
                    e.preventDefault();
                    self.pane.newTab(seg.path, {background: true});
                }
            });
            self.trail.appendChild(btn);
            var chevron = h("button.oe-crumb-chevron", {type: "button", title: t("Subfolders")}, util.icon("chevron-right"));
            chevron.addEventListener("click", function (e) {
                e.stopPropagation();
                self._subfolders(seg.path, chevron);
            });
            self.trail.appendChild(chevron);
        });
        if (tab.code) this.trail.appendChild(h("span.oe-badge.oe-crumb-code", "#" + tab.code));
        // left-aligned like Explorer; when too long, show the deepest segments
        var trail = this.trail;
        requestAnimationFrame(function () {
            trail.scrollLeft = trail.scrollWidth;
        });
    };

    Breadcrumb.prototype._subfolders = function (path, anchor) {
        var self = this;
        this.ex.core.load(path).then(function (rec) {
            var folders = rec.entries.filter(function (e) {
                return e.type === "folder";
            }).sort(function (a, b) {
                return util.naturalCompare(a.name, b.name);
            });
            var rect = anchor.getBoundingClientRect();
            var items = folders.slice(0, 200).map(function (f) {
                return {label: f.name + (f.code ? "  #" + f.code : ""), icon: "folder", run: function () {
                    self.pane.navigate(f.path);
                }};
            });
            if (!items.length) items = [{label: t("(no subfolders)"), disabled: true}];
            self.ex.dialogs.menu(rect.left, rect.bottom + 2, items);
        });
    };

    Breadcrumb.prototype.edit = function () {
        var tab = this.pane.activeTab;
        if (!tab) return;
        this.trail.style.display = "none";
        this.input.style.display = "";
        this.input.value = "/" + (tab.kind === "folder" ? tab.path : "");
        this.input.focus();
        this.input.select();
    };

    Breadcrumb.prototype.stopEdit = function () {
        this.input.style.display = "none";
        this.trail.style.display = "";
    };

    Breadcrumb.prototype._bind = function () {
        var self = this;
        this.el.addEventListener("click", function (e) {
            if (e.target === self.el || e.target === self.trail) self.edit();
        });
        this.input.addEventListener("keydown", function (e) {
            e.stopPropagation();
            if (e.key === "Escape") {
                e.preventDefault();
                self.stopEdit();
                self.pane.view.el.focus();
            } else if (e.key === "Enter") {
                e.preventDefault();
                var target = P.normalize(self.input.value.trim());
                self.stopEdit();
                self.ex.revealPath(target, self.pane);
            }
        });
        this.input.addEventListener("blur", function () {
            self.stopEdit();
        });
    };

    OE.Breadcrumb = Breadcrumb;
})(window.OctoExplorer);
