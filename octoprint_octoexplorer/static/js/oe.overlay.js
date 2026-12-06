/*
 * OctoExplorer: overlay (in-page full screen, spec 5.5) and status bar.
 *
 * The overlay is a single container element; the explorer root is moved
 * into it. [FUTURE] that container can be passed to the Fullscreen API plus
 * Keyboard Lock (see requestNativeFullscreen) without restructuring.
 */
(function (OE) {
    "use strict";

    var util = OE.util,
        h = util.h,
        t = OE.t,
        fmt = OE.fmt;

    function Overlay(ex) {
        this.ex = ex;
        this.open_ = false;
        this.placeholder = document.createComment("octoexplorer-dock");
    }

    Overlay.prototype.host = function () {
        var host = document.getElementById("octoexplorer_overlay_host");
        if (!host) {
            host = h("div#octoexplorer_overlay_host.oe-overlay-host");
            document.body.appendChild(host);
        }
        return host;
    };

    Overlay.prototype.isOpen = function () {
        return this.open_;
    };

    Overlay.prototype.open = function () {
        if (this.open_) return;
        var root = this.ex.root;
        this._focus = document.activeElement;
        root.parentNode.insertBefore(this.placeholder, root);
        var host = this.host();
        host.appendChild(root);
        host.style.display = "";
        host.setAttribute("aria-hidden", "false");
        document.documentElement.classList.add("oe-overlay-open");
        this.open_ = true;
        root.classList.add("oe-in-overlay");
        this.ex.onModeChange("overlay");
        var pane = this.ex.activePane();
        if (pane) pane.view.el.focus({preventScroll: true});
    };

    Overlay.prototype.close = function () {
        if (!this.open_) return;
        var root = this.ex.root;
        if (this.placeholder.parentNode) {
            this.placeholder.parentNode.insertBefore(root, this.placeholder);
            this.placeholder.remove();
        } else {
            this.ex.dock(); // dock target vanished (UI re-layout): let the toggle re-mount
        }
        var host = this.host();
        host.style.display = "none";
        host.setAttribute("aria-hidden", "true");
        document.documentElement.classList.remove("oe-overlay-open");
        this.open_ = false;
        root.classList.remove("oe-in-overlay");
        this.exitNativeFullscreen();
        this.ex.onModeChange("dock");
        if (this._focus && document.body.contains(this._focus)) {
            try {
                this._focus.focus({preventScroll: true});
            } catch (e) {
                /* ignore */
            }
        }
    };

    Overlay.prototype.toggle = function () {
        if (this.open_) this.close();
        else this.open();
    };

    // [FUTURE] real browser fullscreen + Keyboard Lock (Chromium). Not wired to UI in v1.
    Overlay.prototype.requestNativeFullscreen = function () {
        var host = this.host();
        if (!host.requestFullscreen) return Promise.reject(new Error("Fullscreen API not available"));
        return host.requestFullscreen().then(function () {
            if (navigator.keyboard && navigator.keyboard.lock) return navigator.keyboard.lock().catch(function () {});
        });
    };
    Overlay.prototype.exitNativeFullscreen = function () {
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
        if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
    };

    OE.Overlay = Overlay;

    // ~~ status bar: printer state, temps, pause/cancel, transfers, selection
    function StatusBar(ex) {
        var self = this;
        this.ex = ex;
        this.state = h("span.oe-sb-state");
        this.file = h("span.oe-sb-file");
        this.progressFill = h("span.oe-sb-progress-fill");
        this.progressText = h("span.oe-sb-progress-text");
        this.temps = h("span.oe-sb-temps");
        this.pauseBtn = h("button.btn.btn-mini", {type: "button", onclick: function () {
            self._pause();
        }});
        this.cancelBtn = h("button.btn.btn-mini.btn-danger", {type: "button", title: t("Cancel print"), onclick: function () {
            self._cancel();
        }}, util.icon("stop"), " " + t("Cancel"));
        this.selection = h("span.oe-sb-selection");
        this.message = h("span.oe-sb-message");
        this.el = h("div.oe-statusbar", {role: "status"},
            h("span.oe-sb-group", util.icon("print"), " ", this.state),
            h("span.oe-sb-group.oe-sb-job", this.file, h("span.oe-sb-progress", this.progressFill, this.progressText)),
            h("span.oe-sb-group", this.temps),
            h("span.oe-sb-group", this.pauseBtn, this.cancelBtn),
            h("span.oe-sb-spacer"),
            this.message,
            ex.transfers.createBar(),
            this.selection);
        this.render = util.throttle(this._render.bind(this), 250);
        this._subscribe();
        this._render();
    }

    StatusBar.prototype._subscribe = function () {
        var self = this;
        var vms = this.ex.core.vms;
        if (window.ko && (vms.printerState || vms.temperature)) {
            // Re-render whenever OctoPrint's view models change (no extra polling).
            this._computed = ko.computed(function () {
                self.ex.core.printer();
                self.render();
            });
        } else {
            this._interval = setInterval(this.render, 2000);
        }
    };

    StatusBar.prototype.destroy = function () {
        if (this._computed) this._computed.dispose();
        clearInterval(this._interval);
    };

    StatusBar.prototype._render = function () {
        var p = this.ex.core.printer();
        this.state.textContent = p.state || t("Unknown");
        this.state.className = "oe-sb-state" + (p.error ? " oe-bad" : p.active ? " oe-busy" : "");
        this.file.textContent = p.file ? p.file : "";
        this.file.title = p.filePath ? "/" + p.filePath : "";
        var pct = p.progress !== null && p.progress !== undefined ? Math.round(p.progress) : null;
        this.progressFill.style.width = (pct || 0) + "%";
        this.progressText.textContent = p.active && pct !== null ? pct + "%" + (p.timeLeft ? " · " + fmt.duration(p.timeLeft) + " " + t("left") : "") : "";
        this.progressFill.parentNode.style.display = p.active ? "" : "none";
        var temps = p.tools.map(function (tool) {
            return tool.name + " " + fmt.temp(tool.actual) + (tool.target ? "/" + fmt.temp(tool.target) : "");
        });
        if (p.bed) temps.push(t("Bed") + " " + fmt.temp(p.bed.actual) + (p.bed.target ? "/" + fmt.temp(p.bed.target) : ""));
        this.temps.textContent = temps.join("  ");
        util.clear(this.pauseBtn);
        if (p.paused) util.append(this.pauseBtn, [util.icon("play"), " " + t("Resume")]);
        else util.append(this.pauseBtn, [util.icon("pause"), " " + t("Pause")]);
        this.pauseBtn.disabled = !(p.printing || p.paused);
        this.cancelBtn.disabled = !(p.printing || p.paused || p.pausing);
        // Cancel is the recovery for an accidental print start: always visible in overlay.
        this.cancelBtn.style.visibility = "visible";
    };

    StatusBar.prototype._pause = function () {
        var ps = this.ex.core.vms.printerState;
        var p = this.ex.core.printer();
        if (!ps) return;
        if (p.paused && ps.onlyResume) ps.onlyResume();
        else if (ps.onlyPause) ps.onlyPause();
        else if (ps.pause) ps.pause();
    };

    StatusBar.prototype._cancel = function () {
        // Uses OctoPrint's own cancel (and its confirmation dialog, if enabled).
        var ps = this.ex.core.vms.printerState;
        if (ps && ps.cancel) ps.cancel();
    };

    StatusBar.prototype.setSelection = function (text) {
        this.selection.textContent = text || "";
    };

    StatusBar.prototype.flash = function (text) {
        var self = this;
        this.message.textContent = text;
        clearTimeout(this._msgTimer);
        this._msgTimer = setTimeout(function () {
            self.message.textContent = "";
        }, 4000);
    };

    OE.StatusBar = StatusBar;
})(window.OctoExplorer);
