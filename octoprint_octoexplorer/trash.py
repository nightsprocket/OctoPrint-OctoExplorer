# coding=utf-8
"""Trash store (spec 8.2).

Layout in the plugin data folder (hidden from OctoPrint's file list and from
OctoApp, since it is outside the uploads folder)::

    trash/<id>/item.json      original path, kind, size, deleted_at, user, metadata snapshot
    trash/<id>/payload/<name> the file, or the folder tree

Moving an item in is "hardlink, then let OctoPrint's file manager remove the
original" (zero copy on the same filesystem, falls back to copying), so
OctoPrint fires its normal events and cleans its own metadata. Restoring goes
back through the file manager (``add_file`` / ``add_folder``) and replays the
metadata snapshot.
"""
from __future__ import absolute_import, unicode_literals

import io
import json
import logging
import math
import os
import re
import shutil
import threading
import time
import uuid

from . import paths

_logger = logging.getLogger("octoprint.plugins.octoexplorer.trash")
_ID_RE = re.compile(r"^[0-9a-f]{32}$")
RESTORE_META_KEYS_SKIP = ("analysis", "history", "statistics", "display", "hash", "date", "size")


class TrashError(Exception):
    pass


def _link_or_copy(src, dst):
    try:
        os.link(src, dst)
    except (OSError, AttributeError, NotImplementedError):
        shutil.copy2(src, dst)


def _tree_size(path):
    if os.path.isfile(path):
        return os.path.getsize(path)
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def _visible(name):
    return not name.startswith(".")


