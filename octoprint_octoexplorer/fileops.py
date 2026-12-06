# coding=utf-8
"""File operations: two-phase plan/execute, conflicts, active-file guard, undo.

Every operation is a list of primitive *steps*. Each step has an inverse, so
undo is "run the inverse steps in reverse order" and redo is "undo the undo":

=========  ======================  =====================
step       does                    inverse
=========  ======================  =====================
move       src -> dst              move dst -> src
copy       src -> dst              trash dst
trash      path -> trash item      restore item -> path
restore    trash item -> path      trash path
mkdir      create folder           rmdir (only if empty)
rmdir      remove empty folder     mkdir
purge      permanent delete        (not undoable)
=========  ======================  =====================

The guard is enforced here, on the server, for every step (spec 8.1).
"""
from __future__ import absolute_import, unicode_literals

import logging

from . import paths

_logger = logging.getLogger("octoprint.plugins.octoexplorer.fileops")

POLICIES = ("replace", "skip", "keep_both")
UNDOABLE = ("move", "copy", "trash", "restore", "mkdir", "rmdir")


class OperationError(Exception):
    def __init__(self, message, code="error"):
        Exception.__init__(self, message)
        self.code = code


class Guard(object):
    """Active-file protection: the printing/paused file and its ancestors."""

    def __init__(self, active_path_fn):
        self._active = active_path_fn

    def active(self):
        try:
            value = self._active()
        except Exception:
            _logger.exception("Could not determine the active file")
            return None
        return paths.normalize(value) if value else None

    def blocks(self, path, kind):
        active = self.active()
        if not active:
            return False
        path = paths.normalize(path)
        if path == active:
            return True
        return kind == "folder" and paths.is_descendant(active, path)

    def reason(self, path):
        active = self.active()
        if active and paths.normalize(path) == active:
            return "currently printing"
        return "contains the file that is currently printing"


