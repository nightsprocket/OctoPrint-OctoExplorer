/*
 * OctoExplorer: UndoManager + undo banner (spec 6.6, 8.3) and the internal
 * clipboard (spec 6.5).
 *
 * The server journals every operation. Undo asks the server to run the
 * inverse steps and returns a new operation id; redo is "undo the undo".
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t;
    var MAX = 100;

    function UndoManager(ex) {
        this.ex = ex;
        this.undoStack = [];
        this.redoStack = [];
        this.banner = null;
    }

    UndoManager.prototype.canUndo = function () {
        return this.undoStack.length > 0;
    };
    UndoManager.prototype.canRedo = function () {
        return this.redoStack.length > 0;
    };

    /* Record an operation result from the server ({op_id, label, undoable}). */
    UndoManager.prototype.push = function (result, opts) {
        opts = opts || {};
        if (!result || !result.op_id) return;
        if (result.undoable !== false) {
            this.undoStack.push({id: result.op_id, label: result.label});
            if (this.undoStack.length > MAX) this.undoStack.shift();
            this.redoStack = [];
        }
        if (!opts.silent) this.showBanner(result.label, result.undoable !== false, opts.detail);
    };

    UndoManager.prototype.undo = function () {
        var self = this;
        var item = this.undoStack.pop();
        if (!item) return Promise.resolve();
        return OE.api.undo(item.id).then(function (res) {
            if (res.op_id) self.redoStack.push({id: res.op_id, label: item.label});
            self.ex.afterChange();
            self._report(res, t("Undone:") + " " + (item.label || ""));
        }).catch(function (err) {
            OE.notify(t("Could not undo:") + " " + err.message, "error");
        });
    };

    UndoManager.prototype.redo = function () {
        var self = this;
        var item = this.redoStack.pop();
        if (!item) return Promise.resolve();
        return OE.api.undo(item.id).then(function (res) {
            if (res.op_id) self.undoStack.push({id: res.op_id, label: item.label});
            self.ex.afterChange();
            self._report(res, t("Redone:") + " " + (item.label || ""));
        }).catch(function (err) {
            OE.notify(t("Could not redo:") + " " + err.message, "error");
        });
    };

    UndoManager.prototype._report = function (res, text) {
        if (res.errors && res.errors.length) {
            OE.notify(text + "<br>" + res.errors.map(function (e) {
                return util.escape(e.reason);
            }).join("<br>"), "warning");
        } else {
            this.showBanner(text, false);
        }
    };

    /* Undo by id from the activity panel (not necessarily the top of the stack). */
    UndoManager.prototype.undoById = function (id, label) {
        var self = this;
        this.undoStack = this.undoStack.filter(function (i) {
            return i.id !== id;
        });
        return OE.api.undo(id).then(function (res) {
            if (res.op_id) self.redoStack.push({id: res.op_id, label: label});
            self.ex.afterChange();
            self._report(res, t("Undone:") + " " + (label || ""));
        });
    };

    // ~~ banner: a few seconds, hover pauses, quick operations collapse
    UndoManager.prototype.showBanner = function (text, undoable, detail) {
        var self = this;
        if (!text) return;
        var seconds = this.ex.core.setting("ui.undo_banner_seconds", 6) || 6;
        if (this.banner && Date.now() - this.banner.shown < seconds * 1000) {
            this.banner.count++;
            this.banner.text.textContent = text + (this.banner.count > 1 ? "  (" + t("+%(n)s earlier changes in Activity", {n: this.banner.count - 1}) + ")" : "");
            this.banner.undoBtn.style.display = undoable ? "" : "none";
            this.banner.shown = Date.now();
            this._arm(seconds);
            return;
        }
        this.hideBanner();
        var undoBtn = h("button.oe-banner-undo", {type: "button", onclick: function () {
            self.hideBanner();
            self.undo();
        }}, t("Undo") + " (Ctrl+Z)");
        var textEl = h("span.oe-banner-text", text);
        var el = h("div.oe-banner", {role: "status", "aria-live": "polite"},
            util.icon("check-circle"), " ", textEl, detail ? h("span.oe-banner-detail", detail) : null, undoBtn,
            h("button.oe-icon-btn", {type: "button", title: t("Dismiss"), onclick: function () {
                self.hideBanner();
            }}, util.icon("times")));
        if (!undoable) undoBtn.style.display = "none";
        el.addEventListener("mouseenter", function () {
            clearTimeout(self.banner && self.banner.timer);
        });
        el.addEventListener("mouseleave", function () {
            self._arm(2);
        });
        this.ex.bannerHost().appendChild(el);
        this.banner = {el: el, text: textEl, undoBtn: undoBtn, shown: Date.now(), count: 1};
        this._arm(seconds);
    };

    UndoManager.prototype._arm = function (seconds) {
        var self = this;
        if (!this.banner) return;
        clearTimeout(this.banner.timer);
        this.banner.timer = setTimeout(function () {
            self.hideBanner();
        }, seconds * 1000);
    };

    UndoManager.prototype.hideBanner = function () {
        if (!this.banner) return;
        clearTimeout(this.banner.timer);
        this.banner.el.remove();
        this.banner = null;
    };

    OE.UndoManager = UndoManager;

    // ~~ internal clipboard of file references (not the OS clipboard)
    function Clipboard(ex) {
        util.Emitter.call(this);
        this.ex = ex;
        this.items = [];
        this.mode = null;
    }
    Clipboard.prototype = Object.create(util.Emitter.prototype);

    Clipboard.prototype.set = function (entries, mode) {
        this.items = entries.map(function (e) {
            return {path: e.path, type: e.type, name: e.name};
        });
        this.mode = mode;
        this.emit("change");
        this.ex.status(entries.length + " " + (mode === "cut" ? t("item(s) cut") : t("item(s) copied")) + " — " + t("paste with Ctrl+V"));
    };
    Clipboard.prototype.clear = function () {
        if (!this.items.length) return false;
        this.items = [];
        this.mode = null;
        this.emit("change");
        return true;
    };
    Clipboard.prototype.isEmpty = function () {
        return !this.items.length;
    };
    Clipboard.prototype.isCut = function (path) {
        if (this.mode !== "cut") return false;
        for (var i = 0; i < this.items.length; i++) if (this.items[i].path === path) return true;
        return false;
    };

    OE.Clipboard = Clipboard;
})(window.OctoExplorer);
