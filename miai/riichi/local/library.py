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
"""Read desktop library entries and import local files with the review's log reader."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

from mikiri import MikiriLibrary
from riichi_runtime.game.tenhou6 import TenhouGame
from riichi_runtime.native_files import MIKIRI

from miai.riichi.game_logs import GameLogs
from miai.riichi.model_packages import library_path
from miai.riichi.worker.import_log import match_endings, read_import


def read(path: Path, library: MikiriLibrary) -> tuple[dict, TenhouGame]:
    log = json.loads(path.read_text(encoding = "utf-8-sig"))
    if not isinstance(log, dict):
        raise ValueError("Expected a game log object.")
    return log, match_endings(read_import(log), library)


def entry(path: Path, library: MikiriLibrary) -> dict | None:
    try:
        _, game = read(path, library)
    except (ValueError, RecursionError):
        return None
    return dict(names = list(game.names), scores = game.events[-1].get("scores"))


def import_games(logs: GameLogs, paths: list[Path], library: MikiriLibrary) -> dict:
    added = duplicates = 0
    failed = []
    for path in paths:
        try:
            log, _ = read(path, library)
            _, created = logs.put(log)
        except (OSError, ValueError, RecursionError, OverflowError):
            failed.append(path.name)
            continue
        if created:
            added += 1
        else:
            duplicates += 1
    return dict(added = added, duplicates = duplicates, failed = failed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description = __doc__)
    parser.add_argument("--import-to", type = Path)
    args = parser.parse_args()
    paths = [Path(path) for path in json.load(sys.stdin)]
    # Legal moves for incomplete endings use the native rules only. No models are opened.
    library = MikiriLibrary(library_path(dict(mikiri_library = MIKIRI)))
    if args.import_to is None:
        result = [entry(path, library) for path in paths]
    else:
        result = import_games(GameLogs(args.import_to), paths, library)
    json.dump(result, sys.stdout)
