# SPDX-License-Identifier: CPAL-1.0
#
# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is Miai Riichi Viewer.
# The Initial Developer of the Original Code is nanomena.
# All portions of the code written by nanomena are Copyright (c) 2026 nanomena. All Rights
# Reserved.
"""Replace old addresses in closed JSON logs, preserving every other byte."""

from __future__ import annotations

import datetime as dt
import gzip
import json
import os
from dataclasses import dataclass
from pathlib import Path

from miai.requests.fields import ADDRESS_DAYS
from miai.requests.record import AddressIds, atomic_json, private_output

_DECODER = json.JSONDecoder()


@dataclass(frozen = True)
class Line:
    t: float | None
    # (start, end, replacement) in the decoded line, applied right to left.
    edits: tuple[tuple[int, int, str], ...] = ()


def _json_fields(text: str):
    """Top-level token spans; nested content is consumed by the JSON decoder."""

    cursor = text.index("{") + 1
    while True:
        while text[cursor].isspace():
            cursor += 1
        if text[cursor] == "}":
            return
        key_start = cursor
        key, key_end = _DECODER.raw_decode(text, cursor)
        cursor = key_end
        while text[cursor].isspace():
            cursor += 1
        if text[cursor] != ":":
            raise ValueError("Invalid JSON field")
        cursor += 1
        while text[cursor].isspace():
            cursor += 1
        value_start = cursor
        value, cursor = _DECODER.raw_decode(text, cursor)
        yield key, key_start, key_end, value, value_start, cursor
        while text[cursor].isspace():
            cursor += 1
        if text[cursor] == ",":
            cursor += 1
        elif text[cursor] != "}":
            raise ValueError("Invalid JSON separator")


def parse_line(text: str, identifiers: AddressIds) -> Line | None:
    try:
        value = json.loads(text)
    except ValueError:
        value = None
    if isinstance(value, dict):
        edits = []
        for key, key_start, key_end, address, value_start, value_end in _json_fields(text):
            if key == "address":
                if not isinstance(address, str):
                    return None
                edits += [(key_start, key_end, '"address_id"'),
                          (value_start, value_end, json.dumps(identifiers.of(address)))]
        return Line(None, tuple(edits))
    return None


def rewrite_line(raw: bytes, identifiers: AddressIds) -> tuple[bytes, Line | None]:
    try:
        text = raw.decode("utf-8")
    except UnicodeError:
        return raw, None
    parsed = parse_line(text, identifiers)
    if parsed is not None:
        for start, end, replacement in sorted(parsed.edits, reverse = True):
            text = text[:start] + replacement + text[end:]
    return text.encode("utf-8"), parsed


@dataclass
class Result:
    rewritten: int = 0
    unknown: int = 0


def _due(path: Path, before: os.stat_result, now: float, live_files: frozenset[Path]) -> bool:
    if path in live_files or now - before.st_mtime < 2 * 86400:
        return False
    oldest = dt.datetime.fromtimestamp(now, dt.timezone.utc).date() - dt.timedelta(days = ADDRESS_DAYS)
    try:
        day = dt.date.fromisoformat(path.parent.name)
    except ValueError:
        day = dt.datetime.fromtimestamp(before.st_mtime, dt.timezone.utc).date()
    return day < oldest


def _scrub_file(path: Path, before: os.stat_result, identifiers: AddressIds) -> tuple[Result, Path | None]:
    result = Result()
    opener = gzip.open if path.suffix == ".gz" else open
    archive = path if path.suffix == ".gz" else path.with_name(path.name + ".gz")
    partial = archive.with_name(archive.name + ".partial")
    changed = False
    with opener(path, "rb") as source:
        with private_output(partial) as out:
            with gzip.GzipFile(fileobj = out, mode = "wb", mtime = 0) as zipped:
                for raw in source:
                    rewritten, parsed = rewrite_line(raw, identifiers)
                    changed |= rewritten != raw
                    result.unknown += int(parsed is None)
                    zipped.write(rewritten)
            out.flush()
            os.fsync(out.fileno())
    after = path.stat()
    if (after.st_ino, after.st_size, after.st_mtime_ns) != (before.st_ino, before.st_size, before.st_mtime_ns):
        partial.unlink()
        return result, None
    if not changed:
        partial.unlink()
        return result, path
    partial.replace(archive)
    if path != archive:
        path.unlink()
    result.rewritten = 1
    return result, archive


def scrub(directories: tuple[Path, ...], *, state_path: Path, live_files: frozenset[Path], identifiers: AddressIds, now: float) -> Result:
    total = Result()
    state = json.loads(state_path.read_bytes()) if state_path.exists() else {}
    state = {name: signature for name, signature in state.items() if Path(name).exists()}
    paths = {path for directory in directories for path in directory.rglob("*")
             if path.is_file() and not path.name.endswith(".partial") and (".jsonl" in path.name or ".log" in path.name)}
    for path in sorted(paths):
        if not path.exists():
            continue
        before = path.stat()
        if not _due(path, before, now, live_files) or state.get(str(path)) == [before.st_size, before.st_mtime_ns]:
            continue
        result, finished = _scrub_file(path, before, identifiers)
        total.rewritten += result.rewritten
        total.unknown += result.unknown
        if finished is not None:
            state.pop(str(path), None)
            after = finished.stat()
            state[str(finished)] = [after.st_size, after.st_mtime_ns]
    state_path.parent.mkdir(parents = True, exist_ok = True, mode = 0o700)
    atomic_json(state_path, state)
    return total
