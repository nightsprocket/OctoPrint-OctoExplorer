# coding=utf-8
"""Plan/execute, conflicts, the active-file guard, undo and redo."""
from __future__ import absolute_import, unicode_literals

import pytest

from octoprint_octoexplorer.fileops import OperationError


def statuses(plan):
    return {i["src"]: i["status"] for i in plan["items"]}


def done(result):
    return [r for r in result["results"] if r["status"] == "done"]


# ~~ move / copy

def test_move_and_undo_redo(env):
    s = env.storage
    s.add_folder("A")
    s.add_folder("B")
    s.write("A/part.gcode", "one")
    s.set_meta("A/part.gcode", "note", {"x": 1})
    res = env.ops.execute("move", ["A/part.gcode"], "B")
    assert done(res)[0]["dst"] == "B/part.gcode"
    assert s.file_exists("B/part.gcode") and not s.file_exists("A/part.gcode")
    assert s.meta["B/part.gcode"]["note"] == {"x": 1}  # metadata follows
    assert res["undoable"] and res["label"] == "Moved part.gcode to B"

    undo = env.ops.undo(res["op_id"])
    assert not undo["errors"]
    assert s.file_exists("A/part.gcode") and not s.file_exists("B/part.gcode")
    assert undo["label"] == "Undid: Moved part.gcode to B"

    redo = env.ops.undo(undo["op_id"])  # redo = undo of the undo
    assert not redo["errors"]
    assert s.file_exists("B/part.gcode")
    assert redo["label"] == "Moved part.gcode to B"

    with pytest.raises(OperationError):
        env.ops.undo(res["op_id"])  # already undone


def test_move_noop_and_into_itself(env):
    s = env.storage
    s.add_folder("A/Sub")
    s.write("A/x.gcode")
    plan = env.ops.plan("move", ["A/x.gcode", "A"], "A/Sub")
    st = statuses(plan)
    assert st["A/x.gcode"] == "ok"
    assert st["A"] == "invalid"
    assert statuses(env.ops.plan("move", ["A/x.gcode"], "A"))["A/x.gcode"] == "noop"


def test_target_must_exist(env):
    env.storage.write("x.gcode")
    with pytest.raises(OperationError) as err:
        env.ops.plan("move", ["x.gcode"], "nope")
    assert err.value.code == "target_missing"


def test_copy_same_folder_keeps_both(env):
    s = env.storage
    s.write("x.gcode")
    res = env.ops.execute("copy", ["x.gcode", "x.gcode"], "")
    assert [r["dst"] for r in done(res)] == ["x (2).gcode", "x (3).gcode"]
    undo = env.ops.undo(res["op_id"])
    assert not undo["errors"]
    assert not s.exists("x (2).gcode") and s.exists("x.gcode")
    # undoing a copy moves the copies to the trash (recoverable), never deletes
    assert env.trash.summary()["count"] == 2


def test_copy_folder(env):
    s = env.storage
    s.write("P/a.gcode")
    s.write("P/sub/b.gcode")
    s.add_folder("Q")
    res = env.ops.execute("copy", ["P"], "Q")
    assert s.file_exists("Q/P/sub/b.gcode") and s.file_exists("P/sub/b.gcode")
    assert res["undoable"]


# ~~ conflicts

def test_conflict_skip_replace_keep_both(env):
    s = env.storage
    s.write("A/x.gcode", "new")
    s.write("B/x.gcode", "old")
    plan = env.ops.plan("move", ["A/x.gcode"], "B")
    item = plan["items"][0]
    assert item["status"] == "conflict" and item["existing"]["path"] == "B/x.gcode"

    skipped = env.ops.execute("move", ["A/x.gcode"], "B", {"default": "skip"})
    assert skipped["results"][0]["status"] == "skipped" and skipped["op_id"] is None

    kept = env.ops.execute("move", ["A/x.gcode"], "B", {"default": "keep_both"})
    assert done(kept)[0]["dst"] == "B/x (2).gcode"
    env.ops.undo(kept["op_id"])

    replaced = env.ops.execute("move", ["A/x.gcode"], "B", {"items": {"A/x.gcode": "replace"}})
    assert s.read("B/x.gcode") == "new"
    # replace sends the old file to the trash, so it is undoable
    assert env.trash.summary()["count"] == 1
    env.ops.undo(replaced["op_id"])
    assert s.read("B/x.gcode") == "old" and s.read("A/x.gcode") == "new"
    assert env.trash.summary()["count"] == 0


