/*
 * OctoExplorer: namespace and shared utilities.
 *
 * No build step: every file is a classic script loaded in a fixed order
 * (see get_assets in __init__.py) and attaches to window.OctoExplorer.
 */
(function (global) {
    "use strict";

    var OE = (global.OctoExplorer = global.OctoExplorer || {});
    OE.version = "0.1.0";
    OE.storage = "local";

    // ~~ i18n: everything user-visible goes through OctoPrint's gettext
    OE.t = function (text, params) {
        var out = typeof global.gettext === "function" ? global.gettext(text) : text;
        if (params) {
            out = out.replace(/%\((\w+)\)s/g, function (_m, key) {
                return params[key] !== undefined ? params[key] : "";
            });
        }
        return out;
    };

    var util = (OE.util = {});

    util.debounce = function (fn, ms) {
        var timer = null;
        var wrapped = function () {
            var args = arguments,
                self = this;
            clearTimeout(timer);
            timer = setTimeout(function () {
                fn.apply(self, args);
            }, ms);
        };
        wrapped.cancel = function () {
            clearTimeout(timer);
        };
        return wrapped;
    };

    util.throttle = function (fn, ms) {
        var last = 0,
            timer = null;
        return function () {
            var now = Date.now(),
                args = arguments,
                self = this;
            if (now - last >= ms) {
                last = now;
                fn.apply(self, args);
            } else if (!timer) {
                timer = setTimeout(function () {
                    timer = null;
                    last = Date.now();
                    fn.apply(self, args);
                }, ms - (now - last));
            }
        };
    };

    util.uid = function (prefix) {
        util._uid = (util._uid || 0) + 1;
        return (prefix || "oe") + util._uid + "_" + Math.random().toString(36).slice(2, 7);
    };

    // ~~ DOM helper: h("div.cls", {attrs}, children...)
    util.h = function (tag, attrs) {
        var parts = tag.split(".");
        var name = parts.shift() || "div";
        var idSplit = name.split("#");
        var el = document.createElement(idSplit[0] || "div");
        if (idSplit[1]) el.id = idSplit[1];
        if (parts.length) el.className = parts.join(" ");
        var children = Array.prototype.slice.call(arguments, 2);
        if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
            children.unshift(attrs);
            attrs = null;
        }
        if (attrs) {
            Object.keys(attrs).forEach(function (key) {
                var value = attrs[key];
                if (value === undefined || value === null || value === false) return;
                if (key === "text") el.textContent = value;
                else if (key === "html") el.innerHTML = value;
                else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
                else if (key === "dataset") Object.assign(el.dataset, value);
                else if (key.slice(0, 2) === "on" && typeof value === "function")
                    el.addEventListener(key.slice(2), value);
                else if (key === "className") el.className += (el.className ? " " : "") + value;
                else el.setAttribute(key, value === true ? "" : value);
            });
        }
        util.append(el, children);
        return el;
    };

    util.append = function (el, children) {
        (children || []).forEach(function (child) {
            if (child === null || child === undefined || child === false) return;
            if (Array.isArray(child)) util.append(el, child);
            else el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
        });
        return el;
    };

    util.clear = function (el) {
        while (el && el.firstChild) el.removeChild(el.firstChild);
        return el;
    };

    util.escape = function (text) {
        return String(text === null || text === undefined ? "" : text).replace(/[&<>"']/g, function (c) {
            return {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c];
        });
    };

    util.icon = function (name, extra) {
        return util.h("i", {className: "fas fa-" + name + (extra ? " " + extra : ""), "aria-hidden": "true"});
    };

    util.closest = function (el, selector, stop) {
        while (el && el !== stop && el.nodeType === 1) {
            if (el.matches(selector)) return el;
            el = el.parentElement;
        }
        return null;
    };

    /* "#fff" or a near-black for text drawn on top of `color` (any CSS rgb()/hex). */
    // ~~ colour helpers (theme-derived palette with guaranteed contrast)
    util.parseRgb = function (color) {
        var m = String(color || "").match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
        if (m) return [+m[1], +m[2], +m[3]];
        var hex = String(color || "").replace("#", "");
        if (hex.length === 3) hex = hex.replace(/./g, "$&$&");
        if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
        return [0, 2, 4].map(function (i) { return parseInt(hex.substr(i, 2), 16); });
    };
    util.luminance = function (rgb) {
        var lin = rgb.map(function (v) {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    util.contrast = function (a, b) {
        var la = util.luminance(a), lb = util.luminance(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    util.mixRgb = function (a, b, t) { // t = share of a
        return [0, 1, 2].map(function (i) { return Math.round(a[i] * t + b[i] * (1 - t)); });
    };
    util.rgbCss = function (rgb) {
        return "rgb(" + rgb.join(", ") + ")";
    };
    /* Smallest share of `color` mixed into `bg` that reaches `ratio` (or all of it). */
    util.mixToContrast = function (color, bg, ratio) {
        if (util.contrast(color, bg) <= ratio) return color.slice();
        var lo = 0, hi = 1;
        for (var i = 0; i < 18; i++) {
            var mid = (lo + hi) / 2;
            if (util.contrast(util.mixRgb(color, bg, mid), bg) >= ratio) hi = mid;
            else lo = mid;
        }
        return util.mixRgb(color, bg, hi);
    };
    /* Push `color` away from `bg` (towards white or black) until it reaches `ratio`. */
    util.ensureContrast = function (color, bg, ratio) {
        if (util.contrast(color, bg) >= ratio) return color.slice();
        var target = util.luminance(bg) < 0.18 ? [255, 255, 255] : [0, 0, 0];
        var lo = 0, hi = 1;
        for (var i = 0; i < 18; i++) {
            var mid = (lo + hi) / 2;
            if (util.contrast(util.mixRgb(target, color, mid), bg) >= ratio) hi = mid;
            else lo = mid;
        }
        return util.mixRgb(target, color, hi);
    };

    util.readableOn = function (color) {
        var m = String(color || "").match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
        var rgb;
        if (m) {
            rgb = [+m[1], +m[2], +m[3]];
        } else {
            var hex = String(color || "").replace("#", "");
            if (hex.length === 3) hex = hex.replace(/./g, "$&$&");
            if (!/^[0-9a-f]{6}$/i.test(hex)) return "#fff";
            rgb = [0, 2, 4].map(function (i) { return parseInt(hex.substr(i, 2), 16); });
        }
        var lin = rgb.map(function (v) {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        var lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
        // white on anything up to a fairly light mid-tone (the usual UI convention),
        // dark text on light accents such as yellow or pale blue
        return lum > 0.42 ? "#111" : "#fff";
    };

    util.isEditable = function (el) {
        if (!el || el.nodeType !== 1) return false;
        var tag = el.tagName;
        if (tag === "TEXTAREA" || tag === "SELECT") return true;
        if (tag === "INPUT") {
            var type = (el.type || "text").toLowerCase();
            return ["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].indexOf(type) < 0;
        }
        return !!el.isContentEditable;
    };

    // ~~ paths (mirror of paths.py)
    var p = (OE.paths = {});
    p.normalize = function (path) {
        return (path || "")
            .split("/")
            .filter(function (s) {
                return s && s !== ".";
            })
            .join("/");
    };
    p.join = function () {
        return p.normalize(Array.prototype.slice.call(arguments).filter(Boolean).join("/"));
    };
    p.parent = function (path) {
        path = p.normalize(path);
        var idx = path.lastIndexOf("/");
        return idx < 0 ? "" : path.slice(0, idx);
    };
    p.basename = function (path) {
        path = p.normalize(path);
        return path.slice(path.lastIndexOf("/") + 1);
    };
    p.splitExt = function (name) {
        var idx = name.lastIndexOf(".");
        if (idx <= 0) return [name, ""];
        return [name.slice(0, idx), name.slice(idx)];
    };
    p.isSameOrDescendant = function (path, ancestor) {
        path = p.normalize(path);
        ancestor = p.normalize(ancestor);
        if (!ancestor) return true;
        return path === ancestor || path.indexOf(ancestor + "/") === 0;
    };
    p.isDescendant = function (path, ancestor) {
        return p.normalize(path) !== p.normalize(ancestor) && p.isSameOrDescendant(path, ancestor);
    };
    p.segments = function (path) {
        var parts = p.normalize(path).split("/").filter(Boolean);
        var acc = [];
        return parts.map(function (part) {
            acc.push(part);
            return {name: part, path: acc.join("/")};
        });
    };
    p.rebase = function (path, oldPrefix, newPrefix) {
        path = p.normalize(path);
        oldPrefix = p.normalize(oldPrefix);
        if (path === oldPrefix) return p.normalize(newPrefix);
        if (oldPrefix && path.indexOf(oldPrefix + "/") === 0) return p.join(newPrefix, path.slice(oldPrefix.length + 1));
        return path;
    };

    // ~~ formatting
    var fmt = (OE.fmt = {});
    fmt.bytes = function (n) {
        if (n === null || n === undefined || n < 0) return "";
        if (n < 1024) return n + " B";
        var units = ["KB", "MB", "GB", "TB"];
        var i = -1;
        do {
            n /= 1024;
            i++;
        } while (n >= 1024 && i < units.length - 1);
        return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + " " + units[i];
    };
    fmt.duration = function (s) {
        if (s === null || s === undefined || isNaN(s)) return "";
        s = Math.round(s);
        var d = Math.floor(s / 86400),
            h = Math.floor((s % 86400) / 3600),
            m = Math.floor((s % 3600) / 60);
        if (d) return d + "d " + h + "h " + m + "m";
        if (h) return h + "h " + (m < 10 ? "0" : "") + m + "m";
        if (m) return m + "m";
        return s + "s";
    };
    fmt.date = function (ts) {
        if (!ts) return "";
        var d = new Date(ts * 1000);
        var pad = function (x) {
            return (x < 10 ? "0" : "") + x;
        };
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    };
    fmt.relative = function (ts) {
        if (!ts) return "";
        var diff = Date.now() / 1000 - ts;
        if (diff < 60) return OE.t("just now");
        if (diff < 3600) return Math.floor(diff / 60) + " " + OE.t("min ago");
        if (diff < 86400) return Math.floor(diff / 3600) + " " + OE.t("h ago");
        if (diff < 86400 * 30) return Math.floor(diff / 86400) + " " + OE.t("days ago");
        return fmt.date(ts).slice(0, 10);
    };
    fmt.grams = function (g) {
        if (g === null || g === undefined) return "";
        return g >= 1000 ? (g / 1000).toFixed(2) + " kg" : g.toFixed(g >= 100 ? 0 : 2) + " g";
    };
    fmt.meters = function (mm) {
        if (mm === null || mm === undefined) return "";
        return (mm / 1000).toFixed(2) + " m";
    };
    fmt.mm3 = function (cm3) {
        if (cm3 === null || cm3 === undefined) return "";
        return (cm3 * 1000).toFixed(2) + " mm³";
    };
    fmt.money = function (v, currency) {
        if (v === null || v === undefined) return "";
        currency = currency || "EUR";
        try {
            return new Intl.NumberFormat(undefined, {style: "currency", currency: currency, minimumFractionDigits: 2}).format(v);
        } catch (e) {
            return v.toFixed(2) + " " + currency;
        }
    };
    fmt.temp = function (v) {
        return v === null || v === undefined || isNaN(v) ? "-" : Math.round(v) + "°";
    };

    // ~~ natural, case-insensitive comparison ("file2" < "file10")
    var collator = global.Intl && Intl.Collator ? new Intl.Collator(undefined, {numeric: true, sensitivity: "base"}) : null;
    util.naturalCompare = function (a, b) {
        a = a === null || a === undefined ? "" : String(a);
        b = b === null || b === undefined ? "" : String(b);
        if (collator) return collator.compare(a, b);
        return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
    };

    // ~~ fuzzy matching (palette, type-ahead)
    util.fuzzy = function (query, text) {
        query = (query || "").toLowerCase();
        text = (text || "").toLowerCase();
        if (!query) return 1;
        var idx = text.indexOf(query);
        if (idx >= 0) return 1000 - idx + query.length * 4;
        var score = 0,
            pos = 0,
            prev = -2;
        for (var i = 0; i < query.length; i++) {
            var found = text.indexOf(query[i], pos);
            if (found < 0) return null;
            if (found === prev + 1) score += 8;
            if (found === 0 || /[^a-z0-9]/.test(text[found - 1])) score += 6;
            score += 1;
            prev = found;
            pos = found + 1;
        }
        return score;
    };

    // ~~ tiny event emitter
    util.Emitter = function () {
        this._handlers = {};
    };
    util.Emitter.prototype.on = function (name, fn) {
        (this._handlers[name] = this._handlers[name] || []).push(fn);
        var self = this;
        return function () {
            self.off(name, fn);
        };
    };
    util.Emitter.prototype.off = function (name, fn) {
        var list = this._handlers[name] || [];
        var idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
    };
    util.Emitter.prototype.emit = function (name) {
        var args = Array.prototype.slice.call(arguments, 1);
        (this._handlers[name] || []).slice().forEach(function (fn) {
            try {
                fn.apply(null, args);
            } catch (e) {
                OE.log.error("handler for " + name + " failed", e);
            }
        });
    };

    OE.log = {
        error: function () {
            if (global.console) console.error.apply(console, ["[OctoExplorer]"].concat([].slice.call(arguments)));
        },
        warn: function () {
            if (global.console) console.warn.apply(console, ["[OctoExplorer]"].concat([].slice.call(arguments)));
        },
        debug: function () {
            if (global.console && OE.debug) console.log.apply(console, ["[OctoExplorer]"].concat([].slice.call(arguments)));
        }
    };

    // ~~ notifications (PNotify is OctoPrint's toast library)
    OE.notify = function (text, level, opts) {
        opts = opts || {};
        if (global.PNotify) {
            return new PNotify({
                title: opts.title || "OctoExplorer",
                text: text,
                type: level || "info",
                hide: opts.hide !== undefined ? opts.hide : level !== "error",
                delay: opts.delay || 6000
            });
        }
        OE.log.warn(text);
    };

    // ~~ registries other plugins can extend (spec 15)
    OE.registry = OE.registry || {columns: [], actions: [], parsers: {}};
})(window);
