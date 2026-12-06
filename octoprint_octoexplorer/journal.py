# coding=utf-8
"""Append-only, size-capped operation journal (spec 13.3).

Used for undo/redo and the activity panel. One JSON object per line; updates
(e.g. "this op was undone") are appended as small patch records and replayed
on load. The file is compacted when it grows past twice the cap, so the SD
card sees few, small writes.
"""
from __future__ import absolute_import, unicode_literals

import io
import json
import logging
import os
import threading
import time
import uuid
from collections import OrderedDict

_logger = logging.getLogger("octoprint.plugins.octoexplorer.journal")


class Journal(object):
    def __init__(self, path, cap=500, clock=time.time):
        self._path = path
        self._cap = cap
        self._clock = clock
        self._lock = threading.RLock()
        self._ops = OrderedDict()
        self._lines = 0
        self._load()

    def _load(self):
        if not os.path.isfile(self._path):
            return
        with io.open(self._path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                self._lines += 1
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                if "_patch" in record:
                    op = self._ops.get(record["_patch"])
                    if op is not None:
                        op.update(record.get("data") or {})
                else:
                    self._ops[record["id"]] = record
        self._trim()

    def _trim(self):
        while len(self._ops) > self._cap:
            self._ops.popitem(last=False)

    def _append(self, record):
        directory = os.path.dirname(self._path)
        if directory and not os.path.isdir(directory):
            os.makedirs(directory)
        with io.open(self._path, "a", encoding="utf-8") as f:
            f.write(json.dumps(record) + "\n")
        self._lines += 1
        if self._lines > self._cap * 2:
            self._compact()

    def _compact(self):
        tmp = self._path + ".tmp"
        with io.open(tmp, "w", encoding="utf-8") as f:
            for op in self._ops.values():
                f.write(json.dumps(op) + "\n")
        os.replace(tmp, self._path)
        self._lines = len(self._ops)

    def record(self, kind, label, steps, user=None, extra=None):
        op = {
            "id": uuid.uuid4().hex,
            "ts": self._clock(),
            "kind": kind,
            "label": label,
            "user": user,
            "steps": steps,
            "undone": False,
        }
        if extra:
            op.update(extra)
        with self._lock:
            self._ops[op["id"]] = op
            self._trim()
            try:
                self._append(op)
            except Exception:
                _logger.exception("Could not write journal")
        return op

    def patch(self, op_id, **data):
        with self._lock:
            op = self._ops.get(op_id)
            if op is None:
                return None
            op.update(data)
            try:
                self._append({"_patch": op_id, "data": data})
            except Exception:
                _logger.exception("Could not write journal")
            return op

    def get(self, op_id):
        with self._lock:
            op = self._ops.get(op_id)
            return dict(op) if op else None

    def recent(self, limit=50, user=None):
        with self._lock:
            ops = list(self._ops.values())
        if user is not None:
            ops = [o for o in ops if o.get("user") in (user, None)]
        ops.reverse()
        return [dict(o) for o in ops[:limit]]