class FileOps(object):
    def __init__(self, storage, trash, journal, guard, codes=None, save_codes=None,
                 selected_path_fn=None, reselect_fn=None):
        self.storage = storage
        self.trash = trash
        self.journal = journal
        self.guard = guard
        self._codes = codes  # callable returning a routing.CodeRegistry
        self._save_codes = save_codes  # callable(registry)
        self._selected = selected_path_fn
        self._reselect = reselect_fn

    # ~~ helpers

    def _info(self, path, kind=None):
        kind = kind or self.storage.kind(path)
        info = {"path": path, "type": kind}
        stat = self.storage.stat(path) if kind else None
        if stat:
            info["size"] = stat.get("size")
            info["date"] = stat.get("date")
        return info

    def _case_clash(self, folder, name, ignore=None):
        try:
            entries = self.storage.list_folder(folder)
        except Exception:
            return None
        lowered = name.lower()
        for entry in entries:
            if entry["name"] != name and entry["name"].lower() == lowered and entry["path"] != ignore:
                return entry["name"]
        return None

    def _sanitize(self, name):
        try:
            return self.storage.sanitize_name(name)
        except Exception:
            return None

    # ~~ planning

    def plan(self, op, items, target=None, new_name=None):
        """Dry run. Returns per-item status without changing anything.

        Item statuses: ok, conflict, blocked, invalid, noop, missing.
        """
        if op not in ("move", "copy", "trash", "delete", "rename", "upload"):
            raise OperationError("unknown operation " + str(op), "bad_request")
        target = paths.normalize(target) if target is not None else None
        if op in ("move", "copy", "upload"):
            if target is None:
                raise OperationError("target is required", "bad_request")
            if not self.storage.folder_exists(target):
                raise OperationError("target folder does not exist: " + target, "target_missing")
        planned = []
        seen_dst = set()
        for raw in items or []:
            if op == "upload":
                planned.append(self._plan_upload(raw, target, seen_dst))
                continue
            src = paths.normalize(raw.get("path") if isinstance(raw, dict) else raw)
            item_name = raw.get("new_name") if isinstance(raw, dict) and raw.get("new_name") else new_name
            planned.append(self._plan_item(op, src, target, item_name, seen_dst))
        summary = {}
        for item in planned:
            summary[item["status"]] = summary.get(item["status"], 0) + 1
        return {"op": op, "target": target, "items": planned, "summary": summary}

    def _plan_upload(self, raw, target, seen_dst):
        name = raw.get("name") if isinstance(raw, dict) else raw
        rel = paths.normalize(name)
        folder = paths.join(target, paths.parent(rel))
        base = paths.basename(rel)
        sanitized = self._sanitize(base)
        item = {"src": rel, "name": base, "type": "file", "incoming": {
            "size": raw.get("size") if isinstance(raw, dict) else None,
            "date": raw.get("date") if isinstance(raw, dict) else None,
        }}
        if not sanitized:
            item.update(status="invalid", reason="invalid file name")
            return item
        dst = paths.join(folder, sanitized)
        item["dst"] = dst
        item["sanitized"] = sanitized if sanitized != base else None
        if dst in seen_dst:
            item.update(status="conflict", reason="duplicate name in this upload")
        elif self.storage.exists(dst):
            item.update(status="conflict", existing=self._info(dst))
            if self.guard.blocks(dst, item["existing"]["type"]):
                item["replace_blocked"] = self.guard.reason(dst)
        else:
            item["status"] = "ok"
        seen_dst.add(dst)
        if self.storage.folder_exists(folder):
            clash = self._case_clash(folder, sanitized)
            if clash:
                item["case_clash"] = clash
        return item

    def _plan_item(self, op, src, target, new_name, seen_dst):
        item = {"src": src, "name": paths.basename(src)}
        if not src:
            item.update(status="invalid", reason="cannot change the root folder")
            return item
        kind = self.storage.kind(src)
        item["type"] = kind
        if kind is None:
            item.update(status="missing", reason="no longer exists")
            return item
        item["incoming"] = self._info(src, kind)

        if op in ("trash", "delete"):
            if self.guard.blocks(src, kind):
                item.update(status="blocked", reason=self.guard.reason(src))
            else:
                item["status"] = "ok"
            return item

        if op == "rename":
            sanitized = self._sanitize((new_name or "").strip())
            if not sanitized:
                item.update(status="invalid", reason="invalid name")
                return item
            folder = paths.parent(src)
            dst = paths.join(folder, sanitized)
            item.update(dst=dst, sanitized=sanitized if sanitized != new_name else None)
            if self.guard.blocks(src, kind):
                item.update(status="blocked", reason=self.guard.reason(src))
            elif dst == src:
                item["status"] = "noop"
            elif dst in seen_dst:
                item.update(status="conflict", reason="two items would get the same name")
            elif dst.lower() != src.lower() and self.storage.exists(dst):
                item.update(status="conflict", existing=self._info(dst))
            else:
                item["status"] = "ok"
                clash = self._case_clash(folder, sanitized, ignore=src)
                if clash:
                    item["case_clash"] = clash
            seen_dst.add(dst)
            return item

        # move / copy
        name = paths.basename(src)
        dst = paths.join(target, name)
        item["dst"] = dst
        if kind == "folder" and paths.is_same_or_descendant(target, src):
            item.update(status="invalid", reason="a folder cannot be put inside itself")
            return item
        if op == "move":
            if paths.parent(src) == target:
                item.update(status="noop", reason="already in this folder")
                return item
            if self.guard.blocks(src, kind):
                item.update(status="blocked", reason=self.guard.reason(src))
                return item
        if op == "copy" and paths.parent(src) == target:
            # Copy into the same folder: always keep both (Explorer behaviour).
            item["dst"] = paths.join(target, paths.keep_both_name(
                name, lambda c: self.storage.exists(paths.join(target, c)) or paths.join(target, c) in seen_dst,
                is_folder=kind == "folder"))
            item["status"] = "ok"
            seen_dst.add(item["dst"])
            return item
        if dst in seen_dst:
            item.update(status="conflict", reason="two selected items have the same name")
        elif self.storage.exists(dst):
            item.update(status="conflict", existing=self._info(dst))
            if self.guard.blocks(dst, item["existing"]["type"]):
                item["replace_blocked"] = self.guard.reason(dst)
        else:
            item["status"] = "ok"
        seen_dst.add(dst)
        clash = self._case_clash(target, name)
        if clash:
            item["case_clash"] = clash
        return item

    # ~~ execution

    def execute(self, op, items, target=None, decisions=None, user=None, new_name=None,
                label=None, journal=True):
        """Run an operation. Re-plans first, so stale client state is safe."""
        decisions = decisions or {}
        default = decisions.get("default") or "skip"
        per_item = decisions.get("items") or {}
        plan = self.plan(op, items, target, new_name)
        results = []
        executed = []
        taken = set()
        for item in plan["items"]:
            src = item["src"]
            status = item["status"]
            result = {"src": src, "dst": item.get("dst"), "type": item.get("type"), "status": "skipped"}
            if status in ("blocked", "invalid", "missing", "noop"):
                result["reason"] = item.get("reason") or status
                results.append(result)
                continue
            steps = []
            dst = item.get("dst")
            if status == "conflict":
                decision = per_item.get(src) or default
                if decision not in POLICIES:
                    decision = "skip"
                if decision == "skip":
                    result["reason"] = "skipped (name conflict)"
                    results.append(result)
                    continue
                if decision == "replace":
                    if item.get("replace_blocked") or "existing" not in item:
                        result["reason"] = item.get("replace_blocked") or "cannot replace"
                        results.append(result)
                        continue
                    steps.append({"op": "trash", "path": dst, "kind": item["existing"]["type"],
                                  "reason": "replaced"})
                else:  # keep_both
                    folder = paths.parent(dst)
                    dst = paths.join(folder, paths.keep_both_name(
                        paths.basename(dst),
                        lambda c: self.storage.exists(paths.join(folder, c)) or paths.join(folder, c) in taken,
                        is_folder=item.get("type") == "folder"))
            if dst:
                taken.add(dst)
            kind = item.get("type")
            if op in ("move", "rename"):
                steps.append({"op": "move", "src": src, "dst": dst, "kind": kind})
            elif op == "copy":
                steps.append({"op": "copy", "src": src, "dst": dst, "kind": kind})
            elif op == "trash":
                steps.append({"op": "trash", "path": src, "kind": kind})
            elif op == "delete":
                steps.append({"op": "purge", "path": src, "kind": kind})
            elif op == "upload":
                # Uploads themselves go through OctoPrint; only "replace" needs a step.
                result.update(status="done", dst=dst)
                done = self._run_steps(steps, user)
                executed.extend(done["steps"])
                if done["error"]:
                    result.update(status="error", reason=done["error"])
                results.append(result)
                continue
            done = self._run_steps(steps, user)
            if done["error"]:
                result.update(status="error", reason=done["error"])
            else:
                executed.extend(done["steps"])
                result.update(status="done", dst=dst)
                trash_steps = [s for s in done["steps"] if s["op"] == "trash" and s.get("path") == src]
                if trash_steps:
                    result["trash_id"] = trash_steps[0].get("trash_id")
            results.append(result)

        op_record = None
        if executed and journal:
            op_record = self.journal.record(
                op, label or self._label(op, results, target), executed, user=user,
                extra={"undoable": all(s["op"] in UNDOABLE for s in executed)},
            )
        return {
            "op_id": op_record["id"] if op_record else None,
            "undoable": bool(op_record and op_record.get("undoable")),
            "label": op_record["label"] if op_record else None,
            "results": results,
        }

    @staticmethod
    def _label(op, results, target):
        done = [r for r in results if r["status"] == "done"]
        n = len(done)
        noun = "item" if n == 1 else "items"
        what = paths.basename(done[0]["src"]) if n == 1 else "{} {}".format(n, noun)
        folder = paths.basename(target) if target else "root"
        if op == "move":
            return "Moved {} to {}".format(what, folder or "root")
        if op == "copy":
            return "Copied {} to {}".format(what, folder or "root")
        if op == "trash":
            return "Moved {} to the trash".format(what)
        if op == "delete":
            return "Permanently deleted {}".format(what)
        if op == "rename" and done:
            return "Renamed {} to {}".format(paths.basename(done[0]["src"]), paths.basename(done[0]["dst"]))
        return "{} {}".format(op.capitalize(), what)

    def _run_steps(self, steps, user):
        """Run steps in order; on failure roll back the ones already done."""
        done = []
        for step in steps:
            try:
                done.append(self._run_step(dict(step), user))
            except Exception as exc:
                _logger.info("Step %r failed: %s", step, exc)
                for prev in reversed(done):
                    inverse = self.inverse(prev)
                    if inverse is None:
                        continue
                    try:
                        self._run_step(inverse, user)
                    except Exception:
                        _logger.exception("Rollback of %r failed", prev)
                return {"steps": [], "error": str(exc) or exc.__class__.__name__}
        return {"steps": done, "error": None}

    def _check_guard(self, path, kind):
        if self.guard.blocks(path, kind):
            raise OperationError("'{}' is {}".format(paths.basename(path), self.guard.reason(path)),
                                 "blocked")

    def _run_step(self, step, user):
        op = step["op"]
        if op in ("move", "copy"):
            src, dst, kind = step["src"], step["dst"], step["kind"]
            if op == "move":
                self._check_guard(src, kind)
            if not self.storage.exists(src):
                raise OperationError("'{}' no longer exists".format(src), "missing")
            if self.storage.exists(dst):
                if not step.get("auto_rename"):
                    raise OperationError("'{}' already exists".format(dst), "exists")
                folder = paths.parent(dst)
                dst = paths.join(folder, paths.keep_both_name(
                    paths.basename(dst), lambda c: self.storage.exists(paths.join(folder, c)),
                    is_folder=kind == "folder"))
                step["dst"] = dst
            self.storage.ensure_folders(paths.parent(dst))
            if op == "move":
                self.storage.move(src, dst, kind)
                self._after_move(src, dst, kind)
            else:
                self.storage.copy(src, dst, kind)
        elif op == "trash":
            path, kind = step["path"], step["kind"]
            self._check_guard(path, kind)
            removed = self._drop_codes(path) if kind == "folder" else []
            try:
                item = self.trash.put(path, kind, user=user)
            except Exception:
                self._readd_codes(removed, path, path)
                raise
            step["trash_id"] = item["id"]
            if removed:
                step["codes"] = removed
        elif op == "restore":
            final = self.trash.restore(step["trash_id"], step.get("dst"))
            original = step.get("dst") or final
            step["dst"] = final
            if step.get("codes"):
                self._readd_codes(step["codes"], step.get("original_path") or original, final)
        elif op == "mkdir":
            if self.storage.exists(step["path"]):
                raise OperationError("'{}' already exists".format(step["path"]), "exists")
            self.storage.ensure_folders(step["path"])
        elif op == "rmdir":
            if not self.storage.folder_exists(step["path"]):
                raise OperationError("'{}' no longer exists".format(step["path"]), "missing")
            if not self.storage.is_folder_empty(step["path"]):
                raise OperationError("'{}' is not empty anymore".format(step["path"]), "not_empty")
            self.storage.remove_folder(step["path"], recursive=False)
        elif op == "purge":
            path, kind = step["path"], step["kind"]
            self._check_guard(path, kind)
            if kind == "folder":
                self._drop_codes(path)
                self.storage.remove_folder(path, recursive=True)
            else:
                self.storage.remove_file(path)
        else:
            raise OperationError("unknown step " + op, "bad_request")
        return step

    @staticmethod
    def inverse(step):
        op = step["op"]
        if op == "move":
            return {"op": "move", "src": step["dst"], "dst": step["src"], "kind": step["kind"],
                    "auto_rename": True}
        if op == "copy":
            return {"op": "trash", "path": step["dst"], "kind": step["kind"]}
        if op == "trash":
            return {"op": "restore", "trash_id": step["trash_id"], "dst": step["path"],
                    "kind": step["kind"], "codes": step.get("codes"), "original_path": step["path"]}
        if op == "restore":
            return {"op": "trash", "path": step["dst"], "kind": step.get("kind")
                    or "file"}
        if op == "mkdir":
            return {"op": "rmdir", "path": step["path"]}
        if op == "rmdir":
            return {"op": "mkdir", "path": step["path"]}
        return None

    def undo(self, op_id, user=None):
        op = self.journal.get(op_id)
        if op is None:
            raise OperationError("unknown operation", "not_found")
        if op.get("undone"):
            raise OperationError("this operation was already undone", "already_undone")
        inverses = []
        for step in reversed(op.get("steps") or []):
            inverse = self.inverse(step)
            if inverse is None:
                raise OperationError("this operation cannot be undone", "not_undoable")
            inverses.append(inverse)
        if op.get("kind") == "trash" or any(s["op"] == "restore" for s in inverses):
            # restoring needs the item kind for a later redo
            for inverse in inverses:
                if inverse["op"] == "restore" and not inverse.get("kind"):
                    inverse["kind"] = "file"
        done = []
        errors = []
        for inverse in inverses:
            try:
                done.append(self._run_step(dict(inverse), user))
            except Exception as exc:
                errors.append({"step": inverse, "reason": str(exc)})
        label = op.get("label") or op.get("kind")
        record = None
        if done:
            record = self.journal.record(
                "undo", "Undid: " + label if not label.startswith("Undid: ") else label[7:],
                done, user=user, extra={"inverse_of": op_id, "undoable": True})
        self.journal.patch(op_id, undone=True)
        return {
            "op_id": record["id"] if record else None,
            "label": record["label"] if record else None,
            "errors": errors,
            "restored": [s.get("dst") or s.get("path") for s in done],
        }

    # ~~ simple single operations

    def mkdir(self, folder, name, user=None, journal=True):
        sanitized = self._sanitize((name or "").strip())
        if not sanitized:
            raise OperationError("invalid folder name", "invalid")
        folder = paths.normalize(folder)
        if not self.storage.folder_exists(folder):
            raise OperationError("parent folder does not exist", "target_missing")
        path = paths.join(folder, sanitized)
        if self.storage.exists(path):
            raise OperationError("'{}' already exists".format(sanitized), "exists")
        step = self._run_step({"op": "mkdir", "path": path}, user)
        record = None
        if journal:
            record = self.journal.record("mkdir", "Created folder " + sanitized, [step], user=user,
                                         extra={"undoable": True})
        return {"path": path, "name": sanitized, "sanitized": sanitized != name,
                "op_id": record["id"] if record else None,
                "label": record["label"] if record else None}

    def mkdirs(self, folders):
        """Create many folders at once (folder uploads). Not journaled."""
        created = []
        for folder in sorted(set(paths.normalize(f) for f in folders or [] if f)):
            parts = [self._sanitize(p) or p for p in folder.split("/")]
            created.extend(self.storage.ensure_folders("/".join(parts)))
        return created

    def restore_from_trash(self, trash_ids, target=None, user=None):
        """Restore items (Trash view). Journaled, so it can be undone too."""
        steps = []
        results = []
        for trash_id in trash_ids:
            try:
                item = self.trash.get(trash_id)
            except Exception:
                results.append({"trash_id": trash_id, "status": "error", "reason": "unknown item"})
                continue
            dst = paths.join(target, item["name"]) if target is not None else None
            step = {"op": "restore", "trash_id": trash_id, "dst": dst, "kind": item["type"],
                    "original_path": item["original_path"]}
            try:
                done = self._run_step(step, user)
                steps.append(done)
                results.append({"trash_id": trash_id, "status": "done", "dst": done["dst"]})
            except Exception as exc:
                results.append({"trash_id": trash_id, "status": "error", "reason": str(exc)})
        record = None
        if steps:
            n = len(steps)
            label = "Restored {}".format(paths.basename(steps[0]["dst"]) if n == 1 else "{} items".format(n))
            record = self.journal.record("restore", label, steps, user=user, extra={"undoable": True})
        return {"op_id": record["id"] if record else None,
                "label": record["label"] if record else None, "results": results}

    # ~~ side effects

    def _after_move(self, src, dst, kind):
        if kind == "folder" and self._codes is not None:
            registry = self._codes()
            if registry.rebase(src, dst) and self._save_codes:
                self._save_codes(registry)
        if self._selected and self._reselect:
            try:
                selected = self._selected()
            except Exception:
                selected = None
            if selected and paths.is_same_or_descendant(selected, src):
                try:
                    self._reselect(paths.rebase(selected, src, dst))
                except Exception:
                    _logger.exception("Could not re-select %s after move", selected)

    def _drop_codes(self, path):
        if self._codes is None:
            return []
        registry = self._codes()
        removed = registry.drop_under(path)
        if removed and self._save_codes:
            self._save_codes(registry)
        return removed

    def _readd_codes(self, entries, old_root, new_root):
        if not entries or self._codes is None:
            return
        registry = self._codes()
        for entry in entries:
            new_path = paths.rebase(entry["path"], old_root, new_root)
            try:
                registry.assign(entry["code"], new_path, steal=False)
            except ValueError:
                pass
        if self._save_codes:
            self._save_codes(registry)
