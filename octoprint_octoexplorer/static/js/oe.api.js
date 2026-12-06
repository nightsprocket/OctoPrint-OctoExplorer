/*
 * OctoExplorer: API client. The only place that talks HTTP.
 * Every call carries the storage id (spec 15: other storages later).
 */
(function (OE) {
    "use strict";

    var PLUGIN = "octoexplorer";

    function baseUrl() {
        if (window.OctoPrint && OctoPrint.options && OctoPrint.options.baseurl) return OctoPrint.options.baseurl;
        return window.BASEURL || "/";
    }

    function absolute(url) {
        if (/^https?:/.test(url)) return url;
        var base = baseUrl();
        if (base.slice(-1) !== "/") base += "/";
        return base + url.replace(/^\//, "");
    }

    function headers(method) {
        if (window.OctoPrint && OctoPrint.getRequestHeaders) return OctoPrint.getRequestHeaders(method || "POST");
        var h = {};
        var match = document.cookie.match(/(?:^|; )csrf_token[^=]*=([^;]*)/);
        if (match && !/^(GET|HEAD|OPTIONS)$/.test(method || "POST")) h["X-CSRF-Token"] = decodeURIComponent(match[1]);
        return h;
    }

    function request(method, url, body) {
        var opts = {method: method, headers: headers(method), credentials: "same-origin"};
        if (body !== undefined) {
            opts.headers["Content-Type"] = "application/json; charset=UTF-8";
            opts.body = JSON.stringify(body);
        }
        return fetch(absolute(url), opts).then(function (resp) {
            return resp.text().then(function (text) {
                var data = null;
                try {
                    data = text ? JSON.parse(text) : {};
                } catch (e) {
                    data = {error: text};
                }
                if (!resp.ok) {
                    var err = new Error((data && data.error) || resp.statusText || "Request failed");
                    err.status = resp.status;
                    err.code = data && data.code;
                    err.data = data;
                    throw err;
                }
                return data;
            });
        });
    }

    var api = (OE.api = {});
    api.absolute = absolute;
    api.headers = headers;

    api.command = function (command, data) {
        var payload = Object.assign({command: command, storage: OE.storage}, data || {});
        return request("POST", "api/plugin/" + PLUGIN, payload);
    };
    api.state = function () {
        return request("GET", "api/plugin/" + PLUGIN);
    };

    api.list = function (path) {
        return api.command("list", {path: path || ""});
    };
    api.plan = function (op, items, target, extra) {
        return api.command("plan", Object.assign({op: op, items: items, target: target}, extra || {}));
    };
    api.execute = function (op, items, target, decisions, extra) {
        return api.command("execute", Object.assign({op: op, items: items, target: target, decisions: decisions || {}}, extra || {}));
    };
    api.undo = function (opId) {
        return api.command("undo", {op_id: opId});
    };
    api.rename = function (path, name, decision) {
        return api.command("rename", {path: path, name: name, decision: decision});
    };
    api.mkdir = function (path, name) {
        return api.command("mkdir", {path: path, name: name});
    };
    api.mkdirs = function (folders) {
        return api.command("mkdirs", {folders: folders});
    };
    api.trashList = function () {
        return api.command("trash_list");
    };
    api.trashRestore = function (ids, target) {
        return api.command("trash_restore", {ids: ids, target: target});
    };
    api.trashDelete = function (ids) {
        return api.command("trash_delete", {ids: ids});
    };
    api.trashEmpty = function () {
        return api.command("trash_empty");
    };
    api.meta = function (paths) {
        return api.command("meta", {paths: paths});
    };
    api.properties = function (path) {
        return api.command("properties", {path: path});
    };
    api.search = function (query, filters, limit) {
        return api.command("search", {query: query, filters: filters || {}, limit: limit || 200});
    };
    api.aggregate = function (paths) {
        return api.command("aggregate", {paths: paths});
    };
    api.setCode = function (path, code, steal) {
        return api.command("set_code", {path: path, code: code, steal: !!steal});
    };
    api.validateCodes = function () {
        return api.command("validate_codes");
    };
    api.scan = function (action) {
        return api.command("scan", {action: action});
    };
    api.userGet = function () {
        return api.command("user_get");
    };
    api.userSet = function (data) {
        return api.command("user_set", {data: data});
    };
    api.journal = function (limit) {
        return api.command("journal", {limit: limit || 50});
    };
    api.zipPrepare = function (paths) {
        return api.command("zip_prepare", {paths: paths});
    };

    // ~~ OctoPrint core endpoints
    api.select = function (path, print) {
        return request("POST", "api/files/" + OE.storage + "/" + encodePath(path), {command: "select", print: !!print});
    };
    api.slice = function (path) {
        return request("POST", "api/files/" + OE.storage + "/" + encodePath(path), {command: "slice"});
    };
    api.downloadUrl = function (path) {
        return absolute("downloads/files/" + OE.storage + "/" + encodePath(path));
    };

    function encodePath(path) {
        return OE.paths
            .normalize(path)
            .split("/")
            .map(encodeURIComponent)
            .join("/");
    }
    api.encodePath = encodePath;

    /*
     * Upload one file with progress. Returns {promise, abort}.
     * Uses OctoPrint's own upload endpoint, so its sanitizing, analysis queue,
     * events (and our routing hook) all apply.
     */
    api.upload = function (file, folder, name, onProgress) {
        var xhr = new XMLHttpRequest();
        var promise = new Promise(function (resolve, reject) {
            var form = new FormData();
            form.append("file", file, name || file.name);
            form.append("path", folder || "");
            xhr.open("POST", absolute("api/files/" + OE.storage));
            var h = headers("POST");
            Object.keys(h).forEach(function (key) {
                xhr.setRequestHeader(key, h[key]);
            });
            xhr.withCredentials = true;
            xhr.upload.onprogress = function (e) {
                if (onProgress && e.lengthComputable) onProgress(e.loaded, e.total);
            };
            xhr.onload = function () {
                var data = null;
                try {
                    data = JSON.parse(xhr.responseText || "{}");
                } catch (e) {
                    data = {};
                }
                if (xhr.status >= 200 && xhr.status < 300) resolve(data);
                else {
                    var err = new Error(data.error || xhr.statusText || "Upload failed");
                    err.status = xhr.status;
                    reject(err);
                }
            };
            xhr.onerror = function () {
                reject(new Error("Network error"));
            };
            xhr.onabort = function () {
                var err = new Error("Cancelled");
                err.cancelled = true;
                reject(err);
            };
            xhr.send(form);
        });
        return {
            promise: promise,
            abort: function () {
                xhr.abort();
            }
        };
    };

    /* Streamed download with byte progress. Returns {promise, abort}. */
    api.download = function (url, name, onProgress) {
        var controller = window.AbortController ? new AbortController() : null;
        var promise = fetch(absolute(url), {credentials: "same-origin", signal: controller && controller.signal}).then(function (resp) {
            if (!resp.ok) throw new Error(resp.statusText || "Download failed");
            var total = parseInt(resp.headers.get("Content-Length") || "0", 10);
            if (!resp.body || !resp.body.getReader) return resp.blob();
            var reader = resp.body.getReader();
            var chunks = [],
                loaded = 0;
            function pump() {
                return reader.read().then(function (res) {
                    if (res.done) return new Blob(chunks);
                    chunks.push(res.value);
                    loaded += res.value.length;
                    if (onProgress) onProgress(loaded, total);
                    return pump();
                });
            }
            return pump();
        }).then(function (blob) {
            var a = document.createElement("a");
            var href = URL.createObjectURL(blob);
            a.href = href;
            a.download = name || "download";
            document.body.appendChild(a);
            a.click();
            setTimeout(function () {
                URL.revokeObjectURL(href);
                a.remove();
            }, 1000);
        });
        return {
            promise: promise,
            abort: function () {
                if (controller) controller.abort();
            }
        };
    };
})(window.OctoExplorer);
