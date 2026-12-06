/*
 * OctoExplorer: per-user on/off toggle and mounting (spec 4.12).
 *
 * - Mounts the explorer into the Files panel body; the original content stays
 *   in the DOM (hidden by CSS) so turning off is instant and lossless.
 * - Fails open: any error during start shows the original panel plus a notice.
 * - ?octoexplorer=off in the URL disables it for this page load.
 * - Survives UI Customizer and other layout plugins moving the panel
 *   (MutationObserver re-attaches to wherever the panel ends up).
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t;

    function ToggleManager(vms) {
        this.vms = vms;
        this.explorer = null;
        this.enabled = false;
        this.failed = false;
        this.forcedOff = /[?&]octoexplorer=off\b/.test(window.location.search);
        this._observer = null;
        this._mountScheduled = false;
    }

    ToggleManager.prototype.selector = function () {
        var core = this.explorer && this.explorer.core;
        return (core && core.setting("ui.panel_selector", "#files_wrapper")) || "#files_wrapper";
    };

    ToggleManager.prototype.panel = function () {
        return document.querySelector(this.selector());
    };

    ToggleManager.prototype.body = function () {
        var panel = this.panel();
        if (!panel) return null;
        return panel.querySelector(".accordion-inner") || panel.querySelector(".accordion-body") || panel;
    };

    ToggleManager.prototype.start = function () {
        var self = this;
        if (this.forcedOff) {
            this._showOffButton(t("Explorer disabled by ?octoexplorer=off"));
            return Promise.resolve();
        }
        var explorer = new OE.Explorer(this.vms);
        return explorer.init().then(function () {
            self.explorer = explorer;
            var on = explorer.core.userGet("enabled", true) !== false;
            self.enabled = on;
            if (on) self.mount();
            else self._showOffButton();
            self._watch();
        }).catch(function (err) {
            self._failOpen(err);
        });
    };

    ToggleManager.prototype._failOpen = function (err) {
        this.failed = true;
        OE.log.error("OctoExplorer failed to start", err);
        try {
            this.unmount();
        } catch (e) {
            /* ignore */
        }
        OE.notify(t("The efficient explorer could not start; the original Files panel is shown instead.") + (err && err.message ? "<br><small>" + util.escape(err.message) + "</small>" : ""), "error", {title: "OctoExplorer"});
    };

    ToggleManager.prototype.mount = function () {
        var body = this.body();
        var panel = this.panel();
        if (!body || !panel || !this.explorer) return false;
        try {
            if (this.explorer.overlay.isOpen()) return true; // stays in overlay host
            if (this.explorer.root.parentNode !== body) body.appendChild(this.explorer.root);
            panel.classList.add("oe-active");
            body.classList.add("oe-host");
            this._removeOffButton();
            this._ensureHeaderButton(panel);
            this.explorer.syncTheme();
            this.explorer.layout.panes.forEach(function (p) {
                p.view.render();
            });
            return true;
        } catch (err) {
            this._failOpen(err);
            return false;
        }
    };

    ToggleManager.prototype.unmount = function () {
        var panel = this.panel();
        if (this.explorer) {
            if (this.explorer.overlay.isOpen()) this.explorer.overlay.close();
            this.explorer.dialogs.closeAll();
            if (this.explorer.root.parentNode) this.explorer.root.parentNode.removeChild(this.explorer.root);
        }
        if (panel) {
            panel.classList.remove("oe-active");
            var body = panel.querySelector(".oe-host");
            if (body) body.classList.remove("oe-host");
            var hb = panel.querySelector(".oe-header-overlay");
            if (hb) hb.remove();
        }
    };

    ToggleManager.prototype.setEnabled = function (on) {
        this.enabled = !!on;
        if (this.explorer) this.explorer.core.userSet("enabled", this.enabled);
        if (this.explorer) this.explorer.core.flushUser();
        if (this.enabled) {
            if (!this.explorer) return this.start();
            this.mount();
            var power = this.explorer.root.querySelector(".oe-power input");
            if (power) power.checked = true;
        } else {
            this.unmount();
            this._showOffButton();
        }
        return Promise.resolve();
    };

    // Small expand button in the panel header (overlay mode entry point).
    ToggleManager.prototype._ensureHeaderButton = function (panel) {
        var self = this;
        var heading = panel.querySelector(".accordion-heading");
        if (!heading || heading.querySelector(".oe-header-overlay")) return;
        var btn = h("a.accordion-heading-button.oe-header-overlay", {href: "#", title: t("Open the explorer full screen") + " (F11)", onclick: function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (self.explorer) self.explorer.toggleOverlay();
        }}, util.icon("expand"));
        heading.insertBefore(btn, heading.firstChild);
    };

    ToggleManager.prototype._showOffButton = function (title) {
        var self = this;
        var panel = this.panel();
        if (!panel) return;
        var heading = panel.querySelector(".accordion-heading");
        if (!heading || heading.querySelector(".oe-turn-on")) return;
        var btn = h("a.accordion-heading-button.oe-turn-on", {href: "#", title: title || t("Use the efficient explorer for files"), onclick: function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (self.forcedOff) {
                window.location.search = window.location.search.replace(/[?&]octoexplorer=off\b/, "").replace(/^&/, "?");
                return;
            }
            self.setEnabled(true);
        }}, util.icon("toggle-off"), " " + t("Efficient explorer: Off. Turn on."));
        heading.insertBefore(btn, heading.firstChild);
    };

    ToggleManager.prototype._removeOffButton = function () {
        var btn = document.querySelector(".oe-turn-on");
        if (btn) btn.remove();
    };

    // Re-attach when layout plugins rebuild or move the panel.
    ToggleManager.prototype._watch = function () {
        var self = this;
        if (this._observer || !window.MutationObserver) return;
        this._observer = new MutationObserver(function () {
            if (self._mountScheduled) return;
            self._mountScheduled = true;
            setTimeout(function () {
                self._mountScheduled = false;
                if (!self.explorer || self.failed) return;
                var body = self.body();
                var panel = self.panel();
                if (self.enabled) {
                    if (body && !self.explorer.overlay.isOpen() && (self.explorer.root.parentNode !== body || !panel.classList.contains("oe-active"))) self.mount();
                } else if (panel && !panel.querySelector(".oe-turn-on")) {
                    self._showOffButton();
                }
            }, 50);
        });
        this._observer.observe(document.body, {childList: true, subtree: true});
    };

    ToggleManager.prototype.destroy = function () {
        if (this._observer) this._observer.disconnect();
        this._observer = null;
        this.unmount();
        if (this.explorer) this.explorer.destroy();
        this.explorer = null;
    };

    OE.ToggleManager = ToggleManager;
})(window.OctoExplorer);
