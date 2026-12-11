/*
 * OctoExplorer: TransferManager (spec 12). Uploads (files and whole
 * folders), downloads and server-side operations share one queue and one
 * progress display, with per-item errors, retry and cancel.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths,
        fmt = OE.fmt;

    function TransferManager(ex) {
        util.Emitter.call(this);
        this.ex = ex;
        this.jobs = [];
        this.running = 0;
        this.bars = [];
        this._render = util.throttle(this._renderBars.bind(this), 200);
    }
    TransferManager.prototype = Object.create(util.Emitter.prototype);

    TransferManager.prototype.limit = function () {
        var n = this.ex.core.setting("transfers.parallel_uploads", 2) || 2;
        if (this.ex.core.printer().active) n = 1; // gentle on the Pi while printing
        return Math.max(1, Math.min(6, n));
    };

    // ~~ progress bars (toolbar + overlay status bar)
    TransferManager.prototype.createBar = function () {
        var self = this;
        var fill = h("span.oe-xfer-fill");
        var label = h("span.oe-xfer-label");
        var bar = h("button.oe-xfer", {type: "button", title: t("Transfers"), style: {display: "none"}, onclick: function () {
            self.showPanel();
        }}, h("span.oe-xfer-track", fill), label);
        this.bars.push({el: bar, fill: fill, label: label});
        return bar;
    };

    TransferManager.prototype._stats = function () {
        var active = this.jobs.filter(function (j) {
            return j.status === "queued" || j.status === "running";
        });
        var total = 0,
            done = 0,
            speed = 0;
        active.forEach(function (j) {
            total += j.total || 0;
            done += j.done || 0;
            speed += j.speed || 0;
        });
        return {active: active.length, total: total, done: done, speed: speed,
            failed: this.jobs.filter(function (j) {
                return j.status === "error";
            }).length};
    };

    TransferManager.prototype._renderBars = function () {
        var s = this._stats();
        var pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
        var text = s.active ? s.active + " · " + pct + "%" + (s.speed ? " · " + fmt.bytes(s.speed) + "/s" : "") : s.failed ? s.failed + " " + t("failed") : "";
        this.bars.forEach(function (b) {
            b.el.style.display = s.active || s.failed ? "" : "none";
            b.el.classList.toggle("oe-xfer-error", !!s.failed && !s.active);
            b.fill.style.width = (s.active ? pct : 100) + "%";
            b.label.textContent = text;
        });
        if (this._panelList) this._renderPanel();
        this.emit("change", s);
    };

    TransferManager.prototype.showPanel = function () {
        var self = this;
        if (this._panel) return;
        this._panelList = h("div.oe-xfer-list");
        var tools = h("div.oe-xfer-tools",
            h("button.btn.btn-small", {type: "button", onclick: function () {
                self.retryFailed();
            }}, util.icon("redo"), " " + t("Retry failed")),
            h("button.btn.btn-small", {type: "button", onclick: function () {
                self.clearFinished();
            }}, t("Clear finished")),
            h("button.btn.btn-small.btn-danger", {type: "button", onclick: function () {
                self.cancelAll();
            }}, t("Cancel all")));
        this._panel = this.ex.dialogs.panel({title: t("Transfers"), className: "oe-xfer-panel", body: h("div", tools, this._panelList),
            onClose: function () {
                self._panel = null;
                self._panelList = null;
            }});
        this._renderPanel();
    };

    TransferManager.prototype._renderPanel = function () {
        var self = this;
        util.clear(this._panelList);
        if (!this.jobs.length) this._panelList.appendChild(h("div.muted", t("No transfers")));
        this.jobs.slice().reverse().forEach(function (job) {
            var pct = job.total ? Math.round((job.done / job.total) * 100) : job.status === "done" ? 100 : 0;
            var eta = job.speed && job.total ? fmt.duration((job.total - job.done) / job.speed) : "";
            self._panelList.appendChild(h("div.oe-xfer-item.oe-xfer-" + job.status,
                h("div.oe-xfer-item-head", util.icon(job.kind === "upload" ? "upload" : job.kind === "download" ? "download" : "cog"), " ",
                    h("span.oe-xfer-name", {title: job.label}, job.label),
                    job.status === "running" || job.status === "queued" ? h("button.oe-icon-btn", {type: "button", title: t("Cancel"), onclick: function () {
                        self.cancel(job);
                    }}, util.icon("times")) : null,
                    job.status === "error" ? h("button.oe-icon-btn", {type: "button", title: t("Retry"), onclick: function () {
                        self.retry(job);
                    }}, util.icon("redo")) : null),
                h("div.oe-xfer-item-bar", h("span", {style: {width: pct + "%"}})),
                h("div.oe-xfer-item-meta", job.status === "error" ? job.error : job.status === "running" ? (job.total ? fmt.bytes(job.done) + " / " + fmt.bytes(job.total) : "") + (eta ? " · " + eta : "") : t(job.status))));
        });
    };

    // ~~ queue
    TransferManager.prototype._enqueue = function (job) {
        job.id = util.uid("x");
        job.status = "queued";
        job.done = 0;
        this.jobs.push(job);
        this._pump();
        this._render();
        var self = this;
        return new Promise(function (resolve, reject) {
            job.resolve = resolve;
            job.reject = reject;
            self._render();
        });
    };

    TransferManager.prototype._pump = function () {
        var self = this;
        while (this.running < this.limit()) {
            var job = this.jobs.find(function (j) {
                return j.status === "queued";
            });
            if (!job) break;
            this._start(job);
        }
        // keep the list bounded
        if (this.jobs.length > 300) {
            this.jobs = this.jobs.filter(function (j, i) {
                return j.status !== "done" || i > self.jobs.length - 100;
            });
        }
    };

    TransferManager.prototype._start = function (job) {
        var self = this;
        job.status = "running";
        job.started = Date.now();
        this.running++;
        var lastTs = Date.now(),
            lastDone = 0;
        var onProgress = function (done, total) {
            job.done = done;
            if (total) job.total = total;
            var now = Date.now();
            if (now - lastTs > 500) {
                job.speed = ((done - lastDone) * 1000) / (now - lastTs);
                lastTs = now;
                lastDone = done;
            }
            self._render();
        };
        var handle = job.exec(onProgress);
        job.abort = handle.abort;
        handle.promise.then(function (result) {
            job.status = "done";
            job.done = job.total || job.done;
            job.result = result;
            if (job.resolve) job.resolve(result);
        }).catch(function (err) {
            job.status = err && err.cancelled ? "cancelled" : "error";
            job.error = (err && err.message) || String(err);
            if (job.reject) job.reject(err);
        }).then(function () {
            self.running--;
            job.speed = 0;
            self._pump();
            self._render();
            if (job.onSettled) job.onSettled(job);
        });
    };

    TransferManager.prototype.cancel = function (job) {
        if (job.status === "queued") {
            job.status = "cancelled";
            if (job.reject) {
                var err = new Error("Cancelled");
                err.cancelled = true;
                job.reject(err);
            }
        } else if (job.status === "running" && job.abort) job.abort();
        this._render();
    };
    TransferManager.prototype.cancelAll = function () {
        var self = this;
        this.jobs.forEach(function (j) {
            if (j.status === "queued" || j.status === "running") self.cancel(j);
        });
    };
    TransferManager.prototype.retry = function (job) {
        if (job.status !== "error") return;
        job.status = "queued";
        job.done = 0;
        job.error = null;
        job.resolve = job.reject = null;
        this._pump();
        this._render();
    };
    TransferManager.prototype.retryFailed = function () {
        var self = this;
        this.jobs.forEach(function (j) {
            self.retry(j);
        });
    };
    TransferManager.prototype.clearFinished = function () {
        this.jobs = this.jobs.filter(function (j) {
            return j.status === "queued" || j.status === "running";
        });
        this._render();
    };

    // Track a server-side operation (item counts, not bytes).
    TransferManager.prototype.track = function (label, promise, count) {
        if (!count || count < 10) return promise; // small operations finish silently
        var job = {kind: "op", label: label, total: count, exec: function () {
            return {promise: promise, abort: null};
        }};
        this._enqueue(job).catch(function () {});
        return promise;
    };

    // ~~ uploads
    TransferManager.prototype.extensions = function () {
        var ext = this.ex.core.state && this.ex.core.state.extensions;
        return ext && ext.length ? ext.map(function (e) {
            return e.toLowerCase().replace(/^\./, "");
        }) : null;
    };

    TransferManager.prototype.pickAndUpload = function (folder, directory) {
        var self = this;
        return new Promise(function (resolve) {
            var input = h("input", {type: "file", multiple: true, style: {display: "none"}});
            if (directory) {
                input.webkitdirectory = true;
                input.setAttribute("webkitdirectory", "");
            }
            input.addEventListener("change", function () {
                var files = Array.prototype.map.call(input.files || [], function (f) {
                    return {file: f, rel: f.webkitRelativePath || f.name};
                });
                input.remove();
                resolve(self.uploadFiles(folder, files, []));
            });
            document.body.appendChild(input);
            input.click();
        });
    };

    /* Read files and folders from a drop (webkitGetAsEntry), recursively. */
    TransferManager.prototype.collect = function (dataTransfer) {
        var files = [],
            dirs = [];
        var items = dataTransfer.items ? Array.prototype.slice.call(dataTransfer.items) : [];
        var entries = items
            .filter(function (i) {
                return i.kind === "file";
            })
            .map(function (i) {
                return i.webkitGetAsEntry ? i.webkitGetAsEntry() : null;
            });
        if (!entries.length || entries.some(function (e) {
            return !e;
        })) {
            Array.prototype.forEach.call(dataTransfer.files || [], function (f) {
                files.push({file: f, rel: f.name});
            });
            return Promise.resolve({files: files, dirs: dirs});
        }
        function readAll(reader) {
            return new Promise(function (resolve, reject) {
                var out = [];
                (function next() {
                    reader.readEntries(function (batch) {
                        if (!batch.length) resolve(out);
                        else {
                            out = out.concat(Array.prototype.slice.call(batch));
                            next();
                        }
                    }, reject);
                })();
            });
        }
        function walk(entry, prefix) {
            if (entry.isFile) {
                return new Promise(function (resolve) {
                    entry.file(function (f) {
                        files.push({file: f, rel: prefix + f.name});
                        resolve();
                    }, function () {
                        resolve();
                    });
                });
            }
            if (entry.isDirectory) {
                var path = prefix + entry.name;
                dirs.push(path);
                return readAll(entry.createReader()).then(function (children) {
                    return Promise.all(children.map(function (c) {
                        return walk(c, path + "/");
                    }));
                });
            }
            return Promise.resolve();
        }
        return Promise.all(entries.map(function (e) {
            return walk(e, "");
        })).then(function () {
            return {files: files, dirs: dirs};
        });
    };

    TransferManager.prototype.uploadFromDrop = function (dataTransfer, folder) {
        var self = this;
        return this.collect(dataTransfer).then(function (res) {
            return self.uploadFiles(folder, res.files, res.dirs);
        });
    };

    /*
     * Upload into exactly `folder`. Folder structure is created first
     * (batched), unsupported types are listed (never dropped silently), and
     * conflicts go through the same Replace/Skip/Keep both flow.
     */
    TransferManager.prototype.uploadFiles = function (folder, files, dirs) {
        var self = this;
        var ex = this.ex;
        folder = P.normalize(folder);
        var allowed = this.extensions();
        var unsupported = [];
        var accepted = files.filter(function (f) {
            var ext = P.splitExt(f.file.name)[1].replace(/^\./, "").toLowerCase();
            if (allowed && allowed.indexOf(ext) < 0) {
                unsupported.push(f.rel);
                return false;
            }
            return true;
        });
        if (unsupported.length) {
            OE.notify(t("Not uploaded (unsupported file type):") + "<br>" + unsupported.slice(0, 12).map(function (n) {
                return util.escape(n);
            }).join("<br>") + (unsupported.length > 12 ? "<br>… +" + (unsupported.length - 12) : ""), "warning", {hide: false});
        }
        var neededDirs = {};
        (dirs || []).forEach(function (d) {
            neededDirs[P.join(folder, d)] = true;
        });
        accepted.forEach(function (f) {
            var parent = P.parent(f.rel);
            if (parent) neededDirs[P.join(folder, parent)] = true;
        });
        var dirList = Object.keys(neededDirs);
        if (!accepted.length && !dirList.length) return Promise.resolve([]);

        var prep = dirList.length ? OE.api.mkdirs(dirList) : Promise.resolve();
        return prep
            .then(function () {
                if (!accepted.length) return {items: []};
                var items = accepted.map(function (f) {
                    return {name: f.rel, size: f.file.size, date: Math.round((f.file.lastModified || 0) / 1000)};
                });
                return OE.api.plan("upload", items, folder);
            })
            .then(function (plan) {
                if (!accepted.length) return null;
                return ex.resolveConflicts(plan, "upload").then(function (decisions) {
                    if (!decisions) return null;
                    var items = accepted.map(function (f) {
                        return {name: f.rel, size: f.file.size};
                    });
                    return OE.api.execute("upload", items, folder, decisions).then(function (res) {
                        if (res.op_id) ex.undo.push(res);
                        return res;
                    });
                });
            })
            .then(function (res) {
                ex.core.invalidate(folder, {recursive: true});
                if (!res) return [];
                var byRel = {};
                res.results.forEach(function (r) {
                    byRel[r.src] = r;
                });
                var promises = [];
                accepted.forEach(function (f) {
                    var r = byRel[P.normalize(f.rel)];
                    if (!r || r.status !== "done") return;
                    var dst = r.dst;
                    promises.push(self._uploadOne(f.file, P.parent(dst), P.basename(dst)).then(function (result) {
                        // The server may route the file elsewhere (project codes), so use its final path.
                        return (result && result.file && result.file.path) || dst;
                    }, function () {
                        return null;
                    }));
                });
                return Promise.all(promises).then(function (paths) {
                    var done = paths.filter(Boolean);
                    if (done.length) ex.selectUploaded(done);
                    return paths;
                });
            });
    };

    TransferManager.prototype._uploadOne = function (file, folder, name) {
        var ex = this.ex;
        var job = {
            kind: "upload",
            label: P.join(folder, name),
            total: file.size,
            exec: function (onProgress) {
                return OE.api.upload(file, folder, name, onProgress);
            },
            onSettled: function (j) {
                if (j.status === "done") {
                    var finalPath = (j.result && j.result.file && j.result.file.path) || P.join(folder, name);
                    ex.core.markNew(finalPath);
                    ex.core.invalidate(P.parent(finalPath));
                    ex.core.invalidate(folder);
                    ex.addRecentFile(finalPath);
                } else if (j.status === "error") {
                    OE.notify(t("Upload failed:") + " " + name + " (" + j.error + ")", "error");
                }
            }
        };
        return this._enqueue(job);
    };

    // ~~ downloads
    TransferManager.prototype.download = function (path, name, size) {
        var url = "downloads/files/" + OE.storage + "/" + OE.api.encodePath(path);
        if (size && size > 200 * 1024 * 1024) {
            // very large: let the browser stream it straight to disk
            var a = h("a", {href: OE.api.absolute(url), download: name});
            document.body.appendChild(a);
            a.click();
            a.remove();
            return Promise.resolve();
        }
        return this._enqueue({
            kind: "download",
            label: name,
            total: size || 0,
            exec: function (onProgress) {
                return OE.api.download(url, name, onProgress);
            }
        });
    };

    TransferManager.prototype.downloadZip = function (paths) {
        return OE.api.zipPrepare(paths).then(function (res) {
            var a = h("a", {href: OE.api.absolute(res.url), download: ""});
            document.body.appendChild(a);
            a.click();
            a.remove();
        });
    };

    OE.TransferManager = TransferManager;
})(window.OctoExplorer);
