# coding=utf-8
"""In-memory search index (spec 11).

Built from one recursive listing in a background thread, updated
incrementally from file events, never persisted (SD card wear). Entries carry
a small summary (time, filament, cost, prints) so filters and folder totals
need no disk access.
"""
from __future__ import absolute_import, unicode_literals

import logging
import threading
import time

from . import paths

_logger = logging.getLogger("octoprint.plugins.octoexplorer.search")


def fuzzy_score(query, text):
    """Score a subsequence match of query in text (both lower case).

    Returns None if not all characters appear in order. Contiguous runs, word
    starts and an early first match score higher.
    """
    if not query:
        return 0
    idx = text.find(query)
    if idx >= 0:
        bonus = 30 if idx == 0 or not text[idx - 1].isalnum() else 10
        return 1000 - idx + bonus + len(query) * 4
    score = 0
    pos = 0
    prev = -2
    first = None
    for char in query:
        found = text.find(char, pos)
        if found < 0:
            return None
        if first is None:
            first = found
        if found == prev + 1:
            score += 8
        if found == 0 or not text[found - 1].isalnum():
            score += 6
        score += 1
        prev = found
        pos = found + 1
    return score - (first or 0) * 0.5


class SearchIndex(object):
    def __init__(self, walk, summarize=None, codes=None):
        """walk() yields entries; summarize(entry) returns a summary dict."""
        self._walk = walk
        self._summarize = summarize
        self._codes = codes  # callable -> {path: code}
        self._entries = {}
        self._lock = threading.RLock()
        self._ready = False
        self._stale = True
        self._building = False
        self.built_at = None

    # ~~ building

    def ensure(self, block=True, timeout=30):
        if self._ready and not self._stale:
            return True
        if block:
            self.rebuild()
            return True
        self.rebuild_async()
        return self._ready

    def rebuild_async(self):
        if self._building:
            return
        thread = threading.Thread(target=self.rebuild, name="octoexplorer-index")
        thread.daemon = True
        thread.start()

    def rebuild(self):
        with self._lock:
            if self._building:
                return
            self._building = True
        try:
            started = time.time()
            entries = {}
            for raw in self._walk():
                entry = self._make(raw)
                entries[entry["path"]] = entry
            with self._lock:
                self._entries = entries
                self._ready = True
                self._stale = False
                self.built_at = time.time()
            _logger.info("Search index built: %d entries in %.2fs", len(entries), time.time() - started)
        except Exception:
            _logger.exception("Could not build the search index")
        finally:
            self._building = False

    def mark_stale(self):
        self._stale = True

    def _make(self, raw):
        path = paths.normalize(raw.get("path"))
        name = raw.get("name") or paths.basename(path)
        entry = {
            "path": path,
            "name": name,
            "lname": name.lower(),
            "lpath": path.lower(),
            "type": raw.get("type"),
            "size": raw.get("size"),
            "date": raw.get("date"),
            "folder": paths.parent(path),
            "ext": paths.split_ext(name)[1].lower() if raw.get("type") == "file" else "",
        }
        if self._summarize and raw.get("type") == "file":
            try:
                entry.update(self._summarize(raw) or {})
            except Exception:
                _logger.debug("summary failed for %s", path, exc_info=True)
        return entry

    # ~~ incremental updates

    def add(self, raw):
        if not self._ready:
            return
        entry = self._make(raw)
        with self._lock:
            self._entries[entry["path"]] = entry

    def remove(self, path, recursive=False):
        if not self._ready:
            return
        path = paths.normalize(path)
        with self._lock:
            self._entries.pop(path, None)
            if recursive:
                for key in [k for k in self._entries if paths.is_descendant(k, path)]:
                    del self._entries[key]

    def move(self, src, dst):
        if not self._ready:
            return
        with self._lock:
            moved = {}
            for key, entry in list(self._entries.items()):
                if paths.is_same_or_descendant(key, src):
                    del self._entries[key]
                    new_path = paths.rebase(key, src, dst)
                    entry = dict(entry, path=new_path, lpath=new_path.lower(),
                                 folder=paths.parent(new_path), name=paths.basename(new_path),
                                 lname=paths.basename(new_path).lower())
                    moved[new_path] = entry
            self._entries.update(moved)

    def update_summary(self, path, summary):
        with self._lock:
            entry = self._entries.get(paths.normalize(path))
            if entry is not None:
                entry.update(summary or {})

    # ~~ queries

    def entries(self):
        with self._lock:
            return list(self._entries.values())

    def search(self, query="", filters=None, limit=200):
        filters = filters or {}
        query = (query or "").strip().lower()
        tokens = [t for t in query.split() if t]
        scope = filters.get("scope")
        scope = paths.normalize(scope) if scope else None
        codes = self._codes() if self._codes else {}
        code_filter = (filters.get("code") or "").strip().lower()
        code_root = None
        if code_filter:
            for folder, code in codes.items():
                if code.lower() == code_filter:
                    code_root = folder
            if code_root is None:
                return {"results": [], "total": 0, "ready": self._ready}

        results = []
        for entry in self.entries():
            if scope is not None and not paths.is_descendant(entry["path"], scope):
                continue
            if code_root is not None and not paths.is_same_or_descendant(entry["path"], code_root):
                continue
            if not self._passes(entry, filters):
                continue
            score = 0
            ok = True
            for token in tokens:
                s = fuzzy_score(token, entry["lname"])
                if s is None:
                    s = fuzzy_score(token, entry["lpath"])
                    if s is None:
                        # project code of the folder (or an ancestor) also matches
                        code = codes.get(entry["path"]) if entry["type"] == "folder" else None
                        if code and token == code.lower():
                            s = 2000
                        else:
                            ok = False
                            break
                    else:
                        s *= 0.5
                score += s
            if not ok:
                continue
            if entry["type"] == "folder" and codes.get(entry["path"], "").lower() in tokens:
                score += 5000
            results.append((score, entry))
        results.sort(key=lambda pair: (-pair[0], pair[1]["lpath"]))
        total = len(results)
        out = []
        for _score, entry in results[:limit]:
            item = {k: v for k, v in entry.items() if k not in ("lname", "lpath")}
            if entry["type"] == "folder" and entry["path"] in codes:
                item["code"] = codes[entry["path"]]
            out.append(item)
        return {"results": out, "total": total, "ready": self._ready}

    @staticmethod
    def _range(value, lo, hi):
        if lo is None and hi is None:
            return True
        if value is None:
            return False
        if lo is not None and value < float(lo):
            return False
        if hi is not None and value > float(hi):
            return False
        return True

    def _passes(self, entry, f):
        kind = f.get("type")
        if kind == "folder" and entry["type"] != "folder":
            return False
        if kind == "file" and entry["type"] != "file":
            return False
        exts = f.get("ext")
        if exts:
            if isinstance(exts, str):
                exts = [exts]
            normalized = [("." + e.lstrip(".")).lower() for e in exts]
            if entry["ext"] not in normalized:
                return False
        if not self._range(entry.get("size"), f.get("size_min"), f.get("size_max")):
            return False
        if not self._range(entry.get("date"), f.get("date_min"), f.get("date_max")):
            return False
        if not self._range(entry.get("time"), f.get("time_min"), f.get("time_max")):
            return False
        if not self._range(entry.get("filament_g"), f.get("filament_min"), f.get("filament_max")):
            return False
        printed = f.get("printed")
        if printed in ("yes", "never"):
            if entry["type"] != "file":
                return False
            count = (entry.get("prints") or {}).get("count") or 0
            if printed == "yes" and not count:
                return False
            if printed == "never" and count:
                return False
        return True

    def aggregate(self, folder):
        """Recursive totals for a folder (details pane, Properties)."""
        folder = paths.normalize(folder)
        totals = {"files": 0, "folders": 0, "size": 0, "time": 0.0, "filament_g": 0.0,
                  "filament_mm": 0.0, "cost": 0.0, "with_data": 0, "gcode": 0}
        for entry in self.entries():
            if not paths.is_descendant(entry["path"], folder):
                continue
            if entry["type"] == "folder":
                totals["folders"] += 1
                continue
            totals["files"] += 1
            totals["size"] += entry.get("size") or 0
            if entry.get("ext") in (".gcode", ".gco", ".g"):
                totals["gcode"] += 1
            if entry.get("time") is not None or entry.get("filament_g") is not None:
                totals["with_data"] += 1
            totals["time"] += entry.get("time") or 0
            totals["filament_g"] += entry.get("filament_g") or 0
            totals["filament_mm"] += entry.get("filament_mm") or 0
            totals["cost"] += entry.get("cost") or 0
        return totals
