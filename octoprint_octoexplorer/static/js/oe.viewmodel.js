/*
 * OctoExplorer: Knockout view model. Starts the explorer once OctoPrint is
 * ready and a user with file access is logged in, forwards OctoPrint events
 * and plugin messages, and backs the settings page.
 */
$(function () {
    "use strict";

    var OE = window.OctoExplorer;
    var t = OE.t;

    var FILE_EVENTS = ["FileAdded", "FileRemoved", "FolderAdded", "FolderRemoved", "FileMoved", "FolderMoved", "UpdatedFiles",
        "MetadataAnalysisFinished", "MetadataStatisticsUpdated"];
    var PRINT_EVENTS = ["PrintStarted", "PrintDone", "PrintFailed", "PrintCancelled", "PrintPaused", "PrintResumed",
        "FileSelected", "FileDeselected"];

    function OctoExplorerViewModel(parameters) {
        var self = this;
        self.loginState = parameters[0];
        self.settingsVM = parameters[1];
        self.files = parameters[2];
        self.printerState = parameters[3];
        self.temperature = parameters[4];
        self.access = parameters[5];
        self.slicing = parameters[6] || null; // optional

        self.toggle = null;
        self._started = false;

        // ~~ settings page
        self.pluginSettings = ko.observable(null);
        self.codes = ko.observableArray([]);
        self.costOrder = ko.observable("slicer_comment,price_per_kg");
        self.timeOrder = ko.observable("slicer_comment,octoprint_analysis");
        self.scanState = ko.observable({running: false, done: 0, total: 0, paused: false});
        self.codeProblems = ko.observable({});
        self.userEnabled = ko.observable(true);
        self.userEnabled.subscribe(function (on) {
            if (!self.toggle || !self.toggle.explorer) return;
            if (on !== self.toggle.enabled) self.toggle.setEnabled(on);
        });

        self.vms = function () {
            return {
                login: self.loginState,
                settings: self.settingsVM,
                files: self.files,
                printerState: self.printerState,
                temperature: self.temperature,
                access: self.access,
                slicing: self.slicing
            };
        };

        self.hasFileAccess = function () {
            try {
                // Permission based (not isUser(), which is false for admins), so
                // anonymous access with FILES_LIST granted works too.
                var perms = self.access && self.access.permissions;
                if (perms && perms.FILES_LIST && self.loginState.hasPermission) {
                    return !!self.loginState.hasPermission(perms.FILES_LIST);
                }
                return !!(self.loginState.loggedIn && self.loginState.loggedIn());
            } catch (e) {
                return true;
            }
        };

        self.start = function () {
            if (self._started || !self.hasFileAccess()) return;
            self._started = true;
            self._startedFor = self._userName();
            self.toggle = new OE.ToggleManager(self.vms());
            OE.toggle = self.toggle;
            self.toggle.start().then(function () {
                if (self.toggle && self.toggle.explorer) self.userEnabled(self.toggle.enabled);
            });
        };

        self.stop = function () {
            if (!self._started) return;
            self._started = false;
            if (self.toggle) self.toggle.destroy();
            self.toggle = null;
            OE.toggle = null;
        };

        self.onStartupComplete = function () {
            self.start();
        };
        self._userName = function () {
            try {
                return self.loginState.username ? self.loginState.username() : null;
            } catch (e) {
                return null;
            }
        };
        self.onUserLoggedIn = function () {
            if (self._started && self._startedFor !== self._userName()) {
                // a different user logged in: rebuild with their layout
                self.stop();
            }
            self.start();
        };
        self.onUserLoggedOut = function () {
            self.stop();
        };
        self.onUserPermissionsChanged = function () {
            if (!self.hasFileAccess()) self.stop();
            else self.start();
        };

        // ~~ OctoPrint events → explorer
        var explorer = function () {
            return self.toggle && self.toggle.explorer;
        };
        FILE_EVENTS.concat(PRINT_EVENTS).forEach(function (name) {
            self["onEvent" + name] = function (payload) {
                var ex = explorer();
                if (!ex) return;
                try {
                    ex.handleEvent(name, payload);
                } catch (err) {
                    OE.log.error("event handler failed", name, err);
                }
            };
        });

        self.onDataUpdaterPluginMessage = function (plugin, data) {
            if (plugin !== "octoexplorer") return;
            if (data && data.type === "scan" && data.state) self.scanState(data.state);
            var ex = explorer();
            if (ex) ex.handlePluginMessage(data);
        };

        // ~~ settings page
        self.onBeforeBinding = function () {
            self.pluginSettings(self.settingsVM.settings.plugins.octoexplorer);
        };

        self.onSettingsShown = function () {
            var s = self.settingsVM.settings.plugins.octoexplorer;
            self.pluginSettings(s);
            var raw = ko.toJS(s.project_routing.codes) || [];
            self.codes(raw.map(function (c) {
                return {code: ko.observable(c.code || ""), path: ko.observable(c.path || "")};
            }));
            self.costOrder((ko.toJS(s.metadata.cost_source_order) || []).join(","));
            self.timeOrder((ko.toJS(s.metadata.time_source_order) || []).join(","));
            var ex = explorer();
            if (ex) self.userEnabled(self.toggle.enabled);
            OE.api.scan().then(function (res) {
                self.scanState(res.state || self.scanState());
            }).catch(function () {});
            self.validateCodes();
        };

        self.onSettingsBeforeSave = function () {
            var s = self.settingsVM.settings.plugins.octoexplorer;
            if (!s) return;
            var codes = self.codes().map(function (row) {
                return {code: (row.code() || "").trim(), path: OE.paths.normalize((row.path() || "").trim())};
            }).filter(function (row) {
                return row.code && row.path !== undefined;
            });
            if (ko.isObservable(s.project_routing.codes)) s.project_routing.codes(codes);
            else s.project_routing.codes = codes;
            var split = function (v) {
                return v.split(",").filter(Boolean);
            };
            if (ko.isObservable(s.metadata.cost_source_order)) s.metadata.cost_source_order(split(self.costOrder()));
            if (ko.isObservable(s.metadata.time_source_order)) s.metadata.time_source_order(split(self.timeOrder()));
        };

        self.onSettingsHidden = function () {
            // settings may have changed: refresh the explorer's copy
            var ex = explorer();
            if (ex) {
                ex.loadTrashSummary();
                ex.refresh();
            }
        };

        self.codeProblem = function (row) {
            var code = (row.code() || "").trim();
            var path = (row.path() || "").trim();
            if (!code) return t("Code is empty");
            if (!/^[A-Za-z0-9_-]{1,32}$/.test(code)) return t("Only letters, digits, _ and - (up to 32)");
            var lower = code.toLowerCase();
            var dupes = self.codes().filter(function (r) {
                return (r.code() || "").trim().toLowerCase() === lower;
            });
            if (dupes.length > 1) return t("Duplicate code");
            if (!path) return t("Folder is empty");
            var problems = self.codeProblems();
            return problems[lower] || "";
        };

        self.addCode = function () {
            self.codes.push({code: ko.observable(""), path: ko.observable("")});
        };
        self.removeCode = function (row) {
            self.codes.remove(row);
        };
        self.validateCodes = function () {
            OE.api.validateCodes().then(function (res) {
                var map = {};
                (res.problems || []).forEach(function (p) {
                    if (!p.code) return;
                    var text = p.problem === "missing_folder" ? t("Folder does not exist (saved codes only)")
                        : p.problem === "duplicate" ? t("Duplicate code") : String(p.problem || "");
                    map[String(p.code).toLowerCase()] = text;
                });
                self.codeProblems(map);
            }).catch(function () {});
        };
        self.startScan = function () {
            OE.api.scan("start").then(function (res) {
                self.scanState(res.state);
            }).catch(function (err) {
                OE.notify(err.message, "error");
            });
        };
        self.stopScan = function () {
            OE.api.scan("stop").then(function (res) {
                self.scanState(res.state);
            }).catch(function () {});
        };
    }

    OCTOPRINT_VIEWMODELS.push({
        construct: OctoExplorerViewModel,
        dependencies: ["loginStateViewModel", "settingsViewModel", "filesViewModel", "printerStateViewModel",
            "temperatureViewModel", "accessViewModel", "slicingViewModel"],
        optional: ["slicingViewModel"],
        elements: ["#settings_plugin_octoexplorer"]
    });
});
