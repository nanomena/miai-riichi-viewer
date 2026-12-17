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
"""The desktop library's reader, run as the desktop runs it."""

import json
from pathlib import Path
import subprocess
import sys

from miai.riichi.game_logs import GameLogs
from miai.riichi.local.library import entry, import_games, read
from miai.riichi.review_requests import game_id
from miai.riichi.tests.outcomes import library
from miai.riichi.worker.warmup import SAMPLES


def test_the_reader_gives_each_log_its_names_and_final_scores_in_the_order_asked(tmp_path: Path):
    unreadable = tmp_path / "unreadable.json"
    unreadable.write_text(json.dumps({"name": ["A", "B", "C", "D"], "log": []}))
    truncated = tmp_path / "truncated.json"
    truncated.write_bytes(b'{"log":')
    invalid = tmp_path / "invalid.json"
    invalid.write_bytes(b'\xff')
    sanma, yonma = SAMPLES
    paths = [str(yonma), str(unreadable), str(truncated), str(invalid), str(sanma)]
    done = subprocess.run([sys.executable, "-m", "miai.riichi.local.library"], input = json.dumps(paths),
                          capture_output = True, text = True, check = True, cwd = Path(__file__).parents[3])
    assert json.loads(done.stdout) == [
        dict(names = ["A", "B", "C", "D"], scores = [28400, 21700, 9500, 40400]),
        None,
        None,
        None,
        dict(names = ["A", "B", "C"], scores = [27100, 41000, 36900]),
    ]


def test_import_keeps_original_export_and_first_save_across_batches(tmp_path: Path):
    sanma, yonma = SAMPLES
    # Exercise the downloadlogs export vocabulary with the viewer's own tiles and synthetic metadata.
    hand = json.loads(yonma.read_text(encoding = "utf-8"))["log"][0]
    hand[-1] = ["Ryuukyoku", [-1500, 1500, -1500, 1500]]
    log = dict(ver = "2.3", ratingc = "PF4", name = ["A", "B", "C", "D"], title = ["Ranked South", "2000"],
               rule = dict(disp = "Ranked South", aka51 = 1, aka52 = 1, aka53 = 1), log = [hand])
    source = tmp_path / "雀魂 1.json"
    source.write_text(json.dumps(log), encoding = "utf-8-sig")
    copy = tmp_path / "copy.json"
    copy.write_text(json.dumps(dict(log, title = ["different", "title"])), encoding = "utf-8")
    invalid = tmp_path / "broken.json"
    invalid.write_text("[")
    array = tmp_path / "array.json"
    array.write_text("[]")
    missing = tmp_path / "missing.json"
    games = tmp_path / "games"
    result = import_games(GameLogs(games), [source, invalid, array, missing, copy, sanma], library())
    assert result == dict(added = 2, duplicates = 1, failed = [invalid.name, array.name, missing.name])
    assert len(list(games.iterdir())) == 2

    saved = games / f"{game_id(log)}.json"
    first = saved.stat().st_mtime_ns
    assert import_games(GameLogs(games), [copy], library()) == dict(added = 0, duplicates = 1, failed = [])
    assert saved.stat().st_mtime_ns == first
    assert json.loads(saved.read_bytes()) == log
    original, game = read(saved, library())
    assert game.source["log"][0][-1][0] == "流局"
    assert original["log"][0][-1][0] == "Ryuukyoku"
    assert entry(saved, library()) == dict(names = list(game.names), scores = [23500, 27500, 23500, 25500])


def test_a_damaged_hand_does_not_hide_another_hands_recorded_end(tmp_path: Path):
    source = tmp_path / "partial.json"
    log = json.loads(SAMPLES[1].read_bytes())
    hand = log["log"][0]
    payments = [-1500, 1500, -1500, 1500]
    log["log"] = [[], [*hand[:-1], "  EXHAUSTIVE  DRAW ", payments]]
    source.write_text(json.dumps(log), encoding = "utf-8")
    original, game = read(source, library())
    assert original == log
    assert [issue.reason for issue in game.issues] == ["hand_not_rebuilt"]
    assert game.events[-3]["reason"] == "exhaustive"
    assert game.events[-3]["deltas"] == payments


def test_import_uses_the_review_matcher_for_incomplete_endings(tmp_path: Path):
    source = tmp_path / "opening.json"
    log = json.loads(SAMPLES[1].read_bytes())
    hand = log["log"][0]
    log["log"] = [hand]
    for seat in range(4):
        hand[5 + 3 * seat:7 + 3 * seat] = [[], []]
    hand[4:6] = [[11, 19, 21, 29, 31, 39, 41, 42, 43, 44, 45, 46, 47], [22]]
    for label in ("流局", "Ryuukyoku", " RYUKYOKU ", "Ryūkyoku"):
        hand[-1] = [label, [0] * 4]
        source.write_text(json.dumps(log), encoding = "utf-8")
        original, game = read(source, library())
        assert original == log
        assert game.source["log"][0][-1] == ["九種九牌"]
        assert game.events[-3]["reason"] == "kyuushu"

    for label in ("Kyuushu Kyuuhai", "Nine Terminal Abortion"):
        hand[-1] = [label]
        source.write_text(json.dumps(log), encoding = "utf-8")
        original, game = read(source, library())
        assert original == log
        assert game.events[-3]["reason"] == "kyuushu"

    for result in (None, ["不明", [0] * 4], ["Ryuukyoku", [-1000, 3000, -1000, -1000]]):
        hand[-1] = result
        source.write_text(json.dumps(log), encoding = "utf-8")
        _, game = read(source, library())
        assert not any(event["type"] == "ryukyoku" for event in game.events)
        assert game.events[-1] == dict(type = "end_game")
