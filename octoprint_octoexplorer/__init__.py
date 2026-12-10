# coding=utf-8
"""OctoExplorer: a Windows-Explorer-style file manager for OctoPrint.

See spec.md for the full specification.
"""
from __future__ import absolute_import, unicode_literals

import io
import logging
import os
import re
import shutil
import threading
import time
import json
import zipfile

import octoprint.plugin
from octoprint.events import Events

from . import metadata, paths, routing
from .api import ApiMixin
from .fileops import FileOps, Guard
from .journal import Journal
from .metadata import BackfillScanner, MetadataService, ThumbnailCache
from .search import SearchIndex
from .storage import OctoPrintStorage
from .trash import TrashStore
from .userstore import UserStore

__version__ = "0.1.4"

# Set to your GitHub account to enable OctoPrint's software update checks.
GITHUB_USER = "nightsprocket"
GITHUB_REPO = "OctoPrint-OctoExplorer"

SETTINGS_VERSION = 1


def default_settings():
    return {
        "schema_version": SETTINGS_VERSION,
        "trash": {
            "enabled": True,
            "retention_days": 30,
            "max_size_mb": 2048,
            "sweep_interval_hours": 6,
            "low_disk_warning_mb": 500,
        },
        "project_routing": {
            "enabled": True,
            "delimiter": "|",
            "apply_to": "all_uploads",  # all_uploads | api_key_only
            "unknown_code": "leave_and_notify",
            "conflict": "keep_both",  # keep_both | replace | skip
            "fallback_after_upload": True,
            "codes": [],
        },
        "metadata": {
            "time_source_order": ["slicer_comment", "octoprint_analysis"],
            "cost_source_order": ["slicer_comment", "price_per_kg"],
            "filament_price_per_kg": 25.0,
            "filament_density": 1.24,
            "currency": "EUR",
            "scan_while_printing": False,
            "auto_scan": True,
            "thumbnail_cache_mb": 100,
        },
        "transfers": {"parallel_uploads": 2},
        "safety": {
            "confirm_permanent_delete": True,
            "confirm_empty_trash": True,
            "confirm_print": False,
        },
        "conflict": {"default": "ask"},
        "dnd": {
            "right_drag_default": "copy",
            "ctrl_right_drag": "menu",
            "spring_delay_ms": 700,
            "tab_hover_ms": 600,
        },
        "ui": {
            "panel_selector": "#files_wrapper",
            "undo_banner_seconds": 6,
        },
    }


