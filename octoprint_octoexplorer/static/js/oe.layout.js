/*
 * OctoExplorer: Layout (recursive split tree), Pane and Tab (spec 5.2).
 * v1 allows 1 or 2 panes; the tree format already supports more, so N-pane
 * tiling later needs no data migration.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths;
    var MAX_TABS = 20;
    var MAX_PANES = 2; // v1

    // ~~ Tab
    function Tab(opts) {
        opts = opts || {};
        this.id = opts.id || util.uid("tab");
        this.kind = opts.kind || "folder";
        this.path = P.normalize(opts.path || "");
        this.query = opts.query || "";
        this.filters = opts.filters || {};
        this.history = opts.history || [this._loc()];
        this.hIndex = opts.hIndex !== undefined ? opts.hIndex : this.history.length - 1;
        this.selection = new Set(opts.selection || []);
        this.focusPath = opts.focusPath || null;
        this.anchor = null;
        this.scrollTop = opts.scrollTop || 0;
        this.sort = opts.sort || null;
        this.view = opts.view || null;
        this.pinned = !!opts.pinned;
        this.filter = "";
        this.code = null;
    }
    Tab.prototype._loc = function () {
        return {kind: this.kind, path: this.path, query: this.query};
    };
    Tab.prototype.canBack = function () {
        return this.hIndex > 0;
    };
    Tab.prototype.canForward = function () {
        return this.hIndex < this.history.length - 1;
    };
    Tab.prototype.go = function (loc, noHistory) {
        this.kind = loc.kind || "folder";
        this.path = P.normalize(loc.path || "");
        this.query = loc.query || "";
        this.filter = "";
        this.selection = new Set();
        this.focusPath = loc.focus || null;
        this.scrollTop = 0;
        if (!noHistory) {
            this.history = this.history.slice(0, this.hIndex + 1);
            var last = this.history[this.history.length - 1];
            if (!last || last.kind !== this.kind || last.path !== this.path || last.query !== this.query) this.history.push(this._loc());
            if (this.history.length > 50) this.history.shift();
            this.hIndex = this.history.length - 1;
        }
    };
    Tab.prototype.title = function () {
        if (this.kind === "trash") return t("Trash");
        if (this.kind === "search") return t("Search") + (this.query ? ": " + this.query : "");
        return P.basename(this.path) || t("Uploads");
    };
    Tab.prototype.serialize = function () {
        return {id: this.id, kind: this.kind === "search" ? "folder" : this.kind, path: this.path, sort: this.sort, view: this.view,
            pinned: this.pinned, history: this.history.filter(function (l) { return l.kind === "folder"; }).slice(-10), scrollTop: this.scrollTop};
    };

    // ~~ Pane
    function Pane(ex, id) {
        this.ex = ex;
        this.id = id || util.uid("pane");
        this.tabs = [];
        this.activeTab = null;
        this.closed = [];
        this.view = new OE.FileView(this);
        this.breadcrumb = new OE.Breadcrumb(this);
        this.bulk = new OE.BulkBar(this);
        this._build();
    }

    Pane.prototype._build = function () {
        var self = this;
        var ex = this.ex;
        this.tabStrip = h("div.oe-tabs", {role: "tablist"});
        this.newTabBtn = h("button.oe-icon-btn.oe-tab-new", {type: "button", title: t("New tab") + " (Alt+Shift+T)", onclick: function () {
            self.newTab(self.activeTab ? self.activeTab.path : "");
        }}, util.icon("plus"));
        this.filterInput = h("input.oe-filter.oe-esc-passthrough", {type: "search", placeholder: t("Filter"), spellcheck: "false", "aria-label": t("Filter")});
        this.searchBar = h("div.oe-searchbar", {style: {display: "none"}});
        var btn = function (icon, title, fn) {
            return h("button.oe-icon-btn", {type: "button", title: title, onclick: fn}, util.icon(icon));
        };
        this.backBtn = btn("arrow-left", t("Back") + " (Alt+←)", function () { self.back(); });
        this.fwdBtn = btn("arrow-right", t("Forward") + " (Alt+→)", function () { self.forward(); });
        this.upBtn = btn("level-up-alt", t("Up") + " (Alt+↑)", function () { self.up(); });
        this.viewBtn = btn("th-large", t("Switch view"), function () {
            self.setView(self.view.mode() === "grid" ? "details" : "grid");
        });
        var moreBtn = btn("ellipsis-v", t("More"), function (e) {
            var r = moreBtn.getBoundingClientRect();
            ex.paneMenu(self, r.left, r.bottom + 2);
        });
        this.toolbar = h("div.oe-pane-toolbar", this.backBtn, this.fwdBtn, this.upBtn, this.breadcrumb.el, this.filterInput, this.viewBtn, moreBtn);
        this.statusLine = h("div.oe-statusline");
        this.el = h("div.oe-pane", {"data-oe-pane": this.id},
            h("div.oe-tabbar", this.tabStrip, this.newTabBtn), this.toolbar, this.searchBar, this.view.el, this.bulk.el, this.statusLine);
        this.el.addEventListener("mousedown", function () {
            ex.setActivePane(self);
        }, true);
        this.filterInput.addEventListener("input", util.debounce(function () {
            if (!self.activeTab) return;
            self.activeTab.filter = self.filterInput.value;
            self.refreshView();
        }, 80));
        this.filterInput.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (self.filterInput.value) {
                    self.filterInput.value = "";
                    self.activeTab.filter = "";
                    self.refreshView();
                } else self.view.el.focus();
            } else if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                self.view.el.focus();
                if (!self.activeTab.focusPath && self.view.entries.length) self.view.moveFocus("home");
            }
        });
        this.tabStrip.addEventListener("dragover", function (e) {
            if (Array.prototype.indexOf.call(e.dataTransfer.types, "application/x-oe-tab") >= 0) {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
            }
        });
        this.tabStrip.addEventListener("drop", function (e) {
            var data = e.dataTransfer.getData("application/x-oe-tab");
            if (!data) return;
            e.preventDefault();
            var parts = data.split("|");
            var fromPane = ex.layout.paneById(parts[0]);
            var tab = fromPane && fromPane.tabById(parts[1]);
            if (!tab) return;
            var targetEl = util.closest(e.target, ".oe-tab", self.tabStrip);
            var before = targetEl ? self.tabById(targetEl.getAttribute("data-oe-tab")) : null;
            self.adoptTab(tab, fromPane, before);
        });
    };

    Pane.prototype.tabById = function (id) {
        for (var i = 0; i < this.tabs.length; i++) if (this.tabs[i].id === id) return this.tabs[i];
        return null;
    };

    Pane.prototype.currentFolder = function () {
        var tab = this.activeTab;
        return tab && tab.kind === "folder" ? tab.path : null;
    };

    Pane.prototype.renderTabs = function () {
        var self = this;
        util.clear(this.tabStrip);
        var ordered = this.tabs.filter(function (x) { return x.pinned; }).concat(this.tabs.filter(function (x) { return !x.pinned; }));
        ordered.forEach(function (tab) {
            var el = h("div.oe-tab" + (tab === self.activeTab ? ".active" : "") + (tab.pinned ? ".pinned" : ""), {
                role: "tab", "aria-selected": String(tab === self.activeTab), draggable: "true",
                title: tab.kind === "folder" ? "/" + tab.path : tab.title(), "data-oe-tab": tab.id,
                "data-oe-drop": tab.kind === "folder" ? "tab" : null, "data-oe-pane": self.id
            },
                tab.pinned ? util.icon("thumbtack", "oe-tab-pin") : util.icon(tab.kind === "trash" ? "trash-alt" : tab.kind === "search" ? "search" : "folder", "oe-tab-icon"),
                h("span.oe-tab-title", tab.title()),
                !tab.pinned && self.tabs.length > 1 ? h("button.oe-tab-close", {type: "button", title: t("Close tab"), tabindex: "-1", onclick: function (e) {
                    e.stopPropagation();
                    self.closeTab(tab);
                }}, util.icon("times")) : null);
            el.addEventListener("click", function () {
                self.activate(tab);
            });
            el.addEventListener("auxclick", function (e) {
                if (e.button === 1) {
                    e.preventDefault();
                    if (!tab.pinned) self.closeTab(tab);
                }
            });
            el.addEventListener("contextmenu", function (e) {
                e.preventDefault();
                self.ex.tabMenu(self, tab, e.clientX, e.clientY);
            });
            el.addEventListener("dragstart", function (e) {
                if (self.ex.dnd.isDragging()) return;
                e.dataTransfer.setData("application/x-oe-tab", self.id + "|" + tab.id);
                e.dataTransfer.effectAllowed = "move";
            });
            self.tabStrip.appendChild(el);
        });
    };

    Pane.prototype.updateToolbar = function () {
        var tab = this.activeTab;
        this.backBtn.disabled = !(tab && tab.canBack());
        this.fwdBtn.disabled = !(tab && tab.canForward());
        this.upBtn.disabled = !(tab && tab.kind === "folder" && tab.path);
        this.viewBtn.innerHTML = "";
        this.viewBtn.appendChild(util.icon(this.view.mode() === "grid" ? "list" : "th-large"));
        this.viewBtn.title = this.view.mode() === "grid" ? t("Details view") + " (Ctrl+Shift+6)" : t("Grid view") + " (Ctrl+Shift+3)";
        this.filterInput.value = tab ? tab.filter : "";
        this.filterInput.style.display = tab && tab.kind === "search" ? "none" : "";
        this.breadcrumb.render();
        this.searchBar.style.display = tab && tab.kind === "search" ? "" : "none";
        if (tab && tab.kind === "search") this._renderSearchBar();
    };

    Pane.prototype.updateStatus = function () {
        var ex = this.ex;
        var tab = this.activeTab;
        var sel = this.view.selected();
        var parts = [this.view.entries.length + " " + t("items")];
        if (tab && tab.kind === "search" && tab.searchTotal > this.view.entries.length) parts[0] = this.view.entries.length + " / " + tab.searchTotal + " " + t("results");
        if (sel.length) {
            var agg = OE.aggregateEntries(sel);
            parts.push(sel.length + " " + t("selected") + (agg.size ? " (" + OE.fmt.bytes(agg.size) + ")" : ""));
            var sum = OE.aggregateText(agg, ex.core.setting("metadata.currency", "EUR"));
            if (sum) parts.push(sum);
        }
        if (tab && tab.filter) parts.push(t("filtered"));
        this.statusLine.textContent = parts.join(" · ");
        this.bulk.update();
    };

    // ~~ data
    Pane.prototype.currentEntries = function () {
        var tab = this.activeTab;
        if (!tab) return [];
        var entries;
        if (tab.kind === "trash") entries = this.ex.trashEntries || [];
        else if (tab.kind === "search") entries = tab.results || [];
        else {
            var rec = this.ex.core.folder(tab.path);
            entries = rec ? rec.entries : [];
            tab.code = rec ? rec.code : null;
        }
        if (tab.filter) {
            var q = tab.filter.toLowerCase();
            entries = entries.filter(function (e) {
                return util.fuzzy(q, e.display || e.name) !== null;
            });
        }
        var sort = tab.sort || this.ex.core.userGet("sort", null) || [{key: tab.kind === "trash" ? "deleted" : "name", dir: tab.kind === "trash" ? -1 : 1}];
        var foldersFirst = this.ex.core.userGet("folders_first", true);
        return entries.slice().sort(OE.makeComparator(sort, foldersFirst));
    };

    // The unfiltered entries of the active tab, or null while they are not loaded.
    Pane.prototype._loadedSource = function () {
        var tab = this.activeTab;
        if (!tab) return null;
        if (tab.kind === "trash") return this.ex.trashEntries;
        if (tab.kind === "search") return tab.results || null;
        var rec = this.ex.core.folder(tab.path);
        return rec && rec.loaded && !rec.missing ? rec.entries : null;
    };

    Pane.prototype.refreshView = function (keepScroll) {
        var scroll = this.view.scroll.scrollTop;
        var entries = this.currentEntries();
        this.view.setEntries(entries);
        if (keepScroll) this.view.scroll.scrollTop = scroll;
        // drop selected items that no longer exist (moved, trashed, restored elsewhere)
        var tab = this.activeTab;
        var source = this._loadedSource();
        if (tab && tab.selection.size && source) {
            var present = {};
            source.forEach(function (e) { present[e.path] = true; });
            var before = tab.selection.size;
            tab.selection.forEach(function (p) {
                if (!present[p]) tab.selection.delete(p);
            });
            if (tab.selection.size !== before) {
                this.view.refreshStates();
                this.onSelection();
            }
        }
        this.updateStatus();
    };

    Pane.prototype.load = function (force) {
        var self = this;
        var tab = this.activeTab;
        if (!tab) return Promise.resolve();
        var ex = this.ex;
        if (tab.kind === "trash") {
            tab.loading = !ex.trashEntries;
            return ex.loadTrash(force).then(function () {
                tab.loading = false;
                if (tab === self.activeTab) self.refreshView(true);
            });
        }
        if (tab.kind === "search") return this.runSearch();
        var record = ex.core.folder(tab.path);
        tab.loading = !(record && record.loaded);
        if (tab.loading) this.refreshView();
        var path = tab.path;
        return ex.core.load(path, force).then(function (rec) {
            if (tab !== self.activeTab || tab.path !== path) return;
            tab.loading = false;
            if (rec.missing) {
                self._fallbackToAncestor(path);
                return;
            }
            var restoreScroll = tab.scrollTop;
            self.refreshView(true);
            if (restoreScroll && !force) self.view.scroll.scrollTop = restoreScroll;
            if (tab.focusPath && self.view.index[tab.focusPath] !== undefined) {
                tab.selection.add(tab.focusPath);
                self.view.refreshStates();
                self.view.scrollTo(tab.focusPath);
            }
            self.updateToolbar();
            self.renderTabs();
        }).catch(function (err) {
            tab.loading = false;
            OE.notify(t("Could not load folder:") + " " + err.message, "error");
        });
    };

    Pane.prototype._fallbackToAncestor = function (path) {
        var self = this;
        var parent = P.parent(path);
        this.ex.core.load(parent).then(function (rec) {
            if (rec.missing && parent) return self._fallbackToAncestor(parent);
            OE.notify(t("'%(p)s' no longer exists, showing '%(a)s' instead.", {p: "/" + path, a: "/" + parent}), "info");
            self.activeTab.go({kind: "folder", path: parent}, true);
            self.activeTab.history[self.activeTab.hIndex] = self.activeTab._loc();
            self.show();
        });
    };

    Pane.prototype.show = function () {
        this.renderTabs();
        this.updateToolbar();
        this.refreshView();
        this.ex.onNavigate(this);
        return this.load();
    };

    // ~~ navigation
    Pane.prototype.navigate = function (path, opts) {
        opts = opts || {};
        var tab = this.activeTab;
        if (!tab) return;
        path = P.normalize(path);
        if (tab.kind === "folder" && tab.path === path && !opts.focus) return this.load();
        tab.go({kind: "folder", path: path, focus: opts.focus});
        this.ex.addRecentFolder(path);
        return this.show();
    };
    Pane.prototype.back = function () {
        var tab = this.activeTab;
        if (!tab || !tab.canBack()) return;
        var from = tab.path;
        tab.hIndex--;
        tab.go(Object.assign({}, tab.history[tab.hIndex], {focus: P.parent(from) === tab.history[tab.hIndex].path ? from : null}), true);
        this.show();
    };
    Pane.prototype.forward = function () {
        var tab = this.activeTab;
        if (!tab || !tab.canForward()) return;
        tab.hIndex++;
        tab.go(tab.history[tab.hIndex], true);
        this.show();
    };
    Pane.prototype.up = function () {
        var tab = this.activeTab;
        if (!tab || tab.kind !== "folder" || !tab.path) return;
        var from = tab.path;
        this.navigate(P.parent(tab.path), {focus: from});
    };

    Pane.prototype.openTrash = function () {
        var tab = this.activeTab;
        tab.go({kind: "trash", path: ""});
        this.show();
    };

    Pane.prototype.openSearch = function (query, filters) {
        var tab = this.activeTab;
        var scope = tab && tab.kind === "folder" ? tab.path : "";
        tab.go({kind: "search", path: "", query: query || ""});
        tab.filters = filters || {scopePath: scope};
        tab.results = [];
        this.show();
        var self = this;
        setTimeout(function () {
            var input = self.searchBar.querySelector(".oe-search-input");
            if (input) input.focus();
        }, 0);
    };

    Pane.prototype.runSearch = function () {
        var self = this;
        var tab = this.activeTab;
        if (!tab || tab.kind !== "search") return Promise.resolve();
        var f = tab.filters || {};
        var filters = {};
        var mb = 1024 * 1024;
        if (f.type) filters.type = f.type;
        if (f.ext) filters.ext = f.ext.split(/[ ,]+/).filter(Boolean);
        if (f.sizeMin) filters.size_min = parseFloat(f.sizeMin) * mb;
        if (f.sizeMax) filters.size_max = parseFloat(f.sizeMax) * mb;
        if (f.dateMin) filters.date_min = Date.parse(f.dateMin) / 1000;
        if (f.dateMax) filters.date_max = Date.parse(f.dateMax) / 1000 + 86399;
        if (f.timeMin) filters.time_min = parseFloat(f.timeMin) * 3600;
        if (f.timeMax) filters.time_max = parseFloat(f.timeMax) * 3600;
        if (f.filMin) filters.filament_min = parseFloat(f.filMin);
        if (f.filMax) filters.filament_max = parseFloat(f.filMax);
        if (f.printed) filters.printed = f.printed;
        if (f.scope === "folder" && f.scopePath) filters.scope = f.scopePath;
        var query = tab.query || "";
        var code = null;
        var m = query.match(/(?:^|\s)#([A-Za-z0-9_-]+)/);
        if (m) {
            code = m[1];
            query = query.replace(m[0], " ").trim();
        }
        if (code) filters.code = code;
        if (!query && !Object.keys(filters).length) {
            tab.results = [];
            tab.searchTotal = 0;
            this.refreshView();
            return Promise.resolve();
        }
        tab.loading = true;
        var token = (this._searchToken = (this._searchToken || 0) + 1);
        return OE.api.search(query, filters, 500).then(function (res) {
            if (token !== self._searchToken || tab !== self.activeTab) return;
            tab.loading = false;
            tab.searchReady = res.ready;
            tab.results = res.results || [];
            tab.searchTotal = res.total;
            self.refreshView();
            if (res.ready === false) setTimeout(function () {
                if (tab === self.activeTab && tab.kind === "search") self.runSearch();
            }, 2000);
        }).catch(function (err) {
            tab.loading = false;
            OE.notify(err.message, "error");
        });
    };

    Pane.prototype._renderSearchBar = function () {
        var self = this;
        var tab = this.activeTab;
        var f = (tab.filters = tab.filters || {});
        if (this._searchTabRendered === tab.id) return;
        this._searchTabRendered = tab.id;
        util.clear(this.searchBar);
        var run = util.debounce(function () {
            self.runSearch();
        }, 150);
        var input = h("input.oe-search-input.oe-esc-passthrough", {type: "search", value: tab.query, placeholder: t("Search all folders (#code for a project)"), spellcheck: "false"});
        input.addEventListener("input", function () {
            tab.query = input.value;
            self.renderTabs();
            self.breadcrumb.render();
            run();
        });
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                self.view.el.focus();
                if (self.view.entries.length && !tab.focusPath) self.view.moveFocus("home");
            } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                self.view.el.focus();
            }
        });
        var field = function (key, label, attrs) {
            var el = h("input", Object.assign({type: "text", value: f[key] || "", title: label, placeholder: label}, attrs || {}));
            el.addEventListener("change", function () {
                f[key] = el.value;
                self.runSearch();
            });
            return el;
        };
        var select = function (key, options) {
            var el = h("select", options.map(function (o) {
                return h("option", {value: o[0], selected: (f[key] || "") === o[0] ? true : null}, o[1]);
            }));
            el.addEventListener("change", function () {
                f[key] = el.value;
                self.runSearch();
            });
            return el;
        };
        var filtersBox = h("div.oe-search-filters" + (f._open ? ".open" : ""),
            select("type", [["", t("Files and folders")], ["file", t("Files")], ["folder", t("Folders")]]),
            field("ext", t("Extensions (gcode stl)"), {className: "oe-f-ext"}),
            h("span.oe-f-group", t("Size MB"), field("sizeMin", "min", {type: "number", min: "0"}), "–", field("sizeMax", "max", {type: "number", min: "0"})),
            h("span.oe-f-group", t("Modified"), field("dateMin", "from", {type: "date"}), "–", field("dateMax", "to", {type: "date"})),
            h("span.oe-f-group", t("Print time h"), field("timeMin", "min", {type: "number", min: "0", step: "0.25"}), "–", field("timeMax", "max", {type: "number", min: "0", step: "0.25"})),
            h("span.oe-f-group", t("Filament g"), field("filMin", "min", {type: "number", min: "0"}), "–", field("filMax", "max", {type: "number", min: "0"})),
            select("printed", [["", t("Printed or not")], ["yes", t("Printed before")], ["never", t("Never printed")]]),
            select("scope", [["", t("All folders")], ["folder", t("Only in") + " /" + (f.scopePath || "")]]));
        var toggle = h("button.btn.btn-small", {type: "button", onclick: function () {
            f._open = !f._open;
            filtersBox.classList.toggle("open", f._open);
        }}, util.icon("sliders-h"), " " + t("Filters"));
        this.searchBar.appendChild(h("div.oe-search-row", util.icon("search"), input, toggle));
        this.searchBar.appendChild(filtersBox);
    };

    // ~~ tabs
    Pane.prototype.newTab = function (path, opts) {
        opts = opts || {};
        if (this.tabs.length >= MAX_TABS) {
            OE.notify(t("Tab limit reached (%(n)s per pane).", {n: MAX_TABS}), "warning");
            return null;
        }
        var tab = opts.tab || new Tab({kind: opts.kind || "folder", path: path, view: this.activeTab ? this.activeTab.view : null});
        var idx = this.activeTab ? this.tabs.indexOf(this.activeTab) + 1 : this.tabs.length;
        this.tabs.splice(idx, 0, tab);
        if (!opts.background || !this.activeTab) this.activate(tab);
        else this.renderTabs();
        this.ex.saveLayout();
        return tab;
    };

    Pane.prototype.activate = function (tab) {
        if (this.activeTab && this.activeTab !== tab) this.activeTab.scrollTop = this.view.scroll.scrollTop;
        this.activeTab = tab;
        this._searchTabRendered = null;
        this.show();
        this.ex.saveLayout();
    };

    Pane.prototype.closeTab = function (tab) {
        if (this.tabs.length <= 1 || tab.pinned) return;
        var idx = this.tabs.indexOf(tab);
        if (idx < 0) return;
        this.tabs.splice(idx, 1);
        this.closed.push(tab.serialize());
        if (this.closed.length > 20) this.closed.shift();
        if (this.activeTab === tab) this.activate(this.tabs[Math.min(idx, this.tabs.length - 1)]);
        else this.renderTabs();
        this.ex.saveLayout();
    };

    Pane.prototype.reopenTab = function () {
        var data = this.closed.pop();
        if (data) this.newTab(data.path, {tab: new Tab(Object.assign({}, data, {id: null}))});
    };

    Pane.prototype.duplicateTab = function (tab) {
        var data = tab.serialize();
        data.id = null;
        this.newTab(tab.path, {tab: new Tab(data)});
    };

    Pane.prototype.togglePin = function (tab) {
        tab.pinned = !tab.pinned;
        this.renderTabs();
        this.ex.saveLayout();
    };

    Pane.prototype.cycleTab = function (dir) {
        var ordered = this.tabs.filter(function (x) { return x.pinned; }).concat(this.tabs.filter(function (x) { return !x.pinned; }));
        var idx = ordered.indexOf(this.activeTab);
        this.activate(ordered[(idx + dir + ordered.length) % ordered.length]);
    };

    Pane.prototype.adoptTab = function (tab, fromPane, before) {
        if (fromPane === this) {
            var idx = this.tabs.indexOf(tab);
            this.tabs.splice(idx, 1);
            var to = before ? this.tabs.indexOf(before) : this.tabs.length;
            this.tabs.splice(to < 0 ? this.tabs.length : to, 0, tab);
            this.renderTabs();
            this.ex.saveLayout();
            return;
        }
        if (this.tabs.length >= MAX_TABS) return;
        var fromIdx = fromPane.tabs.indexOf(tab);
        if (fromPane.tabs.length <= 1) {
            fromPane.duplicateTab(tab); // never leave a pane without a tab
            fromIdx = fromPane.tabs.indexOf(tab);
        }
        fromPane.tabs.splice(fromIdx, 1);
        if (fromPane.activeTab === tab) fromPane.activate(fromPane.tabs[Math.max(0, fromIdx - 1)]);
        else fromPane.renderTabs();
        var pos = before ? this.tabs.indexOf(before) : this.tabs.length;
        this.tabs.splice(pos < 0 ? this.tabs.length : pos, 0, tab);
        this.activate(tab);
    };

    Pane.prototype.setView = function (mode) {
        if (!this.activeTab) return;
        this.activeTab.view = mode;
        this.ex.core.userSet("view", mode);
        this.view.render();
        this.updateToolbar();
        this.ex.saveLayout();
    };

    Pane.prototype.sortBy = function (key, add) {
        var tab = this.activeTab;
        var sort = (tab.sort || this.ex.core.userGet("sort", null) || [{key: "name", dir: 1}]).slice();
        var existing = sort.findIndex(function (s) { return s.key === key; });
        if (add) {
            if (existing >= 0) sort[existing] = {key: key, dir: -sort[existing].dir};
            else sort.push({key: key, dir: 1});
        } else {
            var dir = existing === 0 ? -sort[0].dir : (key === "name" || key === "type" ? 1 : -1);
            sort = [{key: key, dir: dir}];
        }
        tab.sort = sort;
        this.ex.core.userSet("sort", sort);
        this.refreshView(true);
        this.ex.saveLayout();
    };

    Pane.prototype.focusFilter = function () {
        if (this.activeTab && this.activeTab.kind === "search") {
            var input = this.searchBar.querySelector(".oe-search-input");
            if (input) input.focus();
            return;
        }
        this.filterInput.focus();
        this.filterInput.select();
    };

    Pane.prototype.onSelection = function () {
        this.updateStatus();
        this.ex.onSelection(this);
    };

    Pane.prototype.serialize = function () {
        return {id: this.id, active: this.activeTab ? this.activeTab.id : null, tabs: this.tabs.filter(function (x) {
            return x.kind !== "search";
        }).map(function (x) { return x.serialize(); })};
    };

    Pane.restore = function (ex, data) {
        var pane = new Pane(ex, data && data.id);
        ((data && data.tabs) || []).forEach(function (td) {
            pane.tabs.push(new Tab(td));
        });
        if (!pane.tabs.length) pane.tabs.push(new Tab({path: ""}));
        pane.activeTab = pane.tabById(data && data.active) || pane.tabs[0];
        return pane;
    };

    OE.Tab = Tab;
    OE.Pane = Pane;

    // ~~ Layout: recursive split tree {type: "pane", pane} | {type: "split", dir, ratio, a, b}
    function Layout(ex) {
        this.ex = ex;
        this.panes = [];
        this.root = null;
        this.el = h("div.oe-layout");
    }

    Layout.prototype.paneById = function (id) {
        for (var i = 0; i < this.panes.length; i++) if (this.panes[i].id === id) return this.panes[i];
        return null;
    };

    Layout.prototype.otherPane = function (pane) {
        if (this.panes.length < 2) return null;
        return this.panes[0] === pane ? this.panes[1] : this.panes[0];
    };

    Layout.prototype.init = function (saved) {
        var self = this;
        var paneData = (saved && saved.panes) || {};
        var build = function (node) {
            if (!node) return null;
            if (node.type === "split") {
                var a = build(node.a),
                    b = build(node.b);
                if (!a) return b;
                if (!b) return a;
                return {type: "split", dir: node.dir === "h" ? "h" : "v", ratio: node.ratio || 0.5, a: a, b: b};
            }
            if (self.panes.length >= MAX_PANES) return null;
            var pane = Pane.restore(self.ex, paneData[node.pane] || {id: node.pane});
            self.panes.push(pane);
            return {type: "pane", pane: pane.id};
        };
        this.root = saved && saved.root ? build(saved.root) : null;
        if (!this.root) {
            var pane = Pane.restore(this.ex, null);
            this.panes = [pane];
            this.root = {type: "pane", pane: pane.id};
        }
        this.render();
    };

    Layout.prototype.render = function () {
        var self = this;
        if (this.ex.syncToolbarState) setTimeout(function () { self.ex.syncToolbarState(); }, 0);
        util.clear(this.el);
        var build = function (node) {
            if (node.type === "pane") return self.paneById(node.pane).el;
            var first = build(node.a),
                second = build(node.b);
            var split = h("div.oe-split.oe-split-" + node.dir);
            var aBox = h("div.oe-split-a", first),
                bBox = h("div.oe-split-b", second);
            var gutter = h("div.oe-gutter", {role: "separator", title: t("Drag to resize")});
            var apply = function () {
                aBox.style.flexBasis = node.ratio * 100 + "%";
                bBox.style.flexBasis = (1 - node.ratio) * 100 + "%";
            };
            apply();
            gutter.addEventListener("mousedown", function (e) {
                e.preventDefault();
                var rect = split.getBoundingClientRect();
                function move(ev) {
                    var r = node.dir === "v" ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
                    node.ratio = Math.max(0.15, Math.min(0.85, r));
                    apply();
                }
                function up() {
                    document.removeEventListener("mousemove", move);
                    document.removeEventListener("mouseup", up);
                    self.ex.saveLayout();
                }
                document.addEventListener("mousemove", move);
                document.addEventListener("mouseup", up);
            });
            gutter.addEventListener("dblclick", function () {
                node.ratio = 0.5;
                apply();
                self.ex.saveLayout();
            });
            split.appendChild(aBox);
            split.appendChild(gutter);
            split.appendChild(bBox);
            return split;
        };
        this.el.appendChild(build(this.root));
    };

    Layout.prototype.toggleSplit = function () {
        var ex = this.ex;
        if (this.panes.length > 1) {
            var keep = ex.activePane();
            this.panes = [keep];
            this.root = {type: "pane", pane: keep.id};
        } else {
            if (!ex.canSplit()) {
                OE.notify(t("Not enough room for two panes here. Use full screen (F11) for split view."), "info");
                return;
            }
            var src = this.panes[0];
            var pane = new Pane(ex);
            var tab = new Tab({path: src.activeTab && src.activeTab.kind === "folder" ? src.activeTab.path : "", view: src.activeTab ? src.activeTab.view : null});
            pane.tabs.push(tab);
            pane.activeTab = tab;
            this.panes.push(pane);
            this.root = {type: "split", dir: this._lastDir || "v", ratio: 0.5, a: this.root, b: {type: "pane", pane: pane.id}};
            this.render();
            pane.show();
            ex.setActivePane(pane);
            ex.saveLayout();
            return;
        }
        this.render();
        ex.setActivePane(this.panes[0]);
        ex.saveLayout();
    };

    Layout.prototype.toggleOrientation = function () {
        if (this.root.type !== "split") return;
        this.root.dir = this.root.dir === "v" ? "h" : "v";
        this._lastDir = this.root.dir;
        this.render();
        this.ex.saveLayout();
    };

    Layout.prototype.switchPane = function () {
        var other = this.otherPane(this.ex.activePane());
        if (other) {
            this.ex.setActivePane(other);
            other.view.el.focus();
        }
    };

    Layout.prototype.swapPanes = function () {
        if (this.root.type !== "split") return;
        var a = this.root.a;
        this.root.a = this.root.b;
        this.root.b = a;
        this.panes.reverse();
        this.render();
        this.ex.saveLayout();
    };

    Layout.prototype.serialize = function () {
        var panes = {};
        this.panes.forEach(function (p) {
            panes[p.id] = p.serialize();
        });
        var strip = function (node) {
            if (node.type === "pane") return {type: "pane", pane: node.pane};
            return {type: "split", dir: node.dir, ratio: Math.round(node.ratio * 1000) / 1000, a: strip(node.a), b: strip(node.b)};
        };
        return {schema_version: 1, root: strip(this.root), panes: panes};
    };

    OE.Layout = Layout;
})(window.OctoExplorer);