def test_two_selected_items_same_name(env):
    s = env.storage
    s.write("A/x.gcode")
    s.write("B/x.gcode")
    s.add_folder("C")
    plan = env.ops.plan("move", ["A/x.gcode", "B/x.gcode"], "C")
    assert [i["status"] for i in plan["items"]] == ["ok", "conflict"]
    res = env.ops.execute("move", ["A/x.gcode", "B/x.gcode"], "C", {"default": "keep_both"})
    assert sorted(r["dst"] for r in done(res)) == ["C/x (2).gcode", "C/x.gcode"]


def test_case_clash_reported(env):
    s = env.storage
    s.write("A/benchy.gcode")
    s.write("B/Benchy.gcode")
    item = env.ops.plan("move", ["A/benchy.gcode"], "B")["items"][0]
    # Different case is a different file on Linux; the UI warns about it.
    if item["status"] == "ok":
        assert item["case_clash"] == "Benchy.gcode"


# ~~ guard (active-file protection, spec 8.1)

def test_guard_blocks_file_and_ancestors(env):
    s = env.storage
    s.write("Proj/Sub/printing.gcode")
    s.write("Proj/other.gcode")
    s.add_folder("Dest")
    env.active[0] = "Proj/Sub/printing.gcode"

    plan = env.ops.plan("move", ["Proj/Sub/printing.gcode", "Proj", "Proj/Sub", "Proj/other.gcode"], "Dest")
    st = statuses(plan)
    assert st["Proj/Sub/printing.gcode"] == "blocked"
    assert st["Proj"] == "blocked"
    assert st["Proj/Sub"] == "blocked"
    assert st["Proj/other.gcode"] == "ok"

    # bulk operations skip the protected items and do the rest
    res = env.ops.execute("trash", ["Proj/Sub/printing.gcode", "Proj/other.gcode", "Proj"])
    by_src = {r["src"]: r for r in res["results"]}
    assert by_src["Proj/other.gcode"]["status"] == "done"
    assert by_src["Proj/Sub/printing.gcode"]["status"] == "skipped"
    assert by_src["Proj"]["status"] == "skipped"
    assert "printing" in by_src["Proj"]["reason"]
    assert s.file_exists("Proj/Sub/printing.gcode")

    # rename and permanent delete are blocked too; copy is allowed
    assert statuses(env.ops.plan("rename", [{"path": "Proj", "new_name": "X"}]))["Proj"] == "blocked"
    assert statuses(env.ops.plan("delete", ["Proj/Sub"]))["Proj/Sub"] == "blocked"
    assert statuses(env.ops.plan("copy", ["Proj/Sub/printing.gcode"], "Dest"))["Proj/Sub/printing.gcode"] == "ok"


def test_guard_blocks_replacing_active(env):
    s = env.storage
    s.write("A/x.gcode")
    s.write("B/x.gcode")
    env.active[0] = "B/x.gcode"
    item = env.ops.plan("move", ["A/x.gcode"], "B")["items"][0]
    assert item["replace_blocked"]
    res = env.ops.execute("move", ["A/x.gcode"], "B", {"default": "replace"})
    assert res["results"][0]["status"] == "skipped"
    assert s.file_exists("A/x.gcode") and s.file_exists("B/x.gcode")


def test_guard_enforced_at_step_level(env):
    """Even if the job starts between plan and execute, the step refuses."""
    s = env.storage
    s.write("A/x.gcode")
    s.add_folder("B")
    step = {"op": "move", "src": "A/x.gcode", "dst": "B/x.gcode", "kind": "file"}
    env.active[0] = "A/x.gcode"
    with pytest.raises(OperationError) as err:
        env.ops._run_step(step, None)
    assert err.value.code == "blocked"


def test_undo_respects_guard(env):
    s = env.storage
    s.write("A/x.gcode")
    s.add_folder("B")
    res = env.ops.execute("move", ["A/x.gcode"], "B")
    env.active[0] = "B/x.gcode"  # started printing the moved file
    undo = env.ops.undo(res["op_id"])
    assert undo["errors"] and s.file_exists("B/x.gcode")


# ~~ rename

def test_rename_and_sanitize(env):
    s = env.storage
    s.write("a.gcode")
    res = env.ops.execute("rename", ["a.gcode"], new_name="b|c.gcode")
    assert done(res)[0]["dst"] == "bc.gcode"
    assert res["label"] == "Renamed a.gcode to bc.gcode"


def test_rename_case_only(env):
    s = env.storage
    s.write("benchy.gcode")
    plan = env.ops.plan("rename", ["benchy.gcode"], new_name="Benchy.gcode")
    assert plan["items"][0]["status"] == "ok"


