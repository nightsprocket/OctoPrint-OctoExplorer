# coding=utf-8
"""Thin adapter over OctoPrint's file manager (spec 18: "thin adapter layer").

Everything the plugin does to the uploads folder goes through
:class:`StorageAdapter`. The OctoPrint implementation targets the 2.0 storage
API (``list_storage_entries``) and falls back to the 1.x ``list_files``. Tests
use an in-memory/disk fake with the same interface. Every adapter carries a
storage id (``local`` for now) so other storages can be added later.
"""
from __future__ import absolute_import, unicode_literals

import datetime
import io
import json
import logging
import os
import threading

from . import paths

_logger = logging.getLogger("octoprint.plugins.octoexplorer.storage")


def _ts(value):
    if value is None:
        return None
    if isinstance(value, datetime.datetime):
        return int(value.timestamp())
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def to_jsonable(value):
    """Convert pydantic models / datetimes into plain JSON-friendly data."""
    if hasattr(value, "model_dump"):
        value = value.model_dump()
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_jsonable(v) for v in value]
    if isinstance(value, datetime.datetime):
        return value.timestamp()
    return value


class StorageAdapter(object):
    """Interface. Paths are storage-relative (see :mod:`paths`)."""

    storage_id = "local"

    def list_folder(self, path):
        """Return entries (dicts) directly inside ``path``. See :meth:`_entry`."""
        raise NotImplementedError()

    def walk(self, path=""):
        """Yield all entries below ``path`` recursively (for the search index)."""
        raise NotImplementedError()

    def entry(self, path):
        for item in self.list_folder(paths.parent(path)):
            if item["path"] == paths.normalize(path):
                return item
        return None

    def stat(self, path):
        raise NotImplementedError()

    def file_exists(self, path):
        raise NotImplementedError()

    def folder_exists(self, path):
        raise NotImplementedError()

    def exists(self, path):
        return self.file_exists(path) or self.folder_exists(path)

    def kind(self, path):
        if self.folder_exists(path):
            return "folder"
        if self.file_exists(path):
            return "file"
        return None

    def add_folder(self, path):
        raise NotImplementedError()

    def remove_folder(self, path, recursive=True):
        raise NotImplementedError()

    def remove_file(self, path):
        raise NotImplementedError()

    def move(self, src, dst, kind):
        raise NotImplementedError()

    def copy(self, src, dst, kind):
        raise NotImplementedError()

    def add_file_from_disk(self, path, disk_path, move=True):
        raise NotImplementedError()

    def get_metadata(self, path):
        raise NotImplementedError()

    def set_meta(self, path, key, data):
        raise NotImplementedError()

    def restore_history(self, path, history):
        pass

    def path_on_disk(self, path):
        raise NotImplementedError()

    def sanitize_name(self, name):
        return name

    def disk_root(self):
        return self.path_on_disk("")

    def is_folder_empty(self, path):
        return len(self.list_folder(path)) == 0

    def thumbnail_url(self, entry):
        return None

    def download_url(self, path):
        return None

    def allowed_extensions(self):
        return None

    def ensure_folders(self, folder):
        """Create folder and any missing parents. Returns the created folders."""
        created = []
        folder = paths.normalize(folder)
        if not folder:
            return created
        chain = list(reversed(paths.ancestors(folder))) + [folder]
        for item in chain:
            if not self.folder_exists(item):
                self.add_folder(item)
                created.append(item)
        return created