class TrashStore(object):
    def __init__(self, folder, storage, clock=time.time):
        self._folder = folder
        self._storage = storage
        self._clock = clock
        self._lock = threading.RLock()
        if not os.path.isdir(folder):
            os.makedirs(folder)

    # ~~ helpers

    def _item_dir(self, item_id):
        if not _ID_RE.match(item_id or ""):
            raise TrashError("invalid trash id")
        full = os.path.realpath(os.path.join(self._folder, item_id))
        root = os.path.realpath(self._folder)
        if not full.startswith(root + os.sep):
            raise TrashError("trash path escapes its root")
        return full

    def _read(self, item_id):
        with io.open(os.path.join(self._item_dir(item_id), "item.json"), "r", encoding="utf-8") as f:
            return json.load(f)

    def _write(self, item):
        target = os.path.join(self._item_dir(item["id"]), "item.json")
        tmp = target + ".tmp"
        with io.open(tmp, "w", encoding="utf-8") as f:
            json.dump(item, f)
        os.replace(tmp, target)

    @staticmethod
    def public(item, retention_days=None, now=None):
        out = {k: v for k, v in item.items() if k not in ("meta", "file_meta")}
        if retention_days:
            now = now or time.time()
            remaining = retention_days * 86400 - (now - item["deleted_at"])
            out["days_left"] = max(0, int(math.ceil(remaining / 86400.0)))
        return out

    # ~~ API

    def put(self, path, kind, user=None):
        """Move a file or folder from storage into the trash. Returns the item."""
        path = paths.normalize(path)
        if not path:
            raise TrashError("cannot trash the root folder")
        disk = self._storage.path_on_disk(path)
        if not disk or not os.path.exists(disk):
            raise TrashError("source does not exist: " + path)
        item_id = uuid.uuid4().hex
        with self._lock:
            item_dir = self._item_dir(item_id)
            payload = os.path.join(item_dir, "payload")
            os.makedirs(payload)
            name = paths.basename(path)
            item = {
                "id": item_id,
                "name": name,
                "type": kind,
                "original_path": path,
                "deleted_at": self._clock(),
                "user": user,
                "size": 0,
                "count": 1,
            }
            try:
                if kind == "folder":
                    item["file_meta"] = {}
                    count = 0
                    target_root = os.path.join(payload, name)
                    for root, dirs, files in os.walk(disk):
                        dirs[:] = [d for d in dirs if _visible(d)]
                        rel = os.path.relpath(root, disk)
                        rel = "" if rel == "." else rel.replace(os.sep, "/")
                        os.makedirs(os.path.join(target_root, *rel.split("/")) if rel else target_root,
                                    exist_ok=True)
                        for fname in files:
                            if not _visible(fname):
                                continue
                            rel_file = paths.join(rel, fname)
                            _link_or_copy(os.path.join(root, fname),
                                          os.path.join(target_root, *rel_file.split("/")))
                            item["file_meta"][rel_file] = self._storage.get_metadata(paths.join(path, rel_file))
                            count += 1
                    item["count"] = count
                    item["size"] = _tree_size(target_root)
                else:
                    item["meta"] = self._storage.get_metadata(path)
                    _link_or_copy(disk, os.path.join(payload, name))
                    item["size"] = os.path.getsize(os.path.join(payload, name))
                self._write(item)
                if kind == "folder":
                    self._storage.remove_folder(path, recursive=True)
                else:
                    self._storage.remove_file(path)
            except Exception:
                shutil.rmtree(item_dir, ignore_errors=True)
                raise
        return item

    def get(self, item_id):
        return self._read(item_id)

    def list(self):
        items = []
        with self._lock:
            for name in os.listdir(self._folder):
                if not _ID_RE.match(name):
                    continue
                try:
                    items.append(self._read(name))
                except Exception:
                    _logger.warning("Ignoring unreadable trash item %s", name)
        items.sort(key=lambda i: i.get("deleted_at", 0), reverse=True)
        return items

    def summary(self):
        items = self.list()
        return {"count": len(items), "size": sum(i.get("size", 0) for i in items)}

    def restore(self, item_id, target_path=None, conflict="keep_both"):
        """Put a trashed item back. Returns the final storage path.

        ``target_path`` defaults to the original path; missing parent folders are
        recreated. On a name clash ``keep_both`` picks "name (2)", ``replace`` is
        handled by the caller (trash the existing entry first).
        """
        with self._lock:
            item = self._read(item_id)
            target = paths.normalize(target_path or item["original_path"])
            folder = paths.parent(target)
            name = paths.basename(target)
            self._storage.ensure_folders(folder)
            if self._storage.exists(target):
                if conflict == "fail":
                    raise TrashError("target exists: " + target)
                name = paths.keep_both_name(
                    name,
                    lambda c: self._storage.exists(paths.join(folder, c)),
                    is_folder=item["type"] == "folder",
                )
                target = paths.join(folder, name)
            payload = os.path.join(self._item_dir(item_id), "payload", item["name"])
            if item["type"] == "folder":
                self._restore_folder(payload, target, item.get("file_meta") or {})
            else:
                self._storage.add_file_from_disk(target, payload, move=True)
                self._apply_meta(target, item.get("meta") or {})
            shutil.rmtree(self._item_dir(item_id), ignore_errors=True)
            return target

    def _restore_folder(self, payload, target, file_meta):
        self._storage.add_folder(target)
        for root, dirs, files in os.walk(payload):
            rel = os.path.relpath(root, payload)
            rel = "" if rel == "." else rel.replace(os.sep, "/")
            for d in sorted(dirs):
                self._storage.add_folder(paths.join(target, rel, d))
            for fname in sorted(files):
                rel_file = paths.join(rel, fname)
                dst = paths.join(target, rel_file)
                self._storage.add_file_from_disk(dst, os.path.join(root, fname), move=True)
                self._apply_meta(dst, file_meta.get(rel_file) or {})

    def _apply_meta(self, path, meta):
        if not meta:
            return
        try:
            self._storage.restore_history(path, meta.get("history") or [])
        except Exception:
            _logger.debug("history restore failed for %s", path, exc_info=True)
        additional = meta.get("additional")
        if not isinstance(additional, dict):
            additional = {k: v for k, v in meta.items() if k not in RESTORE_META_KEYS_SKIP}
        for key, value in additional.items():
            try:
                self._storage.set_meta(path, key, value)
            except Exception:
                _logger.debug("metadata key %s restore failed for %s", key, path, exc_info=True)

    def delete(self, item_id):
        with self._lock:
            shutil.rmtree(self._item_dir(item_id), ignore_errors=True)

    def empty(self):
        removed = 0
        for item in self.list():
            self.delete(item["id"])
            removed += 1
        return removed

    def sweep(self, retention_days, max_bytes):
        """Remove expired items, then evict the oldest until under max_bytes."""
        now = self._clock()
        expired = []
        evicted = []
        items = self.list()
        keep = []
        for item in items:
            if retention_days and now - item.get("deleted_at", now) > retention_days * 86400:
                self.delete(item["id"])
                expired.append(item)
            else:
                keep.append(item)
        if max_bytes:
            total = sum(i.get("size", 0) for i in keep)
            for item in sorted(keep, key=lambda i: i.get("deleted_at", 0)):
                if total <= max_bytes:
                    break
                self.delete(item["id"])
                total -= item.get("size", 0)
                evicted.append(item)
        return {"expired": expired, "evicted": evicted}

    def would_exceed(self, extra_bytes, max_bytes):
        if not max_bytes:
            return False
        return self.summary()["size"] + extra_bytes > max_bytes
