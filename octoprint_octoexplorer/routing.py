# coding=utf-8
"""Project-code routing (spec section 9).

A file uploaded as ``738|Benchy - Test.gcode`` is stored as
``<folder with code 738>/Benchy - Test.gcode``.

Two mechanisms use the logic in this module:

* Approach B (preferred): :func:`plan_upload_rewrite` runs inside an
  ``octoprint.server.api.before_request`` hook and rewrites the ``path`` and
  ``filename`` form values of ``POST /api/files/local`` before OctoPrint
  stores (and possibly prints) the file. OctoPrint 2.0.2's upload handler
  honours both values, and it strips ``|`` from names only *after* the hook ran,
  so the delimiter is still visible here.
* Approach A/C (fallback): a ``FileAdded`` handler parses the stored name. Only
  works with delimiters that survive OctoPrint's sanitizer (``#``, ``~``,
  ``_``, `` - ``), and defers the move while the file is printing.

Everything here is pure; OctoPrint specifics are passed in as callables.
"""
from __future__ import absolute_import, unicode_literals

import difflib
import re

from . import paths

CODE_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
DEFAULT_DELIMITER = "|"
FALLBACK_DELIMITERS = ("#", "~", "_", " - ")


def normalize_code(code):
    if code is None:
        return None
    code = str(code).strip()
    if not CODE_RE.match(code):
        return None
    return code.lower()


def validate_code(code):
    """Return an error message, or None when the code is valid."""
    if code is None or not str(code).strip():
        return "Code must not be empty"
    if not CODE_RE.match(str(code).strip()):
        return "Codes may only contain letters, digits, '_' and '-' (up to 32 characters)"
    return None


def parse_name(filename, delimiter=DEFAULT_DELIMITER):
    """Split ``<code><delimiter><name>`` into (code, name).

    Returns None when the name carries no valid code. The extension is kept on
    the returned name. Splits on the *first* delimiter, so codes can never
    contain the delimiter themselves.

    >>> parse_name("738|Benchy - Test.gcode")
    ('738', 'Benchy - Test.gcode')
    """
    if not filename or not delimiter:
        return None
    base = filename.replace("\\", "/").rsplit("/", 1)[-1]
    idx = base.find(delimiter)
    if idx <= 0:
        return None
    code = base[:idx].strip()
    rest = base[idx + len(delimiter):].strip()
    if not CODE_RE.match(code):
        return None
    stem, ext = paths.split_ext(rest)
    if not stem.strip() or rest.startswith("."):
        return None  # "738|.gcode" has no name left
    return code, rest


