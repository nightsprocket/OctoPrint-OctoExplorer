# coding=utf-8
"""Per-user data (spec 13.5): enabled flag, layouts, favorites, recents, view prefs.

Stored as one JSON file per user in the plugin data folder, behind the plugin
API, so it follows the user across browsers. Schema-versioned with
migrations. The browser keeps a localStorage copy only for instant first paint.
"""
from __future__ import absolute_import, unicode_literals

import hashlib
import io
import json
import os
import re
import threading

SCHEMA_VERSION = 1
MAX_BYTES = 512 * 1024

ALLOWED_KEYS = (
    "enabled",
    "layout",
    "layouts",
    "favorites",
    "recent_folders",
    "recent_files",
    "view",
    "columns",
    "sort",
    "density",
    "preview",
    "tree",
    "shortcut_overrides",
    "thumb_size",
    "folders_first",
    "dock_height",
    "thumb_help_slicer",
)


def defaults():
    return {
        "schema_version": SCHEMA_VERSION,
        "enabled": True,
        "layout": None,
        "layouts": {},
        "favorites": [],
        "recent_folders": [],
        "recent_files": [],
        "view": "details",
        "columns": None,
        "sort": None,
        "density": "compact",
        "preview": {"visible": False, "width": 300},
        "tree": {"visible": True, "width": 220},
        "shortcut_overrides": {},
        "thumb_size": 120,
        "folders_first": True,
        "dock_height": 0,  # 0 = stylesheet default
        "thumb_help_slicer": "prusa",
    }


def migrate(data):
    """Bring stored data up to SCHEMA_VERSION. Add steps here as the schema grows."""
    data = dict(data or {})
    version = data.get("schema_version") or 0
    if version < 1:
        base = defaults()
        base.update({k: v for k, v in data.items() if k in ALLOWED_KEYS})
        data = base
    data["schema_version"] = SCHEMA_VERSION
    return data


class UserStore(object):
    def __init__(self, folder):
        self._folder = folder
        self._lock = threading.Lock()
        if not os.path.isdir(folder):
            os.makedirs(folder)

    def _file(self, username):
        username = username or "_anonymous"
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", username)[:40].lstrip(".") or "user"
        digest = hashlib.sha1(username.encode("utf-8")).hexdigest()[:8]
        return os.path.join(self._folder, "{}-{}.json".format(safe, digest))

    def get(self, username):
        path = self._file(username)
        data = None
        if os.path.isfile(path):
            try:
                with io.open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, ValueError):
                data = None
        if data is None:
            return defaults()
        merged = defaults()
        merged.update(migrate(data))
        return merged

    def update(self, username, patch):
        """Shallow-merge allowed keys into the user's data and persist it."""
        with self._lock:
            data = self.get(username)
            for key, value in (patch or {}).items():
                if key in ALLOWED_KEYS:
                    data[key] = value
            blob = json.dumps(data)
            if len(blob) > MAX_BYTES:
                raise ValueError("user data too large")
            path = self._file(username)
            tmp = path + ".tmp"
            with io.open(tmp, "w", encoding="utf-8") as f:
                f.write(blob)
            os.replace(tmp, path)
            return data
