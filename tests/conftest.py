# coding=utf-8
"""Shared fixtures: a real-disk StorageAdapter so file operations, trash and
undo are exercised against actual files (no OctoPrint server needed)."""
from __future__ import absolute_import, unicode_literals

import os
import re
import shutil

import pytest

from octoprint_octoexplorer import paths
from octoprint_octoexplorer.fileops import FileOps, Guard
from octoprint_octoexplorer.journal import Journal
from octoprint_octoexplorer.routing import CodeRegistry
from octoprint_octoexplorer.storage import StorageAdapter
from octoprint_octoexplorer.trash import TrashStore

_BAD = re.compile(r'[|<>:"?*\\/\x00-\x1f]')


class DiskStorage(StorageAdapter):
    """Minimal OctoPrint-like storage on a temp folder. Metadata lives in a dict
    and follows moves/copies like OctoPrint's .metadata.json does."""

    def __init__(self, root):
        self.root = root
        self.meta = {}
        self.history = {}
        self.events = []

    def _disk(self, path):
        path = paths.normalize(path)
        return os.path.join(self.root, *path.split("/")) if path else self.root

    def _entry(self, path):
        disk = self._disk(path)
        is_folder = os.path.isdir(disk)
        st = os.stat(disk)
        entry = {"name": paths.basename(path), "display": paths.basename(path), "path": path,
                 "type": "folder" if is_folder else "file", "size": st.st_size if not is_folder else None,
                 "date": int(st.st_mtime), "user": None}
        if not is_folder:
            meta = self.meta.get(path) or {}
            entry["analysis"] = meta.get("analysis") or {}
            entry["history"] = list(self.history.get(path) or [])
            entry["additional"] = {k: v for k, v in meta.items() if k != "analysis"}
            entry["thumbnails"] = []
        return entry

    def list_folder(self, path):
        disk = self._disk(path)
        out = []
        for name in sorted(os.listdir(disk)):
            if name.startswith("."):
                continue
            out.append(self._entry(paths.join(path, name)))
        return out

    def walk(self, path=""):
        for entry in self.list_folder(path):
            yield entry
            if entry["type"] == "folder":
                for sub in self.walk(entry["path"]):
                    yield sub

    def entry(self, path):
        return self._entry(paths.normalize(path)) if self.exists(path) else None

    def stat(self, path):
        if not self.exists(path):
            return None
        e = self._entry(paths.normalize(path))
        return {"path": e["path"], "type": e["type"], "size": e["size"], "date": e["date"]}

    def file_exists(self, path):
        path = paths.normalize(path)
        return bool(path) and os.path.isfile(self._disk(path))

    def folder_exists(self, path):
        return os.path.isdir(self._disk(path))

    def add_folder(self, path):
        os.makedirs(self._disk(path), exist_ok=True)
        self.events.append(("FolderAdded", path))

    def remove_folder(self, path, recursive=True):
        if recursive:
            shutil.rmtree(self._disk(path))
        else:
            os.rmdir(self._disk(path))
        self._drop_meta(path)
        self.events.append(("FolderRemoved", path))

    def remove_file(self, path):
        os.remove(self._disk(path))
        self._drop_meta(path)
        self.events.append(("FileRemoved", path))

    def _drop_meta(self, prefix):
        for store in (self.meta, self.history):
            for key in list(store):
                if paths.is_same_or_descendant(key, prefix):
                    del store[key]

    def _move_meta(self, src, dst, copy=False):
        for store in (self.meta, self.history):
            for key in list(store):
                if paths.is_same_or_descendant(key, src):
                    new = paths.rebase(key, src, dst)
                    store[new] = store[key] if copy else store.pop(key)

    def move(self, src, dst, kind):
        if self.exists(dst):
            raise RuntimeError("exists: " + dst)
        shutil.move(self._disk(src), self._disk(dst))
        self._move_meta(src, dst)
        self.events.append(("FolderMoved" if kind == "folder" else "FileMoved", src, dst))

    def copy(self, src, dst, kind):
        if self.exists(dst):
            raise RuntimeError("exists: " + dst)
        if kind == "folder":
            shutil.copytree(self._disk(src), self._disk(dst))
        else:
            shutil.copy2(self._disk(src), self._disk(dst))
        self._move_meta(src, dst, copy=True)

    def add_file_from_disk(self, path, disk_path, move=True):
        if self.exists(path):
            raise RuntimeError("exists: " + path)
        (shutil.move if move else shutil.copy2)(disk_path, self._disk(path))
        self.events.append(("FileAdded", path))
        return path

    def get_metadata(self, path):
        meta = dict(self.meta.get(paths.normalize(path)) or {})
        if self.history.get(paths.normalize(path)):
            meta["history"] = list(self.history[paths.normalize(path)])
        return meta

    def set_meta(self, path, key, data):
        self.meta.setdefault(paths.normalize(path), {})[key] = data

    def restore_history(self, path, history):
        self.history.setdefault(paths.normalize(path), []).extend(history or [])

    def path_on_disk(self, path):
        return self._disk(path)

    def sanitize_name(self, name):
        cleaned = _BAD.sub("", name or "").strip()
        if not cleaned or cleaned in (".", ".."):
            raise ValueError("invalid name")
        return cleaned

    # helpers for tests
    def write(self, path, content="G1 X0\n"):
        disk = self._disk(path)
        os.makedirs(os.path.dirname(disk), exist_ok=True)
        with open(disk, "w") as f:
            f.write(content)
        return path

    def read(self, path):
        with open(self._disk(path)) as f:
            return f.read()


class Env(object):
    def __init__(self, tmp_path):
        self.uploads = str(tmp_path / "uploads")
        self.data = str(tmp_path / "data")
        os.makedirs(self.uploads)
        os.makedirs(self.data)
        self.storage = DiskStorage(self.uploads)
        self.now = [1_700_000_000.0]
        self.trash = TrashStore(os.path.join(self.data, "trash"), self.storage, clock=lambda: self.now[0])
        self.journal = Journal(os.path.join(self.data, "journal.jsonl"))
        self.active = [None]
        self.selected = [None]
        self.reselected = []
        self.guard = Guard(lambda: self.active[0])
        self.code_list = []

        def codes():
            return CodeRegistry(self.code_list)

        def save_codes(registry):
            self.code_list[:] = registry.to_list()

        def reselect(path):
            self.selected[0] = path
            self.reselected.append(path)

        self.ops = FileOps(self.storage, self.trash, self.journal, self.guard, codes=codes,
                           save_codes=save_codes, selected_path_fn=lambda: self.selected[0],
                           reselect_fn=reselect)


@pytest.fixture
def env(tmp_path):
    return Env(tmp_path)


FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


@pytest.fixture
def fixture_path():
    return lambda name: os.path.join(FIXTURES, name)