class CodeRegistry(object):
    """Mapping of project codes to folders.

    ``codes`` is the list stored in settings: ``[{"code": "738", "path": "a/b"}]``.
    Codes are unique and matched case-insensitively; a folder has at most one
    code (v1).
    """

    def __init__(self, codes=None):
        self._entries = []
        for entry in codes or []:
            code = (entry or {}).get("code")
            path = (entry or {}).get("path")
            if normalize_code(code) is None or path is None:
                continue
            try:
                path = paths.normalize(path)
            except paths.PathError:
                continue
            self._entries.append({"code": str(code).strip(), "path": path})

    def to_list(self):
        return [dict(e) for e in self._entries]

    def folder_for(self, code):
        key = normalize_code(code)
        if key is None:
            return None
        for entry in self._entries:
            if entry["code"].lower() == key:
                return entry["path"]
        return None

    def code_for(self, folder):
        try:
            folder = paths.normalize(folder)
        except paths.PathError:
            return None
        for entry in self._entries:
            if entry["path"] == folder:
                return entry["code"]
        return None

    def codes_by_path(self):
        return {e["path"]: e["code"] for e in self._entries}

    def assign(self, code, folder, steal=False):
        """Assign code to folder. Returns (ok, conflict_path).

        If the code is already used by another folder and ``steal`` is False,
        nothing changes and the other folder is returned so the UI can ask.
        Assigning ``None``/empty removes the folder's code.
        """
        folder = paths.normalize(folder)
        if code is None or not str(code).strip():
            self._entries = [e for e in self._entries if e["path"] != folder]
            return True, None
        error = validate_code(code)
        if error:
            raise ValueError(error)
        code = str(code).strip()
        existing = self.folder_for(code)
        if existing is not None and existing != folder and not steal:
            return False, existing
        self._entries = [
            e
            for e in self._entries
            if e["path"] != folder and e["code"].lower() != code.lower()
        ]
        self._entries.append({"code": code, "path": folder})
        self._entries.sort(key=lambda e: e["code"].lower())
        return True, None

    def rebase(self, old_prefix, new_prefix):
        """Follow a folder move/rename. Returns True if anything changed."""
        changed = False
        for entry in self._entries:
            new_path = paths.rebase(entry["path"], old_prefix, new_prefix)
            if new_path != entry["path"]:
                entry["path"] = new_path
                changed = True
        return changed

    def drop_under(self, prefix):
        """Remove mappings for a deleted folder tree. Returns removed entries."""
        removed = [e for e in self._entries if paths.is_same_or_descendant(e["path"], prefix)]
        self._entries = [e for e in self._entries if e not in removed]
        return removed

    def validate(self, folder_exists):
        """Return a list of problems: stale folders and duplicates."""
        problems = []
        seen = {}
        for entry in self._entries:
            key = entry["code"].lower()
            if key in seen:
                problems.append(
                    {"code": entry["code"], "path": entry["path"], "problem": "duplicate"}
                )
            seen[key] = entry["path"]
            if not folder_exists(entry["path"]):
                problems.append(
                    {"code": entry["code"], "path": entry["path"], "problem": "missing_folder"}
                )
        return problems

    def suggestions(self, code, n=3):
        """Close codes for the "No project folder for code X" notice."""
        names = [e["code"] for e in self._entries]
        lowered = {c.lower(): c for c in names}
        close = difflib.get_close_matches(str(code).lower(), list(lowered.keys()), n=n, cutoff=0.5)
        return [lowered[c] for c in close]


def plan_upload_rewrite(
    upload_name,
    requested_path,
    requested_filename,
    registry,
    delimiter,
    sanitize_name,
    file_exists,
    conflict_policy="keep_both",
):
    """Decide how an upload should be rewritten.

    Returns a dict:

    * ``{"action": "none"}``: nothing to do (no code in the name).
    * ``{"action": "unknown_code", "code", "name", "suggestions"}``: the name has
      a code with no folder; the upload is left untouched.
    * ``{"action": "rewrite", "code", "folder", "filename", "original", "replaced"}``.

    ``file_exists(path)`` checks the final path; with ``keep_both`` a free
    name is chosen, with ``replace`` the caller must trash the existing file.
    """
    source = requested_filename or upload_name or ""
    parsed = parse_name(source, delimiter)
    if parsed is None:
        return {"action": "none"}
    code, rest = parsed
    folder = registry.folder_for(code)
    if folder is None:
        return {
            "action": "unknown_code",
            "code": code,
            "name": rest,
            "suggestions": registry.suggestions(code),
        }

    final_name = sanitize_name(rest) if sanitize_name else rest
    if not final_name:
        return {"action": "none"}
    replaced = False
    target = paths.join(folder, final_name)
    if file_exists(target):
        if conflict_policy == "replace":
            replaced = True
        elif conflict_policy == "skip":
            return {"action": "none"}
        else:
            final_name = paths.keep_both_name(
                final_name, lambda candidate: file_exists(paths.join(folder, candidate))
            )
    return {
        "action": "rewrite",
        "code": code,
        "folder": folder,
        "filename": final_name,
        "original": source,
        "requested_path": requested_path or "",
        "replaced": replaced,
    }


def parse_stored_name(name, delimiter, fallbacks=FALLBACK_DELIMITERS):
    """Parse a name that has already been stored (fallback approach A/C).

    Tries the configured delimiter, then the fallback delimiters, and only
    accepts a match if the code is known (avoids treating ``my_file`` as a code).
    Returns (code, name, delimiter) or None.
    """
    for delim in (delimiter,) + tuple(d for d in fallbacks if d != delimiter):
        parsed = parse_name(name, delim)
        if parsed:
            return parsed[0], parsed[1], delim
    return None
