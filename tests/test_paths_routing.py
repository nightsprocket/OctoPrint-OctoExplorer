# coding=utf-8
from __future__ import absolute_import, unicode_literals

import pytest

from octoprint_octoexplorer import paths, routing
from octoprint_octoexplorer.routing import CodeRegistry, parse_name, plan_upload_rewrite


# ~~ paths

@pytest.mark.parametrize("raw,expected", [
    ("", ""), ("/", ""), ("a/b/", "a/b"), ("//a//b", "a/b"), ("./a/./b", "a/b"), (None, ""),
])
def test_normalize(raw, expected):
    assert paths.normalize(raw) == expected


@pytest.mark.parametrize("bad", ["../x", "a/../../b", "a\\b", "a\x00b"])
def test_normalize_rejects_escapes(bad):
    with pytest.raises(paths.PathError):
        paths.normalize(bad)


def test_relations():
    assert paths.is_descendant("a/b/c.gcode", "a")
    assert not paths.is_descendant("ab/c", "a")
    assert paths.is_same_or_descendant("a", "a")
    assert paths.ancestors("a/b/c") == ["a/b", "a"]
    assert paths.rebase("a/b/c.gcode", "a/b", "x") == "x/c.gcode"
    assert paths.rebase("ab/c", "a", "x") == "ab/c"


def test_keep_both_name():
    taken = {"Benchy.gcode", "Benchy (2).gcode"}
    assert paths.keep_both_name("Benchy.gcode", lambda n: n in taken) == "Benchy (3).gcode"
    assert paths.keep_both_name("Parts", lambda n: n == "Parts", is_folder=True) == "Parts (2)"
    # continues an existing counter instead of "X (2) (2)"
    assert paths.keep_both_name("Benchy (2).gcode", lambda n: n in taken) == "Benchy (3).gcode"
    # folder names with dots keep the dot
    assert paths.keep_both_name("v1.2", lambda n: n == "v1.2", is_folder=True) == "v1.2 (2)"


# ~~ routing: name parsing

@pytest.mark.parametrize("name,expected", [
    ("738|Benchy - Test.gcode", ("738", "Benchy - Test.gcode")),
    ("738|Part|v2.gcode", ("738", "Part|v2.gcode")),  # split on the first delimiter only
    ("ABC-1_x|Bracket.gcode", ("ABC-1_x", "Bracket.gcode")),
    ("Benchy.gcode", None),
    ("|Benchy.gcode", None),
    ("738|.gcode", None),  # empty stem
    ("73 8|Benchy.gcode", None),  # space is not allowed in codes
    ("folder/738|Benchy.gcode", ("738", "Benchy.gcode")),
])
def test_parse_name(name, expected):
    assert parse_name(name, "|") == expected


def test_parse_name_other_delimiters():
    assert parse_name("738#Benchy.gcode", "#") == ("738", "Benchy.gcode")
    assert parse_name("738 - Benchy.gcode", " - ") == ("738", "Benchy.gcode")


# ~~ routing: registry

def test_registry_assign_and_steal():
    reg = CodeRegistry([{"code": "738", "path": "Clients/Widget"}])
    assert reg.folder_for("738") == "Clients/Widget"
    ok, conflict = reg.assign("738", "Other")
    assert not ok and conflict == "Clients/Widget"
    ok, _ = reg.assign("738", "Other", steal=True)
    assert ok and reg.folder_for("738") == "Other" and reg.code_for("Clients/Widget") is None
    # case-insensitive and unique
    ok, conflict = reg.assign("abc", "A")
    assert ok
    ok, conflict = reg.assign("ABC", "B")
    assert not ok and conflict == "A"
    # one code per folder: reassigning replaces it
    reg.assign("x1", "A")
    assert reg.code_for("A") == "x1" and reg.folder_for("abc") is None
    # remove
    reg.assign("", "A")
    assert reg.code_for("A") is None