def test_rename_invalid(env):
    env.storage.write("a.gcode")
    assert statuses(env.ops.plan("rename", ["a.gcode"], new_name="|||"))["a.gcode"] == "invalid"
    assert statuses(env.ops.plan("rename", [""], new_name="x"))[""] == "invalid"


def test_batch_rename_is_one_undoable_op(env):
    s = env.storage
    for n in ("a", "b", "c"):
        s.write(n + ".gcode")
    items = [{"path": "a.gcode", "new_name": "part 01.gcode"},
             {"path": "b.gcode", "new_name": "part 02.gcode"},
             {"path": "c.gcode", "new_name": "part 03.gcode"}]
    res = env.ops.execute("rename", items)
    assert len(done(res)) == 3 and res["undoable"]
    env.ops.undo(res["op_id"])
    assert all(s.file_exists(n + ".gcode") for n in ("a", "b", "c"))


def test_batch_rename_duplicate_targets(env):
    s = env.storage
    s.write("a.gcode")
    s.write("b.gcode")
    plan = env.ops.plan("rename", [{"path": "a.gcode", "new_name": "x.gcode"}, {"path": "b.gcode", "new_name": "x.gcode"}])
    assert [i["status"] for i in plan["items"]] == ["ok", "conflict"]


# ~~ folder side effects: project codes follow moves; loaded file is re-selected

def test_codes_follow_folder_move_and_trash(env):
    s = env.storage
    s.add_folder("Clients/Widget")
    s.add_folder("Archive")
    env.code_list[:] = [{"code": "738", "path": "Clients/Widget"}]
    res = env.ops.execute("move", ["Clients/Widget"], "Archive")
    assert env.code_list == [{"code": "738", "path": "Archive/Widget"}]
    env.ops.undo(res["op_id"])
    assert env.code_list == [{"code": "738", "path": "Clients/Widget"}]

    trashed = env.ops.execute("trash", ["Clients"])
    assert env.code_list == []
    env.ops.undo(trashed["op_id"])
    assert env.code_list == [{"code": "738", "path": "Clients/Widget"}]


def test_selected_file_reselected_after_folder_move(env):
    s = env.storage
    s.write("P/job.gcode")
    s.add_folder("Q")
    env.selected[0] = "P/job.gcode"
    env.ops.execute("move", ["P"], "Q")
    assert env.reselected == ["Q/P/job.gcode"]


# ~~ mkdir

def test_mkdir_undo(env):
    res = env.ops.mkdir("", "New folder")
    assert env.storage.folder_exists("New folder")
    env.ops.undo(res["op_id"])
    assert not env.storage.folder_exists("New folder")


def test_mkdir_undo_refuses_non_empty(env):
    res = env.ops.mkdir("", "F")
    env.storage.write("F/x.gcode")
    undo = env.ops.undo(res["op_id"])
    assert undo["errors"] and env.storage.file_exists("F/x.gcode")


def test_mkdirs_for_folder_upload(env):
    created = env.ops.mkdirs(["a/b/c", "a/b", "x|y"])
    assert env.storage.folder_exists("a/b/c") and env.storage.folder_exists("xy")
    assert "a" in created


# ~~ delete

def test_delete_permanent_not_undoable(env):
    env.storage.write("x.gcode")
    res = env.ops.execute("delete", ["x.gcode"])
    assert not env.storage.exists("x.gcode")
    assert not res["undoable"]
    with pytest.raises(OperationError):
        env.ops.undo(res["op_id"])


def test_rollback_on_failure(env):
    """A replace whose move fails puts the trashed file back."""
    s = env.storage
    s.write("A/x.gcode", "new")
    s.write("B/x.gcode", "old")
    original_move = s.move

    def failing_move(src, dst, kind):
        raise RuntimeError("disk full")

    s.move = failing_move
    res = env.ops.execute("move", ["A/x.gcode"], "B", {"default": "replace"})
    s.move = original_move
    assert res["results"][0]["status"] == "error"
    assert s.read("B/x.gcode") == "old"
    assert env.trash.summary()["count"] == 0
    assert res["op_id"] is None


def test_upload_plan(env):
    s = env.storage
    s.write("P/x.gcode")
    plan = env.ops.plan("upload", [{"name": "x.gcode", "size": 5}, {"name": "sub/y.gcode"}, {"name": "x.gcode"}], "P")
    assert [i["status"] for i in plan["items"]] == ["conflict", "ok", "conflict"]
    assert plan["items"][1]["dst"] == "P/sub/y.gcode"
    res = env.ops.execute("upload", [{"name": "x.gcode"}], "P", {"default": "keep_both"})
    assert res["results"][0]["dst"] == "P/x (2).gcode"
