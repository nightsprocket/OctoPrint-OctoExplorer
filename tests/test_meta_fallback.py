# coding=utf-8
"""Plugin metadata for files OctoPrint has no metadata entry for (copied onto the disk)."""
from octoprint_octoexplorer.storage import FallbackMetaStore, OctoPrintStorage


class FakeFileManager(object):
    """Mimics OctoPrint 2.0: set_additional_metadata is a no-op without an entry."""

    def __init__(self, known=()):
        self.meta = {p: {} for p in known}
        self.moved = []

    def set_additional_metadata(self, storage, path, key, data, overwrite=False):
        if path in self.meta:
            self.meta[path][key] = data

    def get_metadata(self, storage, path):
        return self.meta.get(path)

    def list_files(self, storage, path=None, recursive=False):
        return {storage: {
            "a.gcode": {"name": "a.gcode", "path": "a.gcode", "type": "machinecode", "size": 1, "date": 2},
            "b.gcode": {"name": "b.gcode", "path": "b.gcode", "type": "machinecode", "size": 1, "date": 2},
        }}

    def list_storage_entries(self, *args, **kwargs):
        raise AttributeError()  # use the 1.x listing path

    def move_file(self, storage, src, dst):
        self.moved.append((src, dst))

    def remove_file(self, storage, path):
        pass


def test_known_file_uses_octoprint_metadata(tmp_path):
    fm = FakeFileManager(known=["a.gcode"])
    st = OctoPrintStorage(fm, fallback_path=str(tmp_path / "fb.json"))
    st.set_meta("a.gcode", "octoexplorer", {"v": 2})
    assert fm.meta["a.gcode"]["octoexplorer"] == {"v": 2}
    assert st.fallback.get("a.gcode") is None


def test_unknown_file_falls_back_and_shows_in_listing(tmp_path):
    fm = FakeFileManager(known=["a.gcode"])
    st = OctoPrintStorage(fm, fallback_path=str(tmp_path / "fb.json"))
    st.set_meta("b.gcode", "octoexplorer", {"v": 2, "time": 60})
    entries = {e["name"]: e for e in st.list_folder("")}
    assert entries["b.gcode"]["additional"]["octoexplorer"]["time"] == 60
    assert "octoexplorer" not in entries["a.gcode"]["additional"]


def test_fallback_survives_restart_and_follows_moves(tmp_path):
    path = str(tmp_path / "fb.json")
    store = FallbackMetaStore(path)
    store.set("Folder/x.gcode", "octoexplorer", {"v": 2})
    store.set("Other/y.gcode", "octoexplorer", {"v": 2})
    store.move("Folder", "Renamed")
    store.flush()
    again = FallbackMetaStore(path)
    assert again.get("Renamed/x.gcode") == {"octoexplorer": {"v": 2}}
    assert again.get("Folder/x.gcode") is None
    again.copy("Other/y.gcode", "Other/y (2).gcode")
    again.remove("Other/y.gcode")
    assert again.get("Other/y (2).gcode") and again.get("Other/y.gcode") is None


def test_storage_move_carries_fallback(tmp_path):
    fm = FakeFileManager()
    st = OctoPrintStorage(fm, fallback_path=str(tmp_path / "fb.json"))
    st.set_meta("a.gcode", "octoexplorer", {"v": 2})
    st.move("a.gcode", "Sub/a.gcode", "file")
    assert st.fallback.get("Sub/a.gcode") and st.fallback.get("a.gcode") is None


def test_fallback_is_bounded(tmp_path):
    store = FallbackMetaStore(None)
    store.MAX_ENTRIES = 3
    for i in range(5):
        store.set("f%d" % i, "k", i)
    assert store.get("f0") is None and store.get("f4") == {"k": 4}