class OctoExplorerPlugin(
    ApiMixin,
    octoprint.plugin.StartupPlugin,
    octoprint.plugin.SettingsPlugin,
    octoprint.plugin.AssetPlugin,
    octoprint.plugin.TemplatePlugin,
    octoprint.plugin.SimpleApiPlugin,
    octoprint.plugin.BlueprintPlugin,
    octoprint.plugin.EventHandlerPlugin,
    octoprint.plugin.ShutdownPlugin,
):
    def __init__(self):
        self._storage = None
        self._trash = None
        self._journal = None
        self._guard = None
        self._fileops = None
        self._meta = None
        self._index = None
        self._users = None
        self._thumbs = None
        self._scanner = None
        self._sweeper = None
        self._zip_tokens = {}
        self._codes_lock = threading.RLock()
        self._recent_routes = {}
        self._pending = {}
        self._pending_lock = threading.RLock()
        self._rebuild_timer = None

    # ~~ lifecycle

    def initialize(self):
        data = self.get_plugin_data_folder()
        self._storage = OctoPrintStorage(self._file_manager, "local", fallback_path=os.path.join(data, "meta_fallback.json"))
        self._guard = Guard(self._active_path)
        self._trash = TrashStore(os.path.join(data, "trash"), self._storage)
        self._journal = Journal(os.path.join(data, "journal.jsonl"))
        self._users = UserStore(os.path.join(data, "users"))
        self._meta = MetadataService(self._storage, lambda: self._settings.get(["metadata"]) or {},
                                     on_update=self._on_meta_update)
        self._thumbs = ThumbnailCache(
            os.path.join(data, "thumbs"),
            max_bytes=(self._settings.get_int(["metadata", "thumbnail_cache_mb"]) or 100) * 1024 * 1024,
        )
        self._fileops = FileOps(
            self._storage, self._trash, self._journal, self._guard,
            codes=self._codes, save_codes=self._save_codes,
            selected_path_fn=self._selected_path, reselect_fn=self._reselect,
        )
        self._index = SearchIndex(self._storage.walk, summarize=self._index_summary,
                                  codes=lambda: self._codes().codes_by_path())
        self._scanner = BackfillScanner(
            self._meta,
            self._scan_list,
            self._scan_busy,
            on_progress=lambda state: self._push({"type": "scan", "state": state}),
        )
        self._load_pending()

    def on_after_startup(self):
        self._index.rebuild_async()
        self._start_sweeper()
        if self._settings.get_boolean(["metadata", "auto_scan"]):
            threading.Timer(60, self._scanner.start).start()

    def on_shutdown(self):
        if self._storage:
            self._storage.flush()
        if self._scanner:
            self._scanner.stop()
        if self._sweeper:
            self._sweeper.cancel()

    # ~~ SettingsPlugin

    def get_settings_defaults(self):
        return default_settings()

    def get_settings_version(self):
        return SETTINGS_VERSION

    def on_settings_migrate(self, target, current):
        # v1 is the first version. Future migrations go here, e.g.
        # if current is None or current < 2: ...
        pass

    def get_settings_restricted_paths(self):
        return {"admin": [["project_routing", "codes"]]}

    def on_settings_save(self, data):
        routing_cfg = (data or {}).get("project_routing") or {}
        if "codes" in routing_cfg:
            registry = routing.CodeRegistry(routing_cfg.get("codes"))
            routing_cfg["codes"] = registry.to_list()
        delimiter = routing_cfg.get("delimiter")
        if delimiter is not None and (not delimiter or len(delimiter) > 5 or "/" in delimiter):
            routing_cfg.pop("delimiter")
        result = octoprint.plugin.SettingsPlugin.on_settings_save(self, data)
        self._start_sweeper()
        return result

    # ~~ AssetPlugin

    def get_assets(self):
        js = [
            "ns", "api", "core", "actions", "shortcuts", "dialogs", "transfers", "undo",
            "dnd", "fileview", "nav", "preview", "layout", "palette", "overlay",
            "explorer", "toggle", "viewmodel",
        ]
        return {
            "js": ["js/oe.{}.js".format(name) for name in js],
            "css": ["css/octoexplorer.css"],
        }

    # ~~ TemplatePlugin

    def get_template_configs(self):
        return [
            {"type": "settings", "custom_bindings": True, "template": "octoexplorer_settings.jinja2"},
            {"type": "generic", "custom_bindings": True, "template": "octoexplorer_overlay.jinja2"},
        ]

    def get_template_vars(self):
        return {"version": self._plugin_version}

    def is_template_autoescaped(self):
        return True

    # ~~ BlueprintPlugin

    def is_blueprint_protected(self):
        return True

    def is_blueprint_csrf_protected(self):
        return True

    @octoprint.plugin.BlueprintPlugin.route("/thumb", methods=["GET"])
    def serve_thumbnail(self):
        from flask import abort, request, send_file

        self._require_perm_or_abort("FILES_LIST")
        try:
            path = paths.normalize(request.args.get("path"))
        except paths.PathError:
            abort(400)
        if not path or not self._storage.file_exists(path):
            abort(404)
        stat = self._storage.stat(path) or {}
        disk = self._storage.path_on_disk(path)
        key = ThumbnailCache.key(path, stat.get("date"), stat.get("size"))
        thumb, mime = self._thumbs.get_or_extract(disk, key)
        if not thumb:
            abort(404)
        response = send_file(thumb, mimetype=mime, max_age=86400 * 30)
        return response

    @octoprint.plugin.BlueprintPlugin.route("/zip/<token>", methods=["GET"])
    def serve_zip(self, token):
        from flask import Response, abort

        self._require_perm_or_abort("FILES_DOWNLOAD")
        job = self._zip_tokens.pop(token, None)
        if not job or job["expires"] < time.time() or job.get("user") != self._user():
            abort(404)
        files = []
        for path in job["paths"]:
            disk = self._storage.path_on_disk(path)
            base = paths.basename(path)
            if os.path.isdir(disk):
                for root, dirs, names in os.walk(disk):
                    dirs[:] = [d for d in dirs if not d.startswith(".")]
                    for name in names:
                        if name.startswith("."):
                            continue
                        full = os.path.join(root, name)
                        rel = os.path.relpath(full, disk).replace(os.sep, "/")
                        files.append((full, base + "/" + rel))
            elif os.path.isfile(disk):
                files.append((disk, base))
        compression = zipfile.ZIP_STORED if self._is_busy() else zipfile.ZIP_DEFLATED
        name = (paths.basename(job["paths"][0]) if len(job["paths"]) == 1 else "files") + ".zip"
        headers = {"Content-Disposition": 'attachment; filename="{}"'.format(name.replace('"', ""))}
        return Response(_zip_stream(files, compression), mimetype="application/zip", headers=headers)

    def _require_perm_or_abort(self, name):
        from flask import abort

        if not self._can(name):
            abort(403)

    # ~~ permissions hook

    def get_additional_permissions(self, *args, **kwargs):
        return [
            {
                "key": "MANAGE",
                "name": "Manage OctoExplorer",
                "description": "Allows editing project codes and the background metadata scan",
                "roles": ["manage"],
                "dangerous": False,
                "default_groups": ["admins"],
            }
        ]

    # ~~ software update hook

    def get_update_information(self):
        if not GITHUB_USER:
            return {}
        return {
            "octoexplorer": {
                "displayName": "OctoExplorer",
                "displayVersion": self._plugin_version,
                "type": "github_release",
                "user": GITHUB_USER,
                "repo": GITHUB_REPO,
                "current": self._plugin_version,
                "pip": "https://github.com/{}/{}/archive/{{target_version}}.zip".format(GITHUB_USER, GITHUB_REPO),
            }
        }

    # ~~ printer state helpers

    def _active_path(self):
        printer = self._printer
        job = None
        try:
            job = printer.active_job
            if job is None and getattr(printer, "is_cancelling", lambda: False)():
                job = printer.current_job
        except AttributeError:
            job = None
            if printer.is_printing() or printer.is_paused():
                data = printer.get_current_job() or {}
                info = data.get("file") or {}
                if info.get("origin") == self._storage.storage_id:
                    return info.get("path")
            return None
        if job is None:
            return None
        if getattr(job, "storage", self._storage.storage_id) != self._storage.storage_id:
            return None
        return getattr(job, "path", None)

    def _selected_path(self):
        try:
            job = self._printer.current_job
        except AttributeError:
            data = self._printer.get_current_job() or {}
            info = data.get("file") or {}
            return info.get("path") if info.get("origin") == self._storage.storage_id else None
        if job is None or getattr(job, "storage", None) != self._storage.storage_id:
            return None
        return job.path

    def _reselect(self, path):
        if self._printer.is_printing() or self._printer.is_paused():
            return
        try:
            job = self._file_manager.create_job(self._storage.storage_id, path)
            self._printer.set_job(job)
        except AttributeError:
            self._printer.select_file(path, False)

    def _is_busy(self):
        try:
            return bool(self._printer.is_printing() or self._printer.is_paused())
        except Exception:
            return False

    def _scan_busy(self):
        if self._settings.get_boolean(["metadata", "scan_while_printing"]):
            return False
        return self._is_busy()

    def _scan_list(self):
        from .metadata import META_KEY

        result = []
        for entry in self._storage.walk(""):
            if entry["type"] != "file":
                continue
            result.append({
                "type": "file",
                "path": entry["path"],
                "date": entry.get("date"),
                "size": entry.get("size"),
                "record": (entry.get("additional") or {}).get(META_KEY),
            })
        return result

    def _slicers(self):
        try:
            return list(self._slicing_manager.registered_slicers)
        except Exception:
            return []

    def _disk_status(self):
        try:
            root = self._storage.disk_root()
            usage = shutil.disk_usage(root)
            warn_mb = self._settings.get_int(["trash", "low_disk_warning_mb"]) or 500
            return {"free": usage.free, "total": usage.total,
                    "low": usage.free < warn_mb * 1024 * 1024 or usage.free < usage.total * 0.05}
        except Exception:
            return None

    def _push(self, payload):
        try:
            self._plugin_manager.send_plugin_message(self._identifier, payload)
        except Exception:
            self._logger.debug("Could not push message", exc_info=True)

    # ~~ project codes

    def _codes(self):
        return routing.CodeRegistry(self._settings.get(["project_routing", "codes"]) or [])

    def _save_codes(self, registry):
        with self._codes_lock:
            self._settings.set(["project_routing", "codes"], registry.to_list())
            self._settings.save()

    # ~~ trash sweeper

    def _start_sweeper(self):
        if self._sweeper:
            self._sweeper.cancel()
        hours = self._settings.get_float(["trash", "sweep_interval_hours"]) or 6
        from octoprint.util import RepeatedTimer

        self._sweeper = RepeatedTimer(hours * 3600, self._sweep, run_first=True, daemon=True)
        self._sweeper.start()

    def _sweep(self):
        try:
            result = self._trash.sweep(
                self._settings.get_int(["trash", "retention_days"]),
                (self._settings.get_int(["trash", "max_size_mb"]) or 0) * 1024 * 1024,
            )
            if result["evicted"]:
                self._push({"type": "notice", "level": "warning",
                            "text": "Trash is over its size cap: permanently removed {} oldest item(s).".format(
                                len(result["evicted"]))})
            if result["expired"] or result["evicted"]:
                self._push({"type": "trash_changed", "summary": self._trash_summary()})
            disk = self._disk_status()
            if disk and disk.get("low"):
                self._push({"type": "notice", "level": "warning",
                            "text": "Low disk space on the Pi: {} MB free.".format(disk["free"] // (1024 * 1024))})
        except Exception:
            self._logger.exception("Trash sweep failed")

    # ~~ upload routing, approach B (before_request hook)

    def get_before_request_handlers(self, *args, **kwargs):
        return [self._route_upload_request]

    def _route_upload_request(self):
        try:
            self._do_route_upload_request()
        except Exception:
            self._logger.exception("Project routing failed; the upload continues unchanged")
        return None

    def _do_route_upload_request(self):
        from flask import request

        if request.method != "POST":
            return
        match = re.match(r"^/api/files/(?P<target>[^/]+)/?$", request.path or "")
        if not match or match.group("target") != self._storage.storage_id:
            return
        cfg = self._settings.get(["project_routing"]) or {}
        if not cfg.get("enabled", True):
            return
        suffix = self._settings.global_get(["server", "uploads", "nameSuffix"]) or "name"
        name_key = "file." + suffix
        if name_key not in request.values:
            return
        if cfg.get("apply_to") == "api_key_only" and not (
            request.headers.get("X-Api-Key") or request.values.get("apikey")
        ):
            return
        registry = self._codes()
        policy = cfg.get("conflict") or "keep_both"
        if policy == "replace" and not (self._can("FILES_DELETE") and self._can("FILES_UPLOAD")):
            policy = "keep_both"
        plan = routing.plan_upload_rewrite(
            request.values.get(name_key),
            request.values.get("path"),
            request.values.get("filename"),
            registry,
            cfg.get("delimiter") or routing.DEFAULT_DELIMITER,
            self._storage.sanitize_name,
            self._storage.file_exists,
            conflict_policy=policy,
        )
        if plan["action"] == "unknown_code":
            self._push({
                "type": "routing_unknown_code",
                "code": plan["code"],
                "name": plan["name"],
                "suggestions": plan["suggestions"],
            })
            self._journal.record("route", "No project folder for code {} ({})".format(plan["code"], plan["name"]),
                                 [], user=self._user(), extra={"undoable": False})
            return
        if plan["action"] != "rewrite":
            return
        final_path = paths.join(plan["folder"], plan["filename"])
        if plan["replaced"]:
            if self._guard.blocks(final_path, "file"):
                plan["filename"] = paths.keep_both_name(
                    plan["filename"], lambda c: self._storage.file_exists(paths.join(plan["folder"], c)))
                final_path = paths.join(plan["folder"], plan["filename"])
            else:
                self._fileops.execute("trash", [final_path], user=self._user(),
                                      label="Replaced {} (routed upload)".format(plan["filename"]))
        _rewrite_request_values(request, {"path": plan["folder"], "filename": plan["filename"]})
        self._recent_routes[final_path] = {"code": plan["code"], "original": plan["original"], "ts": time.time()}
        self._journal.record(
            "route",
            "Routed {} to {}".format(plan["original"], final_path),
            [], user=self._user(), extra={"undoable": False, "path": final_path, "code": plan["code"]},
        )
        self._logger.info("Routed upload %r to %r (code %s)", plan["original"], final_path, plan["code"])

    # ~~ fallback routing (approach A for plain uploads, C for "upload and print")

    def _pending_file(self):
        return os.path.join(self.get_plugin_data_folder(), "pending_routes.json")

    def _load_pending(self):
        try:
            with io.open(self._pending_file(), "r", encoding="utf-8") as f:
                self._pending = json.load(f) or {}
        except (OSError, ValueError):
            self._pending = {}

    def _save_pending(self):
        try:
            with io.open(self._pending_file(), "w", encoding="utf-8") as f:
                json.dump(self._pending, f)
        except OSError:
            self._logger.exception("Could not persist pending routes")

    def _pending_routes(self):
        with self._pending_lock:
            return {path: info.get("code") for path, info in self._pending.items()}

    def _fallback_route(self, payload):
        cfg = self._settings.get(["project_routing"]) or {}
        if not cfg.get("enabled", True) or not cfg.get("fallback_after_upload", True):
            return
        path = paths.normalize(payload.get("path"))
        # (the "routed" notice below is for approach B, which always applies)
        if payload.get("target") not in (None, self._storage.storage_id):
            return
        now = time.time()
        self._recent_routes = {k: v for k, v in self._recent_routes.items() if now - v["ts"] < 600}
        if path in self._recent_routes:
            info = self._recent_routes.pop(path)
            self._push({"type": "routed", "path": path, "code": info["code"], "original": info["original"],
                        "printing": bool(payload.get("effective_print"))})
            return
        if cfg.get("apply_to") == "api_key_only":
            return  # the event does not say how the upload was authenticated
        found = self._parse_uploaded_name(path, cfg.get("delimiter") or routing.DEFAULT_DELIMITER)
        if not found:
            return
        code, name, folder = found
        if payload.get("effective_print") or self._guard.blocks(path, "file"):
            with self._pending_lock:
                self._pending[path] = {"code": code, "name": name, "folder": folder}
                self._save_pending()
            self._push({"type": "route_deferred", "path": path, "code": code})
            return
        self._route_now(path, code, name, folder)

    def _parse_uploaded_name(self, path, delimiter):
        """Find a known project code in an already stored upload.

        OctoPrint 2.0 strips "|" from the stored name but keeps the original
        as the display name, so that is tried first; then the stored name with
        the configured and fallback delimiters (# ~ _). Only codes that exist
        are accepted, so "my_part.gcode" is never mistaken for code "my".
        Returns (code, name, folder) or None.
        """
        candidates = []
        entry = self._storage.entry(path)
        if entry and entry.get("display"):
            candidates.append(entry["display"])
        candidates.append(paths.basename(path))
        registry = self._codes()
        for candidate in candidates:
            parsed = routing.parse_stored_name(candidate, delimiter)
            if not parsed:
                continue
            code, name, _delim = parsed
            folder = registry.folder_for(code)
            if folder is not None:
                return code, name, folder
        return None

    def _route_now(self, path, code, name, folder):
        if not self._storage.file_exists(path) or not self._storage.folder_exists(folder):
            return
        sanitized = self._storage.sanitize_name(name) or name
        dst = paths.join(folder, sanitized)
        if self._storage.exists(dst):
            dst = paths.join(folder, paths.keep_both_name(
                sanitized, lambda c: self._storage.exists(paths.join(folder, c))))
        steps = [{"op": "move", "src": path, "dst": dst, "kind": "file"}]
        done = self._fileops._run_steps(steps, None)
        if done["error"]:
            self._logger.warning("Deferred routing of %s failed: %s", path, done["error"])
            return
        self._journal.record("move", "Routed {} to {}".format(paths.basename(path), dst), done["steps"],
                             extra={"undoable": True, "code": code})
        self._push({"type": "routed", "path": dst, "code": code, "original": path})

    def _run_deferred(self, finished_path):
        finished_path = paths.normalize(finished_path or "")
        with self._pending_lock:
            info = self._pending.pop(finished_path, None)
            if info is not None:
                self._save_pending()
        if info:
            self._route_now(finished_path, info["code"], info["name"], info["folder"])

    # ~~ EventHandlerPlugin

    def on_event(self, event, payload):
        payload = payload or {}
        storage = payload.get("storage") or payload.get("origin")
        if storage not in (None, self._storage.storage_id) and event not in (Events.UPLOAD,):
            return
        try:
            if event == Events.FILE_ADDED:
                entry = self._storage.entry(payload.get("path"))
                if entry:
                    self._index.add(entry)
            elif event == Events.FILE_REMOVED:
                self._index.remove(payload.get("path"))
            elif event == getattr(Events, "FILE_MOVED", "FileMoved"):
                if payload.get("source_path") and payload.get("destination_path"):
                    self._index.move(payload["source_path"], payload["destination_path"])
            elif event == Events.FOLDER_ADDED:
                path = payload.get("path")
                self._index.add({"path": path, "name": payload.get("name"), "type": "folder"})
                if not self._storage.is_folder_empty(path):
                    self._schedule_rebuild()
            elif event == Events.FOLDER_REMOVED:
                self._index.remove(payload.get("path"), recursive=True)
            elif event == getattr(Events, "FOLDER_MOVED", "FolderMoved"):
                self._schedule_rebuild()
            elif event in (Events.METADATA_ANALYSIS_FINISHED,
                           getattr(Events, "METADATA_STATISTICS_UPDATED", "MetadataStatisticsUpdated")):
                path = payload.get("path")
                entry = self._storage.entry(path) if path else None
                if entry:
                    self._index.add(entry)
            elif event == Events.UPLOAD:
                self._fallback_route(payload)
            elif event in (Events.PRINT_DONE, Events.PRINT_FAILED, Events.PRINT_CANCELLED):
                self._run_deferred(payload.get("path"))
        except Exception:
            self._logger.exception("Error handling event %s", event)

    def _on_meta_update(self, path, record):
        """A file was (re)parsed: refresh its search-index summary (totals, filters)."""
        if getattr(self, "_index", None) is None:
            return
        entry = self._storage.entry(path)
        if entry:
            entry.setdefault("additional", {})[metadata.META_KEY] = record
            self._index.update_summary(path, self._index_summary(entry))

    def _schedule_rebuild(self):
        if self._rebuild_timer:
            self._rebuild_timer.cancel()
        self._rebuild_timer = threading.Timer(2.0, self._index.rebuild)
        self._rebuild_timer.daemon = True
        self._rebuild_timer.start()


def _rewrite_request_values(request, values):
    """Replace form values of the current request (approach B).

    werkzeug caches ``form``/``args``/``values``; they are writable cached
    properties, so we put new MultiDicts in place and drop ``values`` so it is
    rebuilt. Keys present in the query string are removed there, since
    ``values`` prefers query args.
    """
    from werkzeug.datastructures import ImmutableMultiDict

    form = request.form.copy()
    for key, value in values.items():
        form.setlist(key, [value])
    request.form = ImmutableMultiDict(form)
    args = request.args.copy()
    for key in values:
        args.poplist(key)
    request.args = ImmutableMultiDict(args)
    request.__dict__.pop("values", None)


class _ZipSink(io.RawIOBase):
    def __init__(self):
        io.RawIOBase.__init__(self)
        self._buffer = bytearray()

    def writable(self):
        return True

    def write(self, data):
        self._buffer.extend(data)
        return len(data)

    def take(self):
        data = bytes(self._buffer)
        self._buffer.clear()
        return data


def _zip_stream(files, compression):
    """Stream a zip without temp files (spec 15: "download endpoint designed to stream")."""
    sink = _ZipSink()
    with zipfile.ZipFile(sink, "w", compression=compression, allowZip64=True) as archive:
        for disk, arcname in files:
            info = zipfile.ZipInfo.from_file(disk, arcname)
            info.compress_type = compression
            with io.open(disk, "rb") as src, archive.open(info, "w", force_zip64=True) as dst:
                while True:
                    chunk = src.read(256 * 1024)
                    if not chunk:
                        break
                    dst.write(chunk)
                    data = sink.take()
                    if data:
                        yield data
            data = sink.take()
            if data:
                yield data
    data = sink.take()
    if data:
        yield data


__plugin_name__ = "OctoExplorer"
__plugin_identifier__ = "octoexplorer"
__plugin_version__ = __version__
__plugin_description__ = "A fast, Windows-Explorer-style file manager that replaces the Files panel."
__plugin_author__ = "nightsprocket"
__plugin_url__ = "https://github.com/nightsprocket/OctoPrint-OctoExplorer"
__plugin_license__ = "AGPLv3"
__plugin_pythoncompat__ = ">=3.9,<4"


def __plugin_load__():
    global __plugin_implementation__
    global __plugin_hooks__
    __plugin_implementation__ = OctoExplorerPlugin()
    __plugin_hooks__ = {
        "octoprint.server.api.before_request": __plugin_implementation__.get_before_request_handlers,
        "octoprint.access.permissions": __plugin_implementation__.get_additional_permissions,
        "octoprint.plugin.softwareupdate.check_config": __plugin_implementation__.get_update_information,
    }
