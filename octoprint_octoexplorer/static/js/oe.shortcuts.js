/*
 * OctoExplorer: scoped, layout-independent shortcut handling (spec 7).
 *
 * Active = (pointer over the explorer OR last click inside it)
 *          AND NOT an editable element outside the explorer has focus
 *          AND NOT a modal dialog outside the explorer is open.
 * In overlay mode the explorer covers everything, so it is always active
 * unless an OctoPrint modal sits on top.
 */
(function (OE) {
    "use strict";

    var util = OE.util;

    var NAMED = {
        ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down",
        Escape: "Esc", Esc: "Esc", Del: "Delete", " ": "Space", Spacebar: "Space",
        Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
        Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert"
    };

    // Characters whose binding ignores Shift (they need Shift on some layouts).
    var SHIFTED_CHARS = "?!@#$%^&*()_+{}|:\"<>~";

    function parseCombo(combo) {
        var parts = combo.split("+");
        var key = parts.pop();
        if (key === "" && combo.slice(-1) === "+") key = "+";
        var mods = {ctrl: false, alt: false, shift: false, meta: false};
        parts.forEach(function (m) {
            m = m.toLowerCase();
            if (m === "ctrl" || m === "control") mods.ctrl = true;
            else if (m === "alt") mods.alt = true;
            else if (m === "shift") mods.shift = true;
            else if (m === "meta" || m === "cmd") mods.meta = true;
        });
        return {key: key, mods: mods};
    }

    /* Does the KeyboardEvent match a combo string? */
    function matches(event, combo) {
        var c = parseCombo(combo);
        var key = c.key;
        var ctrl = event.ctrlKey || (OE.isMac && event.metaKey);
        if (!!c.mods.ctrl !== !!ctrl || !!c.mods.alt !== !!event.altKey) return false;
        if (key === "NumpadMultiply") return event.code === "NumpadMultiply" && !c.mods.shift === !event.shiftKey;
        if (key === "?") {
            // "Shift+/" on any layout: the produced "?" (US, Dutch, German Shift+ß),
            // the physical Slash key with Shift, or a layout where "/" itself needs Shift.
            return event.key === "?" || (event.shiftKey && (event.code === "Slash" || event.key === "/"));
        }
        if (key.length === 1 && SHIFTED_CHARS.indexOf(key) >= 0) {
            // match the produced character, not the physical key
            return event.key === key;
        }
        if (!!c.mods.shift !== !!event.shiftKey) return false;
        if (/^[0-9]$/.test(key)) return event.code === "Digit" + key || event.code === "Numpad" + key;
        if (/^[A-Za-z]$/.test(key)) {
            var produced = (event.key || "").length === 1 ? event.key.toUpperCase() : "";
            if (produced && /[A-Z]/.test(produced)) return produced === key.toUpperCase();
            return event.code === "Key" + key.toUpperCase();
        }
        if (key === "\\") return event.key === "\\" || event.code === "Backslash" || event.code === "IntlBackslash";
        if (/^F\d{1,2}$/.test(key)) return event.key === key;
        var name = NAMED[event.key] || event.key;
        return name === key;
    }

    function prettyCombo(combo) {
        return combo
            .replace("NumpadMultiply", "Num *")
            .replace(/\bLeft\b/, "←")
            .replace(/\bRight\b/, "→")
            .replace(/\bUp\b/, "↑")
            .replace(/\bDown\b/, "↓")
            .replace(/\bDelete\b/, "Del")
            .replace(/^\?$/, "Shift+/  (?)");
    }

    function ShortcutManager(ex) {
        this.ex = ex;
        this.pointerInside = false;
        this.clickedInside = false;
        this._onKey = this._onKey.bind(this);
        this._onPointer = this._onPointer.bind(this);
        document.addEventListener("keydown", this._onKey, true);
        document.addEventListener("mousedown", this._onPointer, true);
    }

    ShortcutManager.prototype.destroy = function () {
        document.removeEventListener("keydown", this._onKey, true);
        document.removeEventListener("mousedown", this._onPointer, true);
    };

    ShortcutManager.prototype.attach = function (root) {
        var self = this;
        root.addEventListener("mouseenter", function () {
            self.pointerInside = true;
            self.ex.root.classList.toggle("oe-scope-active", self.isActive());
        });
        root.addEventListener("mouseleave", function () {
            self.pointerInside = false;
            self.ex.root.classList.toggle("oe-scope-active", self.isActive());
        });
    };

    ShortcutManager.prototype._onPointer = function (e) {
        var inside = this.ex.contains(e.target);
        this.clickedInside = inside;
        this.ex.root.classList.toggle("oe-scope-active", this.isActive());
    };

    ShortcutManager.prototype._outsideModalOpen = function () {
        var modals = document.querySelectorAll(".modal.in, .modal[aria-hidden='false'], .ui-dialog");
        for (var i = 0; i < modals.length; i++) {
            if (!this.ex.contains(modals[i]) && modals[i].offsetParent !== null) return true;
        }
        return false;
    };

    ShortcutManager.prototype.isActive = function () {
        if (!this.ex.visible()) return false;
        var focused = document.activeElement;
        if (focused && util.isEditable(focused) && !this.ex.contains(focused)) return false;
        if (this._outsideModalOpen()) return false;
        if (this.ex.overlay && this.ex.overlay.isOpen()) return true;
        return this.pointerInside || this.clickedInside;
    };

    ShortcutManager.prototype._onKey = function (e) {
        if (e.defaultPrevented && !this.ex.contains(e.target)) return;
        if (!this.isActive()) return;
        var target = e.target;
        var inEditable = util.isEditable(target) && this.ex.contains(target);

        if (e.key === "Escape" || e.key === "Esc") {
            if (inEditable && !target.classList.contains("oe-esc-passthrough")) return; // the input handles its own Esc
            if (this.ex.escape()) {
                e.preventDefault();
                e.stopPropagation();
            }
            return;
        }

        // A focused button or link keeps Enter/Space for itself.
        if ((e.key === "Enter" || e.key === " ") && target && /^(BUTTON|A|SUMMARY)$/.test(target.tagName) && !e.ctrlKey && !e.altKey) return;

        // Dialogs, menus and the palette handle their own keys first.
        if (this.ex.dialogs.hasOpen()) {
            if (!this.ex.dialogs.topAllowsShortcuts()) return;
        }

        var ctx = this.ex.context();
        var actions = this.ex.actions.actions;
        for (var i = 0; i < actions.length; i++) {
            var action = actions[i];
            if (action.passive) continue;
            if (inEditable && !action.global) continue;
            var keys = this.ex.actions.keysFor(action);
            for (var k = 0; k < keys.length; k++) {
                if (matches(e, keys[k])) {
                    if (!this.ex.actions.enabled(action, ctx)) {
                        // still swallow keys we own so the browser does not act (e.g. Ctrl+S)
                        if (/^Ctrl\+[SDFLEKRU]$/.test(keys[k]) || keys[k] === "F5" || keys[k] === "F11") e.preventDefault();
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    this.ex.actions.run(action, ctx);
                    return;
                }
            }
        }
    };

    OE.ShortcutManager = ShortcutManager;
    OE.shortcuts = {matches: matches, parseCombo: parseCombo, pretty: prettyCombo};
    OE.isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");
})(window.OctoExplorer);
