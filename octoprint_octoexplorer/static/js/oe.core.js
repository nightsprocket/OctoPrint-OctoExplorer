/*
 * OctoExplorer: Core. Server state, per-user data, folder cache with
 * event-based invalidation, and a read-only view of the printer state taken
 * from OctoPrint's own view models (no duplicate polling).
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        P = OE.paths;
    var LS_KEY = "octoexplorer.user.v1";

    function Core(vms) {
        util.Emitter.call(this);
        this.vms = vms || {};
        this.state = null; // GET /api/plugin/octoexplorer
        this.user = null; // per-user data
        this.folders = {}; // path -> {entries, code, loaded, promise, stale}
        this.metaQueue = {};
        this.trashSummary = {count: 0, size: 0};
        this._saveUser = util.debounce(this._persistUser.bind(this), 1500);
        this._flushMeta = util.debounce(this._loadMeta.bind(this), 120);
    }
    Core.prototype = Object.create(util.Emitter.prototype);

    Core.prototype.init = function () {
        var self = this;
        try {
            var cached = window.localStorage && localStorage.getItem(LS_KEY);
            if (cached) self.user = JSON.parse(cached);
        } catch (e) {
            /* ignore */
        }
        return OE.api.state().then(function (state) {
            self.state = state;
            self.user = state.user || self.user || {};
            self.trashSummary = state.trash || self.trashSummary;
            self._cacheUser();
            return state;
        });
    };

    Core.prototype.setting = function (path, fallback) {
        var node = (this.state && this.state.settings) || {};
        var parts = path.split(".");
        for (var i = 0; i < parts.length; i++) {
            if (node === null || node === undefined) return fallback;
            node = node[parts[i]];
        }
        return node === undefined || node === null ? fallback : node;
    };

    Core.prototype.can = function (perm) {
        var perms = (this.state && this.state.permissions) || {};
        return perms[perm] !== false;
    };

    // ~~ per-user data
    Core.prototype.userGet = function (key, fallback) {
        var value = this.user ? this.user[key] : undefined;
        return value === undefined || value === null ? fallback : value;
    };
    Core.prototype.userSet = function (key, value) {
        this.user = this.user || {};
        this.user[key] = value;
        this._dirty = this._dirty || {};
        this._dirty[key] = value;
        this._cacheUser();
        this._saveUser();
        this.emit("user", key, value);
    };
    Core.prototype._cacheUser = function () {
        try {
            if (window.localStorage) localStorage.setItem(LS_KEY, JSON.stringify(this.user || {}));
        } catch (e) {
            /* quota: ignore, server copy is the source of truth */
        }
    };
    Core.prototype._persistUser = function () {
        var patch = this._dirty;
        this._dirty = null;
        if (!patch) return;
        OE.api.userSet(patch).catch(function (err) {
            OE.log.warn("could not save user data", err);
        });
    };
    Core.prototype.flushUser = function () {
        this._saveUser.cancel();
        this._persistUser();
    };

    // ~~ folder cache
    Core.prototype.folder = function (path) {
        path = P.normalize(path);
        return this.folders[path];
    };

    Core.prototype.load = function (path, force) {
        var self = this;
        path = P.normalize(path);
        var cached = this.folders[path];
        if (cached && cached.loaded && !cached.stale && !force) return Promise.resolve(cached);
        if (cached && cached.promise && !force) return cached.promise;
        var record = cached || {path: path, entries: [], loaded: false};
        this.folders[path] = record;
        record.promise = OE.api
            .list(path)
            .then(function (data) {
                record.entries = data.entries || [];
                record.code = data.code || null;
                record.loaded = true;
                record.stale = false;
                record.missing = false;
                record.promise = null;
                record.ts = Date.now();
                if (data.active !== undefined) self.activePath = data.active;
                self.emit("folder", path, record);
                return record;
            })
            .catch(function (err) {
                record.promise = null;
                if (err.status === 404) {
                    record.missing = true;
                    record.loaded = true;
                    record.entries = [];
                    self.emit("folder", path, record);
                    return record;
                }
                throw err;
            });
        return record.promise;
    };

    Core.prototype.invalidate = function (path, opts) {
        opts = opts || {};
        var self = this;
        path = P.normalize(path);
        Object.keys(this.folders).forEach(function (key) {
            if (key === path || (opts.recursive && P.isDescendant(key, path))) {
                self.folders[key].stale = true;
            }
        });
        this._scheduleRefresh();
    };

    Core.prototype.invalidateAll = function () {
        var self = this;
        Object.keys(this.folders).forEach(function (key) {
            self.folders[key].stale = true;
        });
        this._scheduleRefresh();
    };

    Core.prototype._scheduleRefresh = function () {
        var self = this;
        if (this._refreshTimer) return;
        this._refreshTimer = setTimeout(function () {
            self._refreshTimer = null;
            self.emit("stale");
        }, 150);
    };

    // Remember that a path changed so views can flash it ("new" highlight).
    Core.prototype.markNew = function (path) {
        this._new = this._new || {};
        this._new[P.normalize(path)] = Date.now();
    };
    Core.prototype.isNew = function (path) {
        var ts = this._new && this._new[path];
        return ts && Date.now() - ts < 4000;
    };

    Core.prototype.findEntry = function (path) {
        path = P.normalize(path);
        var folder = this.folders[P.parent(path)];
        if (!folder) return null;
        for (var i = 0; i < folder.entries.length; i++) {
            if (folder.entries[i].path === path) return folder.entries[i];
        }
        return null;
    };

    // ~~ lazy metadata for visible rows
    Core.prototype.requestMeta = function (entry) {
        if (!entry || !entry.needs_meta || entry._metaRequested) return;
        entry._metaRequested = true;
        this.metaQueue[entry.path] = true;
        this._flushMeta();
    };
    Core.prototype._loadMeta = function () {
        var self = this;
        var paths = Object.keys(this.metaQueue);
        this.metaQueue = {};
        if (!paths.length) return;
        OE.api
            .meta(paths)
            .then(function (data) {
                var changed = false;
                Object.keys(data.entries || {}).forEach(function (path) {
                    var fresh = data.entries[path];
                    var folder = self.folders[P.parent(path)];
                    if (!folder) return;
                    for (var i = 0; i < folder.entries.length; i++) {
                        if (folder.entries[i].path === path) {
                            folder.entries[i] = fresh;
                            changed = true;
                        }
                    }
                });
                // anything not returned (limit while printing) may be retried later
                paths.forEach(function (path) {
                    if (!(path in (data.entries || {}))) {
                        var entry = self.findEntry(path);
                        if (entry) entry._metaRequested = false;
                    }
                });
                if (changed) self.emit("meta");
            })
            .catch(function () {
                /* metadata is best effort */
            });
    };

    // ~~ printer state (read from OctoPrint's view models)
    Core.prototype.printer = function () {
        var ps = this.vms.printerState;
        var temp = this.vms.temperature;
        var read = function (obs, fallback) {
            try {
                var v = typeof obs === "function" ? obs() : obs;
                return v === undefined ? fallback : v;
            } catch (e) {
                return fallback;
            }
        };
        var info = {
            state: ps ? read(ps.stateString, "") : "",
            operational: ps ? !!read(ps.isOperational, false) : false,
            printing: ps ? !!read(ps.isPrinting, false) : false,
            paused: ps ? !!read(ps.isPaused, false) : false,
            pausing: ps ? !!read(ps.isPausing, false) : false,
            cancelling: ps ? !!read(ps.isCancelling, false) : false,
            ready: ps ? !!read(ps.isReady, false) : false,
            error: ps ? !!read(ps.isError, false) : false,
            file: ps ? read(ps.filedisplay, null) || read(ps.filename, null) : null,
            filePath: ps ? read(ps.filepath, null) : null,
            progress: ps ? read(ps.progress, null) : null,
            timeLeft: ps ? read(ps.printTimeLeft, null) : null,
            printTime: ps ? read(ps.printTime, null) : null,
            tools: [],
            bed: null
        };
        info.active = info.printing || info.paused || info.pausing || info.cancelling;
        info.canStartPrint = info.operational && info.ready && !info.active;
        if (temp) {
            var tools = read(temp.tools, []) || [];
            info.tools = tools.map(function (tool) {
                return {name: read(tool.name, "T"), actual: read(tool.actual, null), target: read(tool.target, null)};
            });
            if (read(temp.hasBed, true) && temp.bedTemp) {
                info.bed = {actual: read(temp.bedTemp.actual, null), target: read(temp.bedTemp.target, null)};
            }
        }
        return info;
    };

    Core.prototype.activeFile = function () {
        var info = this.printer();
        if (info.active && info.filePath) return P.normalize(info.filePath);
        return null;
    };

    // Client-side mirror of the server guard (convenience only).
    Core.prototype.isProtected = function (path, type) {
        var active = this.activeFile();
        if (!active) return false;
        path = P.normalize(path);
        if (path === active) return true;
        return type === "folder" && P.isDescendant(active, path);
    };

    OE.Core = Core;
})(window.OctoExplorer);
