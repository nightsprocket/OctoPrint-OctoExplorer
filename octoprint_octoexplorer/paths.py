# coding=utf-8
"""Path helpers for storage paths.

Storage paths are relative, use "/" as separator and never start with "/".
The empty string is the storage root. Everything here is pure (no OctoPrint
imports) so it can be unit tested on its own.
"""
from __future__ import absolute_import, unicode_literals

import re

_KEEP_BOTH_RE = re.compile(r"^(?P<stem>.*?)(?: \((?P<n>\d+)\))?$")


class PathError(ValueError):
    pass


def normalize(path):
    """Normalize a storage path and reject traversal.

    >>> normalize("/a//b/")
    'a/b'
    """
    if path is None:
        return ""
    if not isinstance(path, str):
        raise PathError("path must be a string")
    if "\\" in path or "\x00" in path:
        raise PathError("invalid character in path")
    parts = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            raise PathError("path traversal is not allowed")
        parts.append(part)
    return "/".join(parts)


def join(*parts):
    return normalize("/".join(p for p in parts if p))


def parent(path):
    path = normalize(path)
    if "/" not in path:
        return ""
    return path.rsplit("/", 1)[0]


def basename(path):
    path = normalize(path)
    return path.rsplit("/", 1)[-1]


def split_ext(name):
    """Split a file name into stem and extension (extension includes the dot).

    Dot files and names without an extension return an empty extension.
    """
    idx = name.rfind(".")
    if idx <= 0:
        return name, ""
    return name[:idx], name[idx:]


def is_same_or_descendant(path, ancestor):
    """True if path equals ancestor or lies inside it."""
    path = normalize(path)
    ancestor = normalize(ancestor)
    if ancestor == "":
        return True
    return path == ancestor or path.startswith(ancestor + "/")


def is_descendant(path, ancestor):
    path = normalize(path)
    ancestor = normalize(ancestor)
    return path != ancestor and is_same_or_descendant(path, ancestor)


def ancestors(path):
    """All ancestor folders of path, nearest first, excluding the root."""
    result = []
    current = parent(path)
    while current:
        result.append(current)
        current = parent(current)
    return result


def rebase(path, old_prefix, new_prefix):
    """Rewrite path if it lies in old_prefix (used after folder moves)."""
    path = normalize(path)
    old_prefix = normalize(old_prefix)
    new_prefix = normalize(new_prefix)
    if path == old_prefix:
        return new_prefix
    if old_prefix and path.startswith(old_prefix + "/"):
        return join(new_prefix, path[len(old_prefix) + 1:])
    return path


def keep_both_name(name, exists, is_folder=False):
    """Return the first "name (n)" variant for which exists(candidate) is False.

    "Benchy.gcode" -> "Benchy (2).gcode" -> "Benchy (3).gcode" ...
    An existing " (n)" suffix is continued instead of stacked.
    """
    if is_folder:
        stem, ext = name, ""
    else:
        stem, ext = split_ext(name)
    match = _KEEP_BOTH_RE.match(stem)
    base = match.group("stem") if match and match.group("n") else stem
    start = int(match.group("n")) + 1 if match and match.group("n") else 2
    n = max(start, 2)
    while True:
        candidate = "{} ({}){}".format(base, n, ext)
        if not exists(candidate):
            return candidate
        n += 1
        if n > 10000:
            raise PathError("could not find a free name for " + name)