class FallbackMetaStore(object):
    """Plugin metadata for files OctoPrint keeps no metadata entry for.

    OctoPrint's ``set_additional_metadata`` silently does nothing when a file
    has no entry yet, and OctoPrint 2.0.2 doesn't create entries for files that
    were copied onto the disk directly (Samba, SCP, a USB stick). Records for
    those files are kept here instead: a JSON file in the plugin's data folder,
    keyed by path. Freshness is still checked by mtime and size, so an outdated
    record is harmless. Writes are batched.
    """

    MAX_ENTRIES = 20000

    def __init__(self, path, delay=5.0):
        self._path = path
        self._delay = delay
        self._lock = threading.RLock()
        self._timer = None
        self._data = {}
        if path and os.path.isfile(path):
            try:
                with io.open(path, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    self._data = {k: v for k, v in loaded.items() if isinstance(v, dict)}
            except (OSError, ValueError):
                _logger.warning("Could not read %s, starting empty", path)

    def get(self, path):
        with self._lock:
            return self._data.get(path)

    def set(self, path, key, data):
        with self._lock:
            self._data.pop(path, None)  # re-insert: newest last, oldest dropped first
            entry = self._data.setdefault(path, {})
            entry[key] = data
            while len(self._data) > self.MAX_ENTRIES:
                self._data.pop(next(iter(self._data)))
            self._schedule()

    def move(self, src, dst):
        with self._lock:
            prefix = src + "/"
            hits = [k for k in self._data if k == src or k.startswith(prefix)]
            for k in hits:
                self._data[dst + k[len(src):]] = self._data.pop(k)
            if hits:
                self._schedule()

    def copy(self, src, dst):
        with self._lock:
            prefix = src + "/"
            hits = [k for k in self._data if k == src or k.startswith(prefix)]
            for k in hits:
                self._data[dst + k[len(src):]] = json.loads(json.dumps(self._data[k]))
            if hits:
                self._schedule()

    def remove(self, path):
        with self._lock:
            prefix = path + "/"
            hits = [k for k in self._data if k == path or k.startswith(prefix)]
            for k in hits:
                del self._data[k]
            if hits:
                self._schedule()

    def _schedule(self):
        if not self._path or self._timer is not None:
            return
        self._timer = threading.Timer(self._delay, self.flush)
        self._timer.daemon = True
        self._timer.start()

    def flush(self):
        with self._lock:
            self._timer = None
            if not self._path:
                return
            blob = json.dumps(self._data, separators=(",", ":"))
        tmp = self._path + ".tmp"
        try:
            with io.open(tmp, "w", encoding="utf-8") as f:
                f.write(blob)
            os.replace(tmp, self._path)
        except OSError:
            _logger.exception("Could not write %s", self._path)


class OctoPrintStorage(StorageAdapter):
    def __init__(self, file_manager, storage_id="local", fallback_path=None):
        self._fm = file_manager
        self.storage_id = storage_id
        self.fallback = FallbackMetaStore(fallback_path)

    def flush(self):
        self.fallback.flush()

    # ~~ listing

    def _entry(self, raw):
        """Normalize a 2.0 StorageEntry or a 1.x dict into our entry dict."""
        if hasattr(raw, "model_dump"):
            is_folder = getattr(raw, "entry_type", "") == "folder"
            entry = {
                "name": raw.name,
                "display": getattr(raw, "display", None) or raw.name,
                "path": paths.normalize(raw.path),
                "type": "folder" if is_folder else "file",
                "type_path": list(getattr(raw, "type_path", []) or []),
                "size": raw.size,
                "date": _ts(raw.date),
                "user": getattr(raw, "user", None),
            }
            if not is_folder:
                meta = getattr(raw, "metadata", None)
                meta = to_jsonable(meta) if meta is not None else {}
                entry["analysis"] = (meta or {}).get("analysis") or {}
                entry["history"] = (meta or {}).get("history") or []
                entry["additional"] = (meta or {}).get("additional") or {}
                entry["thumbnails"] = list(getattr(raw, "thumbnails", []) or [])
                self._merge_fallback(entry)
            return entry
        raw = raw or {}
        is_folder = raw.get("type") == "folder"
        entry = {
            "name": raw.get("name"),
            "display": raw.get("display") or raw.get("name"),
            "path": paths.normalize(raw.get("path")),
            "type": "folder" if is_folder else "file",
            "type_path": raw.get("typePath") or [],
            "size": raw.get("size"),
            "date": _ts(raw.get("date")),
            "user": raw.get("user"),
        }
        if not is_folder:
            entry["analysis"] = raw.get("analysis") or {}
            entry["history"] = raw.get("history") or []
            entry["additional"] = {
                k: v
                for k, v in raw.items()
                if k not in ("name", "display", "path", "type", "typePath", "size",
                             "date", "analysis", "history", "statistics", "refs")
            }
            entry["thumbnails"] = []
            self._merge_fallback(entry)
        return entry

    def _merge_fallback(self, entry):
        extra = self.fallback.get(entry["path"])
        if extra:
            merged = dict(extra)
            merged.update(entry["additional"])  # OctoPrint's own data wins
            entry["additional"] = merged

    def _list(self, path, recursive):
        path = paths.normalize(path)
        try:
            listing = self._fm.list_storage_entries(
                self.storage_id, path=path or None, recursive=recursive
            )
            return listing.get(self.storage_id, {}) or {}
        except AttributeError:
            listing = self._fm.list_files(self.storage_id, path=path or None, recursive=recursive)
            return listing.get(self.storage_id, {}) or {}

    def list_folder(self, path):
        return [self._entry(raw) for raw in self._list(path, False).values()]

    def walk(self, path=""):
        def recurse(nodes):
            for raw in nodes.values():
                yield self._entry(raw)
                children = getattr(raw, "children", None)
                if children is None and isinstance(raw, dict):
                    children = raw.get("children")
                if children:
                    for item in recurse(children):
                        yield item

        for item in recurse(self._list(path, True)):
            yield item

    def entry(self, path):
        """Full entry (with metadata) for one path, or None."""
        path = paths.normalize(path)
        try:
            raw = self._fm.get_storage_entry(self.storage_id, path)
            return self._entry(raw) if raw is not None else None
        except AttributeError:
            pass
        except Exception:
            return None
        for item in self.list_folder(paths.parent(path)):
            if item["path"] == path:
                return item
        return None

    def stat(self, path):
        path = paths.normalize(path)
        kind = self.kind(path)
        if kind is None:
            return None
        return {
            "path": path,
            "type": kind,
            "size": self._fm.get_size(self.storage_id, path),
            "date": _ts(self._fm.get_lastmodified(self.storage_id, path)),
        }

    def file_exists(self, path):
        path = paths.normalize(path)
        return bool(path) and self._fm.file_exists(self.storage_id, path)

    def folder_exists(self, path):
        path = paths.normalize(path)
        if not path:
            return True
        return self._fm.folder_exists(self.storage_id, path)

    # ~~ mutations

    def add_folder(self, path):
        return self._fm.add_folder(self.storage_id, paths.normalize(path), ignore_existing=True)

    def remove_folder(self, path, recursive=True):
        self._fm.remove_folder(self.storage_id, paths.normalize(path), recursive=recursive)
        self.fallback.remove(paths.normalize(path))

    def remove_file(self, path):
        self._fm.remove_file(self.storage_id, paths.normalize(path))
        self.fallback.remove(paths.normalize(path))

    def move(self, src, dst, kind):
        if kind == "folder":
            self._fm.move_folder(self.storage_id, src, dst)
        else:
            self._fm.move_file(self.storage_id, src, dst)
        self.fallback.move(paths.normalize(src), paths.normalize(dst))

    def copy(self, src, dst, kind):
        if kind == "folder":
            self._fm.copy_folder(self.storage_id, src, dst)
        else:
            self._fm.copy_file(self.storage_id, src, dst)
        self.fallback.copy(paths.normalize(src), paths.normalize(dst))

    def add_file_from_disk(self, path, disk_path, move=True):
        from octoprint.filemanager.util import DiskFileWrapper

        wrapper = DiskFileWrapper(paths.basename(path), disk_path, move=move)
        return self._fm.add_file(self.storage_id, paths.normalize(path), wrapper, allow_overwrite=False)

    # ~~ metadata

    def get_metadata(self, path):
        try:
            return to_jsonable(self._fm.get_metadata(self.storage_id, paths.normalize(path))) or {}
        except Exception:
            return {}

    def set_meta(self, path, key, data):
        path = paths.normalize(path)
        self._fm.set_additional_metadata(self.storage_id, path, key, data, overwrite=True)
        # OctoPrint ignores the write when the file has no metadata entry: keep it ourselves.
        stored = (self.get_metadata(path) or {}).get(key)
        if stored is None:
            self.fallback.set(path, key, data)
        elif self.fallback.get(path):
            self.fallback.remove(path)  # OctoPrint has it now

    def restore_history(self, path, history):
        for item in history or []:
            try:
                self._fm.log_print(
                    self.storage_id,
                    paths.normalize(path),
                    item.get("timestamp"),
                    item.get("printTime"),
                    bool(item.get("success")),
                    item.get("printerProfile") or "_default",
                )
            except Exception:
                _logger.debug("Could not restore history entry for %s", path, exc_info=True)

    def path_on_disk(self, path):
        return self._fm.path_on_disk(self.storage_id, paths.normalize(path))

    def sanitize_name(self, name):
        return self._fm.sanitize_name(self.storage_id, name)

    def thumbnail_url(self, entry):
        """Native OctoPrint 2.0 thumbnail URL, if the file has one."""
        if entry.get("type") != "file" or not entry.get("thumbnails"):
            return None
        from urllib.parse import quote

        return "downloads/thumbs/{}/{}?_cb={}".format(
            self.storage_id, quote(entry["path"]), entry.get("date") or 0
        )

    def download_url(self, path):
        from urllib.parse import quote

        return "downloads/files/{}/{}".format(self.storage_id, quote(paths.normalize(path)))

    def allowed_extensions(self):
        try:
            import octoprint.filemanager

            return sorted(octoprint.filemanager.get_all_extensions())
        except Exception:
            return None
