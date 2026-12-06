# coding=utf-8
"""The before_request hook (approach B) on a real Flask request.

PrusaSlicer's "Upload" and "Upload and print" both POST multipart to
/api/files/local; OctoPrint's upload handling turns the file part into
``file.name`` / ``file.path`` form fields before Flask sees them. The hook must
rewrite ``path`` and ``filename`` in both cases and leave ``print`` alone.
"""
from __future__ import absolute_import, unicode_literals

import logging

import pytest

flask = pytest.importorskip("flask")

from octoprint_octoexplorer import OctoExplorerPlugin, _rewrite_request_values  # noqa: E402


class FakeSettings(object):
    def __init__(self, routing):
        self.routing = routing

    def get(self, path):
        node = {"project_routing": self.routing}
        for key in path:
            node = node.get(key) if isinstance(node, dict) else None
        return node

    def global_get(self, path):
        return None  # nameSuffix default "name"


@pytest.fixture
def plugin(env):
    p = OctoExplorerPlugin.__new__(OctoExplorerPlugin)
    p._storage = env.storage
    p._settings = FakeSettings({"enabled": True, "delimiter": "|", "apply_to": "all_uploads",
                                "conflict": "keep_both", "codes": [{"code": "738", "path": "Clients/Widget"}]})
    p._journal = env.journal
    p._guard = env.guard
    p._fileops = env.ops
    p._recent_routes = {}
    p._logger = logging.getLogger("test")
    p.pushed = []
    p._push = p.pushed.append
    p._can = lambda name: True
    p._user = lambda: "tester"
    env.storage.add_folder("Clients/Widget")
    return p


app = flask.Flask(__name__)


def _post(plugin, form, path="/api/files/local", headers=None):
    with app.test_request_context(path, method="POST", data=form, headers=headers or {}):
        plugin._route_upload_request()
        req = flask.request
        return {k: req.values.get(k) for k in ("path", "filename", "print", "select", "file.name")}


@pytest.mark.parametrize("print_flag", [None, "true"])  # "Upload" and "Upload and print"
def test_hook_rewrites_both_upload_modes(plugin, print_flag):
    form = {"file.name": "738|Benchy - Test.gcode", "file.path": "/tmp/upload123"}
    if print_flag:
        form.update({"print": "true", "select": "true"})
    values = _post(plugin, form)
    assert values["path"] == "Clients/Widget"
    assert values["filename"] == "Benchy - Test.gcode"
    assert values["print"] == print_flag
    assert "Clients/Widget/Benchy - Test.gcode" in plugin._recent_routes


def test_hook_overrides_query_string_path(plugin):
    values = _post(plugin, {"file.name": "738|A.gcode"}, path="/api/files/local?path=Other")
    assert values["path"] == "Clients/Widget"


def test_hook_keep_both(plugin, env):
    env.storage.write("Clients/Widget/A.gcode")
    assert _post(plugin, {"file.name": "738|A.gcode"})["filename"] == "A (2).gcode"


def test_hook_replace_trashes_old_file(plugin, env):
    plugin._settings.routing["conflict"] = "replace"
    env.storage.write("Clients/Widget/A.gcode", "old")
    values = _post(plugin, {"file.name": "738|A.gcode"})
    assert values["filename"] == "A.gcode"
    assert not env.storage.exists("Clients/Widget/A.gcode")
    assert env.trash.summary()["count"] == 1


def test_hook_replace_never_touches_printing_file(plugin, env):
    plugin._settings.routing["conflict"] = "replace"
    env.storage.write("Clients/Widget/A.gcode", "old")
    env.active[0] = "Clients/Widget/A.gcode"
    values = _post(plugin, {"file.name": "738|A.gcode"})
    assert values["filename"] == "A (2).gcode"
    assert env.storage.read("Clients/Widget/A.gcode") == "old"


def test_hook_unknown_code_leaves_upload_alone(plugin):
    values = _post(plugin, {"file.name": "739|A.gcode", "path": "x"})
    assert values["path"] == "x" and values["filename"] is None
    assert plugin.pushed[0]["type"] == "routing_unknown_code" and plugin.pushed[0]["code"] == "739"


def test_hook_ignores_other_requests(plugin):
    assert _post(plugin, {"file.name": "738|A.gcode"}, path="/api/files/sdcard")["path"] is None
    assert _post(plugin, {"file.name": "738|A.gcode"}, path="/api/files/local/some/file")["path"] is None
    assert _post(plugin, {"foo": "bar"})["path"] is None
    plugin._settings.routing["enabled"] = False
    assert _post(plugin, {"file.name": "738|A.gcode"})["path"] is None


def test_hook_api_key_only(plugin):
    plugin._settings.routing["apply_to"] = "api_key_only"
    assert _post(plugin, {"file.name": "738|A.gcode"})["path"] is None
    assert _post(plugin, {"file.name": "738|A.gcode"}, headers={"X-Api-Key": "k"})["path"] == "Clients/Widget"


def test_hook_fails_open(plugin):
    def boom(*a, **k):
        raise RuntimeError("bug")

    plugin._codes = boom
    assert _post(plugin, {"file.name": "738|A.gcode", "path": "keep"})["path"] == "keep"


def test_rewrite_request_values_rebuilds_values():
    with app.test_request_context("/x?filename=q", method="POST", data={"path": "a", "keep": "1"}):
        req = flask.request
        assert req.values.get("path") == "a"
        _rewrite_request_values(req, {"path": "b", "filename": "c"})
        assert req.values.get("path") == "b" and req.values.get("filename") == "c"
        assert req.values.get("keep") == "1" and req.form.get("path") == "b"


# ~~ fallback (approach A/C): the upload is already stored

def _display(env, mapping):
    original = env.storage.entry

    def entry(path):
        e = original(path)
        if e and path in mapping:
            e["display"] = mapping[path]
        return e

    env.storage.entry = entry


def test_fallback_reads_display_name(plugin, env):
    # OctoPrint 2.0 stored "738Benchy.gcode" but kept "738|Benchy.gcode" as display name
    env.storage.write("738Benchy.gcode")
    _display(env, {"738Benchy.gcode": "738|Benchy.gcode"})
    assert plugin._parse_uploaded_name("738Benchy.gcode", "|") == ("738", "Benchy.gcode", "Clients/Widget")


def test_fallback_surviving_delimiter_and_unknown_codes(plugin, env):
    env.storage.write("738#Benchy.gcode")
    env.storage.write("my_part.gcode")
    assert plugin._parse_uploaded_name("738#Benchy.gcode", "|") == ("738", "Benchy.gcode", "Clients/Widget")
    assert plugin._parse_uploaded_name("my_part.gcode", "|") is None  # "my" is not a known code