def test_registry_rejects_bad_codes():
    reg = CodeRegistry()
    with pytest.raises(ValueError):
        reg.assign("no spaces", "A")
    with pytest.raises(ValueError):
        reg.assign("a|b", "A")


def test_registry_rebase_and_drop():
    reg = CodeRegistry([{"code": "1", "path": "P/A"}, {"code": "2", "path": "P/A/Sub"}, {"code": "3", "path": "PA"}])
    assert reg.rebase("P/A", "Archive/A")
    assert reg.folder_for("1") == "Archive/A" and reg.folder_for("2") == "Archive/A/Sub"
    assert reg.folder_for("3") == "PA"
    removed = reg.drop_under("Archive/A")
    assert sorted(e["code"] for e in removed) == ["1", "2"]
    assert reg.to_list() == [{"code": "3", "path": "PA"}]


def test_registry_validate():
    reg = CodeRegistry([{"code": "1", "path": "exists"}, {"code": "2", "path": "gone"}])
    problems = reg.validate(lambda p: p == "exists")
    assert problems == [{"code": "2", "path": "gone", "problem": "missing_folder"}]


def test_suggestions():
    reg = CodeRegistry([{"code": "738", "path": "a"}, {"code": "739", "path": "b"}, {"code": "x", "path": "c"}])
    assert "738" in reg.suggestions("783") or "738" in reg.suggestions("7388")


# ~~ routing: upload rewrite (approach B). PrusaSlicer's "Upload" and "Upload and
# print" send the same multipart request (print=true is just another field), so
# the plan must not depend on it. Both are covered in test_hook_* below as well.

def _sanitize(name):
    out = name.replace("|", "")
    if not out:
        raise ValueError()
    return out


def _plan(name, existing=(), policy="keep_both", codes=None, delimiter="|", requested_filename=None):
    reg = CodeRegistry(codes if codes is not None else [{"code": "738", "path": "Clients/Widget"}])
    return plan_upload_rewrite(name, "", requested_filename, reg, delimiter, _sanitize,
                               lambda p: p in existing, conflict_policy=policy)


def test_rewrite_basic():
    plan = _plan("738|Benchy - Test.gcode")
    assert plan["action"] == "rewrite"
    assert plan["folder"] == "Clients/Widget"
    assert plan["filename"] == "Benchy - Test.gcode"
    assert plan["code"] == "738" and not plan["replaced"]


def test_rewrite_uses_requested_filename_first():
    plan = _plan("upload.tmp", requested_filename="738|Benchy.gcode")
    assert plan["action"] == "rewrite" and plan["filename"] == "Benchy.gcode"


def test_rewrite_no_code():
    assert _plan("Benchy.gcode")["action"] == "none"


def test_rewrite_unknown_code():
    plan = _plan("739|Benchy.gcode")
    assert plan["action"] == "unknown_code" and plan["code"] == "739"
    assert "738" in plan["suggestions"]


def test_rewrite_conflict_policies():
    existing = {"Clients/Widget/Benchy.gcode", "Clients/Widget/Benchy (2).gcode"}
    assert _plan("738|Benchy.gcode", existing)["filename"] == "Benchy (3).gcode"
    replace = _plan("738|Benchy.gcode", existing, policy="replace")
    assert replace["filename"] == "Benchy.gcode" and replace["replaced"]
    assert _plan("738|Benchy.gcode", existing, policy="skip")["action"] == "none"


def test_rewrite_case_insensitive_code():
    plan = _plan("abc|Part.gcode", codes=[{"code": "ABC", "path": "X"}])
    assert plan["folder"] == "X"


def test_parse_stored_name_fallbacks():
    # After OctoPrint strips "|" a stored name can't be recovered, but surviving
    # fallback delimiters can (approach A/C).
    assert routing.parse_stored_name("738#Benchy.gcode", "|") == ("738", "Benchy.gcode", "#")
    assert routing.parse_stored_name("738Benchy.gcode", "|") is None
