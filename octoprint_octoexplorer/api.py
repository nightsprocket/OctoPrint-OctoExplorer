# coding=utf-8
"""SimpleApiPlugin commands (spec 13.3). Mixed into the plugin class.

All commands are permission-checked and every path is validated server-side.
"""
from __future__ import absolute_import, unicode_literals

import logging
import time
import uuid
from urllib.parse import quote

from . import metadata, paths, routing
from .fileops import OperationError
from .trash import TrashError

_logger = logging.getLogger("octoprint.plugins.octoexplorer.api")

COMMANDS = {
    "list": ["path"],
    "plan": ["op", "items"],
    "execute": ["op", "items"],
    "undo": ["op_id"],
    "rename": ["path", "name"],
    "mkdir": ["path", "name"],
    "mkdirs": ["folders"],
    "trash_list": [],
    "trash_restore": ["ids"],
    "trash_delete": ["ids"],
    "trash_empty": [],
    "meta": ["paths"],
    "properties": ["path"],
    "search": [],
    "aggregate": ["paths"],
    "scan": [],  # no action = status only
    "validate_codes": [],
    "set_code": ["path"],
    "user_get": [],
    "user_set": ["data"],
    "journal": [],
    "zip_prepare": ["paths"],
}


def _perm(name):
    from octoprint.access.permissions import Permissions

    return getattr(Permissions, name, None)


class ApiError(Exception):
    def __init__(self, message, status=400, code="error"):
        Exception.__init__(self, message)
        self.status = status
        self.code = code


