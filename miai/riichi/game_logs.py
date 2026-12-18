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
"""Every game the site obtains, kept for good and served by its id at ``/log/<id>``: a live table's finished game, a
game read from a Mahjong Soul or Tenhou link, and an evaluation's sample games.

A game's log is its tenhou.net/6 log, named by ``review_requests.game_id`` (the game a log is, whichever seat or mode a
review of it takes) and served as its rounds a line each (``round_links``): the same game obtained twice is one log,
written once. Whatever keeps a game titles it, as Tenhou's editor titles a log, in two lines: where it was played
(``TABLE_TITLE``, ``SITE_TITLES``), then what finds it again (a table's game its address here, ``LOG_ADDRESS``; a
site's game that site's id for it). A game read from a link is read from the record its site sent (a Mahjong Soul ``fetchGameRecord`` answer,
a Tenhou mjlog), and that record is kept for good too, whether or not it reads as a game we play: ``game_sources`` in
Riichi's database lists, by the site's own game id, the games whose record is kept, so a link read again is read from
what is kept and the site is not asked again.

This module owns the log directory and ``game_sources``. Every file name in the directory is made here: a log's by its
game id, a record's by a digest of its site and game. A site's game id, which comes from a visitor's link, is only ever
a bound SQL parameter or digested.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
from typing import Callable
from urllib.parse import quote

from miai.server.file_io import sync_directory
from miai.riichi.review_store import file_lock
from miai.riichi.review_requests import MAJSOUL, TENHOU, game_id
from miai.server.database import Database

LOG_ID = re.compile(r"[0-9a-f]{20}")
# The sites whose games are read from links, with the kind of record each sends.
RECORDS = {MAJSOUL: "bin", TENHOU: "mjlog"}
VIEWER = "https://tenhou.net/6/#json="
# A kept game's title names where it was played: a live table here, or the site a link's game was read from.
TABLE_TITLE = "Miai Live Table"
SITE_TITLES = {MAJSOUL: "雀魂", TENHOU: "天鳳"}
# Where a kept game is served, as a table's title names it: the game's id follows.
LOG_ADDRESS = "riichi.miai.moe/log/"


def round_links(log: dict) -> str:
    """A game as NAGA's custom analysis takes it: a line per round, each the tenhou.net/6 viewer's address carrying that
    round under the game's other fields, percent-encoded but for commas and parentheses (as the viewer's own links
    are). NAGA takes a line only with a title, which every kept game has. Each line opens its round in the viewer; the
    page reads the lines back as the game (``pastedLog``)."""

    fields = {key: value for key, value in log.items() if key != "log"}
    lines = (json.dumps({**fields, "log": [round]}, ensure_ascii = False, separators = (",", ":")) for round in log["log"])
    return "".join(VIEWER + quote(line, safe = ",()") + "\n" for line in lines)


def write_once(path: Path, data: bytes) -> bool:
    """Write ``data`` at ``path`` unless something is already there: a name is only ever given to one content (the same
    game, the same record), so what is there stays. Return whether this writer published the file."""

    if path.exists():
        return False
    with tempfile.NamedTemporaryFile(dir = path.parent, prefix = f".{path.name}", suffix = ".partial", delete = False) as handle:
        partial = Path(handle.name)
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    try:
        os.link(partial, path)
    except FileExistsError:
        return False
    finally:
        partial.unlink()
    sync_directory(path.parent)
    return True


class GameLogs:
    """The log directory: one ``<id>.json`` per game, written once and never changed."""

    def __init__(self, directory: Path) -> None:
        self.directory = Path(directory)
        self.directory.mkdir(parents = True, exist_ok = True)

    def put(self, log: dict) -> tuple[str, bool]:
        """Keep the original log and return its game id and whether it was newly saved."""

        id = game_id(log)
        data = json.dumps(log, ensure_ascii = False, allow_nan = False, separators = (",", ":")).encode("utf-8")
        return id, write_once(self.directory / f"{id}.json", data)

    def read(self, id: str) -> bytes | None:
        """The log kept under ``id`` as it was written; None when no game has that id. ``id`` may come from a visitor:
        only a well-formed id names a file."""

        if LOG_ID.fullmatch(id) is None:
            return None
        try:
            return (self.directory / f"{id}.json").read_bytes()
        except FileNotFoundError:
            return None


class GameSources:
    """Sole owner of ``game_sources`` in Riichi's database: the Mahjong Soul and Tenhou games whose record, as the site
    sent it, is kept (``records/<digest>.<kind>.gz`` beside the logs)."""

    def __init__(self, database: Path, logs: GameLogs) -> None:
        self.database = Database(database)
        self.records = logs.directory / "records"
        self.records.mkdir(exist_ok = True)
        with self.database.connection() as connection:
            connection.executescript(f"""
                CREATE TABLE IF NOT EXISTS game_sources (
                    site TEXT NOT NULL CHECK (site IN ({", ".join(f"'{site}'" for site in RECORDS)})),
                    game TEXT NOT NULL,
                    kept_at REAL NOT NULL,
                    PRIMARY KEY (site, game)
                );
            """)

    def close(self) -> None:
        self.database.close()

    def record_path(self, site: str, game: str) -> Path:
        digest = hashlib.sha256(f"{site}\0{game}".encode("utf-8")).hexdigest()[:40]
        return self.records / f"{digest}.{RECORDS[site]}.gz"

    def record(self, site: str, game: str) -> bytes | None:
        """The record a site sent for its game, if it was read before."""

        with self.database.connection() as connection:
            row = connection.execute("SELECT 1 FROM game_sources WHERE site = ? AND game = ?", (site, game)).fetchone()
        if row is None:
            return None
        return gzip.decompress(self.record_path(site, game).read_bytes())

    def obtain(self, site: str, game: str, fetch: Callable[[], bytes]) -> bytes:
        """A miss for the same game can reach two workers during a roll. Keep one record for both."""

        record = self.record(site, game)
        if record is None:
            with file_lock(self.record_path(site, game).with_suffix(".lock")):
                record = self.record(site, game)
                if record is None:
                    record = fetch()
                    self.keep(site, game, record, now = time.time())
        return record

    def keep(self, site: str, game: str, record: bytes, *, now: float) -> None:
        """Keep the record a site sent for its game, then list the game, so the list never names a record not yet
        written. A game kept before keeps its first record and time."""

        write_once(self.record_path(site, game), gzip.compress(record))
        with self.database.write_transaction() as connection:
            connection.execute("INSERT OR IGNORE INTO game_sources (site, game, kept_at) VALUES (?, ?, ?)", (site, game, now))

    def kept_since(self, site: str, since: float) -> int:
        """How many of a site's games were first read at ``since`` or later."""

        with self.database.connection() as connection:
            return int(connection.execute("SELECT count(*) FROM game_sources WHERE site = ? AND kept_at >= ?",
                                          (site, since)).fetchone()[0])


__all__ = ["GameLogs", "GameSources", "LOG_ADDRESS", "LOG_ID", "RECORDS", "SITE_TITLES", "TABLE_TITLE", "VIEWER", "round_links",
           "write_once"]
