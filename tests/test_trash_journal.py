# coding=utf-8
from __future__ import absolute_import, unicode_literals

import os

import pytest

from octoprint_octoexplorer.journal import Journal
from octoprint_octoexplorer.trash import TrashError, TrashStore
from octoprint_octoexplorer.userstore import SCHEMA_VERSION, UserStore


def test_trash_file_keeps_metadata_and_history(env):
    s = env.storage
    s.write("A/x.gcode", "data")
    s.set_meta("A/x.gcode", "octoexplorer", {"v": 2, "cost": 0.1})
    s.history["A/x.gcode"] = [{"timestamp": 1.0, "success": True, "printTime": 60}]
    res = env.ops.execute("trash", ["A/x.gcode"])
    trash_id = res["results"][0]["trash_id"]
    assert not s.exists("A/x.gcode")
    item = env.trash.get(trash_id)
    assert item["original_path"] == "A/x.gcode" and item["size"] == 4
    assert ("FileRemoved", "A/x.gcode") in s.events  # went through the storage, so events fire

    restored = env.trash.restore(trash_id)
    assert restored == "A/x.gcode" and s.read("A/x.gcode") == "data"
    assert s.meta["A/x.gcode"]["octoexplorer"]["cost"] == 0.1
    assert s.history["A/x.gcode"][0]["printTime"] == 60
    assert env.trash.summary()["count"] == 0


def test_trash_falls_back_to_copy_without_hardlinks(env, monkeypatch):
    # e.g. FAT/exFAT media, or the trash on another filesystem
    def no_link(src, dst):
        raise OSError("hardlinks not supported")

    monkeypatch.setattr(os, "link", no_link)
    env.storage.write("B/y.gcode", "payload")
    env.storage.write("B/sub/z.gcode", "zz")
    file_id = env.ops.execute("trash", ["B/y.gcode"])["results"][0]["trash_id"]
    folder_id = env.ops.execute("trash", ["B"])["results"][0]["trash_id"]
    assert not env.storage.exists("B")
    assert env.trash.restore(folder_id) == "B" and env.storage.read("B/sub/z.gcode") == "zz"
    assert env.trash.restore(file_id) == "B/y.gcode" and env.storage.read("B/y.gcode") == "payload"


def test_trash_folder_and_restore_missing_parent(env):
    s = env.storage
    s.write("P/Q/a.gcode", "a")
    s.write("P/Q/sub/b.gcode", "b")
    s.write("P/Q/.hidden", "x")
    s.set_meta("P/Q/sub/b.gcode", "note", 1)
    item = env.trash.put("P/Q", "folder")
    assert item["count"] == 2  # hidden files are not part of the item
    s.remove_folder("P")  # parent vanished meanwhile
    restored = env.trash.restore(item["id"])
    assert restored == "P/Q"
    assert s.read("P/Q/sub/b.gcode") == "b" and s.meta["P/Q/sub/b.gcode"]["note"] == 1


def test_restore_name_clash_keeps_both(env):
    s = env.storage
    s.write("x.gcode", "old")
    item = env.trash.put("x.gcode", "file")
    s.write("x.gcode", "new")
    assert env.trash.restore(item["id"]) == "x (2).gcode"
    assert s.read("x (2).gcode") == "old"


def test_restore_to_other_folder(env):
    s = env.storage
    s.write("x.gcode")
    item = env.trash.put("x.gcode", "file")
    res = env.ops.restore_from_trash([item["id"]], target="Elsewhere/Deep")
    assert res["results"][0]["dst"] == "Elsewhere/Deep/x.gcode"
    # restoring is journaled and undoable (back to the trash)
    env.ops.undo(res["op_id"])
    assert env.trash.summary()["count"] == 1


def test_sweep_retention_and_cap(env):
    s = env.storage
    for i in range(4):
        s.write("f%d.gcode" % i, "x" * 100)
        env.trash.put("f%d.gcode" % i, "file")
        env.now[0] += 86400  # one per day
    # f0 is 4 days old, f3 is 1 day old
    result = env.trash.sweep(retention_days=3, max_bytes=None)
    assert [i["name"] for i in result["expired"]] == ["f0.gcode"]
    result = env.trash.sweep(retention_days=30, max_bytes=150)
    assert [i["name"] for i in result["evicted"]] == ["f1.gcode", "f2.gcode"]
    assert [i["name"] for i in env.trash.list()] == ["f3.gcode"]


def test_days_left(env):
    env.storage.write("x.gcode")
    item = env.trash.put("x.gcode", "file")
    public = TrashStore.public(item, retention_days=30, now=item["deleted_at"] + 86400 * 2.5)
    assert public["days_left"] == 28 and "meta" not in public


def test_trash_ids_are_validated(env):
    for bad in ("../etc", "x" * 32, "", None):
        with pytest.raises(TrashError):
            env.trash.get(bad)


def test_empty(env):
    env.storage.write("a.gcode")
    env.storage.write("b.gcode")
    env.ops.execute("trash", ["a.gcode", "b.gcode"])
    assert env.trash.empty() == 2 and env.trash.list() == []


def test_journal_persistence_and_patch(tmp_path):
    path = str(tmp_path / "j.jsonl")
    j = Journal(path, cap=5)
    op = j.record("move", "Moved x", [{"op": "move"}], user="u")
    j.patch(op["id"], undone=True)
    j2 = Journal(path, cap=5)
    assert j2.get(op["id"])["undone"] is True
    for i in range(20):
        j2.record("move", "op %d" % i, [])
    assert len(j2.recent(100)) == 5
    assert j2.recent(1)[0]["label"] == "op 19"
    # compaction keeps the file bounded
    with open(path) as f:
        assert sum(1 for _ in f) <= 11


def test_journal_tolerates_garbage(tmp_path):
    path = str(tmp_path / "j.jsonl")
    with open(path, "w") as f:
        f.write('{"id": "a", "kind": "move", "label": "ok", "steps": []}\nnot json\n\n')
    assert Journal(path).get("a")["label"] == "ok"


def test_userstore_defaults_migration_and_limits(tmp_path):
    store = UserStore(str(tmp_path / "users"))
    data = store.get("alice")
    assert data["enabled"] is True and data["schema_version"] == SCHEMA_VERSION
    store.update("alice", {"favorites": ["A"], "evil": 1})
    assert store.get("alice")["favorites"] == ["A"] and "evil" not in store.get("alice")
    assert store.get("bob")["favorites"] == []
    with pytest.raises(ValueError):
        store.update("alice", {"layouts": {"x": "y" * 600000}})
    # odd user names map to safe file names
    store.update("../../evil", {"favorites": ["B"]})
    assert all(os.sep not in n and not n.startswith(".") for n in os.listdir(str(tmp_path / "users")))


def test_user_store_persists_dock_height_and_slicer(tmp_path):
    store = UserStore(str(tmp_path / "users"))
    assert store.get("alice")["dock_height"] == 0
    store.update("alice", {"dock_height": 812, "thumb_help_slicer": "cura"})
    again = UserStore(str(tmp_path / "users"))  # fresh instance, as after a restart
    assert again.get("alice")["dock_height"] == 812
    assert again.get("alice")["thumb_help_slicer"] == "cura"
