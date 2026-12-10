/*
 * OctoExplorer: DragEngine (spec 6.2, 6.3).
 *
 * Left drag uses native HTML5 drag and drop (only native drags can leave the
 * window for drag-out, and receive OS drops). HTML5 DnD never fires for the
 * right button, so right drag uses a pointer-event engine. Both feed one
 * DragSession and the same drop handler. Drop targets are elements with
 * data-oe-drop: folder | pane | tab | trash | favorites (+ data-oe-path).
 */
(function (OE) {
    "use strict";

    // A drag that starts with a small mouse movement can leave text selected across panes.
    function clearTextSelection() {
        try {
            var sel = window.getSelection && window.getSelection();
            if (sel && sel.rangeCount) sel.removeAllRanges();
        } catch (e) { /* ignore */ }
    }

    var util = OE.util,
        h = util.h,
        t = OE.t,
        P = OE.paths;

    var INTERNAL_TYPE = "application/x-octoexplorer";
    var THRESHOLD = 5;

    function DragEngine(ex) {
        this.ex = ex;
        this.session = null;
        this.hint = h("div.oe-drag-hint", {style: {display: "none"}});
        ex.dialogs.layer.appendChild(this.hint);
        this._hoverTarget = null;
        this._springTimer = null;
        this._scrollTimer = null;
        this._suppressContextMenu = false;
        this._bind();
    }

    DragEngine.prototype._bind = function () {
        var self = this;
        this._onDragOver = this._onDragOver.bind(this);
        this._onDrop = this._onDrop.bind(this);
        this._onDragLeave = this._onDragLeave.bind(this);
        this._onPointerMove = this._onPointerMove.bind(this);
        this._onPointerUp = this._onPointerUp.bind(this);
        this._onKey = this._onKey.bind(this);
        this._onContextMenu = function (e) {
            if (self._suppressContextMenu) {
                e.preventDefault();
                e.stopPropagation();
                self._suppressContextMenu = false;
            }
        };
        document.addEventListener("contextmenu", this._onContextMenu, true);
        this._onDocDrag = this._onDocDrag.bind(this);
        document.addEventListener("dragenter", this._onDocDrag, true);
        document.addEventListener("dragover", this._onDocDrag, true);
    };

    function hasFiles(e) {
        var types = (e.dataTransfer && e.dataTransfer.types) || [];
        return Array.prototype.indexOf.call(types, "Files") >= 0;
    }

    /*
     * OctoPrint shows a full-page "Upload" overlay (#drop_overlay) while files
     * are dragged over the page. It sits above the explorer, so a drop meant
     * for a folder would land on it and upload to the root. While the pointer
     * is over the explorer the overlay stays hidden; elsewhere on the page it
     * works as before.
     */
    DragEngine.prototype._overExplorer = function (e, overlay) {
        if (!document.elementsFromPoint) return false;
        var els = document.elementsFromPoint(e.clientX, e.clientY);
        for (var i = 0; i < els.length; i++) {
            if (overlay && overlay.contains(els[i])) continue;
            return this.ex.contains(els[i]);
        }
        return false;
    };

    DragEngine.prototype._onDocDrag = function (e) {
        if (!hasFiles(e)) return;
        var overlay = document.getElementById("drop_overlay");
        if (!overlay || !this._overExplorer(e, overlay)) return;
        overlay.classList.remove("in");
        var bg = document.getElementById("drop_background");
        if (bg) bg.classList.remove("hover");
        // The event was aimed at the overlay: keep OctoPrint from showing it again.
        if (overlay.contains(e.target)) e.stopPropagation();
    };

    DragEngine.prototype.attach = function (root) {
        root.addEventListener("dragover", this._onDragOver);
        root.addEventListener("dragenter", this._onDragOver);
        root.addEventListener("dragleave", this._onDragLeave);
        root.addEventListener("drop", this._onDrop);
    };

    DragEngine.prototype.destroy = function () {
        document.removeEventListener("contextmenu", this._onContextMenu, true);
        document.removeEventListener("dragenter", this._onDocDrag, true);
        document.removeEventListener("dragover", this._onDocDrag, true);
        this._endPointer();
        this.hint.remove();
    };

    DragEngine.prototype.isDragging = function () {
        return !!this.session;
    };

    // ~~ target resolution and validation
    DragEngine.prototype.resolve = function (el) {
        var node = util.closest(el, "[data-oe-drop]");
        if (!node || !this.ex.contains(node)) return null;
        var kind = node.getAttribute("data-oe-drop");
        var target = {kind: kind, el: node, path: P.normalize(node.getAttribute("data-oe-path") || "")};
        if (kind === "pane" || kind === "tab") {
            var pane = this.ex.layout.paneById(node.getAttribute("data-oe-pane"));
            target.pane = pane;
            if (kind === "tab") target.tab = pane && pane.tabById(node.getAttribute("data-oe-tab"));
            var tab = target.tab || (pane && pane.activeTab);
            if (!tab || tab.kind !== "folder") return {kind: "none", el: node};
            target.path = tab.path;
        }
        if (kind === "folder") {
            target.pane = this.ex.layout.paneById(node.getAttribute("data-oe-pane"));
        }
        return target;
    };

    DragEngine.prototype.effectFor = function (target, e, external) {
        if (!target || target.kind === "none") return "none";
        if (external) return target.kind === "trash" || target.kind === "favorites" ? "none" : "copy";
        if (target.kind === "trash") return "move";
        if (target.kind === "favorites") return "link";
        if (e.ctrlKey || (OE.isMac && e.altKey)) return "copy";
        return "move";
    };

    DragEngine.prototype.validate = function (target, sources, effect) {
        var core = this.ex.core;
        if (!target || target.kind === "none") return {ok: false};
        if (target.kind === "favorites") {
            var folders = sources.filter(function (s) {
                return s.type === "folder";
            });
            return folders.length ? {ok: true, label: t("Add to favorites")} : {ok: false, reason: t("Only folders can be favorites")};
        }
        if (target.kind === "trash") {
            var trashable = sources.filter(function (s) {
                return !core.isProtected(s.path, s.type);
            });
            if (!trashable.length) return {ok: false, reason: t("Currently printing")};
            return {ok: true, label: t("Move to trash")};
        }
        var dest = target.path;
        var anyOk = false,
            reason = null;
        for (var i = 0; i < sources.length; i++) {
            var s = sources[i];
            if (s.type === "folder" && P.isSameOrDescendant(dest, s.path)) {
                reason = t("A folder cannot go inside itself");
                continue;
            }
            if (effect === "move") {
                if (P.parent(s.path) === dest) {
                    reason = t("Already in this folder");
                    continue;
                }
                if (core.isProtected(s.path, s.type)) {
                    reason = t("Currently printing");
                    continue;
                }
            }
            anyOk = true;
        }
        if (!anyOk) return {ok: false, reason: reason};
        var name = P.basename(dest) || t("root");
        var verb = effect === "copy" ? t("Copy to") : t("Move to");
        return {ok: true, label: verb + " " + name};
    };

    DragEngine.prototype._highlight = function (target, ok) {
        if (this._hoverTarget && this._hoverTarget.el !== (target && target.el)) {
            this._hoverTarget.el.classList.remove("oe-drop-ok", "oe-drop-bad");
            this._cancelSpring();
        }
        this._hoverTarget = target;
        if (target && target.el) {
            target.el.classList.toggle("oe-drop-ok", !!ok);
            target.el.classList.toggle("oe-drop-bad", !ok);
        }
    };

    DragEngine.prototype._clearHighlight = function () {
        if (this._hoverTarget && this._hoverTarget.el) this._hoverTarget.el.classList.remove("oe-drop-ok", "oe-drop-bad");
        this._hoverTarget = null;
        this._cancelSpring();
        this._stopAutoScroll();
    };

    DragEngine.prototype._showHint = function (x, y, text, bad) {
        if (!text) {
            this.hint.style.display = "none";
            return;
        }
        var count = this.session && this.session.sources.length > 1 ? this.session.sources.length : 0;
        util.clear(this.hint);
        if (count) this.hint.appendChild(h("span.oe-drag-count", String(count)));
        this.hint.appendChild(document.createTextNode(text));
        this.hint.classList.toggle("bad", !!bad);
        this.hint.style.display = "";
        this.hint.style.left = x + 16 + "px";
        this.hint.style.top = y + 18 + "px";
    };

    // ~~ spring-loaded folders and tab hover
    DragEngine.prototype._spring = function (target) {
        var self = this;
        if (this._springFor === target.el) return;
        this._cancelSpring();
        this._springFor = target.el;
        var delay = target.kind === "tab" ? this.ex.core.setting("dnd.tab_hover_ms", 600) : this.ex.core.setting("dnd.spring_delay_ms", 700);
        if (target.kind !== "folder" && target.kind !== "tab") return;
        this._springTimer = setTimeout(function () {
            if (target.kind === "tab" && target.pane && target.tab) target.pane.activate(target.tab);
            else if (target.kind === "folder") {
                if (target.el.classList.contains("oe-tree-node")) self.ex.tree.expand(target.path);
                else if (target.pane) target.pane.navigate(target.path);
            }
        }, delay);
    };
    DragEngine.prototype._cancelSpring = function () {
        clearTimeout(this._springTimer);
        this._springFor = null;
    };

    // ~~ auto-scroll near the edges of a scroll container
    DragEngine.prototype._autoScroll = function (x, y, el) {
        var scroller = util.closest(el, ".oe-scroll");
        this._stopAutoScroll();
        if (!scroller) return;
        var rect = scroller.getBoundingClientRect();
        var edge = 28,
            dy = 0;
        if (y < rect.top + edge) dy = -Math.ceil((rect.top + edge - y) / 2);
        else if (y > rect.bottom - edge) dy = Math.ceil((y - (rect.bottom - edge)) / 2);
        if (!dy) return;
        this._scrollTimer = setInterval(function () {
            scroller.scrollTop += dy;
        }, 30);
    };
    DragEngine.prototype._stopAutoScroll = function () {
        clearInterval(this._scrollTimer);
        this._scrollTimer = null;
    };

    // ~~ native (left button) drags
    DragEngine.prototype.startNative = function (e, entries, pane) {
        var dt = e.dataTransfer;
        this.session = {
            origin: "native",
            sources: entries.map(function (x) {
                return {path: x.path, type: x.type, name: x.name, size: x.size};
            }),
            pane: pane
        };
        try {
            dt.effectAllowed = "copyMove";
            dt.setData(INTERNAL_TYPE, JSON.stringify(this.session.sources.map(function (s) {
                return s.path;
            })));
            dt.setData("text/plain", this.session.sources.map(function (s) {
                return s.name;
            }).join("\n"));
            // Drag-out to the desktop (Chromium/Brave): one file per drag.
            var files = entries.filter(function (x) {
                return x.type === "file";
            });
            if (files.length === 1 && entries.length === 1) {
                dt.setData("DownloadURL", "application/octet-stream:" + files[0].name + ":" + OE.api.downloadUrl(files[0].path));
            }
            var ghost = h("div.oe-drag-ghost", entries.length > 1 ? h("span.oe-drag-count", String(entries.length)) : null,
                util.icon(entries[0].type === "folder" ? "folder" : "file"), " ", entries[0].name + (entries.length > 1 ? " …" : ""));
            document.body.appendChild(ghost);
            dt.setDragImage(ghost, -10, -10);
            setTimeout(function () {
                ghost.remove();
            }, 0);
        } catch (err) {
            OE.log.debug("drag setup", err);
        }
        this.ex.root.classList.add("oe-dragging");
        clearTextSelection();
    };

    DragEngine.prototype.endNative = function () {
        if (this.session && this.session.origin === "native") this.session = null;
        this._clearHighlight();
        this._showHint();
        this.ex.root.classList.remove("oe-dragging");
    };

    DragEngine.prototype._isExternal = function (e) {
        var types = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.types) || []);
        if (types.indexOf("application/x-oe-tab") >= 0 || types.indexOf("application/x-oe-fav") >= 0) return null; // handled elsewhere
        if (this.session && this.session.origin === "native") return false;
        if (types.indexOf("Files") >= 0) return true;
        return null;
    };

    DragEngine.prototype._onDragOver = function (e) {
        var external = this._isExternal(e);
        if (external === null) return;
        // OctoPrint's document handler would show its full-page upload overlay over the explorer.
        if (external) e.stopPropagation();
        var target = this.resolve(e.target);
        var sources = external ? [] : this.session.sources;
        var effect = this.effectFor(target, e, external);
        var verdict = external ? {ok: effect !== "none", label: target && target.kind !== "none" ? t("Upload to") + " " + (P.basename(target.path) || t("root")) : ""} : this.validate(target, sources, effect);
        this._highlight(target, verdict.ok);
        if (!verdict.ok) {
            e.dataTransfer.dropEffect = "none";
            this._showHint(e.clientX, e.clientY, verdict.reason || "", true);
        } else {
            e.preventDefault();
            e.dataTransfer.dropEffect = effect;
            this._showHint(e.clientX, e.clientY, verdict.label, false);
            this._spring(target);
        }
        this._autoScroll(e.clientX, e.clientY, e.target);
    };

    DragEngine.prototype._onDragLeave = function (e) {
        if (!e.relatedTarget || !this.ex.contains(e.relatedTarget)) {
            this._clearHighlight();
            this._showHint();
        }
    };

    DragEngine.prototype._onDrop = function (e) {
        var external = this._isExternal(e);
        if (external === null) return;
        var target = this.resolve(e.target);
        e.preventDefault();
        var effect = this.effectFor(target, e, external);
        var sources = this.session ? this.session.sources : [];
        this._clearHighlight();
        this._showHint();
        this.ex.root.classList.remove("oe-dragging");
        if (!target || target.kind === "none" || effect === "none") return;
        if (external) {
            this.ex.transfers.uploadFromDrop(e.dataTransfer, target.path).catch(function (err) {
                OE.notify(err.message, "error");
            });
            return;
        }
        if (!this.validate(target, sources, effect).ok) return;
        this.session = null;
        this.ex.drop(sources, target, effect);
    };

    // ~~ pointer (right button) drags
    DragEngine.prototype.pointerDown = function (e, getEntries, pane) {
        if (e.button !== 2) return;
        this._pending = {x: e.clientX, y: e.clientY, getEntries: getEntries, pane: pane, started: false};
        document.addEventListener("pointermove", this._onPointerMove, true);
        document.addEventListener("pointerup", this._onPointerUp, true);
        document.addEventListener("keydown", this._onKey, true);
    };

    DragEngine.prototype._onPointerMove = function (e) {
        var p = this._pending;
        if (!p) return;
        if (!p.started) {
            if (Math.abs(e.clientX - p.x) < THRESHOLD && Math.abs(e.clientY - p.y) < THRESHOLD) return;
            var entries = p.getEntries();
            if (!entries || !entries.length) {
                this._endPointer();
                return;
            }
            p.started = true;
            this.session = {
                origin: "pointer",
                sources: entries.map(function (x) {
                    return {path: x.path, type: x.type, name: x.name, size: x.size};
                }),
                pane: p.pane
            };
            this._suppressContextMenu = true;
            this.ex.root.classList.add("oe-dragging");
            clearTextSelection();
        }
        var target = this.resolve(document.elementFromPoint(e.clientX, e.clientY));
        var label;
        var verdict;
        if (e.ctrlKey) {
            var ctrlMode = this.ex.core.setting("dnd.ctrl_right_drag", "menu");
            verdict = this.validate(target, this.session.sources, ctrlMode === "move" ? "move" : "copy");
            label = ctrlMode === "menu" ? t("Choose action…") : verdict.label;
        } else {
            var mode = this.ex.core.setting("dnd.right_drag_default", "copy");
            var eff = target && target.kind === "trash" ? "move" : mode === "move" ? "move" : "copy";
            verdict = this.validate(target, this.session.sources, eff);
            label = mode === "menu" ? t("Choose action…") : verdict.label;
        }
        this._highlight(target, verdict.ok);
        this._showHint(e.clientX, e.clientY, verdict.ok ? label : verdict.reason || t("Cannot drop here"), !verdict.ok);
        if (verdict.ok && target) this._spring(target);
        this._autoScroll(e.clientX, e.clientY, document.elementFromPoint(e.clientX, e.clientY));
    };

    DragEngine.prototype._onPointerUp = function (e) {
        var p = this._pending;
        if (!p || e.button !== 2) return;
        var started = p.started;
        var session = this.session;
        var target = started ? this.resolve(document.elementFromPoint(e.clientX, e.clientY)) : null;
        this._endPointer();
        if (!started || !session) return; // plain right-click: context menu opens normally
        this._suppressContextMenu = true;
        e.preventDefault();
        if (!target || target.kind === "none") return;
        var ex = this.ex;
        var self = this;
        // The modifier is evaluated when the button is released.
        var mode = e.ctrlKey ? ex.core.setting("dnd.ctrl_right_drag", "menu") : ex.core.setting("dnd.right_drag_default", "copy");
        if (target.kind === "trash" || target.kind === "favorites") mode = target.kind === "trash" ? "move" : "link";
        if (mode === "menu") {
            var canMove = self.validate(target, session.sources, "move").ok;
            var canCopy = self.validate(target, session.sources, "copy").ok;
            ex.dialogs.menu(e.clientX, e.clientY, [
                {label: t("Copy here"), icon: "copy", disabled: !canCopy, run: function () {
                    ex.drop(session.sources, target, "copy");
                }},
                {label: t("Move here"), icon: "share", disabled: !canMove, run: function () {
                    ex.drop(session.sources, target, "move");
                }},
                {separator: true},
                {label: t("Cancel"), icon: "times", run: function () {}}
            ]);
            return;
        }
        var effect = mode === "move" ? "move" : mode === "link" ? "link" : "copy";
        if (!this.validate(target, session.sources, effect).ok) return;
        ex.drop(session.sources, target, effect);
    };

    DragEngine.prototype._onKey = function (e) {
        if (e.key === "Escape" && this._pending) {
            e.preventDefault();
            e.stopPropagation();
            var started = this._pending.started;
            this._endPointer();
            if (started) this._suppressContextMenu = true;
        }
    };

    DragEngine.prototype._endPointer = function () {
        document.removeEventListener("pointermove", this._onPointerMove, true);
        document.removeEventListener("pointerup", this._onPointerUp, true);
        document.removeEventListener("keydown", this._onKey, true);
        this._pending = null;
        if (this.session && this.session.origin === "pointer") this.session = null;
        this._clearHighlight();
        this._showHint();
        this.ex.root.classList.remove("oe-dragging");
        var self = this;
        setTimeout(function () {
            self._suppressContextMenu = false;
        }, 400);
    };

    DragEngine.prototype.cancel = function () {
        if (this._pending) {
            this._endPointer();
            return true;
        }
        return false;
    };

    OE.DragEngine = DragEngine;
})(window.OctoExplorer);