class ApiMixin(object):
    # ~~ SimpleApiPlugin

    def get_api_commands(self):
        return COMMANDS

    def is_api_protected(self):
        return True

    def is_api_adminonly(self):
        return False

    def on_api_get(self, request):
        from flask import jsonify

        self._require("FILES_LIST")
        return jsonify(self._state())

    def on_api_command(self, command, data):
        from flask import jsonify, make_response

        handler = getattr(self, "_cmd_" + command, None)
        if handler is None:
            return make_response(jsonify(error="unknown command"), 400)
        try:
            result = handler(data or {})
            return jsonify(result if result is not None else {})
        except ApiError as exc:
            return make_response(jsonify(error=str(exc), code=exc.code), exc.status)
        except OperationError as exc:
            status = {"not_found": 404, "blocked": 409, "exists": 409, "bad_request": 400}.get(exc.code, 400)
            return make_response(jsonify(error=str(exc), code=exc.code), status)
        except (paths.PathError, TrashError, ValueError) as exc:
            return make_response(jsonify(error=str(exc), code="invalid"), 400)
        except Exception as exc:
            self._logger.exception("API command %s failed", command)
            return make_response(jsonify(error=str(exc) or "internal error", code="internal"), 500)

    # ~~ helpers

    def _require(self, *names):
        for name in names:
            perm = _perm(name) if not name.startswith("PLUGIN_") else self._plugin_perm(name)
            if perm is not None and not perm.can():
                raise ApiError("insufficient permissions ({})".format(name), 403, "forbidden")

    def _plugin_perm(self, name):
        from octoprint.access.permissions import Permissions

        return getattr(Permissions, name, None)

    def _can(self, name):
        perm = _perm(name) if not name.startswith("PLUGIN_") else self._plugin_perm(name)
        try:
            return perm is None or bool(perm.can())
        except Exception:
            return False

    def _user(self):
        try:
            from flask_login import current_user

            if current_user and not current_user.is_anonymous:
                return current_user.get_name()
        except Exception:
            pass
        return None

    def _items_arg(self, data):
        items = data.get("items") or []
        if not isinstance(items, list) or len(items) > 5000:
            raise ApiError("items must be a list (max 5000)")
        return items

    # ~~ presentation

    def _present(self, entry, codes_by_path=None, active=None, pending=None):
        codes_by_path = codes_by_path if codes_by_path is not None else self._codes().codes_by_path()
        out = {
            "name": entry["name"],
            "display": entry.get("display") or entry["name"],
            "path": entry["path"],
            "type": entry["type"],
            "size": entry.get("size"),
            "date": entry.get("date"),
        }
        if entry["type"] == "folder":
            code = codes_by_path.get(entry["path"])
            if code:
                out["code"] = code
            if active and paths.is_descendant(active, entry["path"]):
                out["contains_active"] = True
            return out
        out["ext"] = paths.split_ext(entry["name"])[1].lower()
        record = (entry.get("additional") or {}).get(metadata.META_KEY)
        fresh = metadata.MetadataService.is_fresh(record, entry.get("date"), entry.get("size"))
        out.update(self._summary(record if fresh else None, entry.get("analysis")))
        if metadata.parser_for(entry["name"]) is not None and not fresh:
            out["needs_meta"] = True
        prints = metadata.history_summary(entry.get("history"))
        if prints:
            out["prints"] = prints
        thumb = self._storage.thumbnail_url(entry)
        if not thumb and fresh and record and record.get("thumbnails"):
            thumb = "plugin/octoexplorer/thumb?path={}&v={}".format(quote(entry["path"]), entry.get("date") or 0)
        if thumb:
            out["thumb"] = thumb
        out["download"] = self._storage.download_url(entry["path"])
        if active and entry["path"] == active:
            out["active"] = True
        if pending and entry["path"] in pending:
            out["pending_route"] = pending[entry["path"]]
        if entry.get("user"):
            out["user"] = entry["user"]
        return out

    def _summary(self, record, analysis):
        cfg = self._settings.get(["metadata"]) or {}
        return metadata.summarize(record, analysis, metadata.CostProvider(cfg), cfg.get("time_source_order"))

    def _index_summary(self, entry):
        record = (entry.get("additional") or {}).get(metadata.META_KEY)
        fresh = metadata.MetadataService.is_fresh(record, entry.get("date"), entry.get("size"))
        summary = self._summary(record if fresh else None, entry.get("analysis"))
        result = {k: summary.get(k) for k in ("time", "filament_g", "filament_mm", "cost") if summary.get(k) is not None}
        prints = metadata.history_summary(entry.get("history"))
        if prints:
            result["prints"] = prints
        return result

    # ~~ commands

    def _cmd_list(self, data):
        self._require("FILES_LIST")
        folder = paths.normalize(data.get("path"))
        if not self._storage.folder_exists(folder):
            raise ApiError("folder does not exist", 404, "not_found")
        entries = self._storage.list_folder(folder)
        codes = self._codes().codes_by_path()
        active = self._guard.active()
        pending = self._pending_routes()
        return {
            "path": folder,
            "code": codes.get(folder),
            "entries": [self._present(e, codes, active, pending) for e in entries],
            "active": active,
        }

    def _check_op_perms(self, op):
        if op == "copy":
            self._require("FILES_UPLOAD")
        elif op in ("move", "rename"):
            self._require("FILES_UPLOAD", "FILES_DELETE")
        elif op in ("trash", "delete"):
            self._require("FILES_DELETE")
        elif op == "upload":
            self._require("FILES_UPLOAD")
        else:
            self._require("FILES_LIST")

    def _cmd_plan(self, data):
        self._require("FILES_LIST")
        return self._fileops.plan(data.get("op"), self._items_arg(data), data.get("target"), data.get("new_name"))

    def _cmd_execute(self, data):
        op = data.get("op")
        self._check_op_perms(op)
        decisions = data.get("decisions") or {}
        if op == "upload":
            # only "replace" for uploads needs work here: the old file goes to the trash
            self._require("FILES_DELETE")
        result = self._fileops.execute(op, self._items_arg(data), data.get("target"), decisions,
                                       user=self._user(), new_name=data.get("new_name"))
        self._after_change(result)
        return result

    def _cmd_undo(self, data):
        self._require("FILES_UPLOAD", "FILES_DELETE")
        result = self._fileops.undo(data.get("op_id"), user=self._user())
        self._after_change(result)
        return result

    def _cmd_rename(self, data):
        decision = data.get("decision") or "skip"
        self._check_op_perms("rename")
        result = self._fileops.execute("rename", [data.get("path")], None, {"default": decision},
                                       user=self._user(), new_name=data.get("name"))
        self._after_change(result)
        return result

    def _cmd_mkdir(self, data):
        self._require("FILES_UPLOAD")
        return self._fileops.mkdir(data.get("path"), data.get("name"), user=self._user())

    def _cmd_mkdirs(self, data):
        self._require("FILES_UPLOAD")
        folders = data.get("folders") or []
        if not isinstance(folders, list) or len(folders) > 5000:
            raise ApiError("folders must be a list")
        return {"created": self._fileops.mkdirs(folders)}

    def _cmd_trash_list(self, data):
        self._require("FILES_LIST")
        retention = self._settings.get_int(["trash", "retention_days"])
        now = time.time()
        items = [self._trash.public(i, retention, now) for i in self._trash.list()]
        return {"items": items, "summary": self._trash_summary()}

    def _cmd_trash_restore(self, data):
        self._require("FILES_UPLOAD")
        target = data.get("target")
        if target is not None:
            target = paths.normalize(target)
            if not self._storage.folder_exists(target):
                raise ApiError("target folder does not exist", 404, "not_found")
        result = self._fileops.restore_from_trash(data.get("ids") or [], target, user=self._user())
        self._after_change(result)
        return result

    def _cmd_trash_delete(self, data):
        self._require("FILES_DELETE")
        for item_id in data.get("ids") or []:
            self._trash.delete(item_id)
        self._push({"type": "trash_changed", "summary": self._trash_summary()})
        return {"summary": self._trash_summary()}

    def _cmd_trash_empty(self, data):
        self._require("FILES_DELETE")
        removed = self._trash.empty()
        self._push({"type": "trash_changed", "summary": self._trash_summary()})
        return {"removed": removed, "summary": self._trash_summary()}

    def _cmd_meta(self, data):
        self._require("FILES_LIST")
        wanted = [paths.normalize(p) for p in (data.get("paths") or [])]
        limit = 10 if self._is_busy() else 60
        out = {}
        codes = self._codes().codes_by_path()
        active = self._guard.active()
        pending = self._pending_routes()
        for path in wanted[:limit]:
            entry = self._storage.entry(path)
            if not entry or entry["type"] != "file":
                continue
            record = (entry.get("additional") or {}).get(metadata.META_KEY)
            fresh = self._meta.ensure(path, entry.get("date"), entry.get("size"), record)
            if fresh is not None:
                entry.setdefault("additional", {})[metadata.META_KEY] = fresh
            out[path] = self._present(entry, codes, active, pending)
            out[path].pop("needs_meta", None)
        return {"entries": out, "remaining": max(0, len(wanted) - limit)}

    def _cmd_properties(self, data):
        self._require("FILES_LIST")
        path = paths.normalize(data.get("path"))
        entry = self._storage.entry(path) if path else {"name": "", "path": "", "type": "folder"}
        if entry is None:
            raise ApiError("does not exist", 404, "not_found")
        out = self._present(entry)
        if entry["type"] == "file":
            record = (entry.get("additional") or {}).get(metadata.META_KEY)
            record = self._meta.ensure(path, entry.get("date"), entry.get("size"), record) or {}
            out.update(self._summary(record, entry.get("analysis")))
            out["slicer"] = record.get("slicer")
            out["history"] = sorted(entry.get("history") or [], key=lambda h: h.get("timestamp") or 0,
                                    reverse=True)[:25]
            out["analysis"] = entry.get("analysis") or {}
        else:
            out["totals"] = self._aggregate(path)
            out["code"] = self._codes().code_for(path)
        return out

    def _cmd_search(self, data):
        self._require("FILES_LIST")
        if self._index is None:
            return {"results": [], "total": 0, "ready": False}
        if not self._index.ensure(block=False):
            return {"results": [], "total": 0, "ready": False}
        limit = min(int(data.get("limit") or 200), 1000)
        result = self._index.search(data.get("query") or "", data.get("filters") or {}, limit)
        active = self._guard.active()
        for item in result["results"]:
            if active and item["path"] == active:
                item["active"] = True
            if item["type"] == "file":
                item["download"] = self._storage.download_url(item["path"])
        return result

    def _aggregate(self, folder):
        if self._index is None:
            return None
        self._index.ensure(block=True)
        return self._index.aggregate(folder)

    def _cmd_aggregate(self, data):
        self._require("FILES_LIST")
        out = {}
        for folder in (data.get("paths") or [])[:50]:
            folder = paths.normalize(folder)
            out[folder] = self._aggregate(folder)
        return {"totals": out}

    def _cmd_scan(self, data):
        action = data.get("action")
        if action in ("start", "stop"):
            self._require("PLUGIN_OCTOEXPLORER_MANAGE")
        if action == "start":
            self._scanner.start()
        elif action == "stop":
            self._scanner.stop()
        return {"state": self._scanner.state}

    def _cmd_validate_codes(self, data):
        self._require("FILES_LIST")
        problems = self._codes().validate(self._storage.folder_exists)
        return {"codes": self._codes().to_list(), "problems": problems}

    def _cmd_set_code(self, data):
        self._require("PLUGIN_OCTOEXPLORER_MANAGE")
        folder = paths.normalize(data.get("path"))
        if not folder or not self._storage.folder_exists(folder):
            raise ApiError("folder does not exist", 404, "not_found")
        registry = self._codes()
        ok, conflict = registry.assign(data.get("code"), folder, steal=bool(data.get("steal")))
        if not ok:
            return {"ok": False, "conflict": conflict, "code": data.get("code")}
        self._save_codes(registry)
        self._push({"type": "codes_changed", "codes": registry.to_list()})
        return {"ok": True, "codes": registry.to_list()}

    def _cmd_user_get(self, data):
        return self._users.get(self._user())

    def _cmd_user_set(self, data):
        patch = data.get("data")
        if not isinstance(patch, dict):
            raise ApiError("data must be an object")
        return self._users.update(self._user(), patch)

    def _cmd_journal(self, data):
        self._require("FILES_LIST")
        limit = min(int(data.get("limit") or 50), 200)
        ops = self._journal.recent(limit)
        for op in ops:
            op.pop("steps", None)
        return {"ops": ops}

    def _cmd_zip_prepare(self, data):
        self._require("FILES_DOWNLOAD")
        wanted = [paths.normalize(p) for p in data.get("paths") or [] if p]
        if not wanted:
            raise ApiError("nothing to download")
        for path in wanted:
            if not self._storage.exists(path):
                raise ApiError("does not exist: " + path, 404, "not_found")
        now = time.time()
        self._zip_tokens = {k: v for k, v in self._zip_tokens.items() if v["expires"] > now}
        token = uuid.uuid4().hex
        self._zip_tokens[token] = {"paths": wanted, "user": self._user(), "expires": now + 120}
        return {"url": "plugin/octoexplorer/zip/" + token}

    # ~~ shared

    def _trash_summary(self):
        summary = self._trash.summary()
        summary["max_bytes"] = self._settings.get_int(["trash", "max_size_mb"]) * 1024 * 1024
        summary["retention_days"] = self._settings.get_int(["trash", "retention_days"])
        return summary

    def _after_change(self, result):
        self._push({"type": "changed", "label": (result or {}).get("label"),
                    "trash": self._trash_summary()})

    def _state(self):
        settings = self._settings.get([], merged=True) or {}
        routing_cfg = settings.get("project_routing") or {}
        return {
            "version": self._plugin_version,
            "schema_version": 1,
            "storage": self._storage.storage_id,
            "settings": {
                "trash": settings.get("trash"),
                "metadata": settings.get("metadata"),
                "transfers": settings.get("transfers"),
                "safety": settings.get("safety"),
                "conflict": settings.get("conflict"),
                "dnd": settings.get("dnd"),
                "ui": settings.get("ui"),
                "project_routing": {k: v for k, v in routing_cfg.items() if k != "codes"},
            },
            "codes": self._codes().to_list(),
            "trash": self._trash_summary(),
            "active": self._guard.active(),
            "extensions": self._storage.allowed_extensions(),
            "slicers": self._slicers(),
            "disk": self._disk_status(),
            "scan": self._scanner.state if self._scanner else None,
            "permissions": {
                "list": self._can("FILES_LIST"),
                "upload": self._can("FILES_UPLOAD"),
                "download": self._can("FILES_DOWNLOAD"),
                "delete": self._can("FILES_DELETE"),
                "select": self._can("FILES_SELECT"),
                "print": self._can("PRINT"),
                "slice": self._can("SLICE"),
                "manage": self._can("PLUGIN_OCTOEXPLORER_MANAGE"),
            },
            "user": self._users.get(self._user()),
            "delimiter_note": routing.DEFAULT_DELIMITER,
        }
